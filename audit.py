"""audit — turn a customer's own data into a one-page finding about their refusal behaviour.

This is the sellable artefact, not the library. Nobody buys "76% precision on numerals"; they buy a
sentence about their own system: *your verifier certified 18 answers it should have refused, and here they
are.* That sentence is produced from their data, in their meeting, by a script.

Input: JSONL, one object per line, four fields.

    {"question": "...", "evidence": "...", "answer": "what their system output", "gold": "the correct answer"}

`gold` may be null when the correct outcome is a refusal (the question is unanswerable from the evidence).

    python audit.py --input customer.jsonl --out audit.md --customer "Acme Corp"
    python audit.py --demo --out audit-demo.md      # runs on bundled data with a simulated weak model

The report leads with what their current rule certifies wrongly. It ends with what this gate still misses,
because an audit that only flatters the tool is not an audit.
"""
import argparse
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from aii_verifier.gate import canon, judge  # noqa: E402

DEMO_DATA = os.path.join(HERE, "data", "benchmark.jsonl")


def load(path):
    items = []
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                items.append(json.loads(line))
    return items


def simulate_weak_model(items):
    """A realistic weak baseline: emits the first numeral present, which is right ~half the time."""
    import re
    out = []
    for it in items:
        m = re.search(r"(?<![\w.])(\d+(?:\.\d+)?)(?![\w])", it["note"])
        out.append({"question": it["question"], "evidence": it["note"],
                    "answer": m.group(1) if m else "", "gold": it["gold"]})
    return out


def containment_accepts(answer, evidence):
    """The rule most RAG systems actually ship: if the answer text is in the evidence, accept it."""
    a = canon(answer or "")
    return bool(a) and a in canon(evidence or "")


def is_correct(answer, gold):
    if gold in (None, ""):
        return False  # the right outcome was a refusal, so any answer is wrong
    try:
        return float(str(answer).replace(",", "")) == float(str(gold).replace(",", ""))
    except (TypeError, ValueError):
        return canon(answer) == canon(gold)


def run_audit(rows):
    n = len(rows)
    rec = {
        "n": n,
        "containment_accepted": 0, "containment_accepted_wrong": 0, "containment_wrong_examples": [],
        "gate_accepted": 0, "gate_accepted_wrong": 0, "gate_wrong_examples": [],
        "gate_refused": 0, "gate_refused_but_correct": 0,
        "system_correct": 0,
    }
    for r in rows:
        ok = is_correct(r["answer"], r["gold"])
        if ok:
            rec["system_correct"] += 1
        if containment_accepts(r["answer"], r["evidence"]):
            rec["containment_accepted"] += 1
            if not ok:
                rec["containment_accepted_wrong"] += 1
                if len(rec["containment_wrong_examples"]) < 8:
                    rec["containment_wrong_examples"].append(
                        {"question": r["question"], "answer": r["answer"], "gold": r["gold"]})
        v = judge(r["question"], r["evidence"], r["answer"] or "")
        if v.ok:
            rec["gate_accepted"] += 1
            if not ok:
                rec["gate_accepted_wrong"] += 1
                if len(rec["gate_wrong_examples"]) < 8:
                    rec["gate_wrong_examples"].append(
                        {"question": r["question"], "answer": r["answer"], "gold": r["gold"]})
        else:
            rec["gate_refused"] += 1
            if ok:
                rec["gate_refused_but_correct"] += 1
    return rec


def pct(a, b):
    return round(100.0 * a / b, 1) if b else 0.0


