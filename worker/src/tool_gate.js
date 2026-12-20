// Port of aii_verifier/tool_gate.py (pre-execution tool-call provenance gate).

export const CERTIFIED = "CERTIFIED";
export const WRONG_TOOL = "WRONG_TOOL";
export const UNGROUNDED = "UNGROUNDED";
export const INVALID_ARGS = "INVALID_ARGS";

const ISO_RE = /\b\d{4}-\d{2}-\d{2}\b/g;
const NUM_RE = /(?<![A-Za-z0-9_.])\d+(?:\.\d+)?(?![A-Za-z0-9_.])/g;
const ALPHA_RE = /[A-Za-z_]/;
const FINANCE_CUES = ["percent", "%", "interest", "discount", "tax", "compound", "simple", "price"];

function all(re, s) {
  re.lastIndex = 0;
  const out = [];
  let m;
  while ((m = re.exec(s)) !== null) {
    out.push(m[0]);
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  return out;
}

// Python str()/repr() approximations for message parity.
function pyStr(v) {
  if (v === null) return "None";
  if (v === undefined) return "";
  if (typeof v === "boolean") return v ? "True" : "False";
  return String(v);
}
function pyFloatRepr(v) {
  if (Number.isInteger(v) && Math.abs(v) < 1e16) return v.toFixed(1);
  return String(v);
}
function pyReprList(items) {
  return "[" + items.map((x) => (typeof x === "string" ? "'" + x + "'" : pyFloatRepr(x))).join(", ") + "]";
}
function pyFloat(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return v ? 1 : 0;
  const s = String(v).trim();
  if (s === "") return null;
  if (/^[+-]?(nan|inf|infinity)$/i.test(s)) return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
function pyInt(v) {
  if (typeof v === "number") return Number.isFinite(v) ? Math.trunc(v) : null;
  if (typeof v === "boolean") return v ? 1 : 0;
  const s = String(v).trim();
  if (!/^[+-]?\d+$/.test(s)) return null;
  return parseInt(s, 10);
}

function extractQuestionSignals(question) {
  const q = question || "";
  const qLow = q.toLowerCase();
  const qDates = all(ISO_RE, q);
  const qNumStrs = all(NUM_RE, q);
  const qNums = new Set(qNumStrs.map((x) => Number(x)));
  return { q, qLow, qDates, qNumStrs, qNums };
}

const tv = (status, reason, tool, ungrounded = []) => ({
  status, ok: status === CERTIFIED, reroute: status === WRONG_TOOL, reason, tool, ungrounded,
});

function checkDateOp(qDates, args) {
  const op = pyStr(args.op === undefined ? "" : args.op);
  if (!["days_between", "weekday", "add_days"].includes(op))
    return tv(WRONG_TOOL, `wrong tool 'date_op': unknown op '${op}'; expected one of days_between/weekday/add_days; re-route tool`, "date_op");
  if (qDates.length === 0)
    return tv(WRONG_TOOL, `wrong tool 'date_op' (${op}): problem has no ISO YYYY-MM-DD dates; re-route tool`, "date_op");
  const required = op === "days_between" ? ["a", "b"] : op === "add_days" ? ["a", "days"] : ["a"];
  for (const key of required) {
    if (args[key] === undefined || args[key] === null || pyStr(args[key]).trim() === "")
      return tv(INVALID_ARGS, `date_op '${op}' requires argument '${key}'`, "date_op");
  }
  const keys = op === "days_between" ? ["a", "b"] : ["a"];
  for (const key of keys) {
    const val = pyStr(args[key] === undefined ? "" : args[key]).trim();
    if (val && !qDates.includes(val))
      return tv(UNGROUNDED, `ungrounded date '${val}' for '${key}'; allowed dates in problem: ${pyReprList(qDates)}`, "date_op", [val]);
  }
  return null;
}

function checkCheckTool(q, qLow, args) {
  if (!qLow.includes("valid"))
    return tv(WRONG_TOOL, "wrong tool 'check': problem does not ask a validity ('is ... valid') question; re-route tool", "check");
  const val = pyStr(args.value === undefined ? "" : args.value).trim();
  if (val && !q.includes(val))
    return tv(UNGROUNDED, `ungrounded value '${val}' not present in problem text`, "check", [val]);
  return null;
}

function checkConvert(qNums, args) {
  const v = pyFloat(args.value);
  if (v === null) return null;
  if (qNums.size && !qNums.has(v))
    return tv(UNGROUNDED, `ungrounded convert value ${pyFloatRepr(v)}; pick quantity directly from numbers in problem`, "convert", [pyStr(args.value)]);
  return null;
}

function checkFinance(qLow, qNums, args) {
  if (!FINANCE_CUES.some((w) => qLow.includes(w)))
    return tv(WRONG_TOOL, "wrong tool 'finance': problem is not a financial or percentage question; re-route tool", "finance");
  const kind = pyStr(args.kind === undefined ? "" : args.kind);
  if (kind === "percent_change") {
    for (const key of ["old_value", "new_value", "principal", "extra"]) {
      if (key in args && args[key] !== null && args[key] !== undefined) {
        const fv = pyFloat(args[key]);
        if (fv === null) continue;
        if (qNums.size && !qNums.has(fv))
          return tv(UNGROUNDED, `ungrounded '${key}=${pyFloatRepr(fv)}' not in problem numbers ${pyReprList([...qNums].sort((a, b) => a - b))}; pass original numbers`, "finance", [pyStr(args[key])]);
      }
    }
    return null;
  }
  for (const key of ["principal", "rate_pct", "years", "extra"]) {
    if (key in args && args[key] !== null && args[key] !== undefined) {
      const fv0 = pyFloat(args[key]);
      if (fv0 === null) continue;
      const fv = Math.abs(fv0);
      if (fv !== 0 && qNums.size && !qNums.has(fv))
        return tv(UNGROUNDED, `ungrounded '${key}=${pyStr(args[key])}' not in problem numbers ${pyReprList([...qNums].sort((a, b) => a - b))}`, "finance", [pyStr(args[key])]);
    }
  }
  return null;
}

function checkBaseOp(qLow, qNums, args) {
  const op = pyStr(args.op === undefined ? "" : args.op);
  if (!["modpow", "hex_to_dec", "bin_to_dec"].includes(op))
    return tv(WRONG_TOOL, `wrong tool 'base_op': unknown op '${op}'; re-route tool`, "base_op");
  if (op === "modpow") {
    if (!qLow.includes("mod"))
      return tv(WRONG_TOOL, "wrong tool 'base_op' (modpow): problem has no modulo; use calc for plain powers", "base_op");
    for (const key of ["a", "b", "m"]) {
      if (key in args && args[key] !== null && args[key] !== undefined) {
        const fv = pyFloat(args[key]);
        if (fv === null) continue;
        if (qNums.size && !qNums.has(fv))
          return tv(UNGROUNDED, `ungrounded '${key}=${pyFloatRepr(fv)}' not in problem numbers`, "base_op", [pyStr(args[key])]);
      }
    }
  } else if (op === "hex_to_dec" || op === "bin_to_dec") {
    const val = pyStr(args.a === undefined ? "" : args.a).trim();
    if (val && !qLow.includes(val.toLowerCase()))
      return tv(UNGROUNDED, `wrong tool or ungrounded '${val}' not found in problem text`, "base_op", [val]);
  }
  return null;
}

function checkPrec(qNumStrs, qNums, args, maxRepeat) {
  const vals = args.vals;
  if (Array.isArray(vals)) {
    for (const val of vals) {
      const fv = pyFloat(val);
      if (fv === null) continue;
      if (qNums.size && !qNums.has(fv))
        return tv(UNGROUNDED, `ungrounded prec value ${pyStr(val)} not in problem numbers ${pyReprList(qNumStrs)}`, "prec", [pyStr(val)]);
    }
  }
  if (args.count !== null && args.count !== undefined) {
    const cnt = pyInt(args.count);
    if (cnt === null) return tv(INVALID_ARGS, "prec count must be integer", "prec");
    if (cnt < 1 || cnt > maxRepeat)
      return tv(UNGROUNDED, `ungrounded prec count=${cnt}; for single double conversion use op='as_double' without count`, "prec", [pyStr(args.count)]);
  }
  return null;
}

// Safe arithmetic parser standing in for Python's ast.parse(expr, mode="eval").
function validArithmetic(src) {
  const s = src.replace(/\^/g, "**");
  let i = 0;
  const ws = () => { while (i < s.length && /\s/.test(s[i])) i++; };
  function atom() {
    ws();
    if (s[i] === "(") {
      i++;
      expr();
      ws();
      if (s[i] !== ")") throw new Error("expected ')'");
      i++;
      return;
    }
    const m = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(s.slice(i));
    if (!m) throw new Error("invalid syntax at position " + i);
    i += m[0].length;
  }
  function power() {
    atom();
    ws();
    if (s.startsWith("**", i)) { i += 2; unary(); }
  }
  function unary() {
    ws();
    if (s[i] === "+" || s[i] === "-") { i++; unary(); return; }
    power();
  }
  function term() {
    unary();
    for (;;) {
      ws();
      if (s.startsWith("//", i)) { i += 2; unary(); continue; }
      if (s[i] === "*" && s[i + 1] !== "*" || s[i] === "/" || s[i] === "%") { i++; unary(); continue; }
      break;
    }
  }
  function expr() {
    term();
    for (;;) {
      ws();
      if (s[i] === "+" || s[i] === "-") { i++; term(); continue; }
      break;
    }
  }
  ws();
  if (i >= s.length) throw new Error("empty expression");
  expr();
  ws();
  if (i !== s.length) throw new Error("invalid syntax at position " + i);
}

function checkCalc(args) {
  const expr = pyStr(args.expr === undefined ? "" : args.expr).trim();
  if (!expr) return tv(INVALID_ARGS, "calc requires non-empty 'expr'", "calc");
  if (ALPHA_RE.test(expr))
    return tv(WRONG_TOOL, `wrong tool 'calc': expr '${expr}' contains non-math words; re-route tool`, "calc", [expr]);
  try {
    validArithmetic(expr);
  } catch (exc) {
    return tv(WRONG_TOOL, `wrong tool 'calc': invalid arithmetic expr '${expr}' (${exc.message}); re-route tool`, "calc", [expr]);
  }
  return null;
}

export function verifyGenericSpans(question, tool, args, numericKeys = [], dateKeys = [], literalKeys = []) {
  if (args === null || typeof args !== "object" || Array.isArray(args))
    return tv(INVALID_ARGS, "'args' must be a JSON object", tool);
  const { q, qDates, qNums } = extractQuestionSignals(question);
  for (const key of dateKeys) {
    if (key in args && args[key] !== null && args[key] !== undefined) {
      const val = pyStr(args[key]).trim();
      if (val && !qDates.includes(val))
        return tv(UNGROUNDED, `ungrounded date '${val}' for '${key}'`, tool, [val]);
    }
  }
  for (const key of literalKeys) {
    if (key in args && args[key] !== null && args[key] !== undefined) {
      const val = pyStr(args[key]).trim();
      if (val && !q.includes(val))
        return tv(UNGROUNDED, `ungrounded value '${val}' for '${key}'`, tool, [val]);
    }
  }
  for (const key of numericKeys) {
    if (key in args && args[key] !== null && args[key] !== undefined) {
      const f0 = pyFloat(args[key]);
      if (f0 === null) return tv(INVALID_ARGS, `non-numeric '${key}=${pyStr(args[key])}'`, tool);
      const fv = Math.abs(f0);
      if (fv !== 0 && qNums.size && !qNums.has(fv))
        return tv(UNGROUNDED, `ungrounded number '${pyStr(args[key])}' for '${key}'`, tool, [pyStr(args[key])]);
    }
  }
  return tv(CERTIFIED, "all checked tool arguments are grounded in question", tool);
}

const BUILTINS = new Set(["date_op", "check", "convert", "finance", "base_op", "prec", "calc"]);
// Keys that describe the operation rather than a quantity taken from the problem.
const SWEEP_EXEMPT = new Set(["op", "kind", "unit", "expr", "format", "mode", "count", "vals", "precision"]);

function sweepBuiltinArgs(tool, args, qNums) {
  // Any numeric argument of a built-in tool must come from the problem's own numbers.
  for (const [key, raw] of Object.entries(args)) {
    if (SWEEP_EXEMPT.has(key) || raw === null || raw === undefined || typeof raw === "boolean") continue;
    const f0 = pyFloat(raw);
    if (f0 === null) continue;
    const fv = Math.abs(f0);
    if (fv !== 0 && !qNums.has(fv))
      return tv(UNGROUNDED, `ungrounded '${key}=${pyStr(raw)}' not in problem numbers ${pyReprList([...qNums].sort((a, b) => a - b))}; pass original numbers`, tool, [pyStr(raw)]);
  }
  return null;
}

export function verifyToolCall(question, tool, args, maxRepeat = 1000) {
  if (!tool || typeof tool !== "string")
    return tv(INVALID_ARGS, "missing 'tool' name", pyStr(tool || ""));
  if (args === null || typeof args !== "object" || Array.isArray(args))
    return tv(INVALID_ARGS, "'args' must be a JSON object", tool);

  const { q, qLow, qDates, qNumStrs, qNums } = extractQuestionSignals(question);
  let verdict = null;
  if (tool === "date_op") verdict = checkDateOp(qDates, args);
  else if (tool === "check") verdict = checkCheckTool(q, qLow, args);
  else if (tool === "convert") verdict = checkConvert(qNums, args);
  else if (tool === "finance") verdict = checkFinance(qLow, qNums, args);
  else if (tool === "base_op") verdict = checkBaseOp(qLow, qNums, args);
  else if (tool === "prec") verdict = checkPrec(qNumStrs, qNums, args, maxRepeat);
  else if (tool === "calc") verdict = checkCalc(args);

  if (verdict === null && BUILTINS.has(tool) && qNums.size) verdict = sweepBuiltinArgs(tool, args, qNums);
  if (verdict !== null) return verdict;
  return tv(CERTIFIED, "tool selection and argument provenance verified", tool);
}
