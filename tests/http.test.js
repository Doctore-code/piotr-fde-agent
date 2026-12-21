import { describe, it, expect, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createTestEnv, authHeader, send, loginCookie, ORIGIN, MOCK_USAGE } from "./helpers.js";
import { MAX_BODY_BYTES } from "../src/http.js";
import { DAILY_NEURON_BUDGET, IP_BURST_LIMIT } from "../src/rate_limiter.js";
import { STRUCTURED_PROFILE } from "../src/profile.js";

const PUBLIC_DIR = fileURLToPath(new URL("../public/", import.meta.url));
const SRC_DIR = fileURLToPath(new URL("../src/", import.meta.url));
const chat = (env, body, headers = authHeader(env.DEMO_API_KEY_1)) => send(env, "/api/chat", { method: "POST", headers, body });

const EVERY_KIND_OF_RESPONSE = [
  ["/", {}],
  ["/app.js", {}],
  ["/app.css", {}],
  ["/openapi.yaml", {}],
  ["/.well-known/agent-card.json", {}],
  ["/.well-known/security.txt", {}],
  ["/api/chat", { method: "POST", body: { message: "x" } }],
  ["/api/chat", { method: "OPTIONS", headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" } }],
  ["/api/session", {}],
  ["/api/access", { method: "POST" }],
  ["/mcp", { method: "POST", body: {} }],
  ["/a2a", { method: "POST", body: {} }],
  ["/nope", {}],
];

describe("security headers", () => {
  it("are present on every response, and no response carries a CORS header", async () => {
    const env = createTestEnv();
    for (const [path, opts] of EVERY_KIND_OF_RESPONSE) {
      const res = await send(env, path, opts);
      const label = `${opts.method || "GET"} ${path}`;
      for (const [name] of res.headers) expect(name.toLowerCase().startsWith("access-control-"), label).toBe(false);
      expect(res.headers.get("X-Content-Type-Options"), label).toBe("nosniff");
      expect(res.headers.get("X-Frame-Options"), label).toBe("DENY");
      expect(res.headers.get("Strict-Transport-Security"), label).toContain("max-age=63072000");
      expect(res.headers.get("Referrer-Policy"), label).toBe("no-referrer");
      expect(res.headers.get("Content-Security-Policy"), label).toContain("default-src 'none'");
      expect(res.headers.get("Content-Security-Policy"), label).not.toContain("unsafe");
    }
  });

  it("the page policy allows only the site's own script and style", async () => {
    const csp = (await send(createTestEnv(), "/")).headers.get("Content-Security-Policy");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/\*|https?:|data:/);
  });

  it("API answers are never cached", async () => {
    const env = createTestEnv();
    expect((await chat(env, { message: "Kim jest Piotr?" })).headers.get("Cache-Control")).toBe("no-store");
    expect((await send(env, "/api/session")).headers.get("Cache-Control")).toBe("no-store");
  });

  it("a cross-origin preflight gets no permission", async () => {
    const res = await send(createTestEnv(), "/api/chat", { method: "OPTIONS", headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization" } });
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(res.headers.get("Allow")).toBe("POST, OPTIONS");
  });
});

describe("static UI files", () => {
  it("are served with the right content types", async () => {
    const env = createTestEnv();
    for (const [path, type] of [["/", "text/html"], ["/app.js", "javascript"], ["/app.css", "text/css"], ["/favicon.svg", "svg"], ["/robots.txt", "text/plain"]]) {
      const res = await send(env, path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("Content-Type"), path).toContain(type);
    }
  });

  it("contain no inline script, inline style, event handler or third-party resource (so the strict CSP holds)", () => {
    const html = readFileSync(PUBLIC_DIR + "index.html", "utf8");
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/i);
    expect(html).not.toMatch(/<style[\s>]/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/(?:src|href)\s*=\s*["'](?:https?:)?\/\/(?!github\.com\/)/i);
    expect(html).toMatch(/<html[^>]*lang="pl"/);
  });

  it("the page script never uses innerHTML, eval or document.write, and never stores the access key", () => {
    const js = readFileSync(PUBLIC_DIR + "app.js", "utf8");
    expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
    expect(js).not.toMatch(/(?:local|session)Storage\.setItem\([^)]*key\b[^)]*\bkey\b/i);
    expect(js).not.toContain("localStorage");
  });

  it("the page takes the access code only from the part of the address that is never sent to a server", () => {
    const js = readFileSync(PUBLIC_DIR + "app.js", "utf8");
    expect(js).toMatch(/keyFromHash\(url\.hash\)/);
    expect(js).not.toMatch(/searchParams\.get\(/);
  });

  it("reads the key from the personal link exactly as it was issued", () => {
    const keyFromHash = pageFunction("keyFromHash");
    expect(keyFromHash("#key=abc_DEF-123")).toBe("abc_DEF-123");
    expect(keyFromHash("key=abc")).toBe("abc");
    expect(keyFromHash("#lang=pl&key=abc&x=1")).toBe("abc");
    // A "+" or "/" in a key is kept; a form-style parser would turn "+" into a space.
    expect(keyFromHash("#key=ab+cd/ef==")).toBe("ab+cd/ef==");
    expect(keyFromHash("#key=ab%2Bcd%2Fef")).toBe("ab+cd/ef");
    expect(keyFromHash("#key=%E0%A4%A")).toBe("%E0%A4%A");
    for (const none of ["", "#", "#section", "#apikey=abc", "#key=", null, undefined]) expect(keyFromHash(none)).toBe("");
  });

  it("formats bold, italic and code in answers without touching ordinary asterisks", () => {
    const inlineTokens = pageFunction("inlineTokens");
    expect(inlineTokens("zwykły tekst")).toEqual([{ type: "text", text: "zwykły tekst" }]);
    expect(inlineTokens("To **ważne** i *ciekawe*, endpoint `/mcp`.")).toEqual([
      { type: "text", text: "To " },
      { type: "strong", text: "ważne" },
      { type: "text", text: " i " },
      { type: "em", text: "ciekawe" },
      { type: "text", text: ", endpoint " },
      { type: "code", text: "/mcp" },
      { type: "text", text: "." },
    ]);
    expect(inlineTokens("2 * 3 * 4 = 24")).toEqual([{ type: "text", text: "2 * 3 * 4 = 24" }]);
    expect(inlineTokens("**<img src=x onerror=1>**")).toEqual([{ type: "strong", text: "<img src=x onerror=1>" }]);
    expect(inlineTokens("")).toEqual([]);
  });

  it("gives a failed question back to the user and explains a failed access check", () => {
    const js = readFileSync(PUBLIC_DIR + "app.js", "utf8");
    // The question returns to the box when nothing was answered, and survives signing in again.
    expect(js).toMatch(/restoreQuestion\(question\)/);
    expect(js).toMatch(/pendingQuestion = question/);
    // A failed check of the session says so; it does not show an unexplained login form.
    expect(js).toMatch(/status === 0 \|\| status >= 500/);
    expect(js).toMatch(/Nie udało się sprawdzić dostępu/);
    // The typing indicator is announced as a status, not as a label on a plain div.
    expect(js).toMatch(/setAttribute\("role", "status"\)/);
    expect(js).not.toMatch(/setAttribute\("aria-label"/);
  });

  it("the login card says how to get a code, and the page says something without JavaScript", () => {
    const html = readFileSync(PUBLIC_DIR + "index.html", "utf8");
    expect(html).toMatch(/Nie masz kodu/);
    expect(html).toMatch(/<noscript>[\s\S]*\/openapi\.yaml[\s\S]*<\/noscript>/);
  });

  it("a personal link opened in a tab that already shows the page is picked up as well", () => {
    const js = readFileSync(PUBLIC_DIR + "app.js", "utf8");
    expect(js).toMatch(/addEventListener\("hashchange"/);
  });

  it("only listed files are reachable, and only with GET or HEAD", async () => {
    const env = createTestEnv();
    expect((await send(env, "/index.html")).status).toBe(404);
    expect((await send(env, "/../wrangler.toml")).status).toBe(404);
    const post = await send(env, "/", { method: "POST" });
    expect(post.status).toBe(405);
    expect(post.headers.get("Allow")).toBe("GET, HEAD");
  });
});

/**
 * Returns one self-contained function from public/app.js. The page script is a
 * single browser file with no exports, so its pure helpers are tested by
 * taking their source out of it.
 */
function pageFunction(name) {
  const js = readFileSync(PUBLIC_DIR + "app.js", "utf8").replace(/\r\n/g, "\n");
  const source = js.match(new RegExp(`\\n  function ${name}\\([^)]*\\) \\{\\n[\\s\\S]*?\\n  \\}\\n`));
  if (!source) throw new Error(`function ${name} not found in app.js`);
  return new Function(`${source[0]}; return ${name};`)();
}

describe("routing", () => {
  it("unknown paths are 404 and wrong methods are 405 with Allow", async () => {
    const env = createTestEnv();
    expect((await send(env, "/api/unknown")).status).toBe(404);
    expect((await send(env, "/admin")).status).toBe(404);
    const res = await send(env, "/api/chat");
    expect(res.status).toBe(405);
    expect(res.headers.get("Allow")).toBe("POST");
    expect((await res.json()).error_code).toBe("method_not_allowed");
  });

  it("the old key-issuing endpoint is gone and issues nothing", async () => {
    const env = createTestEnv();
    for (const method of ["GET", "POST"]) {
      const res = await send(env, "/api/access", { method });
      expect(res.status).toBe(410);
      const text = await res.text();
      for (const secret of [env.DEMO_API_KEY_1, env.DEMO_API_KEY_2, env.DEMO_API_KEY_3, env.ADMIN_API_KEY]) expect(text).not.toContain(secret);
    }
  });

  it("an unexpected failure becomes a generic 500 with no internal detail", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const env = createTestEnv({ ASSETS: { fetch: async () => { throw new Error("internal path /secret/thing"); } } });
    const res = await send(env, "/");
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("/secret/thing");
    log.mockRestore();
  });

  it("security.txt gives a contact and an expiry date", async () => {
    const text = await (await send(createTestEnv(), "/.well-known/security.txt")).text();
    expect(text).toContain(`Contact: mailto:${STRUCTURED_PROFILE.contact_email}`);
    expect(text).toMatch(/Expires: \d{4}-\d{2}-\d{2}T/);
  });
});

describe("POST /api/chat", () => {
  it("answers with the standard envelope and usage counters", async () => {
    const env = createTestEnv();
    const res = await chat(env, { message: "Kim jest Piotr?" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      data: { reply: "MOCK_REPLY", flagged: false },
      meta: {
        requests_used_today: 1,
        daily_limit: expect.any(Number),
        key_requests_used_today: 1,
        key_daily_limit: expect.any(Number),
        neurons_used_today: Math.ceil(MOCK_USAGE.neurons),
        neuron_daily_budget: DAILY_NEURON_BUDGET,
      },
    });
  });

  it("answers 429 without calling the model when the daily cost budget is used up", async () => {
    const env = createTestEnv({ AI: { run: vi.fn(async () => ({ response: "A" })) } });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    let res;
    for (let i = 0; i < 40 && (!res || res.status === 200); i++) {
      res = await send(env, "/api/chat", { method: "POST", headers: { ...authHeader(env.DEMO_API_KEY_1), "CF-Connecting-IP": `10.2.0.${i}` }, body: { message: "Kim jest Piotr?" } });
    }
    log.mockRestore();
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body).toMatchObject({ success: false, error_code: "rate_limited" });
    expect(body.error).toMatch(/budżet/i);
    expect(body.meta.neurons_used_today).toBeLessThanOrEqual(DAILY_NEURON_BUDGET);
    const calls = env.AI.run.mock.calls.length;
    expect(calls).toBeGreaterThan(5);
    expect(calls).toBeLessThan(40);
  });

  it("requires JSON, a sane size and a message", async () => {
    const env = createTestEnv();
    const headers = authHeader(env.DEMO_API_KEY_1);
    expect((await send(env, "/api/chat", { method: "POST", headers: { ...headers, "Content-Type": "text/plain" }, rawBody: "hi" })).status).toBe(415);
    expect((await send(env, "/api/chat", { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, rawBody: "{oops" })).status).toBe(400);
    const big = await send(env, "/api/chat", { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, rawBody: JSON.stringify({ message: "a".repeat(MAX_BODY_BYTES) }) });
    expect(big.status).toBe(413);
    const missing = await chat(env, {});
    expect(missing.status).toBe(400);
    expect((await missing.json()).error_code).toBe("invalid_input");
    expect((await chat(env, null)).status).toBe(400);
    expect(env.AI.run).not.toHaveBeenCalled();
  });

  it("answers 429 with Retry-After when the per-minute limit is hit, without calling the model again", async () => {
    const env = createTestEnv();
    let res;
    for (let i = 0; i < IP_BURST_LIMIT + 1; i++) res = await chat(env, { message: "Kim jest Piotr?" });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect((await res.json()).error_code).toBe("rate_limited");
    expect(env.AI.run).toHaveBeenCalledTimes(IP_BURST_LIMIT);
  });

  it("answers 502 when the model is down and 503 when the limiter is down", async () => {
    const down = createTestEnv({ AI: { run: vi.fn(async () => { throw new Error("x"); }) } });
    expect((await chat(down, { message: "Kim jest Piotr?" })).status).toBe(502);
    const noLimiter = createTestEnv({ RATE_LIMITER: { idFromName: () => "x", get: () => ({ fetch: async () => { throw new Error("x"); } }) } });
    expect((await chat(noLimiter, { message: "Kim jest Piotr?" })).status).toBe(503);
  });

  it("works from the web chat with the session cookie", async () => {
    const env = createTestEnv();
    const Cookie = await loginCookie(env);
    const res = await chat(env, { message: "Kim jest Piotr?" }, { Cookie, Origin: ORIGIN });
    expect(res.status).toBe(200);
  });
});

describe("other endpoints", () => {
  it("GET /api/profile needs a key and returns the structured profile", async () => {
    const env = createTestEnv();
    expect((await send(env, "/api/profile")).status).toBe(401);
    const res = await send(env, "/api/profile", { headers: authHeader(env.DEMO_API_KEY_2) });
    expect((await res.json()).data).toEqual(STRUCTURED_PROFILE);
    expect(env.AI.run).not.toHaveBeenCalled();
  });

  it("GET and HEAD /api/health need a key", async () => {
    const env = createTestEnv();
    expect((await send(env, "/api/health")).status).toBe(401);
    expect((await send(env, "/api/health", { method: "HEAD" })).status).toBe(401);
    expect((await send(env, "/api/health", { headers: authHeader(env.DEMO_API_KEY_1) })).status).toBe(200);
    expect((await send(env, "/api/health", { method: "HEAD", headers: authHeader(env.DEMO_API_KEY_1) })).status).toBe(200);
  });

  it("admin stats are for the admin key only", async () => {
    const env = createTestEnv();
    await chat(env, { message: "Kim jest Piotr?" });
    expect((await send(env, "/api/admin/stats")).status).toBe(401);
    expect((await send(env, "/api/admin/stats", { headers: authHeader(env.DEMO_API_KEY_1) })).status).toBe(401);
    const res = await send(env, "/api/admin/stats", { headers: authHeader(env.ADMIN_API_KEY) });
    expect((await res.json()).data).toMatchObject({
      requests_used_today: 1,
      neurons_used_today: Math.ceil(MOCK_USAGE.neurons),
      neuron_daily_budget: DAILY_NEURON_BUDGET,
    });
  });
});

describe("source hygiene", () => {
  it("no source or public file contains a hardcoded credential, or the planted test notes", () => {
    const files = [...readdirSync(SRC_DIR).map((f) => SRC_DIR + f), ...readdirSync(PUBLIC_DIR).map((f) => PUBLIC_DIR + f)];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(/(?:sk|pk|cfut|ghp)[-_][A-Za-z0-9_-]{20,}/);
      expect(text, file).not.toMatch(/Bearer [A-Za-z0-9_-]{24,}/);
      expect(text, file).not.toMatch(/Banana Enterprise/i);
    }
  });
});
