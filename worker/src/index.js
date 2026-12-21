// aii-verifier — anonymous, rate-limited remote MCP server (streamable HTTP, JSON responses).
// Deterministic RAG grounding gate + tool-call provenance gate + SHA-256 receipt chains.
// No LLM calls, no API keys, no state beyond the D1 rate-limit ledger.

import { GENESIS } from "./receipts.js";
import { evaluateRagItem, evaluateToolItem, evaluateBatch, auditReceiptInput } from "./service.js";
import { PRIVACY_HTML, LLMS_TXT, ROBOTS_TXT, GLAMA_JSON } from "./site.js";
import LANDING_HTML from "./landing.html";
import { ICON_PNG_B64 } from "./icon.js";

const VERSION = "0.3.4";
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

// Read-only, deterministic, stateless: every tool is a pure function of its arguments.
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const TOOLS = [
  {
    name: "verify_rag_answer",
    title: "Verify RAG answer grounding",
    description:
      "Deterministic RAG sufficiency gate: decide whether the retrieved evidence actually supports the candidate answer to the question. Returns CERTIFIED / AMBIGUOUS / ECHO / ABSENT with reason, candidates and an optional SHA-256 receipt. No LLM calls.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "The user question, verbatim." },
        evidence: { type: "string", description: "Retrieved passage(s) the answer should be grounded in; join multiple passages with newlines." },
        answer: { type: "string", description: "Candidate answer produced by the model that you want checked." },
        model_id: { type: "string", description: "Label stored in the receipt to identify the model that produced the answer (default mcp-anon)." },
        gold: { description: "Optional ground-truth answer (string); when present the response also reports gate_error and containment_error against it." },
        emit_receipt: { type: "boolean", description: "Attach a SHA-256 receipt to the response (default true)." },
        seq: { type: "integer", description: "Receipt sequence number, for chaining multiple receipts (default 0)." },
        prev_hash: { type: "string", description: "Previous receipt hash, 64 hex chars, to link this receipt to the prior one (default 64 zeros)." },
      },
      required: ["question", "evidence", "answer"],
    },
  },
  {
    name: "verify_tool_call_gate",
    title: "Verify tool-call provenance",
    description:
      "Pre-execution tool-call provenance gate: validate that the chosen tool fits the question and every argument is grounded in the question text (WRONG_TOOL / UNGROUNDED / INVALID_ARGS / CERTIFIED). Works for the builtin tool names (date_op, check, convert, finance, base_op, prec, calc) and for arbitrary tools via numeric_keys/date_keys/literal_keys.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "The user request the tool call is meant to answer, verbatim." },
        tool: { type: "string", description: "Tool name the agent wants to call (builtin name, or any custom name when the *_keys lists are given)." },
        args: { type: "object", description: "Arguments object the agent intends to pass to the tool, exactly as it would be called." },
        numeric_keys: { type: "array", items: { type: "string" }, description: "Custom tool: argument keys whose numeric value must appear in the question text." },
        date_keys: { type: "array", items: { type: "string" }, description: "Custom tool: argument keys whose ISO date (YYYY-MM-DD) must appear in the question text." },
        literal_keys: { type: "array", items: { type: "string" }, description: "Custom tool: argument keys whose string value must appear in the question text." },
        model_id: { type: "string", description: "Label stored in the receipt to identify the agent or model that proposed the call (default mcp-anon)." },
        emit_receipt: { type: "boolean", description: "Attach a SHA-256 receipt to the response (default true)." },
      },
      required: ["question", "tool", "args"],
    },
  },
  {
    name: "audit_rag_batch",
    title: "Batch-audit RAG answers and tool calls",
    description:
      "Run verify_rag_answer / verify_tool_call_gate over a batch of up to 50 items in one call and return per-item verdicts, a summary and a hash-chained receipt list.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          maxItems: MAX_BATCH,
          description: "Up to 50 items. An item with evidence+answer runs the RAG gate; an item with tool+args runs the tool-call gate.",
          items: {
            type: "object",
            properties: {
              question: { type: "string", description: "User question or request for this item." },
              evidence: { type: "string", description: "Retrieved passages for this item (RAG items only)." },
              answer: { type: "string", description: "Candidate model answer to check (RAG items only)." },
              tool: { type: "string", description: "Tool name proposed by the agent (tool-call items only)." },
              args: { type: "object", description: "Arguments object proposed for the tool call (tool-call items only)." },
              gold: { description: "Optional ground-truth answer for this item (string)." },
            },
          },
        },
        model_id: { type: "string", description: "Label stored in the receipts to identify the model or agent (default mcp-anon)." },
        emit_receipts: { type: "boolean", description: "Return a hash-chained receipt per item (default true)." },
      },
      required: ["items"],
    },
  },
  {
    name: "verify_receipt_chain",
    title: "Verify SHA-256 receipt chain",
    description:
      "Cryptographically verify a list of SHA-256 receipt objects (or a JSONL string of them): seq order, prev_hash linkage, timestamp, hashes and the record hash itself.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {
        records: { description: "Array of receipt objects (or a JSONL string of receipts) in chain order, earliest first." },
        jsonl: { type: "string", description: "Alternative to records: newline-delimited JSON receipts, one receipt per line." },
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
      if (url.pathname === "/icon.png") {
        const bin = Uint8Array.from(atob(ICON_PNG_B64), (c) => c.charCodeAt(0));
        return new Response(bin, { headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" } });
      }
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
