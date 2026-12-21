// Static checks that the page shows the user a Polish message for each
// failure the API can answer with. The page has one explicit branch for 401
// (back to the login form) and shows the server's own message for everything
// else, so two things have to hold: the page really renders `payload.error`,
// and the server's message for each status is Polish.
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createTestEnv, authHeader, send } from "./helpers.js";
import { MAX_BODY_BYTES } from "../src/http.js";
import { DAILY_NEURON_BUDGET } from "../src/rate_limiter.js";

const APP_JS = readFileSync(fileURLToPath(new URL("../public/app.js", import.meta.url)), "utf8");

// A Polish sentence: diacritics or common Polish function words, and no
// English-only text.
const POLISH = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]|\b(nie|jest|się|dla|lub|dużo|spróbuj|wymagany|usunięty)\b/i;

const chat = (env, init) => send(env, "/api/chat", { method: "POST", headers: authHeader(env.DEMO_API_KEY_1), ...init });

describe("public/app.js: failures are shown to the user", () => {
  it("handles 401 with a Polish message and a way back to the login form", () => {
    const branch = APP_JS.match(/status === 401\)\s*\{([\s\S]*?)\}/)?.[1];
    expect(branch, "an explicit 401 branch").toBeDefined();
    expect(branch).toMatch(/openLogin\(\s*["'`][^"'`]*(Zaloguj|zaloguj)[^"'`]*["'`]/);
    expect(branch).toMatch(POLISH);
  });

  it("renders the server's error message for every other failed answer (so 410, 413 and 429 reach the user)", () => {
    expect(APP_JS).toMatch(/addMessage\(\s*["']error["']\s*,\s*payload\.error/);
  });

  it("has a Polish fallback for an empty error, a lost connection and an unreadable response", () => {
    expect(APP_JS).toMatch(/payload\.error\s*\|\|\s*["'`][^"'`]*[ąćęłńóśźż][^"'`]*["'`]/);
    const offline = APP_JS.match(/status:\s*0[^}]*error:\s*["'`]([^"'`]+)["'`]/)?.[1];
    expect(offline, "a message for a failed fetch").toBeDefined();
    expect(offline).toMatch(POLISH);
    const unreadable = APP_JS.match(/payload\s*=\s*\{\s*success:\s*false,\s*error:\s*["'`]([^"'`]+)["'`]/)?.[1];
    expect(unreadable, "a message for a response that is not JSON").toBeDefined();
    expect(unreadable).toMatch(POLISH);
  });

  it("shows the usage counters that accompany a refusal (the 429 payload carries meta)", () => {
    expect(APP_JS).toMatch(/payload\.meta/);
  });

  it("puts error text on the page as text, never as markup", () => {
    expect(APP_JS).not.toMatch(/\.innerHTML\s*=/);
    expect(APP_JS).not.toMatch(/insertAdjacentHTML/);
  });
});

describe("the messages the page will display are Polish", () => {
  it("401 for a wrong key, for a missing key and for expired access", async () => {
    const env = createTestEnv();
    for (const headers of [authHeader("wrong"), {}]) {
      const res = await chat(env, { headers, body: { message: "x" } });
      expect(res.status).toBe(401);
      expect((await res.json()).error).toMatch(POLISH);
    }
    const expired = createTestEnv({ ACCESS_EXPIRES_AT: "2000-01-01T00:00:00Z" });
    const res = await chat(expired, { body: { message: "x" } });
    expect(res.status).toBe(401);
    const payload = await res.json();
    expect(payload.error_code).toBe("access_expired");
    expect(payload.error).toMatch(POLISH);
  });

  it("410 from the removed key-issuing endpoint", async () => {
    const res = await send(createTestEnv(), "/api/access", { method: "POST" });
    expect(res.status).toBe(410);
    expect((await res.json()).error).toMatch(POLISH);
  });

  it("413 for a body over the limit, naming the limit", async () => {
    const env = createTestEnv();
    const res = await chat(env, { headers: { ...authHeader(env.DEMO_API_KEY_1), "Content-Type": "application/json" }, rawBody: "x".repeat(MAX_BODY_BYTES + 1) });
    expect(res.status).toBe(413);
    const { error } = await res.json();
    expect(error).toMatch(POLISH);
    expect(error).toContain(String(MAX_BODY_BYTES / 1024));
  });

  it("429 for each limit the user can hit: per key, burst, cost budget and platform cap; with usage counters in meta", async () => {
    const messages = new Set();

    // Cost budget used up.
    const budget = createTestEnv();
    budget.RATE_LIMITER.instance.state.neurons = DAILY_NEURON_BUDGET;
    let res = await chat(budget, { body: { message: "Kim jest Piotr?" } });
    expect(res.status).toBe(429);
    let payload = await res.json();
    expect(payload.meta).toHaveProperty("neuron_daily_budget");
    messages.add(payload.error);

    // Per-key daily limit.
    const perKey = createTestEnv();
    await perKey.RATE_LIMITER.instance.ensureLoaded();
    const { keyId } = await (async () => {
      const { matchEvaluatorKey } = await import("../src/auth.js");
      return { keyId: await matchEvaluatorKey(perKey, perKey.DEMO_API_KEY_1) };
    })();
    perKey.RATE_LIMITER.instance.state.perKey[keyId] = 10_000;
    res = await chat(perKey, { body: { message: "Kim jest Piotr?" } });
    expect(res.status).toBe(429);
    payload = await res.json();
    expect(payload.meta).toHaveProperty("key_daily_limit");
    messages.add(payload.error);

    // Platform's own allocation (Workers AI error 4006).
    const platform = createTestEnv({ AI: { run: vi.fn(async () => { throw new Error("4006: you have used up your daily free allocation of 10,000 neurons"); }) } });
    res = await chat(platform, { body: { message: "Kim jest Piotr?" } });
    expect(res.status).toBe(429);
    messages.add((await res.json()).error);

    // Burst limit from one address.
    const burst = createTestEnv();
    let last;
    for (let i = 0; i < 30; i++) {
      last = await chat(burst, { headers: { ...authHeader(burst.DEMO_API_KEY_1), "CF-Connecting-IP": "203.0.113.9" }, body: { message: "Kim jest Piotr?" } });
      if (last.status === 429) break;
    }
    expect(last.status).toBe(429);
    expect(Number(last.headers.get("Retry-After"))).toBeGreaterThan(0);
    messages.add((await last.json()).error);

    expect(messages.size).toBe(4); // four distinct, specific messages
    for (const message of messages) expect(message, message).toMatch(POLISH);
  });

  it("login failures on the form: wrong key, too many attempts", async () => {
    const env = createTestEnv();
    const origin = { Origin: "https://agent.test" };
    const wrong = await send(env, "/api/session", { method: "POST", headers: origin, body: { key: "nope" } });
    expect(wrong.status).toBe(401);
    expect((await wrong.json()).error).toMatch(POLISH);
    let last;
    for (let i = 0; i < 12; i++) last = await send(env, "/api/session", { method: "POST", headers: origin, body: { key: "nope" } });
    expect(last.status).toBe(429);
    expect((await last.json()).error).toMatch(POLISH);
  });
});
