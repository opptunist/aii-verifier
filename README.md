# aii-verifier

**Zero-Dependency Deterministic Verification, SHA-256 Hash-Chained Audit Receipts, and Fail-Closed Agent Governance Harness.**

By [Aswin V (@opptunist)](https://github.com/opptunist) · Apache-2.0 License · Pure Python 3 Standard Library

---

## Why This Exists

> *"Grounding is not sufficiency. A verifier that cannot fail is not a verifier."*

Small-model RAG pipelines frequently pass fabricated or wrong-slot answers when judged only by substring containment ("does the note contain the candidate token?"). `aii-verifier` provides four standalone, zero-dependency Python modules engineered to enforce determinism, auditability, and fail-closed behavior:

1. **`sufficiency.py` — Deterministic Sufficiency Gate (`MINIMAL` · `UNIQUE` · `PRESENT`):**
   - Replaces substring containment with bounded-span & echo rejection (`MINIMAL`), distance-weighted token binding + `+2.0` head-noun attachment + `0.5` support floor (`UNIQUE`), and verified answer presence (`PRESENT`), returning `CERTIFIED`, `ECHO`, `AMBIGUOUS`, or `ABSENT`.
   - **Measured impact:** Scored **`100.0%` (`20/20`) certified precision** at `90.9%` coverage on `22` real multi-numeral notes vs `40.7%` for containment; raised an end-to-end `29`-item Kaggle CPU QA pipeline (`aii-gated-answer-cpu`) from `51.7%` raw to **`81.2%` certified precision** (`55.2%` coverage).
2. **`receipts.py` — Append-Only SHA-256 Hash-Chained Receipts:**
   - Cryptographically chains `{seq, prev_hash, q_sha256, evidence_sha256, answer_sha256, model}` entries into an append-only JSONL ledger and detects tampered payloads, broken links, or sequence gaps.
3. **`harness.py` — Fail-Closed Agent Task Board:**
   - Event-sourced task coordination enforcing write-scope conflict detection, mandatory exit-`0` acceptance gates before completion, retry check budgets, and hash-chain verification (`11/11` self-test guarantees passing).
4. **`onboard.py` — Mechanical Provenance & Anti-Flattery Contract:**
   - Enforces provenance tags (`[M]` measured, `[F:src]` file-read, `[I]` inferred, `[R]` recalled) on numerals and detects repetition of retired/refuted claims across agent outputs and handoff packs.

---

## Self-Audit Highlight: Catching Inflated Evals

Early evaluation runs showed high copy-policy scores where models copied blanked tokens or repeated full source sentences to pass substring-containment verifiers. Auditing the pipeline against deterministic baselines exposed the inflation and retired those metrics:
- Corrected multi-numeral eval exact match: **`27.6%`** (`8/29` items) vs **`100.0%`** deterministic nearest-phrase lookup baseline.
- Text-answer exact match: **`40.0%`** (`24/60`) vs inflated containment-based checks (`76.7%` retired).
- Every benchmark in this repository pairs model verdicts against deterministic baselines and self-tests that prove detectors fail on synthetic tampering and fabricated candidates.

---

## Quickstart & CLI Usage

Zero external packages required (Python `3.9+`):

```bash
# 1. Run deterministic sufficiency evaluation against adversarial wrong-slot/echo/absent cases
python sufficiency.py eval

# 2. Judge a single candidate answer against a retrieved note
python sufficiency.py judge \
  --question "What was net revenue in Q4?" \
  --note "Q3 net revenue was 120M USD and Q4 net revenue was 145M USD." \
  --answer "145"

# 3. Verify SHA-256 receipt hash-chain & 3 synthetic tamper attacks
python receipts.py selftest

# 4. Run 11-check fail-closed harness self-test
python harness.py selftest

# 5. Run provenance & retired-claim enforcement checks
python onboard.py check-pack
python onboard.py selftest
```
