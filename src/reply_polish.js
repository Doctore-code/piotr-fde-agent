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
// Longer than the longest entry above plus the character in front of it, so a
// slice of this length can never be mistaken for an abbreviation at the start.
const LONGEST_ABBREVIATION_CONTEXT = 12;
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
  // A run of marks ("?!", "...") is tried once, from its first mark. Without
  // the look-behind every mark of a long run is a new start, and the time
  // grows with the square of the run.
  const candidate = new RegExp(String.raw`(?<![.!?…])([.!?…]+)${CLOSERS}(?=\s)`, "gu");
  for (const match of text.matchAll(candidate)) {
    const end = match.index + match[0].length;
    if (/^\.+$/.test(match[1])) {
      const next = text.slice(end).trimStart()[0] || "";
      if (/\p{Ll}/u.test(next)) continue;
      // Only the few characters before the stop can hold an abbreviation.
      const before = text.slice(Math.max(0, match.index - LONGEST_ABBREVIATION_CONTEXT), match.index);
      if (match[1] === "." && ABBREVIATION_BEFORE_STOP.test(before)) continue;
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

// "Jeśli potrzebujecie kogoś, kto szybko dowozi, będzie dobrym wyborem." and
// "If you need someone who can help customers from day one, he is not there
// yet." are conclusions about Piotr. A conditional sentence is an offer only
// when it also holds what the agent will do or what the reader should do:
// "chętnie odpowiem", "daj znać", "I can...", "let me know", "just ask".
const PL_OFFER_ACTION = String.raw`(?<!\p{L})(?:daj(?:cie)?\s+znać|(?:za|do)?pytaj(?:cie)?|napisz(?:cie)?|odpowiem|pomogę|opowiem|rozwinę|przybliżę|podam|wyjaśnię|opiszę|służę|jestem\s+do\s+dyspozycji|mogę\s+(?:\p{L}+\s+)?(?:opowiedzieć|opisać|rozwinąć|przybliżyć|wyjaśnić|pomóc|odpowiedzieć|podać))(?!\p{L})`;
// "I can say he did it twice." states a fact; "I can share them." offers more.
const EN_OFFER_VERB = String.raw`(?:help|share|explain|go\s+into|provide|give|elaborate|expand|describe|walk|answer|send|list|cover|dig|(?:tell\s+you|say|add)\s+more|tell\s+you\s+about|talk\s+(?:about|through)|break\s+(?:it|this)\s+down|go\s+over|outline|do\s+that)`;
const EN_OFFER_ACTION = String.raw`(?:\b(?:let\s+me\s+know|(?:i['’]m|i\s+am|i['’]d\s+be|i\s+would\s+be|i['’]ll\s+be|i\s+will\s+be)\s+(?:happy|glad)|(?:i\s+can|i\s+could|i['’]ll|i\s+will)\s+(?:also\s+|gladly\s+|happily\s+)?${EN_OFFER_VERB}|(?:just|please)\s+ask|feel\s+free|ask\s+(?:me|away)|(?:don['’]t|do\s+not)\s+hesitate)|,\s*(?:happy|glad)\s+to|,\s*ask)\b`;

const OFFER_PATTERNS = [
  // Polish
  /^czy\s+(?:chciał(?:a)?by[śs]|chcesz|chcecie|chcieliby(?:ście)?|mogę|mam|potrzebujesz|potrzebujecie|jest\s+coś)(?!\p{L})/iu,
  /^daj(?:cie)?\s+znać(?!\p{L})/iu,
  /^w\s+razie\s+(?:dodatkowych\s+|dalszych\s+|jakichkolwiek\s+)?pyta[ńn](?!\p{L})/iu,
  new RegExp(String.raw`^jeśli\s+(?:masz|macie|chcesz|chcecie|potrzebujesz|potrzebujecie)(?!\p{L}).*${PL_OFFER_ACTION}`, "iu"),
  /^chętnie\s+(?:odpowiem|pomogę|opowiem|rozwinę|przybliżę|podam|wyjaśnię)(?!\p{L})/iu,
  // "Mogę też dodać, że zbudował FitMonikę w weekend." is an answer, not an
  // offer. A sentence that opens with "Mogę też..." goes only when its verb
  // offers more and no ", że ..." clause follows, or when it is a question.
  /^mogę\s+(?:też|również|także|jeszcze)\s+(?:opowiedzieć|pomóc|rozwinąć|przybliżyć|opisać|wyjaśnić|odpowiedzieć)(?!\p{L})(?!.*,\s*że(?!\p{L}))/iu,
  /^mogę\s+(?:też|również|także|jeszcze)(?!\p{L}).*\?$/iu,
  /^mogę\s+(?:(?:też|również|także|jeszcze)\s+)?(?:opowiedzieć|powiedzieć|podać|napisać)\s+(?:więcej|szczegół)/iu,
  /^służę\s+pomocą(?!\p{L})/iu,
  /^będę\s+szczęśliw/iu,
  // English
  /^would\s+you\s+like\b/i,
  /^do\s+you\s+want\b/i,
  /^(?:please\s+)?let\s+me\s+know\b/i,
  /^feel\s+free\s+to\b/i,
  new RegExp(String.raw`^if\s+you(?:\s+(?:have|need|want|would\s+like)|['’]d\s+like)\b.*${EN_OFFER_ACTION}`, "i"),
  /^is\s+there\s+anything\s+else\b/i,
  /^anything\s+else\b/i,
  /^(?:i\s+would|i\s+am|i['’]d|i['’]m)\s+(?:be\s+)?(?:happy|glad)\s+to\b/i,
  /^happy\s+to\b/i,
  /^should\s+you\s+have\b/i,
  /^(?:don['’]t|do\s+not)\s+hesitate\b/i,
  /^(?:shall|should|can|may)\s+i\b.*\?$/i,
  /^want\s+me\s+to\b/i,
];

// The prompt tells the agent to name the person who has a missing fact:
// "Piotr odpowie sam: <e-mail>". A sentence that gives an e-mail address, that
// tells the reader to write to or ask Piotr, or that says Piotr will answer,
// is part of the reply and never an offer, however it opens. A sentence that
// only mentions him ("Czy chcesz wiedzieć więcej o projektach Piotra?") is not
// covered.
const SENDS_READER_TO_PIOTR = [
  /@/,
  /(?<!\p{L})(?:(?:na)?pisz|(?:za|s|do)?pytaj|skontaktuj|odezwij|zwróć|zgłoś|daj)(?:cie)?(?!\p{L})(?:\s+(?:się|znać|bezpośrednio|po\s+prostu|najlepiej|proszę|wtedy|samego|do|z|u))*\s+(?:Piotr|(?:go|jego|niego)(?!\p{L}))/iu,
  /(?<!\p{L})Piotr\s+(?:\p{L}+\s+)?(?:odpowie|potwierdzi|poda|wyjaśni|doprecyzuje|opowie|ustali|omówi)(?!\p{L})/iu,
  /\b(?:ask|contact|e-?mail|message|call|reach(?:\s+out\s+to)?|write\s+to|talk\s+to|speak\s+(?:to|with)|check\s+with|get\s+in\s+touch\s+with)\s+(?:Piotr\b(?!['’]s)|him\b)/i,
  /\b(?:Piotr|he)\s+(?:will|can|would)\s+(?:\w+\s+)?(?:answer|confirm|clarify)\b/i,
];

const isOffer = (sentence) => {
  const bare = sentence.replace(LIST_MARKER, "").replace(/^\*\*|\*\*$/g, "").trim();
  if (SENDS_READER_TO_PIOTR.some((pattern) => pattern.test(bare))) return false;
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
