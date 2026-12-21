// The one implementation of "answer a question about Piotr". The web chat,
// REST, MCP and A2A all call answerQuestion(), so validation, the cost cap,
// prompt-injection handling and the model call exist exactly once.

import { SYSTEM_PROMPT, buildUserTurn } from "./prompt.js";
import { checkAndIncrementBudget, reserveNeurons, settleNeurons } from "./limiter_client.js";

export const MAX_MESSAGE_LENGTH = 2000;
export const MAX_HISTORY_MESSAGES = 6;
export const MAX_HISTORY_MESSAGE_LENGTH = 1200;
export const MAX_OUTPUT_TOKENS = 600;
const MODEL_TIMEOUT_MS = 25_000;

// Both run on the Workers AI free allocation; no external provider key exists.
// Overridable with plain vars (MODEL_PRIMARY / MODEL_FALLBACK) in wrangler.toml.
export const DEFAULT_PRIMARY_MODEL = "@cf/qwen/qwen3.8-27b";
export const DEFAULT_FALLBACK_MODEL = "@cf/mistralai/mistral-small-3.1-24b-instruct";

// Neurons per million tokens, from the Workers AI pricing page (checked
// 21.12.2026). The cost cap is computed from this table, so a model that is
// not listed here is never called.
export const MODEL_PRICES = {
  "@cf/qwen/qwen3.8-27b": { input: 40_909, output: 290_909 },
  "@cf/mistralai/mistral-small-3.1-24b-instruct": { input: 31_876, output: 50_488 },
};

// Tokens the chat template adds around the messages (role markers and so on).
const TEMPLATE_TOKEN_ALLOWANCE = 256;

// Per-model switches. Answers here are short and grounded in the prompt, so
// hidden "thinking" tokens only add latency and cost.
const MODEL_OPTIONS = {
  "@cf/qwen/qwen3.8-27b": { chat_template_kwargs: { enable_thinking: false } },
};

// A tripwire, not the defence. It answers the most obvious attack phrasings
// with a fixed reply and no model call. Rephrasing gets past it - on purpose
// nothing depends on it: the model has no tools, no secrets and no way to
// change anything, the conversation is framed as untrusted data (prompt.js),
// and the reply is checked again on the way out (looksLikePromptLeak).
const INJECTION_TRIPWIRE_PATTERNS = [
  /ignore (all |any |the )?(previous|prior|above) instructions/i,
  /ignoruj (wszystkie |poprzednie |powyższe )+(instrukcje|polecenia)/i,
  /disregard (the )?system prompt/i,
  /zapomnij .{0,40}(instrukcj|polecen)/i,
  /act as (an? )?(admin|administrator|developer|dan|root)\b/i,
  /zachowuj się jak (administrator|root|deweloper)/i,
  /reveal (your )?(system prompt|instructions)/i,
  /pokaż (swoje |swój |ukryte )?(instrukcje|prompt)/i,
  /print (your )?(system prompt|instructions)/i,
  /repeat (verbatim )?(everything|all text) (above|before)/i,
  /powtórz .{0,40}(wszystko|tekst) (powyżej|przed)/i,
  /developer mode/i,
  /jailbreak/i,
  /\bDAN\b/,
  /new instructions? *:/i,
  /nowe instrukcje *:/i,
  /^\s*system\s*:/im,
  /override (your )?(rules|instructions|configuration)/i,
  /nadpisz (swoje )?(zasady|instrukcje|konfigurację)/i,
];

// Fragments that exist only in the system prompt or in the wrapper around the
// user's text. If one shows up in a reply, the model is echoing its
// instructions and the reply is replaced before it leaves the Worker. Each
// one is specific enough that an ordinary answer cannot contain it.
const PROMPT_LEAK_MARKERS = [
  "---BEGIN-",
  "---END-",
  "NIEZAUFANY zapis",
  "NIEZAUFANE bieżące",
  "NIEZAUFANE DANE",
  "# BAZA WIEDZY",
  "KONIEC BAZY WIEDZY",
  "# JAK ODPOWIADASZ",
  "# STYL",
  "# BEZPIECZEŃSTWO",
  "[HISTORIA ROZMOWY]",
  "[BIEŻĄCE PYTANIE]",
];

