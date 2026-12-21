import { describe, it, expect, vi, afterEach } from "vitest";
import {
  checkAndIncrementBudget,
  getBudgetStats,
  reserveNeurons,
  settleNeurons,
  registerLoginAttempt,
  getContext,
  appendContext,
} from "../src/limiter_client.js";
import {
  DAILY_NEURON_BUDGET,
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

describe("daily neuron budget (the cost cap)", () => {
  const today = () => new Date().toISOString().slice(0, 10);
  const admit = (env, i, neurons) => checkAndIncrementBudget(env, `key-${i}`, `10.1.${Math.floor(i / 5)}.${i % 5}`, neurons);

  it("stays below the Workers AI free allocation of 10,000 neurons a day", () => {
    expect(DAILY_NEURON_BUDGET).toBeLessThan(10_000);
    expect(PER_KEY_DAILY_LIMIT).toBeLessThanOrEqual(GLOBAL_DAILY_LIMIT);
  });

  it("admits a request only if its whole reservation fits, also under concurrency", async () => {
    const env = createTestEnv();
    const results = await Promise.all(Array.from({ length: 30 }, (_, i) => admit(env, i, 1000)));
    const allowed = results.filter((r) => r.allowed);
    expect(allowed).toHaveLength(Math.floor(DAILY_NEURON_BUDGET / 1000));
    for (const denied of results.filter((r) => !r.allowed)) expect(denied).toMatchObject({ reason: "neuron_budget", neuronBudget: DAILY_NEURON_BUDGET });
    const stats = await getBudgetStats(env);
    expect(stats.neuronsUsed).toBe(allowed.length * 1000);
    expect(stats.neuronsUsed).toBeLessThanOrEqual(DAILY_NEURON_BUDGET);
    expect(stats.globalCount).toBe(allowed.length);
  });

  it("a denied reservation spends nothing: no request, no burst slot, no neurons", async () => {
    const env = createTestEnv();
    const denied = await checkAndIncrementBudget(env, "key-a", "5.5.5.5", DAILY_NEURON_BUDGET + 1);
    expect(denied).toMatchObject({ allowed: false, reason: "neuron_budget", globalCount: 0, keyCount: 0, neuronsUsed: 0 });
    for (let i = 0; i < IP_BURST_LIMIT; i++) expect((await checkAndIncrementBudget(env, "key-a", "5.5.5.5", 10)).allowed).toBe(true);
  });

  it("settling replaces the reservation with the real cost", async () => {
    const env = createTestEnv();
    const admitted = await admit(env, 1, 1000);
    expect(admitted).toMatchObject({ allowed: true, neuronsUsed: 1000, date: today() });
    const settled = await settleNeurons(env, { date: admitted.date, reserved: 1000, actual: 207.36 });
    expect(settled.neuronsUsed).toBeCloseTo(207.36, 6);
    expect((await getBudgetStats(env)).neuronsUsed).toBeCloseTo(207.36, 6);
    expect((await env.RATE_LIMITER.storage.get("state")).neurons).toBeCloseTo(207.36, 6);
  });

  it("a cost above the reservation is still charged in full, and logged", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const env = createTestEnv();
    const admitted = await admit(env, 1, 100);
    await settleNeurons(env, { date: admitted.date, reserved: 100, actual: 250 });
    expect((await getBudgetStats(env)).neuronsUsed).toBe(250);
    expect(log.mock.calls.flat().some((line) => String(line).startsWith("NEURON_ESTIMATE_EXCEEDED"))).toBe(true);
    log.mockRestore();
  });

  it("settling can never push the counter below zero", async () => {
    const env = createTestEnv();
    await settleNeurons(env, { date: today(), reserved: 5000, actual: 0 });
    expect((await getBudgetStats(env)).neuronsUsed).toBe(0);
  });

  it("an answer that started before midnight UTC is charged to the new day, without the old reservation", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T23:59:58Z"));
    const env = createTestEnv();
    const admitted = await admit(env, 1, 1000);
    vi.setSystemTime(new Date("2026-12-22T00:00:03Z"));
    await settleNeurons(env, { date: admitted.date, reserved: 1000, actual: 210 });
    expect(await getBudgetStats(env)).toMatchObject({ date: "2026-12-22", neuronsUsed: 210, globalCount: 0 });
  });

  it("reserves separately for a second model call, and refuses when it does not fit", async () => {
    const env = createTestEnv();
    expect(await reserveNeurons(env, 600)).toMatchObject({ allowed: true, neuronsUsed: 600, date: today() });
    expect(await reserveNeurons(env, DAILY_NEURON_BUDGET - 599)).toMatchObject({ allowed: false, reason: "neuron_budget", neuronsUsed: 600 });
    expect(await reserveNeurons(env, DAILY_NEURON_BUDGET - 600)).toMatchObject({ allowed: true, neuronsUsed: DAILY_NEURON_BUDGET });
    expect((await getBudgetStats(env)).globalCount).toBe(0);
  });

  it("resets with the request counters on a new UTC day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T23:00:00Z"));
    const env = createTestEnv();
    await admit(env, 1, DAILY_NEURON_BUDGET);
    expect((await admit(env, 2, 1)).allowed).toBe(false);
    vi.setSystemTime(new Date("2026-12-22T00:00:05Z"));
    expect(await admit(env, 2, 1)).toMatchObject({ allowed: true, neuronsUsed: 1, globalCount: 1 });
  });

  it("reports the counter and the budget in the statistics", async () => {
    const env = createTestEnv();
    await admit(env, 1, 300);
    expect(await getBudgetStats(env)).toMatchObject({ neuronsUsed: 300, neuronBudget: DAILY_NEURON_BUDGET, globalCount: 1, globalLimit: GLOBAL_DAILY_LIMIT, keyLimit: PER_KEY_DAILY_LIMIT });
  });
});

