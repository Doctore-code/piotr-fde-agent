import { describe, it, expect, vi, afterEach } from "vitest";
import { checkAndIncrementBudget, getBudgetStats, registerLoginAttempt, getContext, appendContext } from "../src/limiter_client.js";
import {
  GLOBAL_DAILY_LIMIT,
  PER_KEY_DAILY_LIMIT,
  IP_BURST_LIMIT,
  LOGIN_ATTEMPT_LIMIT,
  LOGIN_ATTEMPT_WINDOW_MS,
  CONTEXT_TTL_MS,
  CONTEXT_MAX_MESSAGES,
  CONTEXT_MAX_COUNT,
} from "../src/rate_limiter.js";
import { createTestEnv } from "./helpers.js";

afterEach(() => vi.useRealTimers());

// Spreads requests over many IPs so only the limit under test can trigger.
const hit = (env, keyId, i) => checkAndIncrementBudget(env, keyId, `10.0.${Math.floor(i / 5)}.${i % 5}`);

describe("daily limits", () => {
  it("stays inside the Workers AI free allocation (10,000 neurons at about 235 per answer)", () => {
    expect(GLOBAL_DAILY_LIMIT * 235).toBeLessThanOrEqual(10_000);
    expect(PER_KEY_DAILY_LIMIT).toBeLessThanOrEqual(GLOBAL_DAILY_LIMIT);
  });

  it("enforces the per-key limit and leaves other keys untouched", async () => {
    const env = createTestEnv();
    for (let i = 0; i < PER_KEY_DAILY_LIMIT; i++) expect((await hit(env, "key-a", i)).allowed).toBe(true);
    expect(await hit(env, "key-a", 999)).toMatchObject({ allowed: false, reason: "key_daily_limit" });
    expect((await hit(env, "key-b", 1000)).allowed).toBe(true);
  });

  it("enforces the global limit across keys", async () => {
    const env = createTestEnv();
    for (let i = 0; i < GLOBAL_DAILY_LIMIT; i++) expect((await hit(env, `key-${i % 4}`, i)).allowed).toBe(true);
    expect(await hit(env, "key-new", 5000)).toMatchObject({ allowed: false, reason: "global_daily_limit" });
    expect((await getBudgetStats(env)).globalCount).toBe(GLOBAL_DAILY_LIMIT);
  });

  it("never overshoots under concurrency", async () => {
    const env = createTestEnv();
    const results = await Promise.all(Array.from({ length: GLOBAL_DAILY_LIMIT * 3 }, (_, i) => hit(env, `key-${i % 6}`, i)));
    expect(results.filter((r) => r.allowed)).toHaveLength(GLOBAL_DAILY_LIMIT);
    expect((await getBudgetStats(env)).globalCount).toBe(GLOBAL_DAILY_LIMIT);
  });

  it("resets on a new UTC day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T23:00:00Z"));
    const env = createTestEnv();
    for (let i = 0; i < PER_KEY_DAILY_LIMIT; i++) await hit(env, "key-a", i);
    expect((await hit(env, "key-a", 900)).allowed).toBe(false);
    vi.setSystemTime(new Date("2026-12-22T00:00:05Z"));
    expect(await hit(env, "key-a", 901)).toMatchObject({ allowed: true, keyCount: 1, globalCount: 1 });
  });

  it("persists counters, so a restarted instance does not forget them", async () => {
    const env = createTestEnv();
    await hit(env, "key-a", 1);
    const stored = await env.RATE_LIMITER.storage.get("state");
    expect(stored.globalCount).toBe(1);
    expect(stored.perKey["key-a"]).toBe(1);
  });
});

describe("per-IP burst limit", () => {
  it("blocks the 9th request in a minute, without charging the daily budget, then recovers", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T10:00:00Z"));
    const env = createTestEnv();
    for (let i = 0; i < IP_BURST_LIMIT; i++) expect((await checkAndIncrementBudget(env, "key-a", "5.5.5.5")).allowed).toBe(true);
    const blocked = await checkAndIncrementBudget(env, "key-a", "5.5.5.5");
    expect(blocked).toMatchObject({ allowed: false, reason: "ip_burst" });
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect((await getBudgetStats(env)).globalCount).toBe(IP_BURST_LIMIT);
    vi.setSystemTime(new Date("2026-12-21T10:01:05Z"));
    expect((await checkAndIncrementBudget(env, "key-a", "5.5.5.5")).allowed).toBe(true);
  });
});

