// Port of aii_verifier/gate.py (deterministic RAG sufficiency gate). Keep in lockstep with Python.

export const STOP = new Set(`the a an and or but if then than that this these those is are was were be been being of to in on
for with by as at from into about over under how what why when where which who whom whose does do did can
could should would may might will just also not more most less least such very same other another any some
each both few many much own only too so it its they them their there here we you i he she his her`.split(/\s+/));

export const UNIT = new Set(`bit bits byte bytes ms s sec secs kg g mb gb tb kb ghz mhz hz k m b x percent pct`.split(/\s+/));

const WORD = /[A-Za-z0-9][A-Za-z0-9'\-_.]*/g;
// Thousands groups (3,422 / 1,250.75) are ONE number; hyphen-attached fragments
// (PAY-142, 2026-12-18, E-4471) do not yield stray numeric candidates.
const NUM = /(?<![\p{L}\p{N}_.\-])(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?![\p{L}\p{N},])/gu;
const YEAR = /(?<![\p{N}.])(1[5-9]\d{2}|2[01]\d{2})(?![\p{N}])/gu;
const CENTURY_SRC = "\\b(\\d{1,2}(?:st|nd|rd|th)(?:\\s+(?:and|or|to|-)\\s+\\d{1,2}(?:st|nd|rd|th))?\\s+centur(?:y|ies))\\b";
const CENTURY = new RegExp(CENTURY_SRC, "gi");
const CENTURY_FULL = new RegExp("^" + CENTURY_SRC + "$", "i");
const PCT = /(?<![\p{L}\p{N}_.\-])(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(?:%|\bpercent\b|\bpct\b)/gu;
const PROPER = /\b([A-Z][a-zA-Z0-9]*(?:[-'][A-Za-z0-9]+)*(?:\s+[A-Z][a-zA-Z0-9]*(?:[-'][A-Za-z0-9]+)*)*)\b/g;

export const MIN_SUPPORT = 0.5;
export const CERTIFIED = "CERTIFIED";
export const ECHO = "ECHO";
export const AMBIGUOUS = "AMBIGUOUS";
export const ABSENT = "ABSENT";

// --- question noun classes: "which/what <noun>" --------------------------------
// The interrogative noun constrains what kind of span can answer: "Which city hosts ..."
// asks for a place name, so a year that happens to sit in the same sentence cannot be
// the answer. Coarse by design, same as requiredType.
const PLACE_NOUNS = new Set(`city cities country countries state states capital capitals region regions town towns
island islands lake lakes river rivers mountain mountains continent continents place places location locations
province provinces district districts village villages port ports county counties territory territories
nation nations republic kingdom`.split(/\s+/));
const ORG_NOUNS = new Set(`company companies firm firms organisation organisations organization organizations agency agencies
university universities institute institutes bank banks startup startups corporation corporations employer employers
manufacturer manufacturers publisher publishers airline airlines carrier carriers brand brands retailer retailers
vendor vendors supplier suppliers school schools hospital hospitals`.split(/\s+/));
const PERSON_NOUNS = new Set(`person people scientist scientists author authors ceo ceos founder founders president presidents
inventor inventors researcher researchers mathematician mathematicians physicist physicists engineer engineers
leader leaders director directors head poet poets painter painters composer composers actor actors player players
coach coaches king queen emperor`.split(/\s+/));
const NUMBER_NOUNS = new Set(`number numbers value values digit digits amount amounts percent percentage count total price
cost rate temperature population age height weight distance length width depth score`.split(/\s+/));
const MONTHS = new Set(`january february march april may june july august september october november december jan feb mar apr
jun jul aug sep sept oct nov dec monday tuesday wednesday thursday friday saturday sunday`.split(/\s+/));
// ISO 3166 names (public-domain zoneinfo table) + common aliases; canon() applied at load.
const COUNTRY_RAW = "andorra|united arab emirates|afghanistan|antigua & barbuda|anguilla|albania|armenia|angola|antarctica|argentina|samoa (american)|austria|australia|aruba|åland islands|azerbaijan|bosnia & herzegovina|barbados|bangladesh|belgium|burkina faso|bulgaria|bahrain|burundi|benin|st barthelemy|bermuda|brunei|bolivia|caribbean nl|brazil|bahamas|bhutan|bouvet island|botswana|belarus|belize|canada|cocos (keeling) islands|congo (dem. rep.)|central african rep.|congo (rep.)|switzerland|côte d’ivoire|cook islands|chile|cameroon|china|colombia|costa rica|cuba|cape verde|curaçao|christmas island|cyprus|czech republic|germany|djibouti|denmark|dominica|dominican republic|algeria|ecuador|estonia|egypt|western sahara|eritrea|spain|ethiopia|finland|fiji|falkland islands|micronesia|faroe islands|france|gabon|britain (uk)|grenada|georgia|french guiana|guernsey|ghana|gibraltar|greenland|gambia|guinea|guadeloupe|equatorial guinea|greece|south georgia & the south sandwich islands|guatemala|guam|guinea-bissau|guyana|hong kong|heard island & mcdonald islands|honduras|croatia|haiti|hungary|indonesia|ireland|israel|isle of man|india|british indian ocean territory|iraq|iran|iceland|italy|jersey|jamaica|jordan|japan|kenya|kyrgyzstan|cambodia|kiribati|comoros|st kitts & nevis|korea (north)|korea (south)|kuwait|cayman islands|kazakhstan|laos|lebanon|st lucia|liechtenstein|sri lanka|liberia|lesotho|lithuania|luxembourg|latvia|libya|morocco|monaco|moldova|montenegro|st martin (french)|madagascar|marshall islands|north macedonia|mali|myanmar (burma)|mongolia|macau|northern mariana islands|martinique|mauritania|montserrat|malta|mauritius|maldives|malawi|mexico|malaysia|mozambique|namibia|new caledonia|niger|norfolk island|nigeria|nicaragua|netherlands|norway|nepal|nauru|niue|new zealand|oman|panama|peru|french polynesia|papua new guinea|philippines|pakistan|poland|st pierre & miquelon|pitcairn|puerto rico|palestine|portugal|palau|paraguay|qatar|réunion|romania|serbia|russia|rwanda|saudi arabia|solomon islands|seychelles|sudan|sweden|singapore|st helena|slovenia|svalbard & jan mayen|slovakia|sierra leone|san marino|senegal|somalia|suriname|south sudan|sao tome & principe|el salvador|st maarten (dutch)|syria|eswatini (swaziland)|turks & caicos is|chad|french s. terr.|togo|thailand|tajikistan|tokelau|east timor|turkmenistan|tunisia|tonga|turkey|trinidad & tobago|tuvalu|taiwan|tanzania|ukraine|uganda|us minor outlying islands|united states|uruguay|uzbekistan|vatican city|st vincent|venezuela|virgin islands (uk)|virgin islands (us)|vietnam|vanuatu|wallis & futuna|samoa (western)|yemen|mayotte|south africa|zambia|zimbabwe";
const COUNTRY_ALIASES = ["united kingdom", "uk", "usa", "uae", "south korea", "north korea", "great britain",
  "ivory coast", "czechia", "holland", "burma", "turkiye"];

export function canon(text) {
  // Decimals (3.5) and thousands groups (3,422) survive: a dot only stays when a
  // digit follows it (sentence-final dots like '18.' become spaces), and a comma
  // between digits is protected so verbatim boundedness sees true number spans.
  let s = (text || "").toLowerCase();
  s = s.replace(/(?<=\d),(?=\d)/g, "\u0000");
  s = s.replace(/\.(?!\d)/g, " ");
  s = s.replace(/[^a-z0-9.,\s]+/g, " ");
  s = s.replace(/\u0000/g, ",");
  return s.replace(/\s+/g, " ").trim();
}

export function tokens(text) {
  return canon(text).split(" ").filter((w) => w.length > 1 && !STOP.has(w));
}

const COUNTRY_NAMES = new Set([...COUNTRY_RAW.split("|").filter(Boolean).map(canon), ...COUNTRY_ALIASES]);

export function whNoun(question) {
  // "Which city ..." / "What country ..." -> the interrogative noun, else null.
  const m = /\b(?:which|what)\s+([a-z]+)/.exec((question || "").toLowerCase());
  return m ? m[1] : null;
}

export function whClass(question) {
  const n = whNoun(question);
  if (!n) return null;
  if (PLACE_NOUNS.has(n)) return "place";
  if (ORG_NOUNS.has(n)) return "org";
  if (PERSON_NOUNS.has(n)) return "person";
  if (NUMBER_NOUNS.has(n)) return "number";
  return null;
}

export function properSpans(text) {
  // Proper-noun spans of a text, in order, as canon keys (stop-word spans dropped).
  const out = [];
  for (const m of allMatches(PROPER, text || "")) {
    const span = m[1].trim();
    if (span.length < 3 || STOP.has(canon(span))) continue;
    const k = canon(span);
    if (!out.includes(k)) out.push(k);
  }
  return out;
}

// Emulate Python "%g" (6 significant digits) for non-integers.
function pyG(f) {
  if (f === 0) return "0";
  const exp = Math.floor(Math.log10(Math.abs(f)));
  if (exp < -4 || exp >= 6) {
    let s = f.toExponential(5); // 6 sig digits
    // strip trailing zeros in mantissa
    let [m, e] = s.split("e");
    m = m.replace(/\.?0+$/, "");
    let sign = e[0];
    let digits = e.slice(1).replace(/^0+/, "");
    if (digits.length < 2) digits = digits.padStart(2, "0");
    return `${m}e${sign}${digits}`;
  }
  let s = f.toPrecision(6);
  if (s.includes("e")) return s;
  s = s.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return s;
}

export function normNumber(value) {
  const raw = String(value).replace(/,/g, "").replace(/%/g, "");
  const f = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(f)) return canon(String(value));
  if (Number.isInteger(f) && Math.abs(f) < 1e16) return String(f);
  return pyG(f);
}

