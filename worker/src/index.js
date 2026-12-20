// aii-verifier — anonymous, rate-limited remote MCP server (streamable HTTP, JSON responses).
// Deterministic RAG grounding gate + tool-call provenance gate + SHA-256 receipt chains.
// No LLM calls, no API keys, no state beyond the D1 rate-limit ledger.

import { GENESIS } from "./receipts.js";
import { evaluateRagItem, evaluateToolItem, evaluateBatch, auditReceiptInput } from "./service.js";
import { PRIVACY_HTML, LLMS_TXT, ROBOTS_TXT, GLAMA_JSON } from "./site.js";
import LANDING_HTML from "./landing.html";

const VERSION = "0.3.3";
const SERVER_NAME = "aii-verifier";
const PER_IP_PER_MIN = 30;
const GLOBAL_PER_DAY = 3000;
const MAX_BODY = 128 * 1024;
const MAX_BATCH = 50;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Authorization",
  "Access-Control-Expose-Headers": "MCP-Protocol-Version, X-Aii-RateLimit-Remaining",
};

const TOOLS = [
  {
    name: "verify_rag_answer",
    description:
      "Deterministic RAG sufficiency gate: decide whether the retrieved evidence actually supports the candidate answer to the question. Returns CERTIFIED / AMBIGUOUS / ECHO / ABSENT with reason, candidates and an optional SHA-256 receipt. No LLM calls.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "The user question." },
        evidence: { type: "string", description: "Retrieved passage(s) the answer should be grounded in." },
        answer: { type: "string", description: "Candidate answer produced by the model." },
        model_id: { type: "string", description: "Label recorded in the receipt (default mcp-anon)." },
        gold: { description: "Optional ground-truth answer; when present the response reports gate_error / containment_error." },
        emit_receipt: { type: "boolean", description: "Attach a SHA-256 receipt (default true)." },
        seq: { type: "integer", description: "Receipt sequence number (default 0)." },
        prev_hash: { type: "string", description: "Previous receipt hash (default 64 zeros)." },
      },
      required: ["question", "evidence", "answer"],
    },
  },
  {
    name: "verify_tool_call_gate",
    description:
      "Pre-execution tool-call provenance gate: validate that the chosen tool fits the question and every argument is grounded in the question text (WRONG_TOOL / UNGROUNDED / INVALID_ARGS / CERTIFIED). Works for the builtin tool names (date_op, check, convert, finance, base_op, prec, calc) and for arbitrary tools via numeric_keys/date_keys/literal_keys.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "The user request the tool call answers." },
        tool: { type: "string", description: "Tool name the agent wants to call." },
        args: { type: "object", description: "Arguments object for the tool call." },
        numeric_keys: { type: "array", items: { type: "string" }, description: "Custom tool: arg keys that must be numbers present in the question." },
        date_keys: { type: "array", items: { type: "string" }, description: "Custom tool: arg keys that must be ISO dates present in the question." },
        literal_keys: { type: "array", items: { type: "string" }, description: "Custom tool: arg keys whose string values must appear in the question." },
        model_id: { type: "string" },
        emit_receipt: { type: "boolean" },
      },
      required: ["question", "tool", "args"],
    },
  },
  {
    name: "audit_rag_batch",
    description:
      "Run verify_rag_answer / verify_tool_call_gate over a batch of up to 50 items in one call and return per-item verdicts, a summary and a hash-chained receipt list.",
    inputSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          maxItems: MAX_BATCH,
          items: {
            type: "object",
            properties: {
              question: { type: "string" }, evidence: { type: "string" }, answer: { type: "string" },
              tool: { type: "string" }, args: { type: "object" }, gold: {},
            },
          },
        },
        model_id: { type: "string" },
        emit_receipts: { type: "boolean" },
      },
      required: ["items"],
    },
  },
  {
    name: "verify_receipt_chain",
    description:
      "Cryptographically verify a list of SHA-256 receipt objects (or a JSONL string of them): seq order, prev_hash linkage, timestamp, hashes and the record hash itself.",
    inputSchema: {
      type: "object",
      properties: {
        records: { description: "Array of receipt objects, or a JSONL string of receipts." },
        jsonl: { type: "string", description: "Alternative: newline-delimited JSON receipts." },
      },
    },
  },
];

const json = (obj, status = 200, extraHeaders = {}) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS, ...extraHeaders },
  });

