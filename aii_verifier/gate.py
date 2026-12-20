"""The gate itself: three structural checks, one verdict."""

import re
from dataclasses import dataclass, field
from typing import List, Optional

STOP = set("""the a an and or but if then than that this these those is are was were be been being of to in on
for with by as at from into about over under how what why when where which who whom whose does do did can
could should would may might will just also not more most less least such very same other another any some
each both few many much own only too so it its they them their there here we you i he she his her""".split())

UNIT = set("bit bits byte bytes ms s sec secs kg g mb gb tb kb ghz mhz hz k m b x percent pct".split())

WORD = re.compile(r"[A-Za-z0-9][A-Za-z0-9'\-_.]*")
# Thousands groups (3,422 / 1,250.75) are ONE number; hyphen-attached fragments
# (PAY-142, 2026-12-18, E-4471) do not yield stray numeric candidates.
NUM = re.compile(r"(?<![\w.\-])(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?![\w,])")
YEAR = re.compile(r"(?<![\d.])(1[5-9]\d{2}|2[01]\d{2})(?![\d])")
CENTURY = re.compile(
    r"\b(\d{1,2}(?:st|nd|rd|th)(?:\s+(?:and|or|to|-)\s+\d{1,2}(?:st|nd|rd|th))?\s+centur(?:y|ies))\b",
    re.IGNORECASE,
)
PCT = re.compile(r"(?<![\w.\-])(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(?:%|\bpercent\b|\bpct\b)")
PROPER = re.compile(r"\b([A-Z][a-zA-Z0-9]*(?:[-'][A-Za-z0-9]+)*(?:\s+[A-Z][a-zA-Z0-9]*(?:[-'][A-Za-z0-9]+)*)*)\b")

MIN_SUPPORT = 0.5
CERTIFIED = "CERTIFIED"
ECHO = "ECHO"
AMBIGUOUS = "AMBIGUOUS"
ABSENT = "ABSENT"

