// Shared authorization + rate-limit plumbing, used identically by the REST
// API (src/index.js) and the MCP tool server (src/mcp.js), so there is only
// ever one auth/rate-limit code path to audit, not two parallel ones.

// Hashes BOTH sides to a fixed 32-byte SHA-256 digest before comparing, so
// the comparison loop always runs over exactly 32 bytes regardless of how
// long the supplied token or the real key is. That genuinely removes the
// length-dependent timing signal (an equal-length-but-wrong-content compare
// of raw strings would not), at the cost of requireAuth being async now.
export async function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const enc = new TextEncoder();
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const viewA = new Uint8Array(digestA);
  const viewB = new Uint8Array(digestB);
  let result = 0;
  for (let i = 0; i < 32; i++) {
    result |= viewA[i] ^ viewB[i];
  }
  return result === 0;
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

export async function requireAuth(request, env, { adminOnly = false } = {}) {
  const token = extractBearer(request);
  if (!token) {
    return { ok: false, error: "Brak autoryzacji. Wymagany nagłówek: Authorization: Bearer <api_key>." };
  }
  if (adminOnly) {
    if (env.ADMIN_API_KEY && (await timingSafeEqual(token, env.ADMIN_API_KEY))) {
      return { ok: true, role: "admin", token };
    }
    return { ok: false, error: "Nieprawidłowy klucz administracyjny." };
  }
  if (env.ADMIN_API_KEY && (await timingSafeEqual(token, env.ADMIN_API_KEY))) {
    return { ok: true, role: "admin", token };
  }
  const demoKeys = [env.DEMO_API_KEY_1, env.DEMO_API_KEY_2, env.DEMO_API_KEY_3].filter(Boolean);
  for (const key of demoKeys) {
    if (await timingSafeEqual(token, key)) {
      return { ok: true, role: "demo", token };
    }
  }
  return { ok: false, error: "Nieprawidłowy klucz API." };
}

export function getRateLimiterStub(env) {
  const id = env.RATE_LIMITER.idFromName("global-singleton");
  return env.RATE_LIMITER.get(id);
}

export async function checkAndIncrementBudget(env, keyId, ip) {
  const stub = getRateLimiterStub(env);
  const res = await stub.fetch("https://rate-limiter/internal", {
    method: "POST",
    body: JSON.stringify({ action: "check_and_increment", keyId, ip }),
  });
  return res.json();
}

export async function getBudgetStats(env) {
  const stub = getRateLimiterStub(env);
  const res = await stub.fetch("https://rate-limiter/internal", {
    method: "POST",
    body: JSON.stringify({ action: "stats" }),
  });
  return res.json();
}
