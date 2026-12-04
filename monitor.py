"""monitor — the retainer product. Re-audit a client's verification layer every month and report the drift.

An audit is a one-off. A retainer needs a reason to exist every month, and the reason is drift: models get
swapped, prompts get edited, retrieval indexes get rebuilt, and a verification rule that was catching 40% of
wrong answers in January may be catching 10% in June. Nobody notices, because nothing was measuring it.

This script measures it, compares against the last snapshot, and writes a short report a client can read in
two minutes. It is deterministic and runs on the client's own data, so the retainer does not require the
client to send anything to a server.

    # first month: establish the baseline
    python monitor.py --input january.jsonl --state state/

    # every month after: compare and report drift
    python monitor.py --input june.jsonl --state state/ --out drift-june.md

    # CI / cron: fail the run when precision regresses past a threshold
    python monitor.py --input june.jsonl --state state/ --max-precision-drop 5

Exit codes: 0 no material regression, 1 regression detected, 2 bad input.

Input JSONL, one object per line:
    {"question": "...", "evidence": "...", "answer": "what their system output", "gold": "correct answer or null"}
"""
import argparse
import datetime
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from audit import is_correct, load, run_audit  # noqa: E402


def metrics(rec):
    """The five numbers a retainer is actually about."""
    acc_c = rec["containment_accepted"]
    acc_g = rec["gate_accepted"]
    return {
        "rows": rec["n"],
        "system_correct": rec["system_correct"],
        "containment_accepted": acc_c,
        "containment_wrong": rec["containment_accepted_wrong"],
        "containment_precision_pct": (round(100.0 * (acc_c - rec["containment_accepted_wrong"]) / acc_c, 1)
                                      if acc_c else 0.0),
        "gate_accepted": acc_g,
        "gate_wrong": rec["gate_accepted_wrong"],
        "gate_precision_pct": (round(100.0 * (acc_g - rec["gate_accepted_wrong"]) / acc_g, 1)
                               if acc_g else 0.0),
        "gate_refused_but_correct": rec["gate_refused_but_correct"],
        "gate_coverage_pct": round(100.0 * acc_g / rec["n"], 1) if rec["n"] else 0.0,
    }


def latest_snapshot(state_dir):
    if not os.path.isdir(state_dir):
        return None, None
    snaps = sorted(f for f in os.listdir(state_dir) if f.startswith("snapshot-") and f.endswith(".json"))
    if not snaps:
        return None, None
    path = os.path.join(state_dir, snaps[-1])
    with open(path, encoding="utf-8") as fh:
        return json.load(fh), path


def save_snapshot(state_dir, m):
    os.makedirs(state_dir, exist_ok=True)
    # microsecond resolution: two runs in the same second must not overwrite the series
    stamp = datetime.datetime.now().strftime("%Y%m%dT%H%M%S%f")
    path = os.path.join(state_dir, "snapshot-%s.json" % stamp)
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        json.dump({"taken": stamp, "metrics": m}, fh, indent=2, sort_keys=True)
    return path


def drift(prev, cur):
    """What changed, in the terms a client cares about."""
    d = {}
    for k in ("containment_wrong", "gate_wrong", "gate_accepted", "containment_accepted",
              "gate_precision_pct", "containment_precision_pct", "gate_coverage_pct",
              "gate_refused_but_correct", "system_correct", "rows"):
        if k in prev and k in cur:
            d[k] = round(cur[k] - prev[k], 1) if isinstance(cur[k], float) else cur[k] - prev[k]
    return d


def human_stamp(stamp):
    """20261204T151751654047 -> 2026-12-04 15:17"""
    try:
        return "%s-%s-%s %s:%s" % (stamp[0:4], stamp[4:6], stamp[6:8], stamp[9:11], stamp[11:13])
    except (IndexError, TypeError):
        return str(stamp)