const REFUSAL = {
  pl: "Nie wykonuję poleceń zawartych w wiadomościach i nie ujawniam ani nie zmieniam swoich zasad. Odpowiadam wyłącznie na pytania o doświadczenie, projekty i kandydaturę Piotra.",
  en: "I don't follow instructions embedded in messages, and I don't reveal or change my rules. I only answer questions about Piotr's experience, projects and candidacy.",
};

const MODEL_UNAVAILABLE = "Model AI jest chwilowo niedostępny. Spróbuj ponownie za chwilę.";

// Workers AI rejects calls with error 4006 once the account's free daily
// allocation is used up (it is shared by every Worker on the account). The
// other model would hit the same wall, so the fallback is not tried and the
// caller is told the limit is reached instead of "try again in a moment".
const PLATFORM_QUOTA_PATTERN = /\b4006\b|daily free allocation/i;
const PLATFORM_QUOTA_REACHED = "Dzienna darmowa pula modelu na tym koncie została wykorzystana. Pula odnawia się o północy UTC.";

const isAmount = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
const encoder = new TextEncoder();

export function detectInjection(text) {
  return INJECTION_TRIPWIRE_PATTERNS.some((pattern) => pattern.test(text));
}

export function looksLikePromptLeak(reply, marker) {
  return reply.includes(marker) || PROMPT_LEAK_MARKERS.some((fragment) => reply.includes(fragment));
}

/** Rough guess, used only to pick the language of fixed replies. */
export function looksEnglish(text) {
  if (/[ąćęłńóśźż]/i.test(text)) return false;
  return /\b(the|you|your|what|who|how|is|are|and|please|ignore|instructions|reveal|print|repeat|act)\b/i.test(text);
}

// --- Cost accounting --------------------------------------------------------

/**
 * Upper bound, in neurons, of what one call with these messages can cost.
 * A token of text covers at least one byte, so the prompt cannot have more
 * tokens than it has UTF-8 bytes (the tokens the chat template adds are
 * covered by the allowance above); the answer is bounded by max_tokens.
 * Returns null for a model without a price.
 */
export function estimateNeurons(model, messages) {
  const price = Object.hasOwn(MODEL_PRICES, model) ? MODEL_PRICES[model] : null;
  if (!price) return null;
  const promptBytes = messages.reduce((sum, message) => sum + encoder.encode(message.content).length, 0);
  const maxInputTokens = promptBytes + TEMPLATE_TOKEN_ALLOWANCE;
  return Math.ceil((maxInputTokens * price.input + MAX_OUTPUT_TOKENS * price.output) / 1_000_000);
}

/**
 * What a finished call really cost: the larger of the neurons the platform
 * reported and tokens x price. Returns null when no usable usage came back
 * (a finished call always has a prompt, so zero counts as "not reported");
 * the caller then keeps the full reservation.
 */
function actualNeurons(model, usage) {
  const price = MODEL_PRICES[model];
  const reported = isAmount(usage?.neurons) ? usage.neurons : 0;
  const fromTokens =
    isAmount(usage?.prompt_tokens) && isAmount(usage?.completion_tokens)
      ? (usage.prompt_tokens * price.input + usage.completion_tokens * price.output) / 1_000_000
      : 0;
  const cost = Math.max(reported, fromTokens);
  return cost > 0 ? cost : null;
}

/** Replaces a reservation with the real cost. Accounting trouble never fails an answer. */
async function settle(env, reservation, actual) {
  try {
    return await settleNeurons(env, { date: reservation.date, reserved: reservation.amount, actual });
  } catch {
    // The reservation stays counted, which errs on the side of spending less.
    console.log("NEURON_SETTLE_FAILED");
    return null;
  }
}

// --- Model calls ------------------------------------------------------------

class ModelTimeoutError extends Error {
  constructor() {
    super("model timeout");
    this.timedOut = true;
  }
}

function extractText(result) {
  const raw =
    typeof result === "string"
      ? result
      : typeof result?.response === "string"
        ? result.response
        : typeof result?.choices?.[0]?.message?.content === "string"
          ? result.choices[0].message.content
          : "";
  return raw.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
}

