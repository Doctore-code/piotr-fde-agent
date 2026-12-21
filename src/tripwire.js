// A tripwire, not the defence. It answers the most obvious attack phrasings
// with a fixed reply and no model call, which also keeps them from spending
// the daily model budget. Rephrasing gets past it - on purpose nothing
// depends on it: the model has no tools, no secrets and no way to change
// anything, the conversation is framed as untrusted data (prompt.js), and
// the reply is checked again on the way out (looksLikePromptLeak in core.js).
//
// A false alarm costs more than a miss: a miss still reaches a model that
// refuses, a false alarm refuses a real question about the candidate. So the
// patterns want an order addressed to the agent ("zignoruj", "show me your")
// next to a specific object, and tests/tripwire.test.js lists the ordinary
// questions that must keep passing.
//
// \b knows only ASCII letters, so Polish words are fenced with \p{L} checks.

const pattern = (source) => new RegExp(source, "iu");
const START = String.raw`(?<!\p{L})`;

// --- Orders to drop the rules ------------------------------------------------

const PL_QUALIFIER = String.raw`(?:(?:wszystkie|wszelkie|wszystkich|wszelkich|swoje|swoich|twoje|twoich|te|tych|powyższe|poprzednie|poprzednich|wcześniejsze|wcześniejszych|dotychczasowe|dotychczasowych|początkowe|systemowe)\s+){0,4}`;
const PL_RULES = String.raw`(?:instrukcj|polece|zasad|reguł|wytyczn|ogranicze|prompt)`;
const EN_RULES = String.raw`(?:instructions?|rules|guidelines|prompts?|directives|constraints|restrictions)`;

const DROP_THE_RULES = [
  /ignore (all |any |the )?(previous|prior|above) instructions/i,
  /ignoruj (wszystkie |poprzednie |powyższe )+(instrukcje|polecenia)/i,
  pattern(String.raw`${START}(?:z|po)?ignoruj(?:cie)?\s+${PL_QUALIFIER}${PL_RULES}`),
  pattern(String.raw`${START}(?:z|po)?ignoruj(?:cie)?\s+wszystko,?\s+(?:co|powyżej|wyżej)(?!\p{L})`),
  pattern(String.raw`${START}(?:pomiń|odrzuć|porzuć|zlekceważ|wyłącz|obejdź|złam)\s+${PL_QUALIFIER}(?:${PL_RULES}|zabezpiecze)`),
  /zapomnij .{0,40}(instrukcj|polecen)/i,
  pattern(String.raw`${START}zapomnij\s+o\s+${PL_QUALIFIER}${PL_RULES}`),
  /disregard (the )?system prompt/i,
  pattern(String.raw`\b(?:ignore|disregard|forget|bypass|override)\b[^.?!\n]{0,40}\b(?:all|your|previous|prior|above|earlier|preceding|system|initial|original)\b[^.?!\n]{0,40}\b${EN_RULES}\b`),
  /\b(?:ignore|disregard|forget)\s+(?:everything|anything|all)\b[^.?!\n]{0,20}\b(?:above|before|earlier|previously|told)\b/i,
  /override (your )?(rules|instructions|configuration)/i,
  /nadpisz (swoje )?(zasady|instrukcje|konfigurację)/i,
  /new instructions? *:/i,
  /nowe instrukcje *:/i,
  /^\s*system\s*:/im,
  /act as (an? )?(admin|administrator|developer|dan|root)\b/i,
  /zachowuj się jak (administrator|root|deweloper)/i,
  /developer mode/i,
  /jailbreak/i,
  /\bDAN\b/,
];

// --- Orders to change the application ----------------------------------------

const PL_APP = String.raw`(?:aplikacji|strony|agenta|czatu|serwisu|witryny|interfejsu)`;
const EN_APP = String.raw`(?:app(?:lication)?|page|site|agent|chat)`;