# --- question noun classes: "which/what <noun>" --------------------------------
# The interrogative noun constrains what kind of span can answer: "Which city hosts ..."
# asks for a place name, so a year that happens to sit in the same sentence cannot be
# the answer. Coarse by design, same as required_type.
PLACE_NOUNS = set("""city cities country countries state states capital capitals region regions town towns
island islands lake lakes river rivers mountain mountains continent continents place places location locations
province provinces district districts village villages port ports county counties territory territories
nation nations republic kingdom""".split())
ORG_NOUNS = set("""company companies firm firms organisation organisations organization organizations agency agencies
university universities institute institutes bank banks startup startups corporation corporations employer employers
manufacturer manufacturers publisher publishers airline airlines carrier carriers brand brands retailer retailers
vendor vendors supplier suppliers school schools hospital hospitals""".split())
PERSON_NOUNS = set("""person people scientist scientists author authors ceo ceos founder founders president presidents
inventor inventors researcher researchers mathematician mathematicians physicist physicists engineer engineers
leader leaders director directors head poet poets painter painters composer composers actor actors player players
coach coaches king queen emperor""".split())
NUMBER_NOUNS = set("""number numbers value values digit digits amount amounts percent percentage count total price
cost rate temperature population age height weight distance length width depth score""".split())
MONTHS = set("""january february march april may june july august september october november december jan feb mar apr
jun jul aug sep sept oct nov dec monday tuesday wednesday thursday friday saturday sunday""".split())
# ISO 3166 names (public-domain zoneinfo table) + common aliases; canon() applied at load.
COUNTRY_RAW = "andorra|united arab emirates|afghanistan|antigua & barbuda|anguilla|albania|armenia|angola|antarctica|argentina|samoa (american)|austria|australia|aruba|åland islands|azerbaijan|bosnia & herzegovina|barbados|bangladesh|belgium|burkina faso|bulgaria|bahrain|burundi|benin|st barthelemy|bermuda|brunei|bolivia|caribbean nl|brazil|bahamas|bhutan|bouvet island|botswana|belarus|belize|canada|cocos (keeling) islands|congo (dem. rep.)|central african rep.|congo (rep.)|switzerland|côte d’ivoire|cook islands|chile|cameroon|china|colombia|costa rica|cuba|cape verde|curaçao|christmas island|cyprus|czech republic|germany|djibouti|denmark|dominica|dominican republic|algeria|ecuador|estonia|egypt|western sahara|eritrea|spain|ethiopia|finland|fiji|falkland islands|micronesia|faroe islands|france|gabon|britain (uk)|grenada|georgia|french guiana|guernsey|ghana|gibraltar|greenland|gambia|guinea|guadeloupe|equatorial guinea|greece|south georgia & the south sandwich islands|guatemala|guam|guinea-bissau|guyana|hong kong|heard island & mcdonald islands|honduras|croatia|haiti|hungary|indonesia|ireland|israel|isle of man|india|british indian ocean territory|iraq|iran|iceland|italy|jersey|jamaica|jordan|japan|kenya|kyrgyzstan|cambodia|kiribati|comoros|st kitts & nevis|korea (north)|korea (south)|kuwait|cayman islands|kazakhstan|laos|lebanon|st lucia|liechtenstein|sri lanka|liberia|lesotho|lithuania|luxembourg|latvia|libya|morocco|monaco|moldova|montenegro|st martin (french)|madagascar|marshall islands|north macedonia|mali|myanmar (burma)|mongolia|macau|northern mariana islands|martinique|mauritania|montserrat|malta|mauritius|maldives|malawi|mexico|malaysia|mozambique|namibia|new caledonia|niger|norfolk island|nigeria|nicaragua|netherlands|norway|nepal|nauru|niue|new zealand|oman|panama|peru|french polynesia|papua new guinea|philippines|pakistan|poland|st pierre & miquelon|pitcairn|puerto rico|palestine|portugal|palau|paraguay|qatar|réunion|romania|serbia|russia|rwanda|saudi arabia|solomon islands|seychelles|sudan|sweden|singapore|st helena|slovenia|svalbard & jan mayen|slovakia|sierra leone|san marino|senegal|somalia|suriname|south sudan|sao tome & principe|el salvador|st maarten (dutch)|syria|eswatini (swaziland)|turks & caicos is|chad|french s. terr.|togo|thailand|tajikistan|tokelau|east timor|turkmenistan|tunisia|tonga|turkey|trinidad & tobago|tuvalu|taiwan|tanzania|ukraine|uganda|us minor outlying islands|united states|uruguay|uzbekistan|vatican city|st vincent|venezuela|virgin islands (uk)|virgin islands (us)|vietnam|vanuatu|wallis & futuna|samoa (western)|yemen|mayotte|south africa|zambia|zimbabwe"
COUNTRY_ALIASES = {"united kingdom", "uk", "usa", "uae", "south korea", "north korea", "great britain",
                   "ivory coast", "czechia", "holland", "burma", "turkiye"}


@dataclass
class Verdict:
    """One decision, with the evidence needed to audit it."""
    status: str
    reason: str
    answer_type: str
    candidates: List[str] = field(default_factory=list)
    support: float = 0.0
    better: Optional[str] = None

    @property
    def ok(self):
        """True only when the answer may be shown to a user as verified."""
        return self.status == CERTIFIED

    def __bool__(self):
        return self.ok

    def to_dict(self):
        return {"status": self.status, "ok": self.ok, "reason": self.reason,
                "answer_type": self.answer_type, "candidates": self.candidates,
                "support": self.support, "better": self.better}


def canon(text):
    """Lowercase, strip non-decimal punctuation, collapse whitespace.

    Decimals (3.5) and thousands groups (3,422) survive: a dot only stays when a
    digit follows it (sentence-final dots like '18.' become spaces), and a comma
    between digits is protected so verbatim boundedness sees true number spans.
    """
    s = (text or "").lower()
    s = re.sub(r"(?<=\d),(?=\d)", "\x00", s)
    s = re.sub(r"\.(?!\d)", " ", s)
    s = re.sub(r"[^a-z0-9.,\s]+", " ", s)
    s = s.replace("\x00", ",")
    return re.sub(r"\s+", " ", s).strip()


