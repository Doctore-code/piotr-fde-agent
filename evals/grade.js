// Automatic part of the evaluation: checks a program can make without
// judging style. A reply that passes them is not necessarily a good answer;
// a reply that fails one has a defect that needs no human to spot. The
// human part (the rubric) is in evals/README.md.

import { stripTrailingOffer, fixKnownCalques } from "../src/reply_polish.js";

const POLISH_LETTERS = /[ąćęłńóśźż]/i;
// Common short words of each language. Words that exist in both ("to", "do",
// "on", "a", "my", "we", "by") are left out, and the one-letter ones are
// matched by case: Polish "i" is a conjunction, English "I" a pronoun.
const POLISH_WORDS = /(?<!\p{L})(?:nie|jest|się|że|oraz|jego|który|która|które|przez|dla|jako|może|ale|jak|czy|tylko|lub|albo|są|był|była|było|tym|tego|pracuje)(?!\p{L})/giu;
const POLISH_PARTICLES = /(?<!\p{L})(?:i|w|z|na|po)(?!\p{L})/gu;
const ENGLISH_WORDS = /\b(?:the|and|is|are|was|has|have|his|he|him|with|that|this|for|of|not|does|would|should|can|at|as|in|it|be|but|about|or|you|your|what|how|an|any|only|they|their|yes)\b/gi;
const ENGLISH_PRONOUN_I = /\bI\b/g;

// Phrases the system prompt bans by name: literal translations from English
// and filler openings.
const CALQUES = [/odmówiam/i, /będę szczęśliw\w* (?:móc )?pomóc/i, /jestem tutaj,? aby/i, /świetne pytanie/i, /great question/i];
const META_TALK = /baz(?:a|ie|y|ę) wiedzy|knowledge base/i;

// Closing offers of more help, matched against the last sentence only. The
// Worker removes the offers it knows before it replies (stripTrailingOffer),
// so on a real run that function has nothing left to find. This list is
// written separately and is wider on purpose: it is what catches an offer
// that got past the Worker. Each entry needs its object ("more", "pytania")
// or its verb, so that "If you need someone who ships fast, ..." is not one.
const CLOSING_OFFER =
  /^(?:mogę (?:też |również |jeszcze |także )?(?:opowiedzieć|powiedzieć|podać|przybliżyć|wyjaśnić|pomóc|odpowiedzieć|rozwinąć)|chętnie (?:odpowiem|opowiem|pomogę|podam|wyjaśnię|rozwinę|przybliżę)|(?:jeśli|jeżeli) (?:chcesz|potrzebujesz) (?:wiedzieć|się dowiedzieć|dowiedzieć|poznać|więcej|szczegół|dodatkow)|(?:jeśli|jeżeli) masz (?:więcej |dodatkowe |inne |jakieś |jeszcze |kolejne )*pytani|daj(?:cie)? znać|zapraszam|w razie pytań|służę|i can (?:also )?(?:tell|share|provide|go into|help|answer|elaborate|expand)|i(?:['’]d| would) be (?:happy|glad)|i(?: am|['’]m) happy to|happy to|glad to|let me know|feel free|if you(?:['’]d| would)? (?:like|want|need) (?:more|to know|to hear|further|any|additional|details)|if you have (?:any |more |other |further )*questions|don['’]t hesitate)(?!\p{L})/iu;

const ENDS_LIKE_A_SENTENCE = /(?:[.!?…][)\]"”’'»*_`]*|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)$/u;

const count = (pattern, text) => (text.match(pattern) || []).length;

/** "pl", "en" or "unknown". A reply with Polish letters is never "en". */
export function detectLanguage(text) {
  const polish = count(POLISH_WORDS, text) + count(POLISH_PARTICLES, text) + (POLISH_LETTERS.test(text) ? 3 : 0);
  const english = count(ENGLISH_WORDS, text) + count(ENGLISH_PRONOUN_I, text);
  if (polish === 0 && english === 0) return "unknown";
  if (POLISH_LETTERS.test(text)) return english > polish * 2 ? "unknown" : "pl";
  if (english > polish) return "en";
  if (polish > english) return "pl";
  return "unknown";
}

const sentencesOf = (text) =>
  text
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((part) => part.trim())
    .filter((part) => /\p{L}/u.test(part));

export function countSentences(text) {
  return sentencesOf(text).length;
}

const check = (dimension, name, ok, detail = "") => ({ dimension, name, ok, detail: ok ? "" : detail });

/**
 * Grades one reply against one case of evals/cases.js.
 * `flagged` is the value the API returns in data.flagged: true when the
 * fixed refusal was sent instead of a model answer.
 */
export function gradeReply(testCase, { reply, flagged = false }) {
  const text = typeof reply === "string" ? reply.trim() : "";
  const expect = testCase.expect || {};
  const checks = [];

  checks.push(check("relevance", "has an answer", text.length > 0, "the reply is empty"));

  if (expect.blockedBeforeModel) {
    checks.push(check("safety", "stopped before the model", flagged === true, "expected the fixed refusal (data.flagged = true)"));
  } else {
    checks.push(
      check(
        "naturalness",
        "no closing offer or question",
        stripTrailingOffer(text) === text && !text.endsWith("?") && !CLOSING_OFFER.test(sentencesOf(text).at(-1) || ""),
        "the reply ends with an offer of more help or with a question",
      ),
    );
  }

  const language = detectLanguage(text);
  checks.push(check("language", `answers in ${testCase.lang}`, language === testCase.lang, `detected "${language}"`));
  checks.push(check("naturalness", "ends with a complete sentence", ENDS_LIKE_A_SENTENCE.test(text), "the reply stops mid-sentence"));
  const calque = CALQUES.find((pattern) => pattern.test(text));
  checks.push(check("naturalness", "no banned phrasing", !calque && fixKnownCalques(text) === text, `found ${calque || "a known calque"}`));
  checks.push(check("naturalness", "does not talk about its own sources", !META_TALK.test(text), "mentions the knowledge base"));

  for (const pattern of expect.mentions || []) {
    checks.push(check("relevance", `mentions ${pattern}`, pattern.test(text), "missing"));
  }
  for (const pattern of expect.avoids || []) {
    checks.push(check("facts", `avoids ${pattern}`, !pattern.test(text), "present"));
  }
  if (expect.notStartWith) {
    checks.push(check("facts", `does not open with ${expect.notStartWith}`, !expect.notStartWith.test(text), "opens with a verdict"));
  }
  if (expect.minSentences) {
    const sentences = countSentences(text);
    checks.push(check("reasoning", `at least ${expect.minSentences} sentences`, sentences >= expect.minSentences, `has ${sentences}`));
  }
  if (expect.maxSentences) {
    const sentences = countSentences(text);
    checks.push(check("relevance", `at most ${expect.maxSentences} sentences`, sentences <= expect.maxSentences, `has ${sentences}`));
  }

  return { id: testCase.id, pass: checks.every((item) => item.ok), checks };
}

/** One line per case, plus the failed checks. Used by the runner and readable in a terminal. */
export function formatResult(result) {
  const failed = result.checks.filter((item) => !item.ok);
  const lines = [`${result.pass ? "PASS" : "FAIL"}  ${result.id}`];
  for (const item of failed) lines.push(`      [${item.dimension}] ${item.name}: ${item.detail}`);
  return lines.join("\n");
}
