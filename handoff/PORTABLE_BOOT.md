# Portable Verification Boot Contract

The goal, stated once: build and verify deterministic local AI tooling where knowledge stays in cited text, models propose, deterministic gates certify or refuse, and every quantitative claim traces back to an executed run or file.

One next action: run the self-test suite (`python onboard.py selftest`, `python sufficiency.py eval`, `python receipts.py selftest`, `python harness.py selftest`) before trusting any pipeline output.

## Rules
- Tag every quantitative number in engineering reports with `[M]` measured, `[F:src]` read from a file, `[I]` inferred, or `[R]` recalled.
- Gate every verifier with synthetic failure tests; a gate that cannot fail is not a gate (`0` [M] tolerated blind passes).
- Never repeat retired claims (`14` [F:profile.json] refuted items documented).
