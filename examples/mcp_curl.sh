#!/usr/bin/env bash
# verify_rag_answer over the hosted aii-verifier MCP (anonymous, 30 calls/min/IP)
set -euo pipefail
URL="${AII_VERIFIER_URL:-https://aii-verifier-mcp.theopp-tunist.workers.dev/mcp}"
curl -s "$URL" -H 'content-type: application/json' -d '{
  "jsonrpc": "2.0", "id": 1, "method": "tools/call",
  "params": {
    "name": "verify_rag_answer",
    "arguments": {
      "question": "What percentage is the middle stock band?",
      "evidence": "Low stocks are the bottom 30%, medium are the middle 40%, and high are the top 30%.",
      "answer": "30"
    }
  }
}'
echo