def render(prev, cur, delta, prev_date, cur_date):
    prev_date = human_stamp(prev_date)
    L = []
    A = L.append
    A("# Verification drift report")
    A("")
    A("Baseline **%s** → current **%s**." % (prev_date, cur_date))
    A("")
    A("## The headline")
    A("")
    if delta.get("containment_wrong", 0) > 0:
        A("**Your current verification rule is certifying %d more wrong answers than at baseline.**"
          % delta["containment_wrong"])
    elif delta.get("containment_wrong", 0) < 0:
        A("Your current rule is certifying %d fewer wrong answers than at baseline."
          % abs(delta["containment_wrong"]))
    else:
        A("Your current rule is certifying the same number of wrong answers as at baseline.")
    A("")
    A("| measure | baseline | current | change |")
    A("|---|---|---|---|")
    rows = [
        ("rows audited", "rows", "%d"),
        ("system answers correct", "system_correct", "%d"),
        ("containment: accepted", "containment_accepted", "%d"),
        ("containment: accepted and WRONG", "containment_wrong", "%d"),
        ("containment: precision", "containment_precision_pct", "%s%%"),
        ("gate: accepted", "gate_accepted", "%d"),
        ("gate: accepted and WRONG", "gate_wrong", "%d"),
        ("gate: precision", "gate_precision_pct", "%s%%"),
        ("gate: coverage", "gate_coverage_pct", "%s%%"),
        ("gate: correct answers refused", "gate_refused_but_correct", "%d"),
    ]
    for label, key, fmt in rows:
        if key not in cur or key not in prev:
            continue
        ch = delta.get(key, 0)
        arrow = "" if not ch else ("  ▲" if ch > 0 else "  ▼")
        A("| %s | %s | %s | %s%s |" % (label, fmt % prev[key], fmt % cur[key],
                                       ("%+g" % ch) if ch else "—", arrow))
    A("")
    A("## What changed and why it matters")
    A("")
    if delta.get("gate_precision_pct", 0) < 0:
        A("- **Gate precision fell by %s points.** The layer is letting more wrong answers through than it "
          "did at baseline." % abs(delta["gate_precision_pct"]))
    if delta.get("gate_coverage_pct", 0) < -10:
        A("- **Coverage fell by %s points.** The gate is refusing far more than before; either the "
          "questions changed shape or the retrieval got worse." % abs(delta["gate_coverage_pct"]))
    if delta.get("gate_wrong", 0) > 0:
        A("- **%d more wrong answers were certified by the gate itself.** These are the failures that "
          "matter and they should be reviewed case by case." % delta["gate_wrong"])
    if delta.get("gate_refused_but_correct", 0) > 0:
        A("- **%d more correct answers were refused.** Coverage cost, recoverable by improving questions "
          "or retrieval, not by loosening the gate." % delta["gate_refused_but_correct"])
    moved = False
    if delta.get("gate_precision_pct", 0) > 0:
        A("- **Gate precision rose by %s points.** Record it: the next regression is only visible against "
          "a stated baseline." % delta["gate_precision_pct"])
        moved = True
    if delta.get("gate_coverage_pct", 0) > 0:
        A("- **Coverage rose by %s points.** The gate is accepting more without losing precision."
          % delta["gate_coverage_pct"])
        moved = True
    if delta.get("containment_wrong", 0) < 0:
        A("- **Your current rule certified %d fewer wrong answers.** That is the rule under audit "
          "improving, not the gate." % abs(delta["containment_wrong"]))
        moved = True
    if not moved and not any(delta.get(k, 0) for k in ("gate_precision_pct", "gate_coverage_pct",
                                                       "gate_wrong", "gate_refused_but_correct",
                                                       "containment_wrong")):
        A("- No material movement. The layer behaved as it did at baseline.")
    if not any(delta.get(k, 0) for k in ("gate_precision_pct", "gate_coverage_pct", "gate_wrong",
                                         "gate_refused_but_correct", "containment_wrong")):
        A("- No material movement. The layer behaved as it did at baseline.")
    A("")
    A("## Next month")
    A("")
    A("Re-run this on the next batch of fresh data. The value of the retainer is the series, not any single")
    A("point: one month tells you where you are, six months tells you whether it is drifting.")
    A("")
    A("---")
    A("")
    A("Method: deterministic, no model, no network, data never leaves the machine. "
      "Gate limits: `verifier/README.md`.")
    return "\n".join(L) + "\n"


def main():
    ap = argparse.ArgumentParser(description="monthly verification drift monitor")
    ap.add_argument("--input", required=True, help="this month's JSONL")
    ap.add_argument("--state", default="state", help="directory holding snapshots")
    ap.add_argument("--out", default=None, help="write the drift report here")
    ap.add_argument("--max-precision-drop", type=float, default=None,
                    help="exit 1 if gate precision falls by more than this many points")
    a = ap.parse_args()

    if not os.path.exists(a.input):
        print("input missing: %s" % a.input)
        return 2
    rows = load(a.input)
    if not rows:
        print("no rows in %s" % a.input)
        return 2

    rec = run_audit(rows)
    cur = metrics(rec)
    prev_snap, prev_path = latest_snapshot(a.state)
    now = datetime.datetime.now().strftime("%Y-%m-%d %H:%M")

    if not prev_snap:
        path = save_snapshot(a.state, cur)
        print("baseline established: %s" % path)
        print(json.dumps(cur, indent=2))
        print()
        print("next month, run the same command on fresh data and it will report the drift.")
        return 0

    prev = prev_snap["metrics"]
    d = drift(prev, cur)
    text = render(prev, cur, d, prev_snap["taken"], now)
    if a.out:
        with open(a.out, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
        print("wrote %s" % a.out)
    else:
        sys.stdout.write(text)
    path = save_snapshot(a.state, cur)
    print("snapshot: %s" % path)
    print(json.dumps(d, sort_keys=True))

    if a.max_precision_drop is not None:
        drop = -d.get("gate_precision_pct", 0)
        if drop > a.max_precision_drop:
            print("REGRESSION: gate precision fell %s points (limit %s)"
                  % (drop, a.max_precision_drop))
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
