// Authorization shared by every entry point (web chat, REST, MCP, A2A).
//
// Access is invite-only. There are two ways to prove you were invited:
//   - Authorization: Bearer <access key>   - for programs and agents,
//   - a session cookie                     - for the browser, obtained by
//                                            exchanging the same access key
//                                            once at POST /api/session.
// Nothing here ever hands a key out. Keys are provisioned as Worker secrets
// and delivered to the evaluators out of band (in the e-mail). A key is only
// ever read from the Authorization header or the login request body, never
// from a query string, so it cannot end up in request logs.

import { readSession } from "./session.js";

// Hashes both sides to a fixed 32-byte digest before comparing, so the loop
// always runs over exactly 32 bytes and leaks neither content nor length.
export async function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const enc = new TextEncoder();
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const viewA = new Uint8Array(digestA);
  const viewB = new Uint8Array(digestB);
  let diff = 0;
  for (let i = 0; i < 32; i++) diff |= viewA[i] ^ viewB[i];
  return diff === 0;
}

export function extractBearer(request) {
  const header = request.headers.get("Authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const EVALUATOR_KEY_SLOTS = 6;

/**
 * Evaluator keys currently configured (DEMO_API_KEY_1 .. DEMO_API_KEY_6).
 * The admin key is never one of them: a slot that happens to hold the same
 * value as ADMIN_API_KEY is ignored, so the admin key cannot open the chat.
 */
export function evaluatorKeys(env) {
  return Array.from({ length: EVALUATOR_KEY_SLOTS }, (_, i) => env[`DEMO_API_KEY_${i + 1}`]).filter(
    (key) => typeof key === "string" && key.length > 0 && key !== env.ADMIN_API_KEY
  );
}

/**
 * Evaluator access is time-boxed: ACCESS_EXPIRES_AT (ISO date, plain var in
 * wrangler.toml) closes all evaluator keys and sessions at once. Fails
 * closed: a missing value or one that cannot be parsed counts as expired, so
 * neither a forgotten setting nor a typo can leave access open forever.
 */
export function evaluatorAccessExpired(env, now = Date.now()) {
  if (typeof env.ACCESS_EXPIRES_AT !== "string" || !env.ACCESS_EXPIRES_AT) return true;
  const expiresAt = Date.parse(env.ACCESS_EXPIRES_AT);
  return Number.isNaN(expiresAt) || now > expiresAt;
}

/** Returns the keyId (SHA-256 of the key) when `token` is a valid evaluator key, otherwise null. */
export async function matchEvaluatorKey(env, token) {
  let matched = null;
  // No early exit: every configured key is compared on every call.
  for (const key of evaluatorKeys(env)) {
    if (await timingSafeEqual(token, key)) matched = key;
  }
  return matched ? sha256Hex(matched) : null;
}

const ERRORS = {
  missing: {
    status: 401,
    errorCode: "unauthorized",
    error: "Brak autoryzacji. Wymagany nagłówek 'Authorization: Bearer <klucz dostępu>' albo zalogowana sesja w przeglądarce.",
  },
  invalid: { status: 401, errorCode: "unauthorized", error: "Nieprawidłowy klucz dostępu." },
  expired: { status: 401, errorCode: "access_expired", error: "Okres dostępu dla oceniających wygasł. Napisz do Piotra: potajallo@gmail.com." },
  adminOnly: { status: 401, errorCode: "unauthorized", error: "Nieprawidłowy klucz administracyjny." },
  crossSite: { status: 403, errorCode: "forbidden_origin", error: "Żądanie z innej strony zostało odrzucone." },
};

function deny(kind) {
  return { ok: false, ...ERRORS[kind] };
}

/**
 * A browser attaches the session cookie automatically, so a cookie alone
 * does not prove the request came from our own page. For anything that is
 * not a plain read we also require the Origin header to be our own origin.
 * (The cookie is SameSite=Strict as well; this is the second lock.)
 */
export function isSameOrigin(request) {
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (fetchSite && fetchSite !== "same-origin") return false;
  return origin === new URL(request.url).origin;
}

export async function requireAuth(request, env, { adminOnly = false } = {}) {
  const token = extractBearer(request);

  // Least privilege in both directions: the admin key opens admin routes and
  // nothing else (it cannot ask the model, so it cannot spend the budget and
  // is not affected by the evaluator expiry), and evaluator keys never open
  // an admin route.
  if (adminOnly) {
    if (!token) return deny("missing");
    const isAdmin = Boolean(env.ADMIN_API_KEY) && (await timingSafeEqual(token, env.ADMIN_API_KEY));
    return isAdmin ? { ok: true, role: "admin", via: "bearer", keyId: await sha256Hex(token) } : deny("adminOnly");
  }

  if (token) {
    const keyId = await matchEvaluatorKey(env, token);
    if (!keyId) return deny("invalid");
    if (evaluatorAccessExpired(env)) return deny("expired");
    return { ok: true, role: "evaluator", via: "bearer", keyId };
  }

  const session = await readSession(request, env);
  if (!session) return deny("missing");
  if (evaluatorAccessExpired(env)) return deny("expired");
  const isRead = request.method === "GET" || request.method === "HEAD";
  if (!isRead && !isSameOrigin(request)) return deny("crossSite");
  return { ok: true, role: "evaluator", via: "session", keyId: session.keyId, sessionExpiresAt: session.expiresAt };
}
