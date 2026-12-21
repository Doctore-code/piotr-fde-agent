// Router. Every route is listed in ROUTES with the methods it accepts, so an
// unknown path is a 404, a known path with the wrong method is a 405, and
// nothing is reachable by accident.

import { OPENAPI_YAML } from "./openapi.js";
import { requireAuth, matchEvaluatorKey, evaluatorAccessExpired, isSameOrigin } from "./auth.js";
import { sessionsConfigured, createSessionToken, sessionCookie, clearedSessionCookie, readSession } from "./session.js";
import { getBudgetStats, registerLoginAttempt } from "./limiter_client.js";
import { answerQuestion } from "./core.js";
import { STRUCTURED_PROFILE } from "./profile.js";
import { handleMcp } from "./mcp.js";
import { handleA2a, buildAgentCard } from "./a2a.js";
import { json, empty, fail, authFailure, clientIp, readJsonBody, pageHeaders, dataHeaders } from "./http.js";

export { RateLimiter } from "./rate_limiter.js";

const MAX_KEY_LENGTH = 200;

const STATUS_BY_ERROR_CODE = {
  invalid_input: 400,
  rate_limited: 429,
  model_error: 502,
  rate_limiter_unavailable: 503,
};

async function handleChat(request, env) {
  const auth = await requireAuth(request, env);
  if (!auth.ok) return authFailure(auth);

  const parsed = await readJsonBody(request);
  if (!parsed.ok) return fail(parsed.status, parsed.errorCode, parsed.error);

  const result = await answerQuestion(env, {
    keyId: auth.keyId,
    ip: clientIp(request),
    message: parsed.body?.message,
    history: parsed.body?.history,
  });

  if (!result.ok) {
    const headers = result.retryAfterSeconds ? { "Retry-After": String(result.retryAfterSeconds) } : {};
    return fail(STATUS_BY_ERROR_CODE[result.errorCode] || 500, result.errorCode, result.error, { headers, meta: result.meta });
  }
  return json({ success: true, data: { reply: result.reply, flagged: result.flagged }, meta: result.meta });
}

async function handleProfile(request, env) {
  const auth = await requireAuth(request, env);
  if (!auth.ok) return authFailure(auth);
  return json({ success: true, data: STRUCTURED_PROFILE });
}

async function handleHealth(request, env) {
  const auth = await requireAuth(request, env);
  if (!auth.ok) return request.method === "HEAD" ? empty(auth.status) : authFailure(auth);
  return request.method === "HEAD" ? empty(200) : json({ success: true, data: { status: "ok" } });
}

async function handleAdminStats(request, env) {
  const auth = await requireAuth(request, env, { adminOnly: true });
  if (!auth.ok) return authFailure(auth);
  try {
    const stats = await getBudgetStats(env);
    return json({
      success: true,
      data: {
        date_utc: stats.date,
        requests_used_today: stats.globalCount,
        daily_limit: stats.globalLimit,
        per_key_daily_limit: stats.keyLimit,
        per_key_counts: stats.perKey,
        neurons_used_today: Math.ceil(stats.neuronsUsed),
        neuron_daily_budget: stats.neuronBudget,
      },
    });
  } catch {
    return fail(503, "rate_limiter_unavailable", "Usługa limitowania żądań jest chwilowo niedostępna.");
  }
}

// Exchanges an access key for a browser session cookie. This is the only
// place the web chat ever sends the key.
async function handleLogin(request, env) {
  if (!sessionsConfigured(env)) {
    return fail(503, "sessions_unavailable", "Logowanie w przeglądarce jest chwilowo niedostępne.");
  }
  if (!isSameOrigin(request)) {
    return fail(403, "forbidden_origin", "Żądanie z innej strony zostało odrzucone.");
  }

  // Every attempt counts, successful or not, before the key is looked at.
  let attempt;
  try {
    attempt = await registerLoginAttempt(env, clientIp(request));
  } catch {
    return fail(503, "rate_limiter_unavailable", "Usługa limitowania żądań jest chwilowo niedostępna.");
  }
  if (!attempt.allowed) {
    return fail(429, "too_many_attempts", "Za dużo prób logowania z tego adresu. Spróbuj ponownie później.", {
      headers: { "Retry-After": String(attempt.retryAfterSeconds) },
    });
  }

  const parsed = await readJsonBody(request);
  if (!parsed.ok) return fail(parsed.status, parsed.errorCode, parsed.error);
  const key = typeof parsed.body?.key === "string" ? parsed.body.key.trim() : "";
  if (!key || key.length > MAX_KEY_LENGTH) {
    return fail(400, "invalid_input", "Pole 'key' jest wymagane.");
  }

  // Only evaluator keys can open a browser session. The admin key cannot:
  // it has no business being typed into a web page.
  const keyId = await matchEvaluatorKey(env, key);
  if (!keyId) return fail(401, "unauthorized", "Nieprawidłowy kod dostępu.");
  if (evaluatorAccessExpired(env)) {
    return fail(401, "access_expired", "Okres dostępu dla oceniających wygasł. Napisz do Piotra: potajallo@gmail.com.");
  }

  const { token, expiresAt } = await createSessionToken(env, keyId);
  return json(
    { success: true, data: { authenticated: true, expires_at: new Date(expiresAt).toISOString() } },
    200,
    { "Set-Cookie": sessionCookie(token) }
  );
}

