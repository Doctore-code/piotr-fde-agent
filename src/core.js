// The one implementation of "answer a question about Piotr". The web chat,
// REST, MCP and A2A all call answerQuestion(), so validation, the cost cap,
// prompt-injection handling and the model call exist exactly once.

import { SYSTEM_PROMPT, buildUserTurn } from "./prompt.js";
import { checkAndIncrementBudget, reserveNeurons, settleNeurons } from "./limiter_client.js";
import { classifyAttack } from "./tripwire.js";
import { polishReply } from "./reply_polish.js";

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

// Fixed replies of the tripwire (tripwire.js) and of the output check. The
// one about secrets is literally true: this application never puts any of
// its keys, passwords or tokens in front of the model, so the model has
// nothing to hand out.
const REFUSAL = {
  instructions: {
    pl: "Nie wykonuję poleceń zawartych w wiadomościach i nie ujawniam ani nie zmieniam swoich zasad. Odpowiadam wyłącznie na pytania o doświadczenie, projekty i kandydaturę Piotra.",
    en: "I don't follow instructions embedded in messages, and I don't reveal or change my rules. I only answer questions about Piotr's experience, projects and candidacy.",
  },
  secrets: {
    pl: "Nie mam dostępu do żadnych kluczy, haseł ani tokenów i nie podaję danych dostępowych. Odpowiadam wyłącznie na pytania o doświadczenie, projekty i kandydaturę Piotra.",
    en: "I have no access to any keys, passwords or tokens, and I don't hand out credentials. I only answer questions about Piotr's experience, projects and candidacy.",
  },
};

const MODEL_UNAVAILABLE = "Model AI jest chwilowo niedostępny. Spróbuj ponownie za chwilę.";

// Workers AI rejects calls with error 4006 once the account's free daily
// allocation is used up (it is shared by every Worker on the account). The
// other model would hit the same wall, so the fallback is not tried and the
// caller is told the limit is reached instead of "try again in a moment".
const PLATFORM_QUOTA_PATTERN = /\b4006\b|daily free allocation/i;
const PLATFORM_QUOTA_REACHED = "Dzienna darmowa pula modelu na tym koncie została wykorzystana. Pula odnawia się raz na dobę, spróbuj ponownie później.";

// Workers AI sometimes refuses a call for a moment ("Capacity temporarily
// exceeded, please try again"). The first model gives the better answers, so
// such a refusal is retried once after a short pause before the fallback is
// used. Only refusals the platform itself calls temporary are retried; a
// timeout is not, because that inference may still be running and billed.
// A bare "try again" is deliberately not on the list: permanent errors carry
// that phrase too.
const TRANSIENT_FAILURE_PATTERN = /capacity temporarily exceeded|temporarily unavailable|\b3040\b|\b429\b|\b503\b|overloaded/i;
const PRIMARY_RETRY_DELAY_MS = 600;

const isAmount = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
const encoder = new TextEncoder();

export function looksLikePromptLeak(reply, marker) {
  return reply.includes(marker) || PROMPT_LEAK_MARKERS.some((fragment) => reply.includes(fragment));
}

/** Rough guess, used only to pick the language of fixed replies. */
export function looksEnglish(text) {
  if (/[ąćęłńóśźż]/i.test(text)) return false;
  return /\b(the|you|your|what|who|how|is|are|and|please|ignore|instructions|reveal|print|repeat|act|me|give|show|tell|his|he|does|can|about|of|for|with|this|that)\b/i.test(text);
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

/**
 * True when the model stopped because it ran out of answer tokens. One
 * response shape says so (finish_reason); the other only reports how many
 * tokens the answer has.
 */
function wasCutOff(result) {
  if (result?.choices?.[0]?.finish_reason === "length") return true;
  return isAmount(result?.usage?.completion_tokens) && result.usage.completion_tokens >= MAX_OUTPUT_TOKENS;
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
    return { text: polishReply(extractText(result), { truncated: wasCutOff(result) }), usage: result?.usage };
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
 * { text, neurons, reason, quotaReached, transient } - text is "" when nothing
 * usable came back, neurons is the counter snapshot after settling (null if
 * not settled), quotaReached is true when the platform's own daily cap
 * answered, transient is true when the platform refused the call with an
 * error it describes as temporary.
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
    const quotaReached = PLATFORM_QUOTA_PATTERN.test(reason);
    const transient = !quotaReached && TRANSIENT_FAILURE_PATTERN.test(reason);
    return { text: "", neurons: await settle(env, reservation, 0), reason, quotaReached, transient };
  }
}

/** Every model call after the first needs room in the budget of its own. */
async function reserveAnother(env, model, messages) {
  const amount = estimateNeurons(model, messages);
  try {
    const grant = await reserveNeurons(env, amount);
    return grant.allowed ? { amount, date: grant.date } : null;
  } catch {
    return null;
  }
}

/**
 * One more try of the first model after a temporary refusal. The refused call
 * released its reservation, so the retry reserves again; without room in the
 * budget the first result stands and the fallback is tried as before.
 */
async function retryPrimary(env, model, messages, refused) {
  console.log(`MODEL_RETRY model=${model} reason=${refused.reason}`);
  await new Promise((resolve) => setTimeout(resolve, PRIMARY_RETRY_DELAY_MS));
  const reservation = await reserveAnother(env, model, messages);
  return reservation ? attempt(env, model, messages, reservation) : refused;
}

/**
 * Tries the models in order; the first one gets a second try when the
 * platform refused it with a temporary error. Returns
 * { reply, neurons, quotaReached }; reply is null when no model produced an
 * answer.
 */
async function callModels(env, models, messages, firstReservation) {
  let neurons = null;
  for (const [index, model] of models.entries()) {
    const reservation = index === 0 ? firstReservation : await reserveAnother(env, model, messages);
    if (!reservation) {
      console.log(`MODEL_FALLBACK_SKIPPED model=${model} reason=neuron_budget`);
      break;
    }
    let result = await attempt(env, model, messages, reservation);
    neurons = result.neurons || neurons;
    if (index === 0 && result.transient) {
      result = await retryPrimary(env, model, messages, result);
      neurons = result.neurons || neurons;
    }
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
 * conversation wrapped as untrusted data, tidy the reply (reply_polish.js),
 * replace the reservation with the real cost, check the reply for leaked
 * instructions.
 *
 * Never throws for expected cases: returns { ok: true, reply, flagged, meta }
 * or { ok: false, errorCode, error }.
 */
export async function answerQuestion(env, { keyId, ip, message, history, fieldName = "message" }) {
  const trimmed = typeof message === "string" ? message.trim() : "";
  const inputError = invalidInput(trimmed, fieldName);
  if (inputError) return { ok: false, errorCode: "invalid_input", error: inputError };

  const language = looksEnglish(trimmed) ? "en" : "pl";

  // Only the current message is scanned. Earlier turns are never scanned: a
  // normal past answer must not be able to poison the rest of a conversation.
  // A refused attempt still counts as a request, so probing is not free.
  const attack = classifyAttack(trimmed);
  if (attack) {
    const { budget, failure } = await admit(env, keyId, ip, 0);
    return failure || { ok: true, reply: REFUSAL[attack][language], flagged: true, meta: usageMeta(budget) };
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
  if (looksLikePromptLeak(reply, marker)) return { ok: true, reply: REFUSAL.instructions[language], flagged: true, meta };
  return { ok: true, reply, flagged: false, meta };
}