describe("login throttling", () => {
  it("allows a fixed number of attempts per window per IP", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T10:00:00Z"));
    const env = createTestEnv();
    for (let i = 0; i < LOGIN_ATTEMPT_LIMIT; i++) expect((await registerLoginAttempt(env, "7.7.7.7")).allowed).toBe(true);
    expect((await registerLoginAttempt(env, "7.7.7.7")).allowed).toBe(false);
    expect((await registerLoginAttempt(env, "7.7.7.8")).allowed).toBe(true);
    vi.setSystemTime(Date.now() + LOGIN_ATTEMPT_WINDOW_MS + 1000);
    expect((await registerLoginAttempt(env, "7.7.7.7")).allowed).toBe(true);
  });

  it("is not reset by the daily rollover", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T23:59:00Z"));
    const env = createTestEnv();
    for (let i = 0; i < LOGIN_ATTEMPT_LIMIT; i++) await registerLoginAttempt(env, "7.7.7.7");
    vi.setSystemTime(new Date("2026-12-22T00:00:30Z"));
    expect((await registerLoginAttempt(env, "7.7.7.7")).allowed).toBe(false);
  });
});

describe("conversation memory (A2A contexts)", () => {
  const turn = (n) => [
    { role: "user", content: `q${n}` },
    { role: "assistant", content: `a${n}` },
  ];

  it("stores turns, returns them, and keeps only the most recent ones", async () => {
    const env = createTestEnv();
    expect((await getContext(env, "ctx-1")).messages).toEqual([]);
    for (let n = 1; n <= 5; n++) await appendContext(env, "ctx-1", turn(n));
    const { messages } = await getContext(env, "ctx-1");
    expect(messages).toHaveLength(CONTEXT_MAX_MESSAGES);
    expect(messages.at(-1)).toEqual({ role: "assistant", content: "a5" });
    expect((await getContext(env, "ctx-2")).messages).toEqual([]);
  });

  it("forgets a conversation after the TTL and the alarm deletes it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T10:00:00Z"));
    const env = createTestEnv();
    await appendContext(env, "ctx-1", turn(1));
    expect(env.RATE_LIMITER.storage.alarm).toBe(Date.now() + CONTEXT_TTL_MS);
    vi.setSystemTime(Date.now() + CONTEXT_TTL_MS + 1000);
    expect((await getContext(env, "ctx-1")).messages).toEqual([]);
    await env.RATE_LIMITER.instance.alarm();
    expect((await env.RATE_LIMITER.storage.list({ prefix: "ctx:" })).size).toBe(0);
  });

  it("the alarm also drops closed rate-limit windows", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T10:00:00Z"));
    const env = createTestEnv();
    await checkAndIncrementBudget(env, "key-a", "5.5.5.5");
    await registerLoginAttempt(env, "6.6.6.6");
    vi.setSystemTime(Date.now() + CONTEXT_TTL_MS);
    await env.RATE_LIMITER.instance.alarm();
    const stored = await env.RATE_LIMITER.storage.get("state");
    expect(stored.ipWindows).toEqual({});
    expect(stored.loginWindows).toEqual({});
    expect(stored.globalCount).toBe(1);
  });

  it("caps the number of stored conversations", async () => {
    const env = createTestEnv();
    for (let i = 0; i < CONTEXT_MAX_COUNT; i++) expect((await appendContext(env, `ctx-${i}`, turn(i))).stored).toBe(true);
    expect((await appendContext(env, "one-too-many", turn(0))).stored).toBe(false);
    expect((await appendContext(env, "ctx-0", turn(1))).stored).toBe(true);
  });
});

describe("robustness", () => {
  it("loads state written by an older version without crashing", async () => {
    const env = createTestEnv();
    await env.RATE_LIMITER.storage.put("state", { date: new Date().toISOString().slice(0, 10), globalCount: 3, perKey: { "key-a": 3 }, accessIssueWindows: { x: 1 } });
    expect(await hit(env, "key-a", 1)).toMatchObject({ allowed: true, globalCount: 4, keyCount: 4 });
    expect(await env.RATE_LIMITER.storage.get("state")).not.toHaveProperty("accessIssueWindows");
  });

  it("answers 400 to unknown actions and malformed payloads", async () => {
    const env = createTestEnv();
    const stub = env.RATE_LIMITER.get("x");
    expect((await stub.fetch("https://rate-limiter/internal", { method: "POST", body: JSON.stringify({ action: "nope" }) })).status).toBe(400);
    expect((await stub.fetch("https://rate-limiter/internal", { method: "POST", body: "not json" })).status).toBe(400);
  });
});
