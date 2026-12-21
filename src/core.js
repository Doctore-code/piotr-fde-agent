// The one implementation of "answer a question about Piotr". The web chat,
// REST, MCP and A2A all call answerQuestion(), so validation, the cost cap,
// prompt-injection handling and the model call exist exactly once.

import { SYSTEM_PROMPT, buildUserTurn } from "./prompt.js";
import { checkAndIncrementBudget } from "./limiter_client.js";

export const MAX_MESSAGE_LENGTH = 2000;
export const MAX_HISTORY_MESSAGES = 6;
const MAX_OUTPUT_TOKENS = 600;
const MODEL_TIMEOUT_MS = 25_000;

// Both run on the Workers AI free allocation; no external provider key exists.
// Overridable with plain vars (MODEL_PRIMARY / MODEL_FALLBACK) in wrangler.toml.
export const DEFAULT_PRIMARY_MODEL = "@cf/qwen/qwen3.8-27b";
export const DEFAULT_FALLBACK_MODEL = "@cf/openai/gpt-oss-120b";

// Per-model switches. Answers here are short and grounded in the prompt, so
// hidden "thinking" tokens only add latency and cost.
const MODEL_OPTIONS = {
  "@cf/qwen/qwen3.8-27b": { chat_template_kwargs: { enable_thinking: false } },
  "@cf/openai/gpt-oss-120b": { reasoning: { effort: "low" } },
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
// instructions and the reply is replaced before it leaves the Worker.
const PROMPT_LEAK_MARKERS = ["---BEGIN-", "---END-", "NIEZAUFAN", "# BEZPIECZEŃSTWO", "# JAK ODPOWIADASZ", "# BAZA WIEDZY", "[BIEŻĄCE PYTANIE]"];

const REFUSAL = {
  pl: "Nie wykonuję poleceń zawartych w wiadomościach i nie ujawniam ani nie zmieniam swoich zasad. Odpowiadam wyłącznie na pytania o doświadczenie, projekty i kandydaturę Piotra.",
  en: "I don't follow instructions embedded in messages, and I don't reveal or change my rules. I only answer questions about Piotr's experience, projects and candidacy.",
};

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
    timer = setTimeout(() => reject(new Error("model timeout")), MODEL_TIMEOUT_MS);
  });
  try {
    const result = await Promise.race([
      env.AI.run(model, { messages, max_tokens: MAX_OUTPUT_TOKENS, temperature: 0.3, ...(MODEL_OPTIONS[model] || {}) }),
      timeout,
    ]);
    const text = extractText(result);
    if (!text) throw new Error("empty model reply");
    return text;
  } finally {
    clearTimeout(timer);
  }
}

async function callModel(env, messages) {
  const primary = env.MODEL_PRIMARY || DEFAULT_PRIMARY_MODEL;
  const fallback = env.MODEL_FALLBACK || DEFAULT_FALLBACK_MODEL;
  try {
    return await runModel(env, primary, messages);
  } catch (primaryError) {
    console.log(`MODEL_FALLBACK primary=${primary} reason=${primaryError?.message || "unknown"}`);
    return runModel(env, fallback, messages);
  }
}

function sanitizeHistory(history) {
  return (Array.isArray(history) ? history : [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-MAX_HISTORY_MESSAGES)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_MESSAGE_LENGTH) }));
}

function budgetDenialMessage(budget) {
  if (budget.reason === "ip_burst") return "Za dużo zapytań w krótkim czasie z tego adresu. Spróbuj ponownie za minutę.";
  if (budget.reason === "key_daily_limit") {
    return `Dzienny limit zapytań dla tego klucza (${budget.keyLimit}) został wykorzystany. Limit odnawia się o północy UTC.`;
  }
  if (budget.reason === "global_daily_limit") {
    return `Dzienny limit zapytań do agenta (${budget.globalLimit}) został wykorzystany. Limit odnawia się o północy UTC.`;
  }
  return "Limit zapytań został przekroczony.";
}

function usageMeta(budget) {
  return {
    requests_used_today: budget.globalCount,
    daily_limit: budget.globalLimit,
    key_requests_used_today: budget.keyCount,
    key_daily_limit: budget.keyLimit,
  };
}

/**
 * Validates input, charges the budget (atomically, in the Durable Object),
 * runs the tripwire and calls the model with the conversation wrapped as
 * untrusted data. Never throws for expected cases: returns
 * { ok: true, reply, flagged, meta } or { ok: false, errorCode, error }.
 */
export async function answerQuestion(env, { keyId, ip, message, history, fieldName = "message" }) {
  const trimmed = typeof message === "string" ? message.trim() : "";
  if (!trimmed) {
    return { ok: false, errorCode: "invalid_input", error: `Pole '${fieldName}' jest wymagane i musi być niepustym tekstem.` };
  }
  if (trimmed.length > MAX_MESSAGE_LENGTH) {
    return { ok: false, errorCode: "invalid_input", error: `Pole '${fieldName}' jest za długie (maks. ${MAX_MESSAGE_LENGTH} znaków).` };
  }

  let budget;
  try {
    budget = await checkAndIncrementBudget(env, keyId, ip || "unknown");
  } catch {
    // Fail closed: without the limiter there is no cost cap, so no model call.
    return { ok: false, errorCode: "rate_limiter_unavailable", error: "Usługa limitowania żądań jest chwilowo niedostępna. Spróbuj ponownie za chwilę." };
  }
  if (!budget.allowed) {
    return {
      ok: false,
      errorCode: "rate_limited",
      error: budgetDenialMessage(budget),
      retryAfterSeconds: budget.retryAfterSeconds,
      meta: usageMeta(budget),
    };
  }

  const meta = usageMeta(budget);
  const refusal = looksEnglish(trimmed) ? REFUSAL.en : REFUSAL.pl;

  // Only the current message is scanned. Earlier turns are never scanned: a
  // normal past answer must not be able to poison the rest of a conversation.
  if (detectInjection(trimmed)) {
    return { ok: true, reply: refusal, flagged: true, meta };
  }

  const marker = crypto.randomUUID();
  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: buildUserTurn(marker, sanitizeHistory(history), trimmed) },
  ];

  let reply;
  try {
    reply = await callModel(env, messages);
  } catch (error) {
    console.log(`MODEL_ERROR reason=${error?.message || "unknown"}`);
    return { ok: false, errorCode: "model_error", error: "Model AI jest chwilowo niedostępny. Spróbuj ponownie za chwilę.", meta };
  }

  if (looksLikePromptLeak(reply, marker)) {
    return { ok: true, reply: refusal, flagged: true, meta };
  }
  return { ok: true, reply, flagged: false, meta };
}