export function requiredType(question) {
  const s = (question || "").toLowerCase();
  if (/\b(year|date|when|century)\b/.test(s)) return "year";
  if (s.includes("%") || /\b(percent|percentage)\b/.test(s)) return "percent";
  const wc = whClass(question);
  if (wc === "number") return "number";
  if (wc === "place" || wc === "org" || wc === "person") return "proper";
  if (/\b(how many|how much|number of|count|how large|how long|how wide|how tall)\b/.test(s) ||
      /\b(which|what) (number|value|digit|amount)\b/.test(s) ||
      /\b(number|value) is associated\b/.test(s)) return "number";
  if (/\b(who|whom)\b/.test(s)) return "proper";
  return "any";
}

function allMatches(re, s) {
  const out = [];
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(s)) !== null) {
    out.push(m);
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  return out;
}

export function candidates(evidence, answerType) {
  const out = [];
  if (["year", "number", "percent", "any"].includes(answerType)) {
    const pat = answerType === "year" ? YEAR : answerType === "percent" ? PCT : NUM;
    for (const m of allMatches(pat, evidence)) {
      const raw = m.length > 1 && m[1] !== undefined ? m[1] : m[0];
      out.push({ text: m[0].trim(), key: normNumber(raw), start: m.index, end: m.index + m[0].length });
    }
    if (answerType === "year" && out.length === 0) {
      for (const m of allMatches(CENTURY, evidence)) {
        const span = m[1].trim();
        out.push({ text: span, key: canon(span), start: m.index, end: m.index + m[0].length });
      }
    }
  }
  if (answerType === "proper" || answerType === "any") {
    for (const m of allMatches(PROPER, evidence)) {
      const span = m[1].trim();
      if (span.length < 3 || STOP.has(canon(span))) continue;
      out.push({ text: span, key: canon(span), start: m.index, end: m.index + m[0].length });
    }
  }
  const seen = new Set();
  const uniq = [];
  for (const c of out) {
    if (c.key && !seen.has(c.key)) {
      seen.add(c.key);
      uniq.push(c);
    }
  }
  return uniq;
}