const html = (body, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=300" } });

const plain = (body, contentType = "text/plain; charset=utf-8", status = 200) =>
  new Response(body, { status, headers: { "Content-Type": contentType, "Cache-Control": "public, max-age=300" } });

const rpcError = (id, code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

function rpcResult(id, result) { return { jsonrpc: "2.0", id, result }; }

async function sha256Short(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function callTool(name, args) {
  args = args && typeof args === "object" ? args : {};
  if (name === "verify_rag_answer") {
    const out = await evaluateRagItem({
      question: String(args.question ?? ""),
      evidence: String(args.evidence ?? ""),
      answer: String(args.answer ?? ""),
      gold: args.gold === undefined ? null : args.gold,
      has_gold: "gold" in args && args.gold !== undefined,
      model_id: String(args.model_id || "mcp-anon"),
      emit_receipt: args.emit_receipt !== false,
      seq: Number.isInteger(args.seq) ? args.seq : 0,
      prev_hash: typeof args.prev_hash === "string" && args.prev_hash ? args.prev_hash : GENESIS,
    });
    return out;
  }
  if (name === "verify_tool_call_gate") {
    const out = await evaluateToolItem({
      question: String(args.question ?? ""),
      tool: String(args.tool ?? ""),
      args: args.args && typeof args.args === "object" ? args.args : {},
      numeric_keys: Array.isArray(args.numeric_keys) ? args.numeric_keys : [],
      date_keys: Array.isArray(args.date_keys) ? args.date_keys : [],
      literal_keys: Array.isArray(args.literal_keys) ? args.literal_keys : [],
      model_id: String(args.model_id || "mcp-anon"),
      emit_receipt: args.emit_receipt !== false,
    });
    return out;
  }
  if (name === "audit_rag_batch") {
    if (!Array.isArray(args.items)) throw new Error("'items' must be an array");
    if (args.items.length > MAX_BATCH) throw new Error(`'items' exceeds the ${MAX_BATCH}-item batch limit`);
    return evaluateBatch(args.items, {
      mode: "auto",
      default_model_id: String(args.model_id || "mcp-anon"),
      emit_receipts: args.emit_receipts !== false,
    });
  }
  if (name === "verify_receipt_chain") {
    let payload = args.records !== undefined ? args.records : args.jsonl;
    if (typeof payload === "string") {
      const t = payload.trim();
      if (t.startsWith("[") || t.startsWith("{")) {
        try { payload = JSON.parse(t); } catch { /* keep as JSONL */ }
      }
    }
    return auditReceiptInput(payload);
  }
  throw new Error(`unknown tool: ${name}`);
}

async function handleRpc(msg) {
  const { id, method, params } = msg || {};
  if (!method || typeof method !== "string") return rpcError(id, -32600, "invalid request: missing method");
  if (method === "initialize") {
    const requested = params && params.protocolVersion;
    const supported = ["2024-11-05", "2025-03-26", "2025-06-18"];
    return rpcResult(id, {
      protocolVersion: supported.includes(requested) ? requested : "2025-06-18",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: SERVER_NAME, version: VERSION, title: "Aii-Verifier — RAG Grounding & Tool-Call Gate" },
      instructions:
        "Deterministic verification tools (no LLM): verify_rag_answer checks whether evidence supports an answer; verify_tool_call_gate checks a proposed tool call's provenance before execution; audit_rag_batch runs up to 50 items; verify_receipt_chain verifies SHA-256 receipt chains. Anonymous, rate-limited to 30 calls/min per IP. Paid batch/Apify: https://apify.com/opptunist/aii-verifier-apify-actor",
    });
  }
  if (method === "ping") return rpcResult(id, {});
  if (method === "tools/list") return rpcResult(id, { tools: TOOLS });
  if (method === "resources/list") return rpcResult(id, { resources: [] });
  if (method === "prompts/list") return rpcResult(id, { prompts: [] });
  if (method === "tools/call") {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    if (!TOOLS.some((t) => t.name === name)) return rpcError(id, -32602, `unknown tool: ${name}`);
    try {
      const result = await callTool(name, args);
      return rpcResult(id, {
        content: [{ type: "text", text: JSON.stringify(result) }],
        structuredContent: result,
        isError: false,
      });
    } catch (exc) {
      return rpcResult(id, { content: [{ type: "text", text: `Error: ${exc.message}` }], isError: true });
    }
  }
  return rpcError(id, -32601, `method not found: ${method}`);
}

async function rateLimit(env, ip) {
  // Returns {allowed, remaining, reason}
  if (!env.DB) return { allowed: true, remaining: PER_IP_PER_MIN, reason: "" };
  try {
    const now = Date.now();
    const minuteAgo = new Date(now - 60_000).toISOString();
    const dayAgo = new Date(now - 86_400_000).toISOString();
    const ipRow = await env.DB.prepare("SELECT COUNT(*) AS n FROM calls WHERE ip = ?1 AND ts > ?2").bind(ip, minuteAgo).first();
    if ((ipRow?.n ?? 0) >= PER_IP_PER_MIN) return { allowed: false, remaining: 0, reason: "per-IP limit 30 calls/min" };
    const dayRow = await env.DB.prepare("SELECT COUNT(*) AS n FROM calls WHERE ts > ?1").bind(dayAgo).first();
    if ((dayRow?.n ?? 0) >= GLOBAL_PER_DAY) return { allowed: false, remaining: 0, reason: "global daily cap reached; try tomorrow UTC" };
    return { allowed: true, remaining: Math.max(0, PER_IP_PER_MIN - (ipRow?.n ?? 0) - 1), reason: "" };
  } catch (exc) {
    return { allowed: true, remaining: PER_IP_PER_MIN, reason: "" };
  }
}

async function logCall(env, ip, tool, ok, ms) {
  if (!env.DB) return;
  try {
    await env.DB.prepare("INSERT INTO calls (ts, ip, tool, ok, ms) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(new Date().toISOString(), ip, tool, ok ? 1 : 0, ms).run();
  } catch (exc) { /* ledger best-effort */ }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    if (request.method === "GET" || request.method === "HEAD") {
      if (url.pathname === "/health") {
        return json({
          ok: true, service: SERVER_NAME, version: VERSION, mcp: "/mcp",
          tools: TOOLS.map((t) => t.name),
          limits: { per_ip_per_min: PER_IP_PER_MIN, global_per_day: GLOBAL_PER_DAY },
          paid_batch: "https://apify.com/opptunist/aii-verifier-apify-actor",
        });
      }
      if (url.pathname === "/" || url.pathname === "/index.html") return html(LANDING_HTML);
      if (url.pathname === "/privacy") return html(PRIVACY_HTML);
      if (url.pathname === "/llms.txt") return plain(LLMS_TXT);
      if (url.pathname === "/robots.txt") return plain(ROBOTS_TXT);
      if (url.pathname === "/.well-known/glama.json") return json(GLAMA_JSON);
      if (url.pathname === "/mcp") return json({ ok: false, error: "use POST /mcp (streamable HTTP, JSON responses)" }, 405, { Allow: "POST" });
      return json({ ok: false, error: "not found" }, 404);
    }
    if (url.pathname !== "/mcp") return json({ ok: false, error: "not found" }, 404);
    if (request.method !== "POST") return json({ ok: false, error: "use POST /mcp (streamable HTTP, JSON responses)" }, 405, { Allow: "POST" });

    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const ipKey = await sha256Short("aii-verifier-mcp|" + ip);
    const rl = await rateLimit(env, ipKey);
    const rlHeaders = { "X-Aii-RateLimit-Remaining": String(rl.remaining) };
    if (!rl.allowed) {
      return json(rpcError(null, -32000, `rate limited: ${rl.reason}`), 429, { ...rlHeaders, "Retry-After": "60" });
    }

    const len = Number(request.headers.get("Content-Length") || 0);
    if (len > MAX_BODY) return json(rpcError(null, -32600, "request body too large (max 128 KB)"), 413, rlHeaders);
    let body;
    try {
      const text = await request.text();
      if (text.length > MAX_BODY) return json(rpcError(null, -32600, "request body too large (max 128 KB)"), 413, rlHeaders);
      body = JSON.parse(text);
    } catch (exc) {
      return json(rpcError(null, -32700, "parse error: invalid JSON"), 400, rlHeaders);
    }

    const t0 = Date.now();
    // Notifications (no id) get 202 with no body per MCP streamable HTTP.
    if (!Array.isArray(body) && body && typeof body === "object" && body.id === undefined && typeof body.method === "string") {
      await logCall(env, ipKey, body.method, true, Date.now() - t0);
      return new Response(null, { status: 202, headers: { ...CORS, ...rlHeaders } });
    }

    let toolName = null;
    if (!Array.isArray(body) && body && body.method === "tools/call") toolName = body.params?.name || null;

    let out;
    if (Array.isArray(body)) {
      if (body.length === 0) out = rpcError(null, -32600, "empty batch");
      else out = await Promise.all(body.map((m) => handleRpc(m)));
    } else {
      out = await handleRpc(body);
    }
    const ms = Date.now() - t0;
    await logCall(env, ipKey, toolName || (Array.isArray(body) ? "batch" : body?.method || "?"), !(out && out.error), ms);
    return json(out, 200, { ...rlHeaders, "X-Aii-Verifier-Version": VERSION, "MCP-Protocol-Version": "2025-06-18" });
  },
};
