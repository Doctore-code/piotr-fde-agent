import { describe, it, expect } from "vitest";
import { createSessionToken, readSession, SESSION_COOKIE, SESSION_TTL_MS } from "../src/session.js";
import { sha256Hex } from "../src/auth.js";
import { LOGIN_ATTEMPT_LIMIT } from "../src/rate_limiter.js";
import { createTestEnv, authHeader, send, loginCookie, ORIGIN } from "./helpers.js";

const login = (env, key, headers = { Origin: ORIGIN }) => send(env, "/api/session", { method: "POST", headers, body: { key } });
const withCookie = (cookie) => new Request(ORIGIN + "/api/session", { headers: { Cookie: cookie } });

describe("POST /api/session (browser login)", () => {
  it("exchanges a valid key for a hardened cookie that does not contain the key", async () => {
    const env = createTestEnv();
    const res = await login(env, env.DEMO_API_KEY_1);
    expect(res.status).toBe(200);
    const cookie = res.headers.get("Set-Cookie");
    expect(cookie).toMatch(/^__Host-session=v1\./);
    for (const attribute of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/", `Max-Age=${SESSION_TTL_MS / 1000}`]) {
      expect(cookie).toContain(attribute);
    }
    expect(cookie).not.toContain("Domain=");
    expect(cookie).not.toContain(env.DEMO_API_KEY_1);
    expect(JSON.stringify(await res.json())).not.toContain(env.DEMO_API_KEY_1);
  });

  it("rejects a wrong key with 401 and sets no cookie", async () => {
    const env = createTestEnv();
    const res = await login(env, "wrong-key");
    expect(res.status).toBe(401);
    expect(res.headers.get("Set-Cookie")).toBeNull();
  });

  it("does not open a browser session for the admin key", async () => {
    const env = createTestEnv();
    expect((await login(env, env.ADMIN_API_KEY)).status).toBe(401);
  });

  it("rejects cross-site and origin-less login attempts", async () => {
    const env = createTestEnv();
    expect((await login(env, env.DEMO_API_KEY_1, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await login(env, env.DEMO_API_KEY_1, {})).status).toBe(403);
    expect((await login(env, env.DEMO_API_KEY_1, { Origin: ORIGIN, "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
  });

  it("fails closed when SESSION_SECRET is missing or too short", async () => {
    for (const secret of [undefined, "short"]) {
      const env = createTestEnv({ SESSION_SECRET: secret });
      const res = await login(env, env.DEMO_API_KEY_1);
      expect(res.status).toBe(503);
      expect(res.headers.get("Set-Cookie")).toBeNull();
    }
  });

  it("throttles repeated attempts from one IP, even with the right key afterwards", async () => {
    const env = createTestEnv();
    const headers = { Origin: ORIGIN, "CF-Connecting-IP": "9.9.9.9" };
    for (let i = 0; i < LOGIN_ATTEMPT_LIMIT; i++) expect((await login(env, "guess-" + i, headers)).status).toBe(401);
    const blocked = await login(env, env.DEMO_API_KEY_1, headers);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect((await login(env, env.DEMO_API_KEY_1, { Origin: ORIGIN, "CF-Connecting-IP": "8.8.8.8" })).status).toBe(200);
  });

  it("rejects access after the evaluation period", async () => {
    const env = createTestEnv({ ACCESS_EXPIRES_AT: "2020-01-01T00:00:00Z" });
    expect((await login(env, env.DEMO_API_KEY_1)).status).toBe(401);
  });
});

describe("session cookie", () => {
  it("authorizes the chat from the same origin", async () => {
    const env = createTestEnv();
    const cookie = await loginCookie(env);
    const res = await send(env, "/api/chat", { method: "POST", headers: { Cookie: cookie, Origin: ORIGIN }, body: { message: "Kim jest Piotr?" } });
    expect(res.status).toBe(200);
    expect((await res.json()).data.reply).toBe("MOCK_REPLY");
  });

  it("is refused on a cross-site or origin-less POST (CSRF)", async () => {
    const env = createTestEnv();
    const cookie = await loginCookie(env);
    const body = { message: "Kim jest Piotr?" };
    expect((await send(env, "/api/chat", { method: "POST", headers: { Cookie: cookie, Origin: "https://evil.example" }, body })).status).toBe(403);
    expect((await send(env, "/api/chat", { method: "POST", headers: { Cookie: cookie }, body })).status).toBe(403);
    expect(env.AI.run).not.toHaveBeenCalled();
  });

  it("shares the per-key daily budget with the key it was created from", async () => {
    const env = createTestEnv();
    const cookie = await loginCookie(env);
    await send(env, "/api/chat", { method: "POST", headers: { Cookie: cookie, Origin: ORIGIN }, body: { message: "pierwsze" } });
    const res = await send(env, "/api/chat", { method: "POST", headers: authHeader(env.DEMO_API_KEY_1), body: { message: "drugie" } });
    expect((await res.json()).meta.key_requests_used_today).toBe(2);
  });

  it("rejects a tampered signature, a swapped keyId and an expired token", async () => {
    const env = createTestEnv();
    const keyId = await sha256Hex(env.DEMO_API_KEY_1);
    const { token } = await createSessionToken(env, keyId);
    expect(await readSession(withCookie(`${SESSION_COOKIE}=${token}`), env)).toMatchObject({ keyId });

    const tampered = token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA");
    expect(await readSession(withCookie(`${SESSION_COOKIE}=${tampered}`), env)).toBeNull();

    const otherKeyId = await sha256Hex(env.DEMO_API_KEY_2);
    expect(await readSession(withCookie(`${SESSION_COOKIE}=${token.replace(keyId, otherKeyId)}`), env)).toBeNull();

    const old = await createSessionToken(env, keyId, Date.now() - SESSION_TTL_MS - 1000);
    expect(await readSession(withCookie(`${SESSION_COOKIE}=${old.token}`), env)).toBeNull();

    for (const garbage of ["", "v1.x.y.z", "a.b", "v2." + token.slice(3)]) {
      expect(await readSession(withCookie(`${SESSION_COOKIE}=${garbage}`), env)).toBeNull();
    }
  });

  it("stops working when its key is removed or the signing secret is rotated", async () => {
    const env = createTestEnv();
    const cookie = await loginCookie(env);
    expect(await readSession(withCookie(cookie), { ...env, DEMO_API_KEY_1: "rotated-key" })).toBeNull();
    expect(await readSession(withCookie(cookie), { ...env, SESSION_SECRET: "another-secret-0123456789abcdef-0123456789" })).toBeNull();
  });
});

describe("GET and DELETE /api/session", () => {
  it("reports the state without ever failing", async () => {
    const env = createTestEnv();
    const anonymous = await (await send(env, "/api/session")).json();
    expect(anonymous.data).toEqual({ authenticated: false });

    const cookie = await loginCookie(env);
    const signedIn = await (await send(env, "/api/session", { headers: { Cookie: cookie } })).json();
    expect(signedIn.data.authenticated).toBe(true);
    expect(signedIn.data.usage).toMatchObject({ key_requests_used_today: 0, neurons_used_today: 0, neuron_daily_budget: expect.any(Number) });
  });

  it("logout clears the cookie and requires the same origin", async () => {
    const env = createTestEnv();
    expect((await send(env, "/api/session", { method: "DELETE" })).status).toBe(403);
    const res = await send(env, "/api/session", { method: "DELETE", headers: { Origin: ORIGIN } });
    expect(res.status).toBe(200);
    expect(res.headers.get("Set-Cookie")).toContain("Max-Age=0");
  });
});
