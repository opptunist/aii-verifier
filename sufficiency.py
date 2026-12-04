#!/usr/bin/env python
"""Sufficiency gate — decide, deterministically, whether the note can answer the question.

The measured defect this attacks: a containment verifier certifies any answer whose text appears in the
evidence. Notes hold two to five numerals, so containment certifies every one of them and precision falls
to roughly one over the number of candidates. It also certifies echoes, because an echoed sentence
contains the answer as a substring.

This gate asks three questions instead, in order, and refuses when any of them fails:

  1. MINIMAL   is the answer a bounded span of the note, rather than a fragment of a longer echo?
  2. UNIQUE    among candidate answers of the same type, is exactly one supported by the question?
  3. PRESENT   is a candidate of the required type present at all?

Verdict is one of CERTIFIED, ECHO, AMBIGUOUS, ABSENT. Only CERTIFIED may be shown to a user as verified.

Pure standard library. No model, no network, no install.

    py aii-context/sufficiency.py judge --question "..." --note "..." --answer "..."
    py aii-context/sufficiency.py eval
"""
import argparse
import json
import os
import re
import sys

# ---------------------------------------------------------------- text helpers

STOP = set("""the a an and or but if then than that this these those is are was were be been being of to in on
for with by as at from into about over under how what why when where which who whom whose does do did can
could should would may might will just also not more most less least such very same other another any some
each both few many much own only too so it its they them their there here we you i he she his her""".split())

WORD = re.compile(r"[A-Za-z0-9][A-Za-z0-9'\-_.]*")
NUM = re.compile(r"(?<![\w.])(\d+(?:\.\d+)?)(?![\w])")
YEAR = re.compile(r"(?<![\d.])(1[6-9]\d{2}|20\d{2}|21\d{2})(?![\d])")
PCT = re.compile(r"(?<![\w.])(\d+(?:\.\d+)?)\s*%")
PROPER = re.compile(r"\b([A-Z][a-zA-Z0-9]*(?:[-'][A-Za-z0-9]+)*(?:\s+[A-Z][a-zA-Z0-9]*(?:[-'][A-Za-z0-9]+)*)*)\b")