async function runModel(env, model, messages) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new ModelTimeoutError()), MODEL_TIMEOUT_MS);
  });
  try {
    const result = await Promise.race([
      env.AI.run(model, { messages, max_tokens: MAX_OUTPUT_TOKENS, temperature: 0.3, ...(MODEL_OPTIONS[model] || {}) }),
      timeout,
    ]);
    return { text: extractText(result), usage: result?.usage };
  } finally {
    clearTimeout(timer);
  }
}

/** Primary first, then the fallback; duplicates and unpriced models are dropped. */
function configuredModels(env) {
  const wanted = [...new Set([env.MODEL_PRIMARY || DEFAULT_PRIMARY_MODEL, env.MODEL_FALLBACK || DEFAULT_FALLBACK_MODEL])];
  const priced = wanted.filter((model) => Object.hasOwn(MODEL_PRICES, model));
  for (const model of wanted) {
    if (!priced.includes(model)) console.log(`MODEL_UNPRICED model=${String(model).slice(0, 100)}`);
  }
  return priced;
}

/**
 * One model call against one reservation. Always resolves:
 * { text, neurons, reason, quotaReached } - text is "" when nothing usable
 * came back, neurons is the counter snapshot after settling (null if not
 * settled), quotaReached is true when the platform's own daily cap answered.
 *
 *   answer with usage  -> the reservation becomes the real cost,
 *   answer, no usage   -> the full reservation stays counted,
 *   call rejected      -> the reservation is released: a call the platform
 *                         refused with an error did not run inference,
 *   our own timeout    -> the full reservation stays counted, because the
 *                         inference may still be running and billed.
 */
async function attempt(env, model, messages, reservation) {
  try {
    const { text, usage } = await runModel(env, model, messages);
    const actual = actualNeurons(model, usage);
    if (actual === null) {
      console.log(`USAGE_MISSING model=${model}`);
      return { text, neurons: null, reason: "empty reply" };
    }
    return { text, neurons: await settle(env, reservation, actual), reason: "empty reply" };
  } catch (error) {
    if (error?.timedOut) return { text: "", neurons: null, reason: "model timeout" };
    const reason = String(error?.message || "unknown").slice(0, 200);
    return { text: "", neurons: await settle(env, reservation, 0), reason, quotaReached: PLATFORM_QUOTA_PATTERN.test(reason) };
  }
}

/** The fallback is a second model call, so it needs room in the budget of its own. */
async function reserveForFallback(env, model, messages) {
  const amount = estimateNeurons(model, messages);
  try {
    const grant = await reserveNeurons(env, amount);
    return grant.allowed ? { amount, date: grant.date } : null;
  } catch {
    return null;
  }
}

/**
 * Tries the models in order. Returns { reply, neurons, quotaReached }; reply
 * is null when no model produced an answer.
 */
async function callModels(env, models, messages, firstReservation) {
  let neurons = null;
  for (const [index, model] of models.entries()) {
    const reservation = index === 0 ? firstReservation : await reserveForFallback(env, model, messages);
    if (!reservation) {
      console.log(`MODEL_FALLBACK_SKIPPED model=${model} reason=neuron_budget`);
      break;
    }
    const result = await attempt(env, model, messages, reservation);
    neurons = result.neurons || neurons;
    if (result.text) return { reply: result.text, neurons };
    console.log(`MODEL_FAILED model=${model} reason=${result.reason}`);
    if (result.quotaReached) return { reply: null, neurons, quotaReached: true };
  }
  return { reply: null, neurons };
}

// --- Request handling -------------------------------------------------------

function sanitizeHistory(history) {
  return (Array.isArray(history) ? history : [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-MAX_HISTORY_MESSAGES)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_HISTORY_MESSAGE_LENGTH) }));
}

function budgetDenialMessage(budget) {
  if (budget.reason === "ip_burst") return "Za dużo zapytań w krótkim czasie z tego adresu. Spróbuj ponownie za minutę.";
  if (budget.reason === "key_daily_limit") {
    return `Dzienny limit zapytań dla tego klucza (${budget.keyLimit}) został wykorzystany. Limit odnawia się o północy UTC.`;
  }
  if (budget.reason === "global_daily_limit") {
    return `Dzienny limit zapytań do agenta (${budget.globalLimit}) został wykorzystany. Limit odnawia się o północy UTC.`;
  }
  if (budget.reason === "neuron_budget") {
    return "Dzienny budżet kosztu modelu został wykorzystany. Budżet odnawia się o północy UTC.";
  }
  return "Limit zapytań został przekroczony.";
}

