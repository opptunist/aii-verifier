// Port of aii_verifier/service.py (single-item + batch evaluation with receipts).
import { canon, judge } from "./gate.js";
import { verifyGenericSpans, verifyToolCall, CERTIFIED as TOOL_CERTIFIED } from "./tool_gate.js";
import { GENESIS, buildRecord, verifyRecords, verifyJsonlText } from "./receipts.js";

export const BUILTIN_TOOLS = new Set(["date_op", "check", "convert", "finance", "base_op", "prec", "calc"]);

export function containmentAccepts(answer, evidence) {
  const a = canon(answer || "");
  return Boolean(a) && canon(evidence || "").includes(a);
}

export function isAnswerCorrect(answer, gold) {
  if (gold === null || gold === undefined) return null;
  if (typeof gold === "string" && gold.trim() === "") return false;
  const strip = (v) => Number(String(v).replace(/,/g, "").replace(/%/g, ""));
  const a = strip(answer), g = strip(gold);
  if (Number.isFinite(a) && Number.isFinite(g)) return a === g;
  return canon(String(answer || "")) === canon(String(gold));
}

const round4 = (x) => Math.round((x + Number.EPSILON) * 10000) / 10000;

export async function evaluateRagItem({
  question, evidence, answer, item_id = null, gold = null, has_gold = false,
  model_id = "rag-under-test", emit_receipt = true, seq = 0, prev_hash = GENESIS,
}) {
  const verdict = judge(question, evidence, answer);
  const naiveAccepted = containmentAccepts(answer, evidence);
  const out = {
    kind: "rag", id: item_id, question, answer,
    status: verdict.status, ok: verdict.ok, reason: verdict.reason,
    answer_type: verdict.answer_type, support: round4(verdict.support),
    candidates: verdict.candidates, better: verdict.better,
    containment_would_accept: naiveAccepted,
    caught_containment_false_positive: Boolean(naiveAccepted && !verdict.ok),
  };
  if (has_gold) {
    const correct = gold === null || gold === undefined ? false : isAnswerCorrect(answer, gold);
    out.gold = gold;
    out.gold_correct = correct;
    out.containment_error = Boolean(naiveAccepted && !correct);
    out.gate_error = Boolean(verdict.ok && !correct);
  }
  if (emit_receipt) {
    out.receipt = await buildRecord({ seq, question, evidence, answer, model_id: model_id || "rag-under-test", prev_hash });
  }
  return out;
}

export async function evaluateToolItem({
  question, tool, args, item_id = null, numeric_keys = [], date_keys = [], literal_keys = [],
  model_id = "agent-under-test", emit_receipt = true, seq = 0, prev_hash = GENESIS,
}) {
  const useGeneric = Boolean(numeric_keys.length || date_keys.length || literal_keys.length) || !BUILTIN_TOOLS.has(tool);
  let verdict;
  if (useGeneric && args && typeof args === "object" && !BUILTIN_TOOLS.has(tool)) {
    verdict = verifyGenericSpans(question, tool, args, numeric_keys, date_keys, literal_keys);
  } else {
    verdict = verifyToolCall(question, tool, args);
  }
  const argsText = JSON.stringify(sortKeysDeep(args));
  const out = {
    kind: "tool", id: item_id, question, tool: verdict.tool, args,
    status: verdict.status, ok: verdict.ok, reroute: verdict.reroute,
    reason: verdict.reason, ungrounded: verdict.ungrounded,
  };
  if (emit_receipt) {
    out.receipt = await buildRecord({
      seq, question, evidence: question, answer: `${tool}:${argsText}`,
      model_id: model_id || "agent-under-test", prev_hash,
    });
  }
  return out;
}

function sortKeysDeep(v) {
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(sortKeysDeep);
  const o = {};
  for (const k of Object.keys(v).sort()) o[k] = sortKeysDeep(v[k]);
  return o;
}

export async function evaluateBatch(items, { mode = "auto", default_model_id = "rag-under-test", emit_receipts = true } = {}) {
  const results = [], receipts = [];
  let seq = 0, prevHash = GENESIS;
  let ragCount = 0, toolCount = 0, certified = 0, refused = 0, caught = 0, goldEval = 0, contErr = 0, gateErr = 0;

  for (let idx = 0; idx < items.length; idx++) {
    const raw = items[idx];
    if (raw === null || typeof raw !== "object") throw new Error(`items[${idx}] must be a JSON object`);
    const itemId = raw.id !== undefined ? raw.id : idx;
    const question = String(raw.question || "");
    const modelId = String(raw.modelId || raw.model_id || default_model_id);
    const isTool = mode === "tool_verify" || (mode === "auto" && "tool" in raw);
    let res;
    if (isTool) {
      toolCount++;
      res = await evaluateToolItem({
        question, tool: String(raw.tool || ""), args: raw.args && typeof raw.args === "object" ? raw.args : {},
        item_id: itemId,
        numeric_keys: raw.numericKeys || raw.numeric_keys || [],
        date_keys: raw.dateKeys || raw.date_keys || [],
        literal_keys: raw.literalKeys || raw.literal_keys || [],
        model_id: modelId, emit_receipt: emit_receipts, seq, prev_hash: prevHash,
      });
    } else {
      ragCount++;
      const hasGold = "gold" in raw;
      res = await evaluateRagItem({
        question, evidence: String(raw.evidence || ""), answer: String(raw.answer || ""),
        item_id: itemId, gold: raw.gold, has_gold: hasGold,
        model_id: modelId, emit_receipt: emit_receipts, seq, prev_hash: prevHash,
      });
      if (res.caught_containment_false_positive) caught++;
      if (hasGold && "containment_error" in res) {
        goldEval++;
        if (res.containment_error) contErr++;
        if (res.gate_error) gateErr++;
      }
    }
    if (res.ok) certified++; else refused++;
    if (emit_receipts && res.receipt) {
      receipts.push(res.receipt);
      prevHash = res.receipt.hash;
      seq++;
    }
    results.push(res);
  }

  const chain = emit_receipts && receipts.length ? await verifyRecords(receipts) : null;
  const summary = {
    total_items: results.length,
    rag_items: ragCount,
    grounded_items: 0,
    tool_items: toolCount,
    certified_count: certified,
    refused_count: refused,
    certification_rate_pct: results.length ? Math.round((1000 * certified) / results.length) / 10 : 0.0,
    caught_containment_false_positives: caught,
    receipt_chain_ok: chain ? chain.ok : null,
    receipt_head_hash: chain ? chain.head_hash : null,
  };
  if (goldEval) {
    summary.gold_evaluated_items = goldEval;
    summary.naive_containment_errors = contErr;
    summary.gate_errors = gateErr;
  }
  return { summary, results, receipts, chain_verification: chain };
}

export async function auditReceiptInput(payload) {
  if (typeof payload === "string") return verifyJsonlText(payload);
  if (Array.isArray(payload)) return verifyRecords(payload);
  return {
    ok: false, records: null, verified_count: 0, first_failing_seq: 0,
    reason: "verify_receipt_chain expects a list of receipt objects or a JSONL string", head_hash: null,
  };
}
