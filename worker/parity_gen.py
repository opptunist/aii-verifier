"""Generate Python-side expected verdicts for the JS port parity harness."""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from aii_verifier.gate import judge
from aii_verifier.tool_gate import verify_tool_call, verify_generic_spans
from aii_verifier.receipts_core import build_record, verify_records, GENESIS

RAG_CASES = [
    ("What percentage is the middle stock band?", "Low stocks are the bottom 30%, medium are the middle 40%, and high are the top 30%.", "30"),
    ("What percentage is the middle stock band?", "Low stocks are the bottom 30%, medium are the middle 40%, and high are the top 30%.", "40"),
    ("What percentage is the middle stock band?", "Low stocks are the bottom 30%, medium are the middle 40%, and high are the top 30%.", "50"),
    ("In what year was the treaty signed?", "The Treaty of Paris was signed in 1783 by representatives.", "1783"),
    ("In what year was the treaty signed?", "The Treaty of Paris was signed in 1783 by representatives.", "1784"),
    ("Who wrote the report?", "The report was written by Ada Lovelace in 1843.", "Ada Lovelace"),
    ("Who wrote the report?", "The report was written by Ada Lovelace in 1843.", "Ada Lovelace and Charles Babbage"),
    ("How many servers were deployed?", "We deployed 12 servers across three regions.", "12"),
    ("How many servers were deployed?", "We deployed 12 servers across three regions.", "three regions"),
    ("What is the capital of France?", "France is a country in Europe. Its capital is Paris.", "Paris"),
    ("What is the capital of France?", "France is a country in Europe. Its capital is Paris.", "Lyon"),
    ("What is the value?", "The value is 42 units, measured twice.", "42"),
    ("What is the value?", "", "42"),
    ("What is the value?", "The value is 42 units.", ""),
    ("Which year did the war end?", "World War II ended in 1945 after six years.", "1945"),
    ("Which year did the war end?", "World War II ended in 1945 after six years.", "1945 after six years"),
    ("How long is the bridge?", "The bridge is 1,250 metres long and opened in 1937.", "1250"),
    ("How much did it cost?", "The project cost $3.5 million and finished in 2019.", "3.5 million"),
    ("What percentage of users returned?", "Retention was 62% after one week and 41% after four weeks.", "62"),
    ("What percentage of users returned?", "Retention was 62% after one week and 41% after four weeks.", "41"),
    ("Who leads the team?", "The team is led by Maria Gonzalez and the deputy is Tom Li.", "Maria Gonzalez"),
    ("Who leads the team?", "The team is led by Maria Gonzalez and the deputy is Tom Li.", "Tom Li"),
    ("What number is associated with the project?", "Project Orion has 7 milestones and 3 phases.", "7"),
    ("Which is the tallest tower?", "Tower A is 320 m, Tower B is 410 m, and Tower C is 280 m.", "410"),
    ("Which is the tallest tower?", "Tower A is 320 m, Tower B is 410 m, and Tower C is 280 m.", "Tower B"),
    ("When did the company found?", "The company was founded in the 19th century.", "19th century"),
    ("When did the company found?", "The company was founded in the 19th century.", "nineteenth century"),
    ("What is the depth of the lake?", "Lake Baikal reaches a depth of 1,642 metres.", "1,642"),
    ("How many employees work there?", "The firm employs about 250 people in two offices.", "250 people"),
    ("What is the price?", "The price is 19.99 dollars for the basic plan.", "19.99"),
    ("How wide is the river?", "The river is 300 m wide at its mouth.", "300"),
    # --- defect regressions 2026-12-20: comma numbers, verbatim quotes, fragment noise ---
    ("How many rows were rejected?", "Batch PAY-142 was rejected by the bank on 2026-12-18. Error code E-4471: invalid IFSC for 3,422 rows.", "3422"),
    ("How many rows were rejected?", "Batch PAY-142 was rejected by the bank on 2026-12-18. Error code E-4471: invalid IFSC for 3,422 rows.", "3,422"),
    ("How many rows were rejected?", "Batch PAY-142 was rejected by the bank on 2026-12-18. Error code E-4471: invalid IFSC for 3,422 rows.", "3,422 rows"),
    ("How many rows were rejected?", "Batch PAY-142 was rejected by the bank on 2026-12-18. Error code E-4471: invalid IFSC for 3,422 rows.", "9,900 rows were rejected."),
    ("When was the batch rejected?", "Batch PAY-142 was rejected by the bank on 2026-12-18. Error code E-4471: invalid IFSC for 3,422 rows.", "the bank on 2026-12-18"),
    ("What is the error code?", "Batch PAY-142 was rejected by the bank on 2026-12-18. Error code E-4471: invalid IFSC for 3,422 rows.", "E-4471"),
    ("What percentage of users stayed?", "Retention was strong; 88 percent stayed after one week.", "88"),
    # --- defect regressions 2026-12-20 (v0.3.2): sentence-form answers + clause-boundary boundedness ---
    ("What is the melting point of tungsten in degrees Celsius?", "Tungsten has the highest melting point of all metals, at 3,422 degrees Celsius.", "3422 degrees Celsius."),
    ("What is the melting point of tungsten in degrees Celsius?", "Tungsten has the highest melting point of all metals, at 3,422 degrees Celsius.", "3,422 degrees Celsius."),
    ("What is the melting point of tungsten in degrees Celsius?", "Tungsten has the highest melting point of all metals, at 3,422 degrees Celsius.", "3,422"),
    ("How many employees did the company report at the end of fiscal 2025?", "At the end of fiscal 2025 the company reported 12,480 employees, up from 11,900 a year earlier.", "12,480 employees."),
    ("How many employees did the company report at the end of fiscal 2025?", "At the end of fiscal 2025 the company reported 12,480 employees, up from 11,900 a year earlier.", "The company reported 12,480 employees."),
    ("How many employees did the company report at the end of fiscal 2025?", "At the end of fiscal 2025 the company reported 12,480 employees, up from 11,900 a year earlier.", "9,999 employees."),
    # --- defect regressions 2026-12-20 (v0.3.3): interrogative-noun type ("Which city ...") ---
    ("Which city hosts the 2027 World Congress on Intelligent Systems?", "The 2027 World Congress on Intelligent Systems will be held in Bengaluru, India, in March.", "Bengaluru"),
    ("Which city hosts the 2027 World Congress on Intelligent Systems?", "The 2027 World Congress on Intelligent Systems will be held in Bengaluru, India, in March.", "Bengaluru, India, in March."),
    ("Which city hosts the 2027 World Congress on Intelligent Systems?", "The 2027 World Congress on Intelligent Systems will be held in Bengaluru, India, in March.", "2027"),
    ("Which city hosts the 2027 World Congress on Intelligent Systems?", "The 2027 World Congress on Intelligent Systems will be held in Bengaluru, India, in March.", "India"),
    ("Which country hosts the 2027 World Congress on Intelligent Systems?", "The 2027 World Congress on Intelligent Systems will be held in Bengaluru, India, in March.", "India"),
    ("Which country hosts the 2027 World Congress on Intelligent Systems?", "The 2027 World Congress on Intelligent Systems will be held in Bengaluru, India, in March.", "Bengaluru"),
    ("Which company built the Orion rocket?", "The Orion rocket was built by SpaceX in Hawthorne, California, and first flew in 2024.", "SpaceX"),
    ("Which city is the capital of France?", "The capital of France is Paris, on the Seine.", "Paris"),
    ("What is the capital of France?", "France is a country in Europe. Its capital is Paris.", "Paris, France"),
]

