// Clean-up of a model reply before it leaves the Worker. The system prompt
// already asks for all of this; a prompt is a request, and these three steps
// are the guarantee:
//
//   1. A reply that hit the token limit ends in the middle of a sentence.
//      The unfinished tail is dropped, so the reply ends on a full sentence.
//   2. A closing offer of more help ("Czy chciałbyś...", "Let me know if...")
//      is removed. The agent answers the question and stops.
//   3. "Odmówiam" is not a Polish word; the model sometimes writes it for
//      "odmawiam".
//
// Plain text matching, no model call. Each step returns its input unchanged
// when it finds nothing to do, and none of them can empty a reply.

// A full stop after one of these does not end a sentence ("ok. 20-50", "np. kolejki").
const ABBREVIATION_BEFORE_STOP = /(?:^|[\s(„"'])(?:np|ok|tj|tzw|tzn|wg|ul|dr|inż|mgr|vs|approx|m\.in|e\.g|i\.e|m)$/iu;
const CLOSERS = String.raw`(?:["'”»)\]]|\*\*)*`;
const ENDS_WITH_FULL_SENTENCE = new RegExp(String.raw`[.!?…]${CLOSERS}$`, "u");
const LIST_MARKER = /^(?:[-*•]|\d{1,2}[.)])\s+/;

/**
 * Positions right after each sentence that ends inside `text` and is followed
 * by more text. "2.5" has no space after the stop, an abbreviation is listed
 * above, and "ok. dwa" continues in lower case: none of them ends a sentence.
 */
function sentenceEndsInside(text) {
  const ends = [];
  const candidate = new RegExp(String.raw`([.!?…]+)${CLOSERS}(?=\s)`, "gu");
  for (const match of text.matchAll(candidate)) {
    const end = match.index + match[0].length;
    if (/^\.+$/.test(match[1])) {
      const next = text.slice(end).trimStart()[0] || "";
      if (/\p{Ll}/u.test(next)) continue;
      if (match[1] === "." && ABBREVIATION_BEFORE_STOP.test(text.slice(0, match.index))) continue;
    }
    ends.push(end);
  }
  return ends;
}

/** Drops a heading such as "Ryzyka:" that is left with nothing under it. */
function dropDanglingHeading(text) {
  let result = text.trimEnd();
  while (result.endsWith(":") && result.includes("\n")) {
    result = result.slice(0, result.lastIndexOf("\n")).trimEnd();
  }
  return result.endsWith(":") ? "" : result;
}

/**
 * For a reply the model did not finish. Keeps everything up to the last full
 * sentence; an unfinished list item is dropped as a whole. When nothing
 * complete would remain, the text is returned as it is.
 */
export function dropUnfinishedTail(text) {
  const trimmed = text.trimEnd();
  if (!trimmed || ENDS_WITH_FULL_SENTENCE.test(trimmed)) return text;

  const lineStart = trimmed.lastIndexOf("\n") + 1;
  const lastLine = trimmed.slice(lineStart);
  const lastEnd = sentenceEndsInside(lastLine).pop();
  const kept = lastEnd ? trimmed.slice(0, lineStart + lastEnd) : trimmed.slice(0, lineStart);

  return dropDanglingHeading(kept) || text;
}

const OFFER_PATTERNS = [
  // Polish
  /^czy\s+(?:chciał(?:a)?by[śs]|chcesz|chcecie|chcieliby(?:ście)?|mogę|mam|potrzebujesz|potrzebujecie|jest\s+coś)(?!\p{L})/iu,
  /^daj(?:cie)?\s+znać(?!\p{L})/iu,
  /^w\s+razie\s+(?:dodatkowych\s+|dalszych\s+|jakichkolwiek\s+)?pyta[ńn](?!\p{L})/iu,
  /^jeśli\s+(?:masz|macie|chcesz|chcecie|potrzebujesz|potrzebujecie)(?!\p{L}).*(?:pyta|znać|chętnie|pomo[gc]|więcej|szczegół|rozwin|dopyt)/iu,
  /^chętnie\s+(?:odpowiem|pomogę|opowiem|rozwinę|przybliżę|podam|wyjaśnię)(?!\p{L})/iu,
  /^mogę\s+(?:też|również|także|jeszcze)(?!\p{L})/iu,
  /^mogę\s+(?:opowiedzieć|powiedzieć|podać|napisać)\s+(?:więcej|szczegół)/iu,
  /^służę\s+pomocą(?!\p{L})/iu,
  /^będę\s+szczęśliw/iu,
  // English
  /^would\s+you\s+like\b/i,
  /^do\s+you\s+want\b/i,
  /^(?:please\s+)?let\s+me\s+know\b/i,
  /^feel\s+free\s+to\b/i,
  /^if\s+you(?:\s+(?:have|need|want|would\s+like)|['’]d\s+like)\b.*\b(?:questions?|let\s+me\s+know|happy|glad|help|ask|details?|more)\b/i,
  /^is\s+there\s+anything\s+else\b/i,
  /^anything\s+else\b/i,
  /^(?:i\s+would|i\s+am|i['’]d|i['’]m)\s+(?:be\s+)?(?:happy|glad)\s+to\b/i,
  /^happy\s+to\b/i,
  /^should\s+you\s+have\b/i,
  /^(?:don['’]t|do\s+not)\s+hesitate\b/i,
  /^(?:shall|should|can|may)\s+i\b.*\?$/i,
  /^want\s+me\s+to\b/i,
];

const isOffer = (sentence) => {
  const bare = sentence.replace(LIST_MARKER, "").replace(/^\*\*|\*\*$/g, "").trim();
  return OFFER_PATTERNS.some((pattern) => pattern.test(bare));
};

/**
 * Removes a last sentence that offers further help or asks whether the
 * reader wants more. Looks at the last sentence only, a few times over, and
 * stops as soon as it would have to remove the only sentence there is.
 */
export function stripTrailingOffer(text) {
  let result = text;
  for (let round = 0; round < 3; round++) {
    const trimmed = result.trimEnd();
    const lineStart = trimmed.lastIndexOf("\n") + 1;
    const lastEnd = sentenceEndsInside(trimmed.slice(lineStart)).pop() || 0;
    const start = lineStart + lastEnd;
    const head = trimmed.slice(0, start).trimEnd();
    if (!head || !isOffer(trimmed.slice(start).trim())) break;
    result = head;
  }
  return result;
}

export function fixKnownCalques(text) {
  return text.replace(/\b([Oo])dmówiam\b/g, "$1dmawiam");
}

/** `truncated` is true when the model stopped because it ran out of tokens. */
export function polishReply(text, { truncated = false } = {}) {
  const reply = typeof text === "string" ? text : "";
  return fixKnownCalques(stripTrailingOffer(truncated ? dropUnfinishedTail(reply) : reply));
}