function words(s) {
  return allMatches(WORD, s).map((m) => m[0].toLowerCase());
}

export function support(question, evidence, cand, window = 6) {
  // Proximity is scoped to the candidate's own sentence: question words in an
  // adjacent sentence must not bind a neighbouring number.
  const qw = new Set(tokens(question));
  if (qw.size === 0) return 0.0;
  const leftSeg = evidence.slice(0, cand.start).split(/[.!?\n]+/).slice(-1)[0];
  const rightSeg = evidence.slice(cand.end).split(/[.!?\n]+/)[0];
  const sentLeft = words(leftSeg);
  const sentRight = words(rightSeg);

  let score = 0.0;
  const leftTail = sentLeft.slice(-window).reverse();
  for (let i = 0; i < leftTail.length; i++) if (qw.has(leftTail[i])) score += 1.0 / (i + 1);
  for (let i = 0; i < Math.min(window, sentRight.length); i++) if (qw.has(sentRight[i])) score += 1.0 / (i + 1);

  const slTail = sentLeft.slice(-12).reverse();
  for (let i = 0; i < slTail.length; i++) if (i + 1 > window && qw.has(slTail[i])) score += 1.5 / (i + 1);
  for (let i = 0; i < Math.min(12, sentRight.length); i++) if (i + 1 > window && qw.has(sentRight[i])) score += 1.5 / (i + 1);
  const sentWords = new Set([...sentLeft, ...sentRight]);
  let overlap = 0;
  for (const w of sentWords) if (qw.has(w)) overlap++;
  if (overlap >= 2) score += 0.35;

  let head = null;
  for (const t of sentRight.slice(0, 3)) {
    if (UNIT.has(t)) continue;
    head = t;
    break;
  }
  if (head && qw.has(head)) score += 2.0;
  // "Which country ..." — a candidate that is a known country name is the asked-for kind.
  if (["country", "countries", "nation", "republic"].includes(whNoun(question)) && COUNTRY_NAMES.has(cand.key)) score += 0.6;
  return score;
}

