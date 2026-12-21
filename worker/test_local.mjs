// Local parity + MCP harness. Run: node test_local.mjs
import fs from "node:fs";
import { judge } from "./src/gate.js";
import { verifyToolCall, verifyGenericSpans } from "./src/tool_gate.js";
import { verifyRecords, buildRecord, GENESIS } from "./src/receipts.js";
import { registerHooks } from "node:module";
// The Worker imports src/landing.html as text (wrangler Text rule); give Node the same behaviour.
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".html")) {
      const src = fs.readFileSync(new URL(url), "utf8");
      return { format: "module", shortCircuit: true, source: "export default " + JSON.stringify(src) + ";" };
    }
    return nextLoad(url, context);
  },
});
const worker = (await import("./src/index.js")).default;

const cases = JSON.parse(fs.readFileSync(new URL("./parity_cases.json", import.meta.url), "utf8"));
let pass = 0, fail = 0;
const fails = [];
const check = (name, cond, detail = "") => {
  if (cond) pass++;
  else { fail++; fails.push(`${name} ${detail}`); }
};

// --- 1. judge parity ---
for (const [i, c] of cases.rag.entries()) {
  const [q, e, a] = c.in;
  const got = judge(q, e, a);
  const exp = c.expected;
  for (const k of ["status", "ok", "reason", "answer_type", "candidates", "better", "support"]) {
    const g = k === "support" ? Math.round((got[k] + Number.EPSILON) * 10000) / 10000 : got[k];
    check(`rag[${i}].${k}`, JSON.stringify(g) === JSON.stringify(exp[k]), `got=${JSON.stringify(g)} exp=${JSON.stringify(exp[k])} | ${q.slice(0, 40)} / ${a}`);
  }
}

// --- 2. tool parity ---
for (const [i, c] of cases.tool.entries()) {
  const [q, t, args] = c.in;
  const got = verifyToolCall(q, t, args);
  const exp = c.expected;
  for (const k of ["status", "ok", "reroute", "tool", "ungrounded"]) {
    check(`tool[${i}].${k}`, JSON.stringify(got[k]) === JSON.stringify(exp[k]), `got=${JSON.stringify(got[k])} exp=${JSON.stringify(exp[k])} | ${t} ${JSON.stringify(args)}`);
  }
  // Reason parity except calc-syntax errors (JS parser message differs from Python ast text).
  const calcSyntax = t === "calc" && exp.status === "WRONG_TOOL" && /invalid arithmetic/.test(exp.reason);
  if (!calcSyntax) check(`tool[${i}].reason`, got.reason === exp.reason, `got=${got.reason} exp=${exp.reason}`);
  else check(`tool[${i}].reason-prefix`, got.reason.startsWith("wrong tool 'calc': invalid arithmetic expr"), got.reason);
}

// --- 3. generic spans parity ---
for (const [i, c] of cases.generic.entries()) {
  const [q, t, args, nk, dk, lk] = c.in;
  const got = verifyGenericSpans(q, t, args, nk, dk, lk);
  const exp = c.expected;
  for (const k of ["status", "ok", "reroute", "tool", "ungrounded", "reason"]) {
    check(`generic[${i}].${k}`, JSON.stringify(got[k]) === JSON.stringify(exp[k]), `got=${JSON.stringify(got[k])} exp=${JSON.stringify(exp[k])}`);
  }
}

// --- 4. receipt parity (JS verifies Python-built chains) ---
const pyRecs = cases.receipts.records;
const vOk = await verifyRecords(pyRecs);
check("receipts.py-chain.ok", vOk.ok === true && vOk.verified_count === 3 && vOk.head_hash === pyRecs[2].hash, JSON.stringify(vOk));
const vTampered = await verifyRecords(cases.receipts.tampered);
check("receipts.tampered.fails", vTampered.ok === false && vTampered.first_failing_seq === 1 && /hash mismatch/.test(vTampered.reason), JSON.stringify(vTampered));
const jsRec = await buildRecord({ seq: 0, question: "q", evidence: "e", answer: "a", model_id: "js", prev_hash: GENESIS });
const vJs = await verifyRecords([jsRec]);
check("receipts.js-built.ok", vJs.ok === true, JSON.stringify(vJs));
const vJsBad = await verifyRecords([{ ...jsRec, model_id: "tampered" }]);
check("receipts.js-tampered.fails", vJsBad.ok === false && /hash mismatch/.test(vJsBad.reason), JSON.stringify(vJsBad));

