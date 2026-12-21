import { describe, it, expect } from "vitest";
import { timingSafeEqual, extractBearer, requireAuth, evaluatorAccessExpired } from "../src/auth.js";
import { createTestEnv, authHeader, send, ORIGIN } from "./helpers.js";

const request = (headers = {}, method = "GET") => new Request(ORIGIN + "/api/health", { method, headers });

describe("timingSafeEqual", () => {
  it("matches identical strings and rejects different content or length", async () => {
    expect(await timingSafeEqual("secret-key", "secret-key")).toBe(true);
    expect(await timingSafeEqual("secret-key", "secret-kex")).toBe(false);
    expect(await timingSafeEqual("short", "a-much-longer-string")).toBe(false);
    expect(await timingSafeEqual(undefined, "x")).toBe(false);
  });
});

describe("extractBearer", () => {
  it("reads the token and ignores other schemes", () => {
    expect(extractBearer(request({ Authorization: "Bearer abc123" }))).toBe("abc123");
    expect(extractBearer(request({ Authorization: "Basic abc123" }))).toBeNull();
    expect(extractBearer(request())).toBeNull();
  });
});

describe("requireAuth", () => {
  it("rejects a request with no credentials", async () => {
    const auth = await requireAuth(request(), createTestEnv());
    expect(auth).toMatchObject({ ok: false, status: 401, errorCode: "unauthorized" });
  });

  it("rejects an unknown key", async () => {
    const auth = await requireAuth(request(authHeader("nope")), createTestEnv());
    expect(auth).toMatchObject({ ok: false, status: 401 });
  });

  it("accepts each evaluator key and gives each its own keyId", async () => {
    const env = createTestEnv();
    const ids = [];
    for (const key of [env.DEMO_API_KEY_1, env.DEMO_API_KEY_2, env.DEMO_API_KEY_3]) {
      const auth = await requireAuth(request(authHeader(key)), env);
      expect(auth).toMatchObject({ ok: true, role: "evaluator", via: "bearer" });
      ids.push(auth.keyId);
    }
    expect(new Set(ids).size).toBe(3);
    expect(ids[0]).toMatch(/^[0-9a-f]{64}$/);
  });

  it("no longer accepts the old shared public key", async () => {
    const env = createTestEnv({ DEMO_API_KEY_PUBLIC: "old-public-key" });
    const auth = await requireAuth(request(authHeader("old-public-key")), env);
    expect(auth.ok).toBe(false);
  });

  it("accepts keys in all six slots and ignores unset ones", async () => {
    const env = createTestEnv({ DEMO_API_KEY_2: undefined, DEMO_API_KEY_4: "test-demo-key-4", DEMO_API_KEY_6: "test-demo-key-6" });
    for (const key of ["test-demo-key-1", "test-demo-key-3", "test-demo-key-4", "test-demo-key-6"]) {
      expect((await requireAuth(request(authHeader(key)), env)).ok, key).toBe(true);
    }
    expect((await requireAuth(request(authHeader("test-demo-key-2")), env)).ok).toBe(false);
    expect((await requireAuth(request(authHeader("test-demo-key-7")), { ...env, DEMO_API_KEY_7: "test-demo-key-7" })).ok).toBe(false);
  });

  it("keeps admin and evaluator keys separate", async () => {
    const env = createTestEnv();
    expect((await requireAuth(request(authHeader(env.DEMO_API_KEY_1)), env, { adminOnly: true })).ok).toBe(false);
    expect(await requireAuth(request(authHeader(env.ADMIN_API_KEY)), env, { adminOnly: true })).toMatchObject({ ok: true, role: "admin" });
    expect((await requireAuth(request(), env, { adminOnly: true })).ok).toBe(false);
  });

  it("the admin key opens the admin route only: not the chat, the profile, MCP or A2A", async () => {
    const env = createTestEnv();
    const headers = authHeader(env.ADMIN_API_KEY);
    expect((await requireAuth(request(headers), env)).ok).toBe(false);
    for (const [path, options] of [
      ["/api/health", {}],
      ["/api/profile", {}],
      ["/api/chat", { method: "POST", body: { message: "Kim jest Piotr?" } }],
      ["/mcp", { method: "POST", body: { jsonrpc: "2.0", id: 1, method: "tools/list" } }],
      ["/a2a", { method: "POST", body: { jsonrpc: "2.0", id: 1, method: "message/send", params: {} } }],
    ]) {
      expect((await send(env, path, { ...options, headers })).status, path).toBe(401);
    }
    expect(env.AI.run).not.toHaveBeenCalled();
    expect((await send(env, "/api/admin/stats", { headers })).status).toBe(200);
  });

  it("an evaluator slot that repeats the admin key is ignored, so the two roles cannot be merged by mistake", async () => {
    const env = createTestEnv({ DEMO_API_KEY_3: "test-admin-key" });
    expect((await requireAuth(request(authHeader("test-admin-key")), env)).ok).toBe(false);
    expect((await send(env, "/api/session", { method: "POST", headers: { Origin: ORIGIN }, body: { key: "test-admin-key" } })).status).toBe(401);
  });

  it("an unset key never matches an empty token", async () => {
    const env = createTestEnv({ DEMO_API_KEY_2: "", ADMIN_API_KEY: undefined });
    expect((await requireAuth(request({ Authorization: "Bearer " }), env)).ok).toBe(false);
    expect((await requireAuth(request(authHeader("undefined")), env)).ok).toBe(false);
  });
});

describe("time-boxed evaluator access", () => {
  it("is open before ACCESS_EXPIRES_AT and closed after it", () => {
    const env = { ACCESS_EXPIRES_AT: "2027-01-31T23:59:59Z" };
    expect(evaluatorAccessExpired(env, Date.parse("2027-01-31T00:00:00Z"))).toBe(false);
    expect(evaluatorAccessExpired(env, Date.parse("2027-02-01T00:00:00Z"))).toBe(true);
  });

  it("fails closed when the date is missing or cannot be parsed", async () => {
    expect(evaluatorAccessExpired({})).toBe(true);
    expect(evaluatorAccessExpired({ ACCESS_EXPIRES_AT: "" })).toBe(true);
    expect(evaluatorAccessExpired({ ACCESS_EXPIRES_AT: "next friday" })).toBe(true);
    const env = createTestEnv({ ACCESS_EXPIRES_AT: undefined });
    const res = await send(env, "/api/health", { headers: authHeader(env.DEMO_API_KEY_1) });
    expect(res.status).toBe(401);
    expect((await res.json()).error_code).toBe("access_expired");
  });

  it("rejects a valid evaluator key after expiry, but not the admin key", async () => {
    const env = createTestEnv({ ACCESS_EXPIRES_AT: "2020-01-01T00:00:00Z" });
    const res = await send(env, "/api/health", { headers: authHeader(env.DEMO_API_KEY_1) });
    expect(res.status).toBe(401);
    expect((await res.json()).error_code).toBe("access_expired");
    expect((await send(env, "/api/admin/stats", { headers: authHeader(env.ADMIN_API_KEY) })).status).toBe(200);
  });
});