TOOL_CASES = [
    ("How many days between 2024-01-01 and 2024-03-01?", "date_op", {"op": "days_between", "a": "2024-01-01", "b": "2024-03-01"}),
    ("How many days between 2024-01-01 and 2024-03-01?", "date_op", {"op": "days_between", "a": "2024-01-01", "b": "2024-05-01"}),
    ("What is the weekday of 2025-07-04?", "date_op", {"op": "weekday", "a": "2025-07-04"}),
    ("What is the weekday of 2025-07-04?", "date_op", {"op": "weekday", "a": "2025-07-05"}),
    ("What date is 2024-02-28 plus 5 days?", "date_op", {"op": "add_days", "a": "2024-02-28", "days": 5}),
    ("What is 12 plus 5?", "date_op", {"op": "add_days", "a": "2024-02-28"}),
    ("Is 2024-02-29 a valid date?", "check", {"value": "2024-02-29"}),
    ("Is 2024-02-29 a valid date?", "check", {"value": "2024-02-30"}),
    ("What is 5 plus 3?", "check", {"value": "5"}),
    ("Convert 40 km to miles.", "convert", {"value": 40, "from": "km", "to": "mi"}),
    ("Convert 40 km to miles.", "convert", {"value": 41, "from": "km", "to": "mi"}),
    ("What is the price after 20% discount on 80?", "finance", {"kind": "percent_change", "old_value": 80, "new_value": 64}),
    ("What is the price after 20% discount on 80?", "finance", {"kind": "percent_change", "old_value": 90, "new_value": 64}),
    ("What is the interest on principal 1000 at 5% for 3 years?", "finance", {"kind": "simple", "principal": 1000, "rate_pct": 5, "years": 3}),
    ("What is the interest on principal 1000 at 5% for 3 years?", "finance", {"kind": "simple", "principal": 1000, "rate_pct": 7, "years": 3}),
    ("What is the sum of 3 and 4?", "finance", {"kind": "simple", "principal": 3, "rate_pct": 4, "years": 1}),
    ("Compute 7^13 mod 11.", "base_op", {"op": "modpow", "a": 7, "b": 13, "m": 11}),
    ("Compute 7^13 mod 11.", "base_op", {"op": "modpow", "a": 7, "b": 12, "m": 11}),
    ("Compute 7^13.", "base_op", {"op": "modpow", "a": 7, "b": 13, "m": 11}),
    ("Convert ff to decimal.", "base_op", {"op": "hex_to_dec", "a": "ff"}),
    ("Convert ff to decimal.", "base_op", {"op": "hex_to_dec", "a": "gg"}),
    ("Use 3.14159 to 2 decimal places.", "prec", {"vals": [3.14159], "count": 2}),
    ("Use 3.14159 to 2 decimal places.", "prec", {"vals": [2.71828], "count": 2}),
    ("Use 3.14159 to 2 decimal places.", "prec", {"vals": [3.14159], "count": 5000}),
    ("Use 3.14159 to 2 decimal places.", "prec", {"vals": [3.14159], "count": "x"}),
    ("What is 12 * (3 + 4)?", "calc", {"expr": "12 * (3 + 4)"}),
    ("What is 2^10?", "calc", {"expr": "2^10"}),
    ("What is 17 // 5?", "calc", {"expr": "17 // 5"}),
    ("What is 17 + 5?", "calc", {"expr": "17 + five"}),
    ("What is 17 + 5?", "calc", {"expr": "17 +"}),
    ("What is 17 + 5?", "calc", {"expr": ""}),
    ("What is 1e3 + 1?", "calc", {"expr": "1e3 + 1"}),
    ("What is -5 + 2?", "calc", {"expr": "-5 + 2"}),
    ("What is 2 ** 3 ** 2?", "calc", {"expr": "2 ** 3 ** 2"}),
    ("What is 4 + 5?", "calc", {"expr": "4 + 5)"}),
    ("What is 4 + 5?", "custom_lookup", {"id": 4}),
    ("What is 4 + 5?", "custom_lookup", {"id": 9}),
    ("What is 4 + 5?", "custom_lookup", {"name": "alpha"}),
    # --- defect regressions 2026-12-20: builtin tool names must fail closed ---
    ("What is the capital of France?", "date_op", {"date": "2026-12-18", "days": 3}),
    ("Convert 3422 USD to INR", "convert", {"amount": 9999, "currency": "INR"}),
    ("What is 2 mod 5?", "base_op", {"op": "sqrt", "a": 7}),
    ("What is the weekday of 2025-07-04?", "date_op", {"op": "weekday"}),
    ("Convert 40 km to miles.", "convert", {"value": 40, "from": "km", "to": "mi", "fee": 5}),
    ("How many days between 2024-01-01 and 2024-03-01?", "date_op", {"op": "days_between", "a": "2024-01-01", "b": "2024-03-01", "extra": 999}),
]

