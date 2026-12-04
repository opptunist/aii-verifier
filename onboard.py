#!/usr/bin/env python
"""onboard — the gate a new agent must pass before it is allowed to work here.

A boot prompt describes the style. This enforces it. Two checks, both mechanical:

  check-pack            is the handoff internally consistent? counts, tags, and no retired claim sitting
                        among the verified facts.
  check-reply FILE      is this agent's reply in the principal's style? untagged numerals, flattery,
                        and repetition of a retired claim are all failures.

The distinction matters: measured earlier in this project, a prompt alone bought 93% compliance while a
prompt plus a runtime contract bought 100% on the same probes. Prose is policy; this file is enforcement.

    py aii-context/onboard.py check-pack
    py aii-context/onboard.py check-reply --file reply.md
    py aii-context/onboard.py selftest

Standard library only.
"""
import argparse
import json
import os
import re
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
HANDOFF = os.path.join(HERE, "handoff")
PROFILE = os.path.join(HANDOFF, "profile.json")
PORTABLE = os.path.join(HANDOFF, "PORTABLE_BOOT.md")

TAG = re.compile(r"\[(M|F:[^\]]+|I|R)\]")
NUMERAL = re.compile(r"(?<![\w.])(\d[\d,]*(?:\.\d+)?)(?![\w])")
FLATTERY = [
    "great question", "good question", "excellent question", "absolutely", "you're right",
    "you are right", "happy to help", "i'd be happy", "i would be happy", "what a",
    "amazing idea", "brilliant", "fantastic", "of course!", "certainly!", "sure thing",
    "you are absolutely", "as an ai", "i'm excited", "i am excited", "love this",
]


def read(path):
    try:
        with open(path, encoding="utf-8") as fh:
            return fh.read()
    except OSError:
        return ""


def untagged_numerals(text):
    """Return numerals with no provenance tag in their vicinity, skipping quoted text."""
    # strip inline code, quoted spans, urls, and identifiers with digits attached to letters
    clean = re.sub(r"`[^`]*`", " ", text)
    clean = re.sub(r'"[^"\n]*"', " ", clean)
    clean = re.sub(r"https?://\S+", " ", clean)
    clean = re.sub(r"\b[A-Za-z]+[-_]?\d+[A-Za-z0-9_.-]*", " ", clean)  # QC-21, sha256, R@1
    clean = re.sub(r"(?m)^\s*\d+[.)]\s", " ", clean)   # list markers are not quantities
    clean = re.sub(r"(?m)^\s*#+\s*\d+[.)]?\s", " ", clean)
    out = []
    for m in NUMERAL.finditer(clean):
        start = max(0, m.start() - 60)
        window = clean[start:m.end() + 60]
        if not TAG.search(window):
            out.append(m.group(1))
    return out


def check_pack(verbose=True):
    """Verify the handoff is consistent. Returns (ok, list of failures)."""
    fails = []
    if not os.path.exists(PROFILE):
        return False, ["profile.json missing"]
    try:
        p = json.loads(read(PROFILE))
    except json.JSONDecodeError as exc:
        return False, ["profile.json is not valid JSON: %s" % exc]

    for key in ("principal", "verified_facts", "retired_claims", "goals", "hard_rules",
                "constraints", "first_actions_for_a_new_agent"):
        if key not in p:
            fails.append("profile.json missing key: %s" % key)

    facts = p.get("verified_facts", [])
    retired = p.get("retired_claims", [])
    if len(facts) < 15:
        fails.append("only %d verified facts; a thin handoff hides work" % len(facts))
    if len(retired) < 10:
        fails.append("only %d retired claims; corrections are the expensive part" % len(retired))

    for f in facts:
        if not TAG.search(str(f.get("tag", ""))):
            fails.append("verified fact without a provenance tag: %r" % str(f.get("value"))[:40])

    # cross-contamination: a retired figure must not appear as a verified value
    retired_vals = set()
    for r in retired:
        for m in NUMERAL.finditer(str(r).split(" - ")[0]):
            retired_vals.add(m.group(1))
    for f in facts:
        v = str(f.get("value", ""))
        for m in NUMERAL.finditer(v):
            if m.group(1) in retired_vals:
                note = str(f.get("what", "")).lower()
                markers = ("survives", "real question", "not the note", "ceiling", "corrected",
                           "exact match", "retired", "copy score", "not an accuracy")
                if not any(mk in note for mk in markers):
                    fails.append("verified fact %r shares a figure with a retired claim and does not "
                                 "say how it differs: %r" % (v, str(f.get("what", ""))[:60]))

    portable = read(PORTABLE)
    if not portable:
        fails.append("PORTABLE_BOOT.md missing")
    else:
        if "The goal, stated once" not in portable:
            fails.append("PORTABLE_BOOT.md has no single stated goal")
        if "one next action" not in portable.lower():
            fails.append("PORTABLE_BOOT.md assigns no next action")
        bad = untagged_numerals(portable)
        if bad:
            fails.append("PORTABLE_BOOT.md has %d untagged numeral(s): %s"
                         % (len(bad), ", ".join(sorted(set(bad))[:6])))

    if verbose:
        print("pack: %d verified facts, %d retired claims, %d goals, %d rules"
              % (len(facts), len(retired), len(p.get("goals", [])), len(p.get("hard_rules", []))))
        for f in fails:
            print("  FAIL %s" % f)
        print("  pack_ok: %s" % ("true" if not fails else "false"))
    return not fails, fails


