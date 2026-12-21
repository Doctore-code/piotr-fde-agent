import { describe, it, expect } from "vitest";
import { checkAndIncrementBudget, getBudgetStats } from "../src/auth.js";
import { createTestEnv } from "./helpers.js";
import { RateLimiter, GLOBAL_DAILY_LIMIT } from "../src/rate_limiter.js";

// See the big comment in tests/helpers.js for the honest scope of what the
// "concurrency" test below actually proves vs. what Cloudflare's own
// Durable Object runtime guarantees in production.

describe("RateLimiter (via checkAndIncrementBudget / getBudgetStats)", () => {
  it("allows a single request and reports accurate counts", async () => {
    const env = createTestEnv();
    const result = await checkAndIncrementBudget(env, "key-a", "1.2.3.4");
    expect(result.allowed).toBe(true);
    expect(result.globalCount).toBe(1);
    expect(result.keyCount).toBe(1);
  });

  it("isolates counts per API key - one key's usage does not consume another key's quota", async () => {
    const env = createTestEnv();
    for (let i = 0; i < 5; i++) {
      await checkAndIncrementBudget(env, "key-a", "1.2.3.4");
    }
    const resultB = await checkAndIncrementBudget(env, "key-b", "5.6.7.8");
    expect(resultB.allowed).toBe(true);
    expect(resultB.keyCount).toBe(1); // key-b's own count, unaffected by key-a's 5 requests

    const stats = await getBudgetStats(env);
    expect(stats.perKey["key-a"]).toBe(5);
    expect(stats.perKey["key-b"]).toBe(1);
    expect(stats.globalCount).toBe(6);
  });

  it("enforces the per-key daily limit independently of the global limit", async () => {
    const env = createTestEnv();
    const PER_KEY_LIMIT = 20;
    // Spread across several IPs (max 4 calls each) so the per-IP burst
    // limit (8) never kicks in before the per-key limit (20) we're testing.
    for (let i = 0; i < PER_KEY_LIMIT; i++) {
      const ip = `9.9.${Math.floor(i / 4)}.${i % 4}`;
      const r = await checkAndIncrementBudget(env, "heavy-key", ip);
      expect(r.allowed).toBe(true);
    }
    const blocked = await checkAndIncrementBudget(env, "heavy-key", "9.9.99.99");
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe("key_daily_limit");

    // A different key, from a different IP, must still be allowed - the
    // per-key cap must not leak into a global block for everyone else.
    const other = await checkAndIncrementBudget(env, "other-key", "1.1.1.1");
    expect(other.allowed).toBe(true);
  });

  it("enforces the per-IP burst limit", async () => {
    const env = createTestEnv();
    const BURST_LIMIT = 8;
    for (let i = 0; i < BURST_LIMIT; i++) {
      // Use a different key each time so we are isolating the IP-burst
      // check specifically, not the per-key daily limit.
      const r = await checkAndIncrementBudget(env, `burst-key-${i}`, "203.0.113.5");
      expect(r.allowed).toBe(true);
    }
    const blocked = await checkAndIncrementBudget(env, "burst-key-extra", "203.0.113.5");
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe("ip_burst");
  });

  it("enforces the global daily limit once enough distinct keys/IPs exhaust it", async () => {
    const env = createTestEnv();
    const GLOBAL_LIMIT = GLOBAL_DAILY_LIMIT;
    let allowedCount = 0;
    // Spread across many distinct keys/IPs so we hit the global cap itself,
    // not the per-key (20) or per-IP-burst (8) limits first.
    for (let i = 0; i < GLOBAL_LIMIT + 5; i++) {
      const key = `global-key-${i}`;
      const ip = `10.0.${Math.floor(i / 4)}.${i % 4}`; // at most 4 calls per IP, under the burst limit
      const r = await checkAndIncrementBudget(env, key, ip);
      if (r.allowed) allowedCount++;
    }
    expect(allowedCount).toBe(GLOBAL_LIMIT);

    const stats = await getBudgetStats(env);
    expect(stats.globalCount).toBe(GLOBAL_LIMIT);
  });

  it("accounts correctly for many concurrent requests on the same key (no double counting, no overshoot)", async () => {
    const env = createTestEnv();
    const N = 30;
    // Fire them all "at once" (no await between dispatch) - this is the
    // scenario that previously raced under the old KV-based implementation.
    const results = await Promise.all(
      Array.from({ length: N }, (_, i) => checkAndIncrementBudget(env, "concurrent-key", `172.16.0.${i % 50}`))
    );

    const allowed = results.filter((r) => r.allowed);
    const denied = results.filter((r) => !r.allowed);

    // Per-key daily limit is 20, so exactly 20 of the 30 concurrent calls
    // should succeed and the rest should be cleanly denied - never more
    // than 20 allowed, and never fewer (no requests silently lost either).
    expect(allowed.length).toBe(20);
    expect(denied.length).toBe(N - 20);

    const stats = await getBudgetStats(env);
    expect(stats.perKey["concurrent-key"]).toBe(20);
    expect(stats.globalCount).toBe(20);

    // Every allowed response must report a strictly increasing, gap-free,
    // non-repeating keyCount - i.e. no two concurrent callers were ever
    // told they got the same slot.
    const keyCounts = allowed.map((r) => r.keyCount).sort((a, b) => a - b);
    expect(keyCounts).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  // Regression for a bug found in review: a DO instance that already
  // persisted state from before `issue_access` existed (same day, so
  // maybeResetForNewDay's backfill never runs) must not crash on its first
  // issue_access call. ensureLoaded() must itself backfill missing fields.
  it("issue_access does not throw against a pre-existing state missing accessIssueWindows", async () => {
    const todayUtc = new Date().toISOString().slice(0, 10);
    const storageMap = new Map([
      ["state", { date: todayUtc, globalCount: 3, perKey: { "some-key": 3 }, ipWindows: {} }],
    ]);
    const ctx = {
      storage: {
        get: async (key) => storageMap.get(key),
        put: async (key, value) => storageMap.set(key, value),
      },
    };
    const instance = new RateLimiter(ctx, {});
    const res = await instance.fetch(
      new Request("https://rate-limiter/internal", {
        method: "POST",
        body: JSON.stringify({ action: "issue_access", ip: "1.1.1.1" }),
      })
    );
    const body = await res.json();
    expect(body.allowed).toBe(true);
  });
});