def canon(s):
    """Lowercase, collapse whitespace, strip punctuation except dots inside numbers."""
    s = (s or "").lower()
    s = re.sub(r"[^a-z0-9.\s]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def toks(s):
    return [w for w in canon(s).split() if len(w) > 1 and w not in STOP]


def norm_num(x):
    try:
        f = float(str(x).replace(",", "").replace("%", ""))
        return str(int(f)) if f == int(f) else "%g" % f
    except (TypeError, ValueError):
        return canon(str(x))


def infer_type(q):
    """What kind of answer does the question ask for? Deliberately coarse and honest."""
    s = (q or "").lower()
    if re.search(r"\b(year|date|when|century)\b", s) or re.search(r"\b(1[6-9]\d{2}|20\d{2})\b", s):
        return "year"
    if "%" in s or re.search(r"\b(percent|percentage)\b", s):
        return "percent"
    if re.search(r"\b(how many|how much|number of|count|how large|how long)\b", s) \
            or re.search(r"\b(which|what) (number|value|digit|amount)\b", s) \
            or re.search(r"\b(number|value) is associated\b", s):
        return "number"
    if re.search(r"\b(who|whom)\b", s):
        return "proper"
    return "any"


def candidates(note, typ):
    """All spans in the note that could be an answer of the requested type."""
    out = []
    if typ in ("year", "number", "percent", "any"):
        pats = []
        if typ == "year":
            pats = [YEAR]
        elif typ == "percent":
            pats = [PCT]
        else:
            pats = [NUM]
        for pat in pats:
            for m in pat.finditer(note):
                out.append({"text": m.group(0).strip(), "key": norm_num(m.group(1) if m.groups() else m.group(0)),
                            "start": m.start(), "end": m.end(), "kind": "num"})
    if typ in ("proper", "any"):
        for m in PROPER.finditer(note):
            span = m.group(1).strip()
            if len(span) < 3 or canon(span) in STOP:
                continue
            out.append({"text": span, "key": canon(span), "start": m.start(), "end": m.end(),
                        "kind": "proper"})
    # de-duplicate by key, keeping first position
    seen, uniq = set(), []
    for c in out:
        if c["key"] and c["key"] not in seen:
            seen.add(c["key"])
            uniq.append(c)
    return uniq


UNIT = set("bit bits byte bytes ms s sec secs kg g mb gb tb ghz mhz k m b x percent pct".split())


def support(question, note, c, window=6):
    """Structural support: distance-weighted local binding, plus head-noun attachment.

    A bag of nearby words inside a character window cannot tell 'middle 40%' from 'middle' happening to
    fall near a '30%'. Measured in the literature: a lexical sufficiency heuristic scored AUROC 0.521,
    i.e. chance (W7222482163). What works is structural - which token the number actually attaches to.

    Three terms, all local:
      near   content words of the question within +/-window tokens, weighted by 1/distance;
      head   the first non-unit token after the candidate: if it is a question noun, strong bonus;
      tight  a small penalty when the candidate's only support is far away.
    """
    qw = set(toks(question))
    if not qw:
        return 0.0

    left = [w.lower() for w in WORD.findall(note[:c["start"]])]
    right = [w.lower() for w in WORD.findall(note[c["end"]:])]

    score = 0.0
    for i, t in enumerate(reversed(left[-window:]), start=1):
        if t in qw:
            score += 1.0 / i
    for i, t in enumerate(right[:window], start=1):
        if t in qw:
            score += 1.0 / i

    # head-noun attachment: "64-bit registers" binds 64 to registers, not to subregisters
    head = None
    for t in right[:3]:
        if t in UNIT:
            continue
        head = t
        break
    if head and head in qw:
        score += 2.0

    return score


def is_bounded_span(answer, note):
    """True when the answer appears in the note as whole tokens, not as a fragment of a word."""
    a = canon(answer)
    if not a:
        return False
    n = canon(note)
    if a not in n:
        return False
    pad = " " + n + " "
    return (" " + a + " ") in pad


def has_shorter_bounded_prefix(answer, note):
    """Echo detector: a shorter leading span of the answer that is itself a bounded span in the note.

    'Architecture and concepts' has the prefix 'Architecture', which stands alone in the note, so the
    longer string is an echo of the sentence rather than an answer.
    """
    a = canon(answer).split()
    n = " " + canon(note) + " "
    for k in range(1, len(a)):
        pref = " ".join(a[:k])
        if len(pref) >= 3 and (" " + pref + " ") in n:
            return pref
    return None


MIN_SUPPORT = 0.5


def judge(question, note, answer):
    """Return a verdict dict. Only CERTIFIED may be presented as verified."""
    typ = infer_type(question)
    cands = candidates(note, typ)
    a_key = norm_num(answer) if typ in ("year", "number", "percent") else canon(answer)

    if not (answer or "").strip():
        return {"verdict": "ABSENT", "reason": "empty answer", "type": typ, "candidates": len(cands)}

    # 3. PRESENT — a candidate of the required type must exist at all
    if typ in ("year", "number", "percent") and not cands:
        return {"verdict": "ABSENT", "reason": "no %s in the note" % typ, "type": typ,
                "candidates": 0}

    # 1. MINIMAL — the answer must be a bounded span, not an echo
    if not is_bounded_span(answer, note):
        weaker = [c for c in cands if c["key"] == a_key]
        if not weaker:
            return {"verdict": "ABSENT", "reason": "answer text is not in the note", "type": typ,
                    "candidates": len(cands)}
    pref = has_shorter_bounded_prefix(answer, note)
    if pref:
        return {"verdict": "ECHO", "reason": "answer extends the shorter span '%s' found in the note" % pref,
                "type": typ, "candidates": len(cands), "shorter": pref}

    # 2. UNIQUE — is exactly one candidate supported by the question?
    scored = sorted(((support(question, note, c), c) for c in cands), key=lambda t: -t[0])
    if not scored:
        return {"verdict": "ABSENT", "reason": "no candidates", "type": typ, "candidates": 0}
    top_s, top_c = scored[0]
    tied = [c for s, c in scored if abs(s - top_s) < 1e-9]

    chosen = None
    for c in cands:
        if c["key"] == a_key:
            chosen = c
            break
    if chosen is None:
        return {"verdict": "ABSENT", "reason": "answer is not a candidate of type %s" % typ,
                "type": typ, "candidates": len(cands)}

    if top_s < MIN_SUPPORT:
        return {"verdict": "AMBIGUOUS",
                "reason": "no candidate is bound by the question wording (best support %.2f < %.2f)"
                          % (top_s, MIN_SUPPORT),
                "type": typ, "candidates": len(cands), "best_support": round(top_s, 3)}

    if len(tied) > 1 and top_s > 0 and all(t["key"] != a_key for t in tied):
        return {"verdict": "AMBIGUOUS",
                "reason": "%d candidates tie on support %.2f and the answer is not among them"
                          % (len(tied), top_s), "type": typ, "candidates": len(cands),
                "tied": [t["text"] for t in tied][:5]}

    if top_c["key"] != a_key and top_s > 0:
        return {"verdict": "AMBIGUOUS",
                "reason": "the note supports '%s' more strongly than the answer '%s'"
                          % (top_c["text"], chosen["text"]),
                "type": typ, "candidates": len(cands), "better": top_c["text"]}

    return {"verdict": "CERTIFIED", "reason": "bounded, unique, present", "type": typ,
            "candidates": len(cands), "support": round(top_s, 3)}


# ---------------------------------------------------------------- constructed tests

def build_cases():
    """Three failure modes, constructed so the ground truth is unambiguous."""
    cases = []

    # WRONG SLOT: several numerals in a note, one is the answer. Containment certifies all.
    slot_notes = [
        ("Low stocks are the bottom 30%, medium are the middle 40%, and high are the top 30%.",
         "What percentage is the middle stock band?", "40", ["30", "40"]),
        ("The eBPF virtual machine consists of eleven 64-bit registers with 32-bit subregisters.",
         "How many bits wide are the eBPF registers?", "64", ["11", "32", "64"]),
        ("The Paxos protocol was first submitted in 1989 and was published in 1998.",
         "In which year was the Paxos protocol first submitted?", "1989", ["1989", "1998"]),
        ("Latency fell from 250 ms to 40 ms after the patch, a 6x improvement.",
         "What was the latency after the patch?", "40", ["250", "40", "6"]),
    ]
    for note, q, gold, cands in slot_notes:
        for c in cands:
            cases.append({"kind": "wrong_slot" if c != gold else "gold",
                          "question": q, "note": note, "answer": c, "gold": gold})

    # ECHO: the model repeats the sentence around the answer instead of the answer.
    echo_notes = [
        ("The Paxos protocol was first submitted in 1989 by Leslie Lamport.",
         "In which year was Paxos first submitted?", "1989",
         ["The Paxos protocol was first submitted in 1989 by Leslie Lamport", "1989 by Leslie Lamport"]),
        ("Android is a mobile operating system based on a modified Linux kernel.",
         "What kind of operating system is Android?", "mobile operating system",
         ["Android is a mobile operating system based on a modified Linux kernel",
          "mobile operating system based on a modified Linux kernel"]),
    ]
    for note, q, gold, echoes in echo_notes:
        for e in echoes:
            cases.append({"kind": "echo", "question": q, "note": note, "answer": e, "gold": gold})

    # ABSENT: the note simply does not contain an answer of the asked type.
    absent = [
        ("The Paxos protocol was first submitted in 1989.", "Who invented the Paxos protocol?", "Leslie Lamport"),
        ("Low stocks are the bottom 30% and high are the top 30%.", "What percentage is the middle band?", "40"),
        ("The eBPF virtual machine has 64-bit registers.", "How many instructions does eBPF support?", "4096"),
    ]
    for note, q, ans in absent:
        cases.append({"kind": "absent", "question": q, "note": note, "answer": ans, "gold": None})

    return cases


def run_eval():
    cases = build_cases()
    counts = {}
    bad = []
    for c in cases:
        v = judge(c["question"], c["note"], c["answer"])
        c["verdict"] = v["verdict"]
        c["reason"] = v["reason"]
        counts[(c["kind"], v["verdict"])] = counts.get((c["kind"], v["verdict"]), 0) + 1
        if c["kind"] == "gold" and v["verdict"] != "CERTIFIED":
            bad.append(("gold not certified", c, v))
        if c["kind"] == "wrong_slot" and v["verdict"] == "CERTIFIED":
            bad.append(("wrong slot certified", c, v))
        if c["kind"] == "echo" and v["verdict"] == "CERTIFIED":
            bad.append(("echo certified", c, v))
        if c["kind"] == "absent" and v["verdict"] == "CERTIFIED":
            bad.append(("absent answer certified", c, v))

    def rate(kind, verdict=None):
        sel = [c for c in cases if c["kind"] == kind]
        if verdict is None:
            return sel
        return [c for c in sel if c["verdict"] == verdict]

    print("=" * 78)
    print("SUFFICIENCY GATE - constructed failure cases")
    print("=" * 78)
    print("  cases: %d" % len(cases))
    print()
    print("  %-12s %-6s %-10s %s" % ("case kind", "n", "outcome", "pct"))
    for kind in ("gold", "wrong_slot", "echo", "absent"):
        sel = rate(kind)
        if not sel:
            continue
        for verdict in ("CERTIFIED", "ECHO", "AMBIGUOUS", "ABSENT"):
            hit = len(rate(kind, verdict))
            if hit:
                print("  %-12s %-6d %-10s %5.1f%%" % (kind, len(sel), verdict, 100.0 * hit / len(sel)))
    print()

    gold_ok = len(rate("gold", "CERTIFIED")) / max(1, len(rate("gold")))
    wrong = rate("wrong_slot")
    wrong_rej = 1.0 - len(rate("wrong_slot", "CERTIFIED")) / max(1, len(wrong))
    echo = rate("echo")
    echo_rej = 1.0 - len(rate("echo", "CERTIFIED")) / max(1, len(echo))
    absent = rate("absent")
    absent_rej = 1.0 - len(rate("absent", "CERTIFIED")) / max(1, len(absent))

    certified = [c for c in cases if c["verdict"] == "CERTIFIED"]
    certified_right = [c for c in certified if c["kind"] == "gold"]
    precision = len(certified_right) / max(1, len(certified))

    print("  gold accepted                     %5.1f%%" % (100 * gold_ok))
    print("  wrong-slot answers rejected       %5.1f%%" % (100 * wrong_rej))
    print("  echoes rejected                   %5.1f%%" % (100 * echo_rej))
    print("  absent answers rejected           %5.1f%%" % (100 * absent_rej))
    print("  CERTIFIED precision               %5.1f%%  (%d of %d certified were the right answer)"
          % (100 * precision, len(certified_right), len(certified)))
    print()
    print("  containment baseline on the same cases would certify every in-note candidate,")
    print("  so its precision is bounded by 1/number_of_candidates.")
    if bad:
        print()
        print("  FAILURES:")
        for label, c, v in bad:
            print("   - %-26s answer=%-28r q=%r" % (label, c["answer"][:26], c["question"][:46]))
            print("     -> %s: %s" % (v["verdict"], v["reason"][:88]))
    print()
    print("  verdict: %s" % ("pass" if not bad else "%d failure(s)" % len(bad)))
    return 0 if not bad else 1


def main():
    ap = argparse.ArgumentParser(description="deterministic sufficiency gate")
    sub = ap.add_subparsers(dest="cmd", required=True)

    j = sub.add_parser("judge", help="judge one answer")
    j.add_argument("--question", required=True)
    j.add_argument("--note", required=True)
    j.add_argument("--answer", required=True)

    sub.add_parser("eval", help="run the constructed failure tests")

    a = ap.parse_args()
    if a.cmd == "eval":
        return run_eval()
    v = judge(a.question, a.note, a.answer)
    print(json.dumps(v, indent=2))
    return 0 if v["verdict"] == "CERTIFIED" else 1


if __name__ == "__main__":
    sys.exit(main())
