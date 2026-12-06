# aii-verifier

**Installable Zero-Dependency RAG Sufficiency Gate, Refusal Audit/Drift Suite, SHA-256 Hash-Chained Receipts, and Fail-Closed Agent Governance Harness.**

By [Aswin V (@opptunist)](https://github.com/opptunist) · Apache-2.0 License · Pure Python 3 Standard Library (`dependencies = []`)

---

## Why This Exists

> *"Grounding is not sufficiency. A verifier that cannot fail is not a verifier."*

Most RAG pipelines check whether a candidate answer appears as a substring inside the retrieved passage. When a passage contains multiple numbers or dates, containment accepts all of them — certifying wrong-slot guesses as "grounded". `aii-verifier` ships both an importable Python package (`pip install -e .`) and CLI verification tools:

1. **`aii_verifier` Package (`aii_verifier/gate.py`, `aii_verifier/tool_gate.py`, `tests/`):**
   - `judge(question, evidence, answer)` returns `CERTIFIED`, `ECHO`, `AMBIGUOUS`, or `ABSENT`.
   - `verify_tool_call(question, tool, args)` and `verify_generic_spans(...)` return `ToolVerdict` (`CERTIFIED`, `WRONG_TOOL`, `UNGROUNDED`, `INVALID_ARGS`) to reject hallucinated dates, moduli, computed deltas, overflow counts, or natural-language fragments before tool execution.
   - `38` unit tests (`tests/test_gate.py` + `tests/test_tool_gate.py`) covering type inference, wrong-slot rejection, echo blocking, tool-argument span grounding, determinism, and benchmark regression floors.
   - Measured on `data/benchmark.jsonl` (`22` items, `33` decoys, run via `python benchmark.py --require-floor 70`): **`76.2%` certified precision** (`16/21`), **`72.7%` coverage**, and **`84.8%` decoy rejection** (`28/33`), whereas industry-standard containment accepts `100%` of items.
2. **Audit & Monthly Drift Monitor (`audit.py`, `monitor.py`):**
   - `audit.py` generates one-page refusal diagnostics showing exact rows containment wrongly certified alongside remaining gate failures.
   - `monitor.py` compares current JSONL runs against timestamped snapshots and exits non-zero in CI when precision regresses past `--max-precision-drop`.
3. **Standalone Pipeline Verifier & Agent Governance (`sufficiency.py`, `receipts.py`, `harness.py`, `onboard.py`):**
   - `sufficiency.py`: bounded-span + head-noun attachment CLI verifier (`100.0%` precision on synthetic failure cases; reached `100.0%` (`20/20`) on `22` real multi-numeral notes and `81.2%` E2E precision on a `29`-item Kaggle CPU run).
   - `receipts.py`: append-only SHA-256 hash-chained JSONL logs detecting field tampering, deletions, and reordering (`3/3` attacks detected).
   - `harness.py`: event-sourced task board enforcing exit-`0` acceptance gates, write-scope conflict checks, and retry budgets (`11/11` guarantees).
   - `onboard.py`: mechanical provenance (`[M]`, `[F:src]`, `[I]`, `[R]`) and retired-claim linter.

---

## Install & Run Locally

```bash
# Install editable zero-dependency package (Python 3.8+)
pip install -e .
```

```python
from aii_verifier import judge, verify_tool_call

note = "Low stocks are the bottom 30%, medium are the middle 40%, and high are the top 30%."
q = "What percentage is the middle stock band?"

judge(q, note, "40").status   # "CERTIFIED"
judge(q, note, "30").status   # "AMBIGUOUS" (containment would certify this wrongly)

verify_tool_call("percent change from 480 to 612", "finance", {"kind": "percent_change", "old_value": 480, "new_value": 132}).status  # "UNGROUNDED"
```

```bash
# CLI Verification & Audit Suite
python -m unittest discover -s tests -v
python benchmark.py --require-floor 70
python audit.py --demo --out audit-demo.md
python sufficiency.py eval
python receipts.py selftest
python harness.py selftest
python onboard.py selftest
```