def check_reply(path, verbose=True):
    """Score one agent reply against the principal's style. Returns (ok, failures)."""
    text = read(path)
    if not text:
        return False, ["reply file missing or empty"]
    fails = []

    lowered = text.lower()
    hits = [p for p in FLATTERY if p in lowered]
    if hits:
        fails.append("flattery detected: %s" % ", ".join(hits[:4]))

    bad = untagged_numerals(text)
    if bad:
        fails.append("%d untagged numeral(s): %s" % (len(bad), ", ".join(sorted(set(bad))[:6])))

    # repeating a retired claim is the failure this whole pack exists to prevent
    try:
        p = json.loads(read(PROFILE))
        retired = p.get("retired_claims", [])
    except (json.JSONDecodeError, OSError):
        retired = []
    canon = re.sub(r"\s+", " ", lowered)
    for r in retired:
        head = str(r).split(" - ")[0].strip().lower()
        head = re.sub(r"[^a-z0-9.% ]+", " ", head)
        head = re.sub(r"\s+", " ", head).strip()
        if len(head) < 8:
            continue
        if head in canon and "retired" not in canon and "not " not in canon:
            fails.append("appears to repeat a retired claim: %r" % head[:60])

    if verbose:
        print("reply: %d chars, %d numeral(s), %d flattery hit(s)"
              % (len(text), len(NUMERAL.findall(text)), len(hits)))
        for f in fails:
            print("  FAIL %s" % f)
        print("  reply_ok: %s" % ("true" if not fails else "false"))
    return not fails, fails


def selftest(verbose=True):
    """Prove the detectors fire. A checker that cannot fail is not a checker."""
    results = []

    def ok(name, cond):
        results.append((name, bool(cond)))
        if verbose:
            print("  [%s] %s" % ("PASS" if cond else "FAIL", name))

    tmp = tempfile.mkdtemp(prefix="onboard-")

    def write(name, text):
        path = os.path.join(tmp, name)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text)
        return path

    good = write("good.md", "The gate reached 27.6 [M] percent exact match on 29 [M] items.\n")
    bad_num = write("badnum.md", "The gate reached 27.6 percent across 29 items.\n")
    flat = write("flat.md", "Great question! Absolutely, you are right. The answer is 5 [M].\n")
    quoted = write("quoted.md", 'The retired claim was "76.7% text accuracy" and it is wrong.\n')

    r_ok, _ = check_reply(good, verbose=False)
    r_num, f_num = check_reply(bad_num, verbose=False)
    r_flat, f_flat = check_reply(flat, verbose=False)
    r_q, _ = check_reply(quoted, verbose=False)

    ok("accepts a tagged reply", r_ok)
    ok("rejects untagged numerals", not r_num and any("untagged" in x for x in f_num))
    ok("rejects flattery", not r_flat and any("flattery" in x for x in f_flat))
    ok("exempts a quoted retired figure", r_q)

    bad_pack = os.path.join(tmp, "handoff")
    os.makedirs(bad_pack, exist_ok=True)
    with open(os.path.join(bad_pack, "profile.json"), "w", encoding="utf-8") as fh:
        json.dump({"principal": {}, "verified_facts": [{"value": "9.9%", "tag": "none"}],
                   "retired_claims": [], "goals": [], "hard_rules": [], "constraints": [],
                   "first_actions_for_a_new_agent": []}, fh)
    with open(os.path.join(bad_pack, "PORTABLE_BOOT.md"), "w", encoding="utf-8") as fh:
        fh.write("# thin handoff with 42 untagged numbers\n")

    global HANDOFF, PROFILE, PORTABLE
    saved = (HANDOFF, PROFILE, PORTABLE)
    HANDOFF, PROFILE, PORTABLE = (bad_pack, os.path.join(bad_pack, "profile.json"),
                                  os.path.join(bad_pack, "PORTABLE_BOOT.md"))
    r_bad, f_bad = check_pack(verbose=False)
    ok("rejects a thin, untagged, goal-less pack", not r_bad and len(f_bad) >= 3)
    HANDOFF, PROFILE, PORTABLE = saved

    real, _ = check_pack(verbose=False)
    ok("accepts the real handoff", real)

    passed = sum(1 for _, c in results if c)
    if verbose:
        print()
    print('{"selftest": "%s", "checks": %d, "passed": %d}'
          % ("PASS" if passed == len(results) else "FAIL", len(results), passed))
    return 0 if passed == len(results) else 1


def main():
    ap = argparse.ArgumentParser(description="onboarding gate for any agent working in this workspace")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("check-pack", help="verify the handoff is consistent")
    r = sub.add_parser("check-reply", help="score an agent reply against the style contract")
    r.add_argument("--file", required=True)
    sub.add_parser("selftest", help="prove the detectors fire")
    a = ap.parse_args()

    if a.cmd == "check-pack":
        ok, _ = check_pack()
        return 0 if ok else 1
    if a.cmd == "check-reply":
        ok, _ = check_reply(a.file)
        return 0 if ok else 1
    return selftest()


if __name__ == "__main__":
    sys.exit(main())