// --- 5. MCP handler with mock D1 ---
const rows = [];
const DB = {
  prepare(sql) {
    const st = { args: [], bind(...a) { this.args = a; return this; },
      async first() {
        if (/COUNT\(\*\) AS n FROM calls WHERE ip/.test(sql)) {
          return { n: rows.filter((r) => r.ip === this.args[0] && r.ts > this.args[1]).length };
        }
        if (/COUNT\(\*\) AS n FROM calls WHERE ts/.test(sql)) {
          return { n: rows.filter((r) => r.ts > this.args[0]).length };
        }
        throw new Error("unexpected first() sql: " + sql);
      },
      async run() { rows.push({ ts: this.args[0], ip: this.args[1], tool: this.args[2], ok: this.args[3], ms: this.args[4] }); return { success: true }; },
    };
    return st;
  },
};
const env = { DB };
const call = async (path, init = {}) => {
  const req = new Request("https://aii-verifier-mcp.theopp-tunist.workers.dev" + path, {
    ...init, headers: { "CF-Connecting-IP": "203.0.113.7", "content-type": "application/json", ...(init.headers || {}) },
  });
  const res = await worker.fetch(req, env);
  let body = null;
  const txt = await res.text();
  if (txt) body = JSON.parse(txt);
  return { status: res.status, body, headers: res.headers };
};
const rpc = (method, params, id = 1) => JSON.stringify({ jsonrpc: "2.0", id, method, params });

let r = await call("/health");
check("mcp.health", r.status === 200 && r.body.ok === true && r.body.tools.length === 4, JSON.stringify(r.body));

r = await call("/mcp", { method: "POST", body: rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } }) });
check("mcp.initialize", r.status === 200 && r.body.result.protocolVersion === "2025-06-18" && r.body.result.serverInfo.name === "aii-verifier" && r.body.result.capabilities.tools, JSON.stringify(r.body).slice(0, 200));

r = await call("/mcp", { method: "POST", body: rpc("tools/list", {}) });
check("mcp.tools.list", r.status === 200 && r.body.result.tools.map((t) => t.name).join(",") === "verify_rag_answer,verify_tool_call_gate,audit_rag_batch,verify_receipt_chain", JSON.stringify(r.body).slice(0, 200));

