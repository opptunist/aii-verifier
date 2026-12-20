// Static site text for the aii-verifier Worker: privacy policy, llms.txt, robots, Glama ownership file.

export const PRIVACY_HTML = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Privacy — aii-verifier MCP</title>
<style>body{font:16px/1.65 ui-sans-serif,system-ui,sans-serif;background:#070b14;color:#e8eef8;margin:0;padding:40px 20px}
main{max-width:720px;margin:0 auto}h1{font-size:28px;margin:0 0 4px}p,li{color:#b6c4d8}code{background:rgba(148,163,184,.14);padding:2px 6px;border-radius:5px;font-size:14px}
a{color:#6ee7b7}.muted{color:#64748b;font-size:14px}</style></head>
<body><main>
<h1>Privacy — aii-verifier MCP</h1>
<p class="muted">Last updated: 2026-12-20 · endpoint: https://aii-verifier-mcp.theopp-tunist.workers.dev/mcp</p>
<h2>What is stored</h2>
<p>One row per request in a Cloudflare D1 table: timestamp (UTC), a short hash of the connecting IP, tool or JSON-RPC method name, an ok flag, and the request duration in milliseconds.</p>
<ul>
<li>The IP hash is the first 16 hex characters of SHA-256 over the string <code>aii-verifier-mcp|&lt;IP&gt;</code>. The raw IP is never written to the database.</li>
<li>It is used only to enforce the free-tier rate limit (30 calls/min per IP, 3,000 calls/day globally) and to count aggregate usage.</li>
</ul>
<h2>What is NOT stored</h2>
<ul>
<li>Request bodies are not stored: questions, evidence passages, candidate answers, tool names, tool arguments and receipts are processed in memory and discarded.</li>
<li>No cookies, no localStorage, no advertising or analytics scripts, no third-party trackers.</li>
<li>No account, email address or API key is collected — the free endpoint is anonymous.</li>
</ul>
<h2>Who processes traffic</h2>
<p>Requests are served by a Cloudflare Worker; Cloudflare's standard network logs and D1 storage apply. Nothing is sold or shared for marketing.</p>
<h2>Deleting rows / questions</h2>
<p>Write to <a href="mailto:theopp.tunist@gmail.com">theopp.tunist@gmail.com</a> and the table will be purged.</p>
<p><a href="/">← back to aii-verifier</a></p>
</main></body></html>`;

export const LLMS_TXT = `# aii-verifier — deterministic RAG grounding gate + tool-call provenance gate

> Anonymous remote MCP server (streamable HTTP, JSON responses). No API key, no account, no LLM calls.
> It checks whether a proposed answer is actually supported by the retrieved passage, and whether a
> proposed tool call's arguments are grounded in the user's request, before the call executes.

## Endpoint
- MCP URL: https://aii-verifier-mcp.theopp-tunist.workers.dev/mcp
- Transport: streamable HTTP, JSON responses (POST JSON-RPC 2.0), protocol 2025-06-18
- Health: https://aii-verifier-mcp.theopp-tunist.workers.dev/health
- Auth: none. Free tier 30 calls/min per IP, 3,000 calls/day globally. 128 KB body cap, 50-item batch cap.
- Paid at volume: https://apify.com/opptunist/aii-verifier-apify-actor — $2.00 per 1,000 checks (MCP + REST + batch)
- Source: https://github.com/opptunist/aii-verifier-apify-actor

## Tools
- verify_rag_answer(question, evidence, answer, gold?, model_id?, emit_receipt?, seq?, prev_hash?)
  Returns status CERTIFIED | AMBIGUOUS | ECHO | ABSENT, ok, reason, candidates, better (suggested value when
  AMBIGUOUS), support, and an optional SHA-256 receipt. With gold, reports gate_error / containment_error.
- verify_tool_call_gate(question, tool, args, numeric_keys?, date_keys?, literal_keys?)
  Returns CERTIFIED | WRONG_TOOL | UNGROUNDED | INVALID_ARGS before the tool executes.
  Builtin tool names: date_op, check, convert, finance, base_op, prec, calc. Arbitrary tools via *_keys.
- audit_rag_batch(items[]) — up to 50 RAG and tool items in one call; chained receipts, receipt_chain_ok.
- verify_receipt_chain(receipts[]) — independently verify a chain of receipts.

## Client setup
Claude Code: claude mcp add --transport http aii-verifier https://aii-verifier-mcp.theopp-tunist.workers.dev/mcp
Config JSON: {"mcpServers":{"aii-verifier":{"type":"http","url":"https://aii-verifier-mcp.theopp-tunist.workers.dev/mcp"}}}

## Example (curl)
curl -s https://aii-verifier-mcp.theopp-tunist.workers.dev/mcp -H 'Content-Type: application/json' \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"verify_rag_answer","arguments":{"question":"What percentage is the middle stock band?","evidence":"Low stocks are the bottom 30%, medium are the middle 40%, and high are the top 30%.","answer":"30"}}}'
Expected: status AMBIGUOUS, ok false, better "40", caught_containment_false_positive true, 64-hex receipt.

## Limits of the gate (published)
Measured on the author's harness (replication invited): 22 items / 33 decoys — naive containment certifies
100% of wrong decoys; aii-verifier rejects 28/33 (84.8%) at 76.2% certified precision and 72.7% coverage.
On Spider it lifted 0 of 275 and false-flagged 92 correct answers. It is a safety gate, not an accuracy lift.
`;

export const ROBOTS_TXT = `User-agent: *
Allow: /
Sitemap: https://aii-verifier-mcp.theopp-tunist.workers.dev/llms.txt
`;

export const GLAMA_JSON = {
  $schema: "https://glama.ai/mcp/schemas/connector.json",
  maintainers: [{ email: "theopp.tunist@gmail.com" }],
};