def render(rec, customer):
    c = rec
    prec_c = pct(c["containment_accepted"] - c["containment_accepted_wrong"], c["containment_accepted"])
    prec_g = pct(c["gate_accepted"] - c["gate_accepted_wrong"], c["gate_accepted"])
    L = []
    A = L.append

    A("# Refusal audit — %s" % (customer or "customer data"))
    A("")
    A("**%d** answers judged. %d were correct, so the system under audit scores **%s%%** on its own terms."
      % (c["n"], c["system_correct"], pct(c["system_correct"], c["n"])))
    A("")
    A("## Headline")
    A("")
    A("Your current verification rule accepted **%d** answers. **%d of them were wrong.**"
      % (c["containment_accepted"], c["containment_accepted_wrong"]))
    A("")
    A("| measure | containment (current) | this gate |")
    A("|---|---|---|")
    A("| answers accepted | %d | %d |" % (c["containment_accepted"], c["gate_accepted"]))
    A("| of those, wrong | **%d** | **%d** |" % (c["containment_accepted_wrong"], c["gate_accepted_wrong"]))
    A("| precision of what it accepted | %s%% | %s%% |" % (prec_c, prec_g))
    A("| refusals issued | %d | %d |" % (c["n"] - c["containment_accepted"], c["gate_refused"]))
    A("| correct answers wrongly refused | 0 | %d |" % c["gate_refused_but_correct"])
    A("")

    if c["containment_wrong_examples"]:
        A("## The answers your current rule certifies wrongly")
        A("")
        A("| question | your system answered | correct answer |")
        A("|---|---|---|")
        for e in c["containment_wrong_examples"]:
            A("| %s | `%s` | `%s` |"
              % (e["question"][:64].replace("|", "/"), e["answer"], e["gold"]))
        A("")
        A("Every one of these appears in the evidence, which is exactly why a containment check passes it.")
        A("")

    if c["gate_wrong_examples"]:
        A("## What this gate still gets wrong")
        A("")
        A("| question | accepted | correct answer |")
        A("|---|---|---|")
        for e in c["gate_wrong_examples"]:
            A("| %s | `%s` | `%s` |"
              % (e["question"][:64].replace("|", "/"), e["answer"], e["gold"]))
        A("")
        A("These are stated rather than hidden. A gate that reports a clean sweep on its own benchmark is")
        A("not measuring anything.")
        A("")

    A("## Recommendation")
    A("")
    if c["containment_accepted_wrong"] > 0:
        budget = c["containment_accepted_wrong"]
        A("- **%d answers are being certified that are not correct.** That is the exposure." % budget)
    A("- Adopting the gate trades coverage for precision: it accepts %d of %d where containment accepted %d."
      % (c["gate_accepted"], c["n"], c["containment_accepted"]))
    A("- The %d correct answers it refused are the cost of that trade, and each is recoverable by improving "
      "the question or the retrieval, not by loosening the gate." % c["gate_refused_but_correct"])
    A("")
    A("---")
    A("")
    A("Method: deterministic, no model, no network. Reproduce with `python audit.py --input <your data>`. "
      "Full benchmark and limits: `verifier/README.md`.")
    return "\n".join(L) + "\n"


def main():
    ap = argparse.ArgumentParser(description="audit a system's refusal behaviour on its own data")
    ap.add_argument("--input", default=None)
    ap.add_argument("--out", default=None)
    ap.add_argument("--customer", default=None)
    ap.add_argument("--demo", action="store_true",
                    help="run on bundled data with a simulated first-numeral model")
    a = ap.parse_args()

    if a.demo:
        rows = simulate_weak_model(load(DEMO_DATA))
        customer = a.customer or "DEMO — bundled data, simulated weak model"
    elif a.input:
        rows = load(a.input)
        customer = a.customer
    else:
        print("pass --input <jsonl> or --demo")
        return 2

    if not rows:
        print("no rows")
        return 2

    rec = run_audit(rows)
    text = render(rec, customer)
    if a.out:
        with open(a.out, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
        print("wrote %s (%d bytes)" % (a.out, len(text.encode("utf-8"))))
        print(json.dumps({"rows": rec["n"],
                          "containment_wrong": rec["containment_accepted_wrong"],
                          "gate_wrong": rec["gate_accepted_wrong"],
                          "gate_refused_but_correct": rec["gate_refused_but_correct"]}))
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