r = await call("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) });
check("mcp.notification.202", r.status === 202, String(r.status));

r = await call("/mcp", { method: "POST", body: rpc("tools/call", { name: "verify_rag_answer", arguments: {
  question: "What percentage is the middle stock band?",
  evidence: "Low stocks are the bottom 30%, medium are the middle 40%, and high are the top 30%.",
  answer: "30", emit_receipt: true } }) });
const rag = r.body?.result?.structuredContent;
check("mcp.tool.rag", r.status === 200 && rag?.status === "AMBIGUOUS" && rag?.ok === false && rag?.better === "40%" && rag?.caught_containment_false_positive === true && rag?.receipt?.hash?.length === 64, JSON.stringify(r.body).slice(0, 300));

r = await call("/mcp", { method: "POST", body: rpc("tools/call", { name: "verify_tool_call_gate", arguments: {
  question: "What is the capital of France?", tool: "finance", args: { kind: "simple", principal: 5 } } }) });
check("mcp.tool.toolgate", r.status === 200 && r.body.result.structuredContent.status === "WRONG_TOOL", JSON.stringify(r.body).slice(0, 200));

r = await call("/mcp", { method: "POST", body: rpc("tools/call", { name: "verify_receipt_chain", arguments: { records: pyRecs } }) });
check("mcp.tool.chain", r.status === 200 && r.body.result.structuredContent.ok === true && r.body.result.structuredContent.verified_count === 3, JSON.stringify(r.body).slice(0, 200));

r = await call("/mcp", { method: "POST", body: rpc("tools/call", { name: "audit_rag_batch", arguments: { items: [
  { question: "What percentage is the middle stock band?", evidence: "Low 30%, medium is the middle 40%, high 30%.", answer: "40" },
  { question: "What is 5 plus 3?", tool: "calc", args: { expr: "5 + 3" } } ] } }) });
const batch = r.body?.result?.structuredContent;
check("mcp.tool.batch", r.status === 200 && batch?.summary?.total_items === 2 && batch?.summary?.rag_items === 1 && batch?.summary?.tool_items === 1 && batch?.summary?.receipt_chain_ok === true, JSON.stringify(batch?.summary));

r = await call("/mcp", { method: "POST", body: rpc("nope/method", {}) });
check("mcp.unknown.method", r.body.error?.code === -32601, JSON.stringify(r.body));

r = await call("/mcp", { method: "POST", body: "{not json" });
check("mcp.parse.error", r.status === 400 && r.body.error?.code === -32700, JSON.stringify(r.body));

// rate limit: 30 rows from this IP inside the last minute -> 429
const nowIso = new Date().toISOString();
for (let i = 0; i < 30; i++) rows.push({ ts: nowIso, ip: "deadbeefdeadbeef", tool: "x", ok: 1, ms: 1 });
// find the hashed ip key used by the worker by inserting via one request then reading rows
rows.length = 0;
r = await call("/mcp", { method: "POST", body: rpc("ping", {}) });
check("mcp.ping", r.status === 200 && r.body.result && Object.keys(r.body.result).length === 0, JSON.stringify(r.body));
const ipKey = rows[0].ip;
for (let i = 0; i < 30; i++) rows.push({ ts: new Date().toISOString(), ip: ipKey, tool: "x", ok: 1, ms: 1 });
r = await call("/mcp", { method: "POST", body: rpc("ping", {}) });
check("mcp.ratelimit.429", r.status === 429 && r.body.error?.code === -32000 && /rate limited/.test(r.body.error?.message), JSON.stringify(r.body));
check("mcp.ledger.rows", rows.length >= 8, `rows=${rows.length}`);

// --- docs/annotation gate (mcptry tool-quality + complete-listing signals) ---
{
  // separate IP: the rate-limit section above exhausts 203.0.113.7
  const docsReq = new Request("https://aii-verifier-mcp.theopp-tunist.workers.dev/mcp", {
    method: "POST",
    headers: { "CF-Connecting-IP": "203.0.113.99", "content-type": "application/json" },
    body: rpc("tools/list", {}),
  });
  const res = await worker.fetch(docsReq, env).then((x) => x.json());
  const tools = res?.result?.tools || [];
  const missing = [];
  const walk = (schema, path) => {
    for (const [k, v] of Object.entries(schema?.properties || {})) {
      if (!v || typeof v !== "object" || !v.description || v.description.length < 8) missing.push(path + k);
      if (v?.items?.properties) walk(v.items, `${path}${k}[]`);
      if (v?.properties) walk(v, `${path}${k}.`);
    }
  };
  for (const t of tools) {
    if (!t.title) missing.push(`${t.name}.title`);
    if (t.annotations?.readOnlyHint !== true || t.annotations?.destructiveHint !== false || t.annotations?.openWorldHint !== false) missing.push(`${t.name}.annotations`);
    walk(t.inputSchema, `${t.name}.`);
  }
  check("docs.all_args_described", missing.length === 0, `missing=${JSON.stringify(missing)}`);
  check("docs.tool_count", tools.length === 4, String(tools.length));
  const ic = await worker.fetch(new Request("https://aii-verifier-mcp.theopp-tunist.workers.dev/icon.png"), env);
  const buf = new Uint8Array(await ic.arrayBuffer());
  check("icon.route", ic.status === 200 && ic.headers.get("content-type") === "image/png" && buf.length > 1000 && buf[0] === 0x89 && buf[1] === 0x50, `status=${ic.status} ct=${ic.headers.get("content-type")} bytes=${buf.length}`);
}

console.log(`pass=${pass} fail=${fail}`);
if (fail) { console.log(fails.slice(0, 40).join("\n")); process.exit(1); }