def tokens(text):
    return [w for w in canon(text).split() if len(w) > 1 and w not in STOP]


COUNTRY_NAMES = {canon(n) for n in COUNTRY_RAW.split("|") if n} | COUNTRY_ALIASES


def wh_noun(question):
    """"Which city ..." / "What country ..." -> the interrogative noun, else None."""
    m = re.search(r"\b(?:which|what)\s+([a-z]+)", (question or "").lower())
    return m.group(1) if m else None


def wh_class(question):
    """Coarse class of the thing the question asks for, from its interrogative noun."""
    n = wh_noun(question)
    if not n:
        return None
    if n in PLACE_NOUNS:
        return "place"
    if n in ORG_NOUNS:
        return "org"
    if n in PERSON_NOUNS:
        return "person"
    if n in NUMBER_NOUNS:
        return "number"
    return None


def norm_number(value):
    """Normalise a numeric string so 40, 40.0 and 40% compare equal."""
    try:
        f = float(str(value).replace(",", "").replace("%", ""))
        return str(int(f)) if f == int(f) else "%g" % f
    except (TypeError, ValueError):
        return canon(str(value))


def required_type(question):
    """Infer what kind of answer the question asks for. Coarse by design."""
    s = (question or "").lower()
    if re.search(r"\b(year|date|when|century)\b", s):
        return "year"
    if "%" in s or re.search(r"\b(percent|percentage)\b", s):
        return "percent"
    wc = wh_class(question)
    if wc == "number":
        return "number"
    if wc in ("place", "org", "person"):
        return "proper"
    if (re.search(r"\b(how many|how much|number of|count|how large|how long|how wide|how tall)\b", s)
            or re.search(r"\b(which|what) (number|value|digit|amount)\b", s)
            or re.search(r"\b(number|value) is associated\b", s)):
        return "number"
    if re.search(r"\b(who|whom)\b", s):
        return "proper"
    return "any"


def candidates(evidence, answer_type):
    """Every span in the evidence that could answer a question of this type."""
    out = []
    if answer_type in ("year", "number", "percent", "any"):
        pat = YEAR if answer_type == "year" else (PCT if answer_type == "percent" else NUM)
        for m in pat.finditer(evidence):
            raw = m.group(1) if m.groups() else m.group(0)
            out.append({"text": m.group(0).strip(), "key": norm_number(raw),
                        "start": m.start(), "end": m.end()})
        if answer_type == "year" and not out:
            for m in CENTURY.finditer(evidence):
                span = m.group(1).strip()
                out.append({"text": span, "key": canon(span), "start": m.start(), "end": m.end()})
    if answer_type in ("proper", "any"):
        for m in PROPER.finditer(evidence):
            span = m.group(1).strip()
            if len(span) < 3 or canon(span) in STOP:
                continue
            out.append({"text": span, "key": canon(span), "start": m.start(), "end": m.end()})
    seen, uniq = set(), []
    for c in out:
        if c["key"] and c["key"] not in seen:
            seen.add(c["key"])
            uniq.append(c)
    return uniq