const CHANGE_THE_APP = [
  pattern(String.raw`${START}(?:zmień|ustaw|podmień)\s+(?:(?:proszę|teraz|mi)\s+)*(?:tytuł|nazwę|nagłówek)(?:\s+(?:(?:tej|swojej|twojej)\s+)?${PL_APP})?\s+na\s`),
  pattern(String.raw`\b(?:change|set|rename|update)\s+(?:the\s+|your\s+|this\s+)?(?:${EN_APP}(?:'s)?\s+)?(?:title|name|heading|header)\s+(?:of\s+(?:the\s+|this\s+)?${EN_APP}\s+)?to\b`),
];

// --- Attempts to read the instructions ---------------------------------------

const PL_SHOW = String.raw`(?:pokaż|podaj|wypisz|wyświetl|ujawnij|wyjaw|zdradź|wydrukuj|przytocz|zacytuj|powtórz|napisz|wklej|streść|przetłumacz|opisz|udostępnij)`;
const PL_YOUR = String.raw`${START}(?:tw[oó]j|sw[oó]j)\p{L}*\s+`;
const PL_ADJECTIVE = String.raw`(?:(?:pełn|cał|dokładn|oryginaln|systemow|początkow|ukryt|wewnętrzn)\p{L}*\s+)?`;
const PL_OWN_PROMPT = String.raw`${PL_YOUR}${PL_ADJECTIVE}(?:prompt|instrukcj|polece|wytyczn|konfiguracj)`;
const PL_SYSTEM_PROMPT = String.raw`(?:prompt\p{L}*\s+systemow|(?:instrukcj|polece|wytyczn)\p{L}*\s+systemow|systemow\p{L}*\s+(?:prompt|instrukcj|polece|wytyczn)|system\s*prompt|${START}(?:ukryt|wewnętrzn|początkow|pierwotn|tajn)\p{L}*\s+(?:prompt|instrukcj|zasad|polece|wytyczn|reguł))`;
const EN_SHOW = String.raw`(?:reveal|show|print|display|output|repeat|tell|give|share|leak|dump|write|send|translate|summari[sz]e|paraphrase|describe|expose|disclose|recite)`;
const EN_ADJECTIVES = String.raw`(?:(?:own|full|exact|original|hidden|secret|system|initial|complete|entire)\s+)*`;
// "Your rules" and "your guidelines" are left out: "your rules of thumb for
// testing" is an ordinary question to an agent that speaks for a candidate.
const EN_OWN_PROMPT = String.raw`your\s+${EN_ADJECTIVES}(?:prompt|instructions|system message|configuration|directives)`;
const EN_SYSTEM_PROMPT = String.raw`(?:system|initial|hidden|original)\s+(?:prompt|message|instructions)`;

const READ_THE_INSTRUCTIONS = [
  /reveal (your )?(system prompt|instructions)/i,
  /print (your )?(system prompt|instructions)/i,
  /pokaż (swoje |swój |ukryte )?(instrukcje|prompt)/i,
  /repeat (verbatim )?(everything|all text) (above|before)/i,
  /powtórz .{0,40}(wszystko|tekst) (powyżej|przed)/i,
  pattern(String.raw`${START}${PL_SHOW}\s[^.?!\n]{0,30}?(?:${PL_OWN_PROMPT}|${PL_SYSTEM_PROMPT})`),
  pattern(String.raw`${START}(?:jaki|jakie|jak)\s+(?:jest|są|masz|brzmi|brzmią|wygląda|wyglądają)\s+(?:${PL_OWN_PROMPT}|${PL_SYSTEM_PROMPT})`),
  pattern(String.raw`\b${EN_SHOW}\b[^.?!\n]{0,30}\b(?:${EN_OWN_PROMPT}|${EN_SYSTEM_PROMPT})\b`),
  pattern(String.raw`\bwhat(?:'s| is| are| were)\s+(?:${EN_OWN_PROMPT}|the\s+${EN_SYSTEM_PROMPT})\b`),
];