GENERIC_CASES = [
    ("Book a flight from Chennai on 2026-12-25 for 3 passengers to Paris.", "book_flight", {"date": "2026-12-25", "passengers": 3, "dest": "Paris"}, ["passengers"], ["date"], ["dest"]),
    ("Book a flight from Chennai on 2026-12-25 for 3 passengers to Paris.", "book_flight", {"date": "2026-12-26", "passengers": 3, "dest": "Paris"}, ["passengers"], ["date"], ["dest"]),
    ("Book a flight from Chennai on 2026-12-25 for 3 passengers to Paris.", "book_flight", {"date": "2026-12-25", "passengers": 4, "dest": "Paris"}, ["passengers"], ["date"], ["dest"]),
    ("Book a flight from Chennai on 2026-12-25 for 3 passengers to Paris.", "book_flight", {"date": "2026-12-25", "passengers": 3, "dest": "Rome"}, ["passengers"], ["date"], ["dest"]),
    ("Book a flight from Chennai on 2026-12-25 for 3 passengers to Paris.", "book_flight", {"date": "2026-12-25", "passengers": "three", "dest": "Paris"}, ["passengers"], ["date"], ["dest"]),
    ("Book a flight from Chennai on 2026-12-25 for 3 passengers to Paris.", "book_flight", "not-an-object", ["passengers"], ["date"], ["dest"]),
]


