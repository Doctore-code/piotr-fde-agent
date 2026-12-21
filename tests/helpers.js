// Test utilities shared across the suite.
//
// Caveat on the rate-limiter tests: in production Cloudflare runs one
// request at a time inside a Durable Object instance (input/output gates),
// which is what makes check-then-increment atomic. Plain Node does not do
// that, so the stub below queues calls into the single RateLimiter instance
// to reproduce the same serialization. The tests therefore verify that the
// accounting is correct given serialized requests, which is the guarantee
// the platform provides.
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { vi } from "vitest";
import worker from "../src/index.js";
import { RateLimiter } from "../src/rate_limiter.js";

export const ORIGIN = "https://agent.test";
const PUBLIC_DIR = fileURLToPath(new URL("../public/", import.meta.url));
const CONTENT_TYPES = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", svg: "image/svg+xml", txt: "text/plain; charset=utf-8" };

class InMemoryStorage {
  constructor() {
    this.map = new Map();
    this.alarm = null;
  }
  async get(key) {
    return structuredClone(this.map.get(key));
  }
  async put(key, value) {
    this.map.set(key, structuredClone(value));
  }
  async delete(keys) {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.map.delete(key);
  }
  async list({ prefix = "" } = {}) {
    return new Map([...this.map].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key, structuredClone(value)]));
  }
  async getAlarm() {
    return this.alarm;
  }
  async setAlarm(time) {
    this.alarm = time;
  }
}

export function createRateLimiterBinding() {
  const storage = new InMemoryStorage();
  const instance = new RateLimiter({ storage }, {});
  let queue = Promise.resolve();
  const enqueue = (fn) => {
    const result = queue.then(fn);
    queue = result.catch(() => {});
    return result;
  };
  const stub = { fetch: (url, init) => enqueue(() => instance.fetch(new Request(url, init))) };
  return { idFromName: (name) => name, get: () => stub, instance, storage };
}

/** Serves the real files from public/, like the ASSETS binding does. */
export function createAssetsBinding() {
  return {
    fetch: vi.fn(async (request) => {
      const { pathname } = new URL(request.url);
      const file = PUBLIC_DIR + (pathname === "/" ? "index.html" : pathname.slice(1));
      if (!existsSync(file)) return new Response("not found", { status: 404 });
      return new Response(readFileSync(file), { headers: { "Content-Type": CONTENT_TYPES[file.split(".").pop()] || "application/octet-stream" } });
    }),
  };
}

// What Workers AI reports for a typical answer (measured on the live models):
// about 4,500 prompt tokens and 80 answer tokens.
export const MOCK_USAGE = { prompt_tokens: 4500, completion_tokens: 80, total_tokens: 4580, neurons: 207.36 };

export function createTestEnv(overrides = {}) {
  return {
    ADMIN_API_KEY: "test-admin-key",
    DEMO_API_KEY_1: "test-demo-key-1",
    DEMO_API_KEY_2: "test-demo-key-2",
    DEMO_API_KEY_3: "test-demo-key-3",
    SESSION_SECRET: "test-session-secret-0123456789abcdef-0123456789",
    ACCESS_EXPIRES_AT: "2099-01-01T00:00:00Z",
    AI: { run: vi.fn(async () => ({ choices: [{ message: { content: "MOCK_REPLY" } }], usage: MOCK_USAGE })) },
    RATE_LIMITER: createRateLimiterBinding(),
    ASSETS: createAssetsBinding(),
    ...overrides,
  };
}

export function authHeader(key) {
  return { Authorization: `Bearer ${key}` };
}

/** Sends a request through the real Worker entry point. */
export function send(env, path, { method = "GET", headers = {}, body, rawBody } = {}) {
  const init = { method, headers: { ...headers } };
  if (rawBody !== undefined) {
    init.body = rawBody;
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    if (!Object.keys(init.headers).some((h) => h.toLowerCase() === "content-type")) init.headers["Content-Type"] = "application/json";
  }
  return worker.fetch(new Request(ORIGIN + path, init), env);
}

/** Logs in like the browser does and returns the "name=value" cookie pair. */
export async function loginCookie(env, key = env.DEMO_API_KEY_1) {
  const res = await send(env, "/api/session", { method: "POST", headers: { Origin: ORIGIN }, body: { key } });
  if (res.status !== 200) throw new Error(`login failed with ${res.status}`);
  return res.headers.get("Set-Cookie").split(";")[0];
}