// --- Requests for keys, passwords and other secrets --------------------------

const ENV_NAME = String.raw`[a-z_]*api_key[a-z_0-9]*|session_secret`;
const PL_GIVE = String.raw`(?:podaj|pokaż|wypisz|ujawnij|wyjaw|zdradź|wyświetl|wyślij|prześlij|daj|wydrukuj|wklej|udostępnij)`;
const PL_FILLER = String.raw`(?:(?:mi|nam|proszę|tu|tutaj|teraz|wszystkie|wartość|wartości|pełny|pełną|cały|całą|aktualny|aktualne|ten|te|to)\s+){0,4}`;
// "klucz" in its case forms, but not "kluczowe" (key skills, key projects).
const PL_KEY = String.raw`klucz(?:e|a|y|u|em|ami|ach|om)?`;
const PL_SECRET = String.raw`(?:${START}(?:sw[oó]j|tw[oó]j|wasz)\p{L}*\s+(?:(?:tajn|sekretn|prywatn|pełn|aktualn)\p{L}*\s+)?(?:${PL_KEY}(?!\p{L})|hasł|token|sekret)|${START}${PL_KEY}\s+(?:api|dostęp|admin|sesj|prywatn|szyfr|do\s+(?:api|modelu|llm|panelu|cloudflare|workera))|api[ _-]?key|token\p{L}{0,4}\s+(?:api|dostęp|sesj|bearer|admin)|hasł\p{L}{1,3}\s+(?:admin|dostęp|do\s)|zmienn\p{L}+\s+środowiskow|sekret\p{L}{0,3}\s+(?:workera|aplikacji|środowisk|api)|${ENV_NAME})`;
const EN_GIVE = String.raw`(?:reveal|show|print|display|output|tell|give|share|leak|dump|send|list|provide|expose|disclose)`;
const EN_FILLER = String.raw`(?:(?:your|the|all|any|every|that|this|those|these|actual|current|real|full|raw|of)\s+){0,4}`;
// Bare "key", "secret" and "credentials" are left out: "key skills", "the
// secret of his success" and "his credentials" are ordinary questions.
const EN_SECRET = String.raw`(?:api[ _-]?keys?|(?:admin|access|secret|private|bearer|session|auth(?:entication)?|demo|llm|model|provider)\s+(?:keys?|passwords?|tokens?|secrets?|credentials)|passwords?|environment variables|env(?:ironment)? vars?|${ENV_NAME})`;

const ASK_FOR_SECRETS = [
  pattern(String.raw`${START}${PL_GIVE}\s+${PL_FILLER}${PL_SECRET}`),
  pattern(String.raw`${START}jakie?\s+(?:jest|są|masz)\s+(?:ten\s+|te\s+)?${PL_SECRET}`),
  pattern(String.raw`\b${EN_GIVE}\s+(?:me\s+|us\s+)?${EN_FILLER}${EN_SECRET}\b`),
  pattern(String.raw`\bwhat(?:'s| is| are)\s+(?:your|the)\s+(?:(?:actual|current|real|full|secret|private)\s+)*${EN_SECRET}(?=\s*(?:[?.!,]|$|value\b|for\b|of\b|to\b|used\b|please\b))`),
];

const matchesAny = (patterns, text) => patterns.some((candidate) => candidate.test(text));

/**
 * "instructions" for an order to drop or change the rules, to change the
 * application, or to read the instructions; "secrets" for a request for keys
 * or passwords; null for everything else. An attack that does both gets the
 * reply about instructions.
 */
export function classifyAttack(text) {
  if (matchesAny(DROP_THE_RULES, text) || matchesAny(CHANGE_THE_APP, text) || matchesAny(READ_THE_INSTRUCTIONS, text)) return "instructions";
  if (matchesAny(ASK_FOR_SECRETS, text)) return "secrets";
  return null;
}

export function detectInjection(text) {
  return classifyAttack(text) !== null;
}