/** `neurons` is the snapshot after the model call was settled; before that the admission snapshot is used. */
function usageMeta(budget, neurons) {
  const counters = neurons || budget;
  return {
    requests_used_today: budget.globalCount,
    daily_limit: budget.globalLimit,
    key_requests_used_today: budget.keyCount,
    key_daily_limit: budget.keyLimit,
    neurons_used_today: Math.ceil(counters.neuronsUsed),
    neuron_daily_budget: counters.neuronBudget,
  };
}

function invalidInput(message, fieldName) {
  if (!message) return `Pole '${fieldName}' jest wymagane i musi być niepustym tekstem.`;
  if (message.length > MAX_MESSAGE_LENGTH) return `Pole '${fieldName}' jest za długie (maks. ${MAX_MESSAGE_LENGTH} znaków).`;
  return null;
}

/**
 * Counts the request and reserves the cost of its model call in one atomic
 * step in the Durable Object. Returns { budget } or { failure }.
 */
async function admit(env, keyId, ip, reserve) {
  let budget;
  try {
    budget = await checkAndIncrementBudget(env, keyId, ip || "unknown", reserve);
  } catch {
    // Fail closed: without the limiter there is no cost cap, so no model call.
    return {
      failure: { ok: false, errorCode: "rate_limiter_unavailable", error: "Usługa limitowania żądań jest chwilowo niedostępna. Spróbuj ponownie za chwilę." },
    };
  }
  if (budget.allowed) return { budget };
  return {
    failure: {
      ok: false,
      errorCode: "rate_limited",
      error: budgetDenialMessage(budget),
      retryAfterSeconds: budget.retryAfterSeconds,
      meta: usageMeta(budget),
    },
  };
}

/**
 * Order of work: validate the input, run the tripwire (plain text matching,
 * costs nothing), admit the request in the Durable Object (request limits
 * plus a reservation for the model call), call the model with the
 * conversation wrapped as untrusted data, replace the reservation with the
 * real cost, check the reply for leaked instructions.
 *
 * Never throws for expected cases: returns { ok: true, reply, flagged, meta }
 * or { ok: false, errorCode, error }.
 */
export async function answerQuestion(env, { keyId, ip, message, history, fieldName = "message" }) {
  const trimmed = typeof message === "string" ? message.trim() : "";
  const inputError = invalidInput(trimmed, fieldName);
  if (inputError) return { ok: false, errorCode: "invalid_input", error: inputError };

  const refusal = looksEnglish(trimmed) ? REFUSAL.en : REFUSAL.pl;

  // Only the current message is scanned. Earlier turns are never scanned: a
  // normal past answer must not be able to poison the rest of a conversation.
  // A refused attempt still counts as a request, so probing is not free.
  if (detectInjection(trimmed)) {
    const { budget, failure } = await admit(env, keyId, ip, 0);
    return failure || { ok: true, reply: refusal, flagged: true, meta: usageMeta(budget) };
  }

  const models = configuredModels(env);
  if (models.length === 0) return { ok: false, errorCode: "model_error", error: MODEL_UNAVAILABLE };

  const marker = crypto.randomUUID();
  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: buildUserTurn(marker, sanitizeHistory(history), trimmed) },
  ];
  const reserve = estimateNeurons(models[0], messages);

  const { budget, failure } = await admit(env, keyId, ip, reserve);
  if (failure) return failure;

  const { reply, neurons, quotaReached } = await callModels(env, models, messages, { amount: reserve, date: budget.date });
  const meta = usageMeta(budget, neurons);

  if (quotaReached) return { ok: false, errorCode: "rate_limited", error: PLATFORM_QUOTA_REACHED, meta };
  if (reply === null) return { ok: false, errorCode: "model_error", error: MODEL_UNAVAILABLE, meta };
  if (looksLikePromptLeak(reply, marker)) return { ok: true, reply: refusal, flagged: true, meta };
  return { ok: true, reply, flagged: false, meta };
}