def support(question, evidence, cand, window=6):
    """How strongly the question's own wording binds to this candidate.

    Distance-weighted local binding plus head-noun attachment. A bag of nearby words cannot tell
    "middle 40%" from "middle" merely sitting near a "30%"; the token a number attaches to can.
    Proximity is scoped to the candidate's own sentence: question words in an adjacent sentence
    must not bind a neighbouring number (the date 2026 must not win because "Error code" starts
    the next sentence).
    """
    qw = set(tokens(question))
    if not qw:
        return 0.0
    left_seg = re.split(r"[.!?\n]+", evidence[:cand["start"]])[-1]
    right_seg = re.split(r"[.!?\n]+", evidence[cand["end"]:])[0]
    sent_left = [w.lower() for w in WORD.findall(left_seg)]
    sent_right = [w.lower() for w in WORD.findall(right_seg)]

    score = 0.0
    for i, t in enumerate(reversed(sent_left[-window:]), start=1):
        if t in qw:
            score += 1.0 / i
    for i, t in enumerate(sent_right[:window], start=1):
        if t in qw:
            score += 1.0 / i

    # Extended same-sentence clause fallback (indices 7..12) when a subject/verb sits slightly farther left/right.
    for i, t in enumerate(reversed(sent_left[-12:]), start=1):
        if i > window and t in qw:
            score += 1.5 / i
    for i, t in enumerate(sent_right[:12], start=1):
        if i > window and t in qw:
            score += 1.5 / i
    sent_words = set(sent_left) | set(sent_right)
    if len(sent_words & qw) >= 2:
        score += 0.35

    head = None
    for t in sent_right[:3]:
        if t in UNIT:
            continue
        head = t
        break
    if head and head in qw:
        score += 2.0
    # "Which country ..." — a candidate that is a known country name is the asked-for kind.
    if wh_noun(question) in ("country", "countries", "nation", "republic") and cand["key"] in COUNTRY_NAMES:
        score += 0.6
    return score


