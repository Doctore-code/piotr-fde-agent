import { CHAT_HTML } from "./chat_html.js";
import { OPENAPI_YAML } from "./openapi.js";
import { requireAuth, getBudgetStats } from "./auth.js";
import { answerCvQuestion } from "./core.js";
import { handleMcp } from "./mcp.js";

export { RateLimiter } from "./rate_limiter.js";

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  };
}

function securityHeaders() {
  return {
    "Content-Security-Policy":
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none';",
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders() },
  });
}

const ERROR_STATUS_BY_CODE = {
  invalid_input: 400,
  rate_limiter_unavailable: 503,
  rate_limited: 429,
  model_error: 502,
};

async function handleChat(request, env) {
  const auth = await requireAuth(request, env);
  if (!auth.ok) {
    return jsonResponse({ success: false, error: auth.error }, 401);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ success: false, error: "Nieprawidłowy JSON w ciele żądania." }, 400);
  }

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const result = await answerCvQuestion(env, {
    token: auth.token,
    ip,
    message: body?.message,
    history: body?.history,
  });

  if (!result.ok) {
    const status = ERROR_STATUS_BY_CODE[result.errorCode] || 500;
    return jsonResponse({ success: false, error: result.error }, status);
  }

  return jsonResponse({
    success: true,
    data: { reply: result.reply, flagged: result.flagged },
    meta: result.meta,
  });
}

async function handleAdminStats(request, env) {
  const auth = await requireAuth(request, env, { adminOnly: true });
  if (!auth.ok) {
    return jsonResponse({ success: false, error: auth.error }, 401);
  }
  let stats;
  try {
    stats = await getBudgetStats(env);
  } catch {
    return jsonResponse({ success: false, error: "Usługa limitowania żądań jest tymczasowo niedostępna." }, 503);
  }
  return jsonResponse({
    success: true,
    data: {
      requests_used_today: stats.globalCount,
      daily_limit: stats.globalLimit,
      date_utc: stats.date,
      per_key_counts: stats.perKey,
    },
  });
}

async function handleHealth(request, env) {
  const auth = await requireAuth(request, env);
  if (!auth.ok) {
    return jsonResponse({ success: false, error: auth.error }, 401);
  }
  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers: corsHeaders() });
  }
  return jsonResponse({ success: true, data: { status: "ok" } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders() });
    }

    if (url.pathname === "/" && request.method === "GET") {
      return new Response(CHAT_HTML, {
        headers: { "Content-Type": "text/html; charset=utf-8", ...securityHeaders() },
      });
    }

    // Documentation only - intentionally unauthenticated (no secrets, no data).
    if (url.pathname === "/openapi.yaml" && request.method === "GET") {
      return new Response(OPENAPI_YAML, {
        headers: { "Content-Type": "application/yaml; charset=utf-8", ...corsHeaders() },
      });
    }

    if (url.pathname === "/api/chat" && request.method === "POST") {
      return handleChat(request, env);
    }

    if (url.pathname === "/api/health" && (request.method === "GET" || request.method === "HEAD")) {
      return handleHealth(request, env);
    }

    if (url.pathname === "/api/admin/stats" && request.method === "GET") {
      return handleAdminStats(request, env);
    }

    if (url.pathname === "/mcp" && request.method === "POST") {
      return handleMcp(request, env, corsHeaders());
    }

    return jsonResponse({ success: false, error: "Not found" }, 404);
  },
};