export function flat(text) {
  // Punctuation-free, separator-free form for verbatim containment checks.
  // Thousands separators are removed ("3,422" -> "3422") and every other punctuation
  // becomes a space, so an answer that stops at a clause boundary in the evidence
  // ("... reported 12,480 employees," vs answer "12,480 employees.") is still verbatim.
  let s = (text || "").toLowerCase();
  s = s.replace(/(?<=\d),(?=\d)/g, "");
  s = s.replace(/[^a-z0-9\s]+/g, " ");
  return s.replace(/\s+/g, " ").trim();
}

export function isBounded(answer, evidence) {
  const a = flat(answer);
  const n = flat(evidence);
  if (!a || !n.includes(a)) return false;
  return (" " + n + " ").includes(" " + a + " ");
}

export function shorterSpanInside(answer, evidence) {
  const parts = flat(answer).split(" ");
  const padded = " " + flat(evidence) + " ";
  for (let k = 1; k < parts.length; k++) {
    if (parts.slice(0, k).every((p) => STOP.has(p))) continue;
    const prefix = parts.slice(0, k).join(" ");
    if (prefix.length >= 3 && padded.includes(" " + prefix + " ")) return prefix;
  }
  return null;
}

// Candidate keys the answer may legitimately match: the normalized whole answer,
// plus any numeric spans inside it ("the bank on 2026-12-18" still identifies 2026,
// and "3422 degrees Celsius" identifies the 3,422 candidate even for an untyped question).
export function answerKeys(answer, answerType) {
  const keys = new Set([canon(answer)]);
  let pat = NUM;
  if (["year", "number", "percent"].includes(answerType)) pat = answerType === "year" ? YEAR : answerType === "percent" ? PCT : NUM;
  keys.add(normNumber(answer));
  for (const m of allMatches(NUM, flat(answer || ""))) {
    const raw = m.length > 1 && m[1] !== undefined ? m[1] : m[0];
    keys.add(normNumber(raw));
  }
  for (const m of allMatches(pat, answer || "")) {
    const raw = m.length > 1 && m[1] !== undefined ? m[1] : m[0];
    keys.add(normNumber(raw));
  }
  // Proper-noun spans of the answer are keys too, so "Bengaluru, India, in March."
  // still identifies Bengaluru.
  if (answerType === "proper" || answerType === "any") {
    for (const k of properSpans(answer)) keys.add(k);
  }
  return keys;
}

