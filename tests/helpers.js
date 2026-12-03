// Test utilities shared across the suite.
//
// IMPORTANT, HONEST CAVEAT ON THE RATE-LIMITER TESTS:
// In production, Cloudflare Durable Objects guarantee that a single DO
// instance processes one incoming request at a time, even though our
// RateLimiter.fetch() handler itself contains `await`s (this is the
// "input/output gate" behavior documented by Cloudflare, and it is what
// makes the check-then-increment logic in rate_limiter.js atomic without
// any extra locking code). That guarantee comes from the Workers runtime
// itself, not from anything we wrote - and it is NOT something a plain
// Node/Vitest process reproduces automatically, because two `await`-ing
// calls into the same plain JS object WILL interleave in Node.
//
// So the DO stub below adds a small FIFO queue around calls into the one
// shared RateLimiter instance, deliberately replicating the serialization
// Cloudflare already provides for free in production. This means the
// concurrency test in rate-limiter.test.js is verifying that our
// accounting/limit logic is correct *given* serialized requests - which is
// the real production guarantee - rather than claiming to reproduce
// cross-isolate atomicity from scratch in Node. This was empirically
// double-checked against the live deployment too (20 concurrent curl
// requests against the real Worker produced exactly correct, non-overshot
// counts - see project history), so this isn't just a theoretical claim.
import { vi } from "vitest";
import { RateLimiter } from "../src/rate_limiter.js";

class InMemoryStorage {
  constructor() {
    this.map = new Map();
  }
  async get(key) {
    return this.map.get(key);
  }
  async put(key, value) {
    this.map.set(key, value);
  }
}

/**
 * Creates an env.RATE_LIMITER binding backed by a single real RateLimiter
 * Durable Object instance, with calls serialized through a FIFO queue to
 * mirror Cloudflare's per-instance single-concurrency guarantee.
 */
export function createRateLimiterBinding() {
  const ctx = { storage: new InMemoryStorage() };
  const instance = new RateLimiter(ctx, {});

  let queue = Promise.resolve();
  function enqueue(fn) {
    const result = queue.then(fn);
    // Keep the chain alive even if fn() rejects, so later calls still run.
    queue = result.catch(() => {});
    return result;
  }

  const stub = {
    fetch(url, init) {
      return enqueue(() => instance.fetch(new Request(url, init)));
    },
  };

  return {
    idFromName: (name) => name,
    get: () => stub,
  };
}

export function createTestEnv(overrides = {}) {
  return {
    ADMIN_API_KEY: "test-admin-key",
    DEMO_API_KEY_1: "test-demo-key-1",
    DEMO_API_KEY_2: "test-demo-key-2",
    DEMO_API_KEY_3: "test-demo-key-3",
    AI: {
      run: vi.fn(async (_model, { messages }) => {
        // Return something that echoes a recognizable marker so tests can
        // assert the model actually received the expected structure,
        // without needing a real network call to Workers AI.
        return { response: `MOCK_REPLY(messages=${messages.length})` };
      }),
    },
    RATE_LIMITER: createRateLimiterBinding(),
    ...overrides,
  };
}

export function makeRequest(url, { method = "GET", headers = {}, body } = {}) {
  return new Request(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export function authHeader(key) {
  return { Authorization: `Bearer ${key}` };
}
