// Thin client for the RateLimiter Durable Object. Every caller goes through
// these functions, so the wire format lives in exactly one place.

function stub(env) {
  return env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName("global-singleton"));
}

async function call(env, payload) {
  const res = await stub(env).fetch("https://rate-limiter/internal", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`rate limiter responded ${res.status}`);
  return res.json();
}

export function checkAndIncrementBudget(env, keyId, ip) {
  return call(env, { action: "check_and_increment", keyId, ip });
}

export function getBudgetStats(env) {
  return call(env, { action: "stats" });
}

export function registerLoginAttempt(env, ip) {
  return call(env, { action: "login_attempt", ip });
}

export function getContext(env, contextKey) {
  return call(env, { action: "context_get", contextKey });
}

export function appendContext(env, contextKey, messages) {
  return call(env, { action: "context_append", contextKey, messages });
}
