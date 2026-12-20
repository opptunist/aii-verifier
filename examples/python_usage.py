"""Python reference: the same structural checks as the worker."""
from aii_verifier.gate import judge

EVIDENCE = "Low stocks are the bottom 30%, medium are the middle 40%, and high are the top 30%."
Q = "What percentage is the middle stock band?"

for answer in ("30", "40"):
    v = judge(Q, EVIDENCE, answer)
    print(answer, "->", v.to_dict())