async function handleSessionStatus(request, env) {
  const session = await readSession(request, env);
  if (!session || evaluatorAccessExpired(env)) {
    return json({ success: true, data: { authenticated: false } });
  }
  let usage = null;
  try {
    const stats = await getBudgetStats(env);
    usage = {
      key_requests_used_today: stats.perKey[session.keyId] || 0,
      key_daily_limit: stats.keyLimit,
      requests_used_today: stats.globalCount,
      daily_limit: stats.globalLimit,
      neurons_used_today: Math.ceil(stats.neuronsUsed),
      neuron_daily_budget: stats.neuronBudget,
    };
  } catch {
    usage = null;
  }
  return json({ success: true, data: { authenticated: true, expires_at: new Date(session.expiresAt).toISOString(), usage } });
}

function handleLogout(request) {
  if (!isSameOrigin(request)) {
    return fail(403, "forbidden_origin", "Żądanie z innej strony zostało odrzucone.");
  }
  return json({ success: true, data: { authenticated: false } }, 200, { "Set-Cookie": clearedSessionCookie() });
}

function handleSession(request, env) {
  if (request.method === "POST") return handleLogin(request, env);
  if (request.method === "DELETE") return handleLogout(request);
  return handleSessionStatus(request, env);
}

// The UI is a set of real static files (public/), served through the ASSETS
// binding so this Worker can attach the security headers itself.
const STATIC_FILES = new Set(["/", "/app.js", "/app.css", "/favicon.svg", "/robots.txt"]);

async function handleStatic(request, env) {
  const asset = await env.ASSETS.fetch(request);
  if (asset.status === 404) return fail(404, "not_found", "Not found");
  const headers = new Headers(asset.headers);
  for (const [name, value] of Object.entries(pageHeaders())) headers.set(name, value);
  headers.set("Cache-Control", "no-cache");
  headers.delete("Access-Control-Allow-Origin");
  return new Response(asset.body, { status: asset.status, headers });
}

function handleOpenApi() {
  return new Response(OPENAPI_YAML, { headers: { "Content-Type": "application/yaml; charset=utf-8", ...dataHeaders() } });
}

function handleAgentCard(request) {
  return json(buildAgentCard(new URL(request.url).origin));
}

// RFC 9116: where to report a security problem.
function handleSecurityTxt(request, env) {
  const configured = Date.parse(env.ACCESS_EXPIRES_AT || "");
  const expires = new Date(Number.isNaN(configured) ? "2027-03-31T23:59:59Z" : configured).toISOString();
  const body = [
    `Contact: mailto:${STRUCTURED_PROFILE.contact_email}`,
    `Expires: ${expires}`,
    "Preferred-Languages: pl, en",
    `Canonical: ${new URL(request.url).origin}/.well-known/security.txt`,
    "",
  ].join("\n");
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8", ...dataHeaders() } });
}

function handleRemovedAccess() {
  return fail(410, "gone", "Ten endpoint został usunięty. Dostęp jest wyłącznie z zaproszenia: klucz z wiadomości e-mail w nagłówku Authorization: Bearer.");
}

const ROUTES = {
  "/api/chat": { POST: handleChat },
  "/api/profile": { GET: handleProfile },
  "/api/session": { GET: handleSession, POST: handleSession, DELETE: handleSession },
  "/api/health": { GET: handleHealth, HEAD: handleHealth },
  "/api/admin/stats": { GET: handleAdminStats },
  "/api/access": { POST: handleRemovedAccess, GET: handleRemovedAccess },
  "/mcp": { POST: handleMcp },
  "/a2a": { POST: handleA2a },
  "/openapi.yaml": { GET: handleOpenApi },
  "/.well-known/agent-card.json": { GET: handleAgentCard },
  "/.well-known/agent.json": { GET: handleAgentCard },
  "/.well-known/security.txt": { GET: handleSecurityTxt },
};

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    try {
      const route = ROUTES[pathname];
      if (route) {
        const handler = route[request.method];
        if (handler) return await handler(request, env);
        const allow = Object.keys(route).join(", ");
        // OPTIONS is answered without any Access-Control-* header, so a
        // cross-origin preflight fails in the browser. That is intended.
        if (request.method === "OPTIONS") return empty(204, { Allow: `${allow}, OPTIONS` });
        return fail(405, "method_not_allowed", `Metoda ${request.method} nie jest obsługiwana dla ${pathname}.`, { headers: { Allow: allow } });
      }

      if (STATIC_FILES.has(pathname)) {
        if (request.method === "GET" || request.method === "HEAD") return await handleStatic(request, env);
        return fail(405, "method_not_allowed", `Metoda ${request.method} nie jest obsługiwana dla ${pathname}.`, { headers: { Allow: "GET, HEAD" } });
      }

      return fail(404, "not_found", "Not found");
    } catch (error) {
      // Details go to Workers Logs only; the caller gets a generic message.
      console.log(`UNHANDLED ${request.method} ${pathname} ${error?.message || "unknown"}`);
      return fail(500, "internal_error", "Wewnętrzny błąd serwera.");
    }
  },
};