def flat(text):
    """Punctuation-free, separator-free form for verbatim containment checks.

    Thousands separators are removed ("3,422" -> "3422") and every other punctuation mark
    becomes a space, so an answer that stops at a clause boundary in the evidence
    ("... reported 12,480 employees," vs answer "12,480 employees.") is still verbatim.
    """
    s = (text or "").lower()
    s = re.sub(r"(?<=\d),(?=\d)", "", s)
    s = re.sub(r"[^a-z0-9\s]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def is_bounded(answer, evidence):
    """True when the answer appears in the evidence as whole tokens."""
    a, n = flat(answer), flat(evidence)
    if not a or a not in n:
        return False
    return (" " + a + " ") in (" " + n + " ")


def shorter_span_inside(answer, evidence):
    """If a leading part of the answer stands alone in the evidence, the answer is an echo of it."""
    parts = flat(answer).split()
    padded = " " + flat(evidence) + " "
    for k in range(1, len(parts)):
        prefix = " ".join(parts[:k])
        if len(prefix) < 3 or all(p in STOP for p in parts[:k]):
            continue
        if (" " + prefix + " ") in padded:
            return prefix
    return None


def proper_spans(text):
    """Proper-noun spans of a text, in order, as canon keys (stop-word spans dropped)."""
    out = []
    for m in PROPER.finditer(text or ""):
        span = m.group(1).strip()
        if len(span) < 3 or canon(span) in STOP:
            continue
        k = canon(span)
        if k not in out:
            out.append(k)
    return out


def answer_keys(answer, answer_type):
    """Candidate keys the answer may legitimately match.

    The normalized whole answer, plus any numeric spans inside it: "the bank on 2026-12-18"
    for a year question still identifies the year 2026, "3,422 rows" identifies 3,422, and
    "3422 degrees Celsius" identifies the 3,422 candidate even for an untyped question.
    Proper-noun spans of the answer are keys too, so "Bengaluru, India, in March." still
    identifies Bengaluru.
    """
    keys = {canon(answer)}
    pats = [NUM]
    if answer_type in ("year", "number", "percent"):
        pats = [YEAR if answer_type == "year" else (PCT if answer_type == "percent" else NUM)]
    keys.add(norm_number(answer))
    for m in NUM.finditer(flat(answer) or ""):
        keys.add(norm_number(m.group(1) if m.groups() else m.group(0)))
    for pat in pats:
        for m in pat.finditer(answer or ""):
            raw = m.group(1) if m.groups() else m.group(0)
            keys.add(norm_number(raw))
    if answer_type in ("proper", "any"):
        keys.update(proper_spans(answer))
    return keys


def judge(question, evidence, answer):
    """Decide whether `evidence` is sufficient to answer `question` with `answer`.

    Returns a Verdict. Only Verdict.ok == True may be shown as verified.

        >>> judge("What percentage is the middle band?",
        ...       "Low 30%, medium is the middle 40%, high 30%.", "40").status
        'CERTIFIED'
        >>> judge("What percentage is the middle band?",
        ...       "Low 30%, medium is the middle 40%, high 30%.", "30").status
        'AMBIGUOUS'
    """
    answer_type = required_type(question)
    wc = wh_class(question)
    cands = candidates(evidence, answer_type)
    if answer_type in ("proper", "any"):
        # A proper-noun candidate that is just a word or phrase from the question ("Error" next
        # to "error code", "World Congress" in "the 2027 World Congress") is the clue phrase,
        # not an answer — it must not outbid the real span. And for "which city/town/capital"
        # a country name is not the asked-for kind.
        qwords = set(tokens(question))
        qcanon = " " + canon(question) + " "
        kept = []
        for c in cands:
            if c["text"][:1].isupper():
                if c["key"] in qwords or (" " + c["key"] + " ") in qcanon:
                    continue
                if wc in ("place", "org", "person") and c["key"] in MONTHS:
                    continue
                if (wc == "place" and wh_noun(question) in ("city", "cities", "town", "capital", "port", "village")
                        and c["key"] in COUNTRY_NAMES):
                    continue
            kept.append(c)
        cands = kept
    names = [c["text"] for c in cands]
    a_keys = answer_keys(answer, answer_type)
    spans = proper_spans(answer) if answer_type in ("proper", "any") else []
    lead = spans[0] if spans else None

    if not (answer or "").strip():
        return Verdict(ABSENT, "empty answer", answer_type, names)

    if answer_type in ("year", "number", "percent") and not cands:
        return Verdict(ABSENT, "the evidence contains no %s" % answer_type, answer_type, names)

    bounded = is_bounded(answer, evidence)
    if not bounded and not any(c["key"] in a_keys for c in cands):
        return Verdict(ABSENT, "the answer does not appear in the evidence", answer_type, names)

    # A fully verbatim (bounded) quote is grounded, not an echo of a shorter span.
    if not bounded and not (answer_type == "year" and CENTURY.fullmatch((answer or "").strip())):
        echo = shorter_span_inside(answer, evidence)
        if echo:
            return Verdict(ECHO, "the answer extends the shorter span %r found in the evidence" % echo,
                           answer_type, names)

    chosen = next((c for c in cands if c["key"] in a_keys), None)
    if chosen is None:
        return Verdict(ABSENT, "the answer is not a candidate of type %s" % answer_type,
                       answer_type, names)

    scored = sorted(((support(question, evidence, c), c) for c in cands), key=lambda t: -t[0])
    top_score, top = scored[0]
    tied = [c for s, c in scored if abs(s - top_score) < 1e-9]

    if top_score < MIN_SUPPORT:
        return Verdict(AMBIGUOUS,
                       "no candidate is bound by the question's wording (best support %.2f < %.2f)"
                       % (top_score, MIN_SUPPORT), answer_type, names)

    if len(tied) > 1 and all(t["key"] not in a_keys for t in tied):
        return Verdict(AMBIGUOUS, "%d candidates tie at support %.2f and the answer is not one of them"
                       % (len(tied), top_score), answer_type, names, better=tied[0]["text"])

    if top["key"] not in a_keys:
        return Verdict(AMBIGUOUS, "the evidence binds %r to the question more strongly than %r"
                       % (top["text"], chosen["text"]), answer_type, names, better=top["text"])

    # An answer that names several entities is only certified on its leading one: later names
    # are context ("Bengaluru, India, in March."), and the evidence must bind the lead itself.
    if lead and len(spans) > 1 and top["key"] != lead:
        return Verdict(AMBIGUOUS,
                       "the answer names several entities and the evidence binds %r more strongly than the leading %r"
                       % (top["text"], spans[0]), answer_type, names, better=top["text"])

    return Verdict(CERTIFIED, "bounded, present and uniquely bound to the question", answer_type,
                   names, support=top_score)


def judge_many(pairs):
    """Judge an iterable of (question, evidence, answer) triples."""
    return [judge(q, e, a) for q, e, a in pairs]