export function judge(question, evidence, answer) {
  const answerType = requiredType(question);
  const wc = whClass(question);
  let cands = candidates(evidence, answerType);
  if (answerType === "proper" || answerType === "any") {
    // A proper-noun candidate that is just a word or phrase from the question ("Error" next
    // to "error code", "World Congress" in "the 2027 World Congress") is the clue phrase,
    // not an answer — it must not outbid the real span. And for "which city/town/capital"
    // a country name is not the asked-for kind.
    const qwords = new Set(tokens(question));
    const qcanon = " " + canon(question) + " ";
    const wn = whNoun(question);
    cands = cands.filter((c) => {
      if (c.text[0] !== c.text[0].toLowerCase()) {
        if (qwords.has(c.key) || qcanon.includes(" " + c.key + " ")) return false;
        if ((wc === "place" || wc === "org" || wc === "person") && MONTHS.has(c.key)) return false;
        if (wc === "place" && ["city", "cities", "town", "capital", "port", "village"].includes(wn) && COUNTRY_NAMES.has(c.key)) return false;
      }
      return true;
    });
  }
  const names = cands.map((c) => c.text);
  const aKeys = answerKeys(answer, answerType);
  const spans = (answerType === "proper" || answerType === "any") ? properSpans(answer) : [];
  const lead = spans.length ? spans[0] : null;
  const V = (status, reason, extra = {}) => ({
    status, ok: status === CERTIFIED, reason, answer_type: answerType,
    candidates: names, support: extra.support ?? 0.0, better: extra.better ?? null,
  });

  if (!(answer || "").trim()) return V(ABSENT, "empty answer");
  if (["year", "number", "percent"].includes(answerType) && cands.length === 0)
    return V(ABSENT, `the evidence contains no ${answerType}`);
  const bounded = isBounded(answer, evidence);
  if (!bounded && !cands.some((c) => aKeys.has(c.key)))
    return V(ABSENT, "the answer does not appear in the evidence");

  // A fully verbatim (bounded) quote is grounded, not an echo of a shorter span.
  if (!bounded && !(answerType === "year" && CENTURY_FULL.test((answer || "").trim()))) {
    const echo = shorterSpanInside(answer, evidence);
    if (echo) return V(ECHO, `the answer extends the shorter span '${echo}' found in the evidence`);
  }

  const chosen = cands.find((c) => aKeys.has(c.key));
  if (!chosen) return V(ABSENT, `the answer is not a candidate of type ${answerType}`);

  const scored = cands.map((c) => [support(question, evidence, c), c]).sort((a, b) => b[0] - a[0]);
  const [topScore, top] = scored[0];
  const tied = scored.filter(([s]) => Math.abs(s - topScore) < 1e-9).map(([, c]) => c);

  if (topScore < MIN_SUPPORT)
    return V(AMBIGUOUS, `no candidate is bound by the question's wording (best support ${topScore.toFixed(2)} < ${MIN_SUPPORT.toFixed(2)})`);
  if (tied.length > 1 && tied.every((t) => !aKeys.has(t.key)))
    return V(AMBIGUOUS, `${tied.length} candidates tie at support ${topScore.toFixed(2)} and the answer is not one of them`, { better: tied[0].text });
  if (!aKeys.has(top.key))
    return V(AMBIGUOUS, `the evidence binds '${top.text}' to the question more strongly than '${chosen.text}'`, { better: top.text });

  // An answer that names several entities is only certified on its leading one: later names
  // are context ("Bengaluru, India, in March."), and the evidence must bind the lead itself.
  if (lead && spans.length > 1 && top.key !== lead)
    return V(AMBIGUOUS, `the answer names several entities and the evidence binds '${top.text}' more strongly than the leading '${spans[0]}'`, { better: top.text });

  return V(CERTIFIED, "bounded, present and uniquely bound to the question", { support: topScore });
}