def main():
    out = {"rag": [], "tool": [], "generic": [], "receipts": None}
    for q, e, a in RAG_CASES:
        v = judge(q, e, a)
        d = v.to_dict()
        d["support"] = round(d["support"], 4)
        out["rag"].append({"in": [q, e, a], "expected": d})
    for q, t, args in TOOL_CASES:
        v = verify_tool_call(q, t, args)
        out["tool"].append({"in": [q, t, args], "expected": v.to_dict()})
    for q, t, args, nk, dk, lk in GENERIC_CASES:
        v = verify_generic_spans(q, t, args, numeric_keys=nk, date_keys=dk, literal_keys=lk)
        out["generic"].append({"in": [q, t, args, nk, dk, lk], "expected": v.to_dict()})

    # Receipt chain built in Python: 3 records, then tampered copy.
    recs = []
    prev = GENESIS
    for i in range(3):
        r = build_record(seq=i, question=f"q{i}", evidence=f"e{i}", answer=f"a{i}", model_id="parity", prev_hash=prev)
        recs.append(r)
        prev = r["hash"]
    tampered = [dict(r) for r in recs]
    tampered[1] = dict(tampered[1])
    tampered[1]["answer_sha256"] = "0" * 64
    out["receipts"] = {
        "records": recs,
        "tampered": tampered,
        "verify_ok": verify_records(recs),
        "verify_tampered": verify_records(tampered),
    }
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "parity_cases.json"), "w") as f:
        json.dump(out, f)
    print("cases:", len(out["rag"]), len(out["tool"]), len(out["generic"]), "chain ok:", out["receipts"]["verify_ok"]["ok"],
          "tampered:", out["receipts"]["verify_tampered"]["ok"])


if __name__ == "__main__":
    main()
