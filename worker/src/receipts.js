// Port of aii_verifier/receipts_core.py — SHA-256 hash-chained audit receipts (WebCrypto).

export const GENESIS = "0".repeat(64);
export const FIELDS = ["seq", "ts", "question_sha256", "evidence_sha256", "answer_sha256", "model_id", "prev_hash", "hash"];
const HEX64 = /^[0-9a-f]{64}$/;
const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

const enc = new TextEncoder();

function stableStringify(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(stableStringify).join(",") + "]";
  const keys = Object.keys(v).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(v[k])).join(",") + "}";
}

export function canonicalBytes(record) {
  const body = {};
  for (const k of Object.keys(record)) if (k !== "hash") body[k] = record[k];
  return enc.encode(stableStringify(body));
}

export async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function recordHash(record) {
  return sha256Hex(canonicalBytes(record));
}

export async function sha256Text(text) {
  return sha256Hex(enc.encode(text || ""));
}

export function utcNowIso() {
  return new Date().toISOString().slice(0, 19) + "Z";
}

export async function buildRecord({ seq, question, evidence, answer, model_id, prev_hash = GENESIS }) {
  if (typeof model_id !== "string" || !model_id.trim()) throw new Error("model_id must be a non-empty string");
  if (typeof prev_hash !== "string" || !HEX64.test(prev_hash)) throw new Error("prev_hash must be 64 lowercase hex characters");
  const record = {
    seq,
    ts: utcNowIso(),
    question_sha256: await sha256Text(question),
    evidence_sha256: await sha256Text(evidence),
    answer_sha256: await sha256Text(answer),
    model_id,
    prev_hash,
  };
  record.hash = await recordHash(record);
  return record;
}

function isRealUtc(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return false;
  return d.toISOString().slice(0, 19) + "Z" === ts;
}

export async function validateRecord(record, expectedSeq, expectedPrev) {
  const fail = (reason) => { const e = new Error(reason); e.seq = expectedSeq; e.reason = reason; throw e; };
  if (record === null || typeof record !== "object" || Array.isArray(record)) fail("record is not a JSON object");
  const missing = FIELDS.filter((f) => !(f in record));
  const unexpected = Object.keys(record).filter((k) => !FIELDS.includes(k)).sort();
  if (missing.length || unexpected.length)
    fail(`wrong keys: missing=[${missing.map((x) => `'${x}'`).join(", ")}] unexpected=[${unexpected.map((x) => `'${x}'`).join(", ")}]`);
  const storedSeq = record.seq;
  if (typeof storedSeq !== "number" || !Number.isInteger(storedSeq)) fail("seq is not an integer");
  if (storedSeq !== expectedSeq)
    fail(`seq mismatch: expected ${expectedSeq}, found ${storedSeq} (record out of order, duplicated, or deleted above)`);
  if (typeof record.prev_hash !== "string" || record.prev_hash !== expectedPrev) {
    if (expectedSeq === 0) fail(`prev_hash is not the 64-zero genesis value: found ${JSON.stringify(record.prev_hash)}`);
    fail(`prev_hash does not match previous record hash (expected ${expectedPrev}, found ${JSON.stringify(record.prev_hash)})`);
  }
  if (typeof record.ts !== "string" || !TS_RE.test(record.ts)) fail(`ts is not ISO-8601 UTC YYYY-MM-DDTHH:MM:SSZ: found ${JSON.stringify(record.ts)}`);
  if (!isRealUtc(record.ts)) fail(`ts is not a real UTC time: found ${JSON.stringify(record.ts)}`);
  for (const field of ["question_sha256", "evidence_sha256", "answer_sha256"]) {
    if (typeof record[field] !== "string" || !HEX64.test(record[field]))
      fail(`${field} is not 64 lowercase hex characters: found ${JSON.stringify(record[field])}`);
  }
  if (typeof record.model_id !== "string" || !record.model_id.trim()) fail("model_id is not a non-empty string");
  if (typeof record.hash !== "string" || !HEX64.test(record.hash))
    fail(`hash is not 64 lowercase hex characters: found ${JSON.stringify(record.hash)}`);
  const recomputed = await recordHash(record);
  if (recomputed !== record.hash) fail(`hash mismatch: stored ${record.hash}, recomputed ${recomputed} (record content altered)`);
}

export async function verifyRecords(records) {
  let expectedPrev = GENESIS;
  let lastHash = null;
  for (let offset = 0; offset < records.length; offset++) {
    const record = records[offset];
    try {
      await validateRecord(record, offset, expectedPrev);
    } catch (exc) {
      return { ok: false, records: records.length, verified_count: offset, first_failing_seq: offset, reason: exc.reason, head_hash: lastHash };
    }
    expectedPrev = record.hash;
    lastHash = expectedPrev;
  }
  return { ok: true, records: records.length, verified_count: records.length, first_failing_seq: null, reason: "hash chain intact", head_hash: lastHash || GENESIS };
}

export async function verifyJsonlText(rawJsonl) {
  const records = [];
  const lines = (rawJsonl || "").split("\n");
  for (let idx = 0; idx < lines.length; idx++) {
    const stripped = lines[idx].trim();
    if (!stripped) continue;
    try {
      records.push(JSON.parse(stripped));
    } catch (exc) {
      return { ok: false, records: null, verified_count: records.length, first_failing_seq: idx, reason: `line ${idx + 1} is not valid JSON: ${exc.message}`, head_hash: records.length && typeof records[records.length - 1] === "object" ? records[records.length - 1].hash : null };
    }
  }
  return verifyRecords(records);
}
