import { describe, it, expect } from "vitest";
import { requireAuth, timingSafeEqual } from "../src/auth.js";
import { createTestEnv, makeRequest, authHeader } from "./helpers.js";

describe("requireAuth", () => {
  it("rejects a request with no Authorization header", async () => {
    const env = createTestEnv();
    const req = makeRequest("https://x/api/chat", { method: "POST" });
    const result = await requireAuth(req, env);
    expect(result.ok).toBe(false);
  });

  it("rejects an invalid key", async () => {
    const env = createTestEnv();
    const req = makeRequest("https://x/api/chat", { method: "POST", headers: authHeader("not-a-real-key") });
    const result = await requireAuth(req, env);
    expect(result.ok).toBe(false);
  });

  it("accepts any of the 3 demo keys", async () => {
    const env = createTestEnv();
    for (const key of [env.DEMO_API_KEY_1, env.DEMO_API_KEY_2, env.DEMO_API_KEY_3]) {
      const req = makeRequest("https://x/api/chat", { method: "POST", headers: authHeader(key) });
      const result = await requireAuth(req, env);
      expect(result.ok).toBe(true);
      expect(result.role).toBe("demo");
    }
  });

  it("accepts the admin key for non-admin-only routes too", async () => {
    const env = createTestEnv();
    const req = makeRequest("https://x/api/chat", { method: "POST", headers: authHeader(env.ADMIN_API_KEY) });
    const result = await requireAuth(req, env);
    expect(result.ok).toBe(true);
    expect(result.role).toBe("admin");
  });

  it("rejects a demo key on an adminOnly route", async () => {
    const env = createTestEnv();
    const req = makeRequest("https://x/api/admin/stats", { headers: authHeader(env.DEMO_API_KEY_1) });
    const result = await requireAuth(req, env, { adminOnly: true });
    expect(result.ok).toBe(false);
  });

  it("accepts the admin key on an adminOnly route", async () => {
    const env = createTestEnv();
    const req = makeRequest("https://x/api/admin/stats", { headers: authHeader(env.ADMIN_API_KEY) });
    const result = await requireAuth(req, env, { adminOnly: true });
    expect(result.ok).toBe(true);
  });
});

describe("timingSafeEqual", () => {
  it("returns true for identical strings", async () => {
    expect(await timingSafeEqual("abc123", "abc123")).toBe(true);
  });

  it("returns false for different strings of the same length", async () => {
    expect(await timingSafeEqual("abc123", "abc124")).toBe(false);
  });

  it("returns false for strings of different lengths", async () => {
    expect(await timingSafeEqual("short", "a-much-longer-string-entirely")).toBe(false);
  });

  it("returns false for non-string input", async () => {
    expect(await timingSafeEqual(undefined, "abc")).toBe(false);
    expect(await timingSafeEqual("abc", null)).toBe(false);
  });
});