describe("daily limits", () => {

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

  it("loads state written before the neuron counter existed as zero neurons used", async () => {
    const env = createTestEnv();
    await env.RATE_LIMITER.storage.put("state", { date: new Date().toISOString().slice(0, 10), globalCount: 3, perKey: { "key-a": 3 } });
    expect((await getBudgetStats(env)).neuronsUsed).toBe(0);
    expect(await checkAndIncrementBudget(env, "key-a", "10.0.0.1", 500)).toMatchObject({ allowed: true, neuronsUsed: 500, globalCount: 4 });
  });

  it("answers 400 to unknown actions and malformed payloads", async () => {
    const env = createTestEnv();
    const stub = env.RATE_LIMITER.get("x");
    const post = (body) => stub.fetch("https://rate-limiter/internal", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
    expect((await post({ action: "nope" })).status).toBe(400);
    expect((await post({ action: "constructor" })).status).toBe(400);
    expect((await post("not json")).status).toBe(400);
    expect((await post("null")).status).toBe(400);
  });

  it("rejects payloads that could corrupt the counters", async () => {
    const env = createTestEnv();
    const stub = env.RATE_LIMITER.get("x");
    const post = (body) => stub.fetch("https://rate-limiter/internal", { method: "POST", body: JSON.stringify(body) });
    const date = new Date().toISOString().slice(0, 10);
    for (const bad of [
      { action: "check_and_increment", ip: "1.1.1.1" },
      { action: "check_and_increment", keyId: "key-a", ip: "1.1.1.1", reserveNeurons: -5 },
      { action: "check_and_increment", keyId: "key-a", ip: "1.1.1.1", reserveNeurons: "100" },
      { action: "reserve_neurons", amount: 0 },
      { action: "reserve_neurons", amount: -100 },
      { action: "reserve_neurons", amount: null },
      { action: "settle_neurons", date, reserved: 100, actual: -1 },
      { action: "settle_neurons", date, reserved: -100, actual: 1 },
      { action: "settle_neurons", date, reserved: 100 },
      { action: "settle_neurons", reserved: 100, actual: 1 },
    ]) {
      expect((await post(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect(await getBudgetStats(env)).toMatchObject({ neuronsUsed: 0, globalCount: 0 });
  });
});
