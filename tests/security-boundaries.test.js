// Security boundaries of /api/chat, /api/profile, /mcp and /a2a.
//
// Every rejected request below must fail closed: the model is not called and
// no request budget is spent (the request counters live in the Durable
// Object; rejections that happen before answerQuestion() never reach it).
// No response may carry an Access-Control-* header.
import { describe, it, expect } from "vitest";
import worker from "../src/index.js";
import { createTestEnv, authHeader, send, loginCookie, ORIGIN } from "./helpers.js";
import { MAX_BODY_BYTES } from "../src/http.js";
import { getBudgetStats } from "../src/limiter_client.js";

const JSON_HEADERS = { "Content-Type": "application/json" };

// One valid request per route, and how each route reports an error.
const ROUTES = [
  {
    name: "/api/chat",
    path: "/api/chat",
    valid: { message: "Kim jest Piotr?" },
    // Builds a body that carries `text` as the question.
    withText: (text) => ({ message: text }),
    errorCode: (payload) => payload.error_code,
    authError: "unauthorized",
    parseError: "invalid_json",
    mediaError: "unsupported_media_type",
    tooLargeError: "payload_too_large",
  },
  {
    name: "/mcp",
    path: "/mcp",
    valid: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask_about_piotr_cv", arguments: { question: "Kim jest Piotr?" } } },
    withText: (text) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask_about_piotr_cv", arguments: { question: text } } }),
    errorCode: (payload) => payload.error?.code,
    authError: -32001,
    parseError: -32700,
    mediaError: -32600,
    tooLargeError: -32600,
  },
  {
    name: "/a2a",
    path: "/a2a",
    valid: { jsonrpc: "2.0", id: 1, method: "message/send", params: { message: { kind: "message", role: "user", messageId: "m1", parts: [{ kind: "text", text: "Kim jest Piotr?" }] } } },
    withText: (text) => ({ jsonrpc: "2.0", id: 1, method: "message/send", params: { message: { kind: "message", role: "user", messageId: "m1", parts: [{ kind: "text", text }] } } }),
    errorCode: (payload) => payload.error?.code,
    authError: -32010,
    parseError: -32700,
    mediaError: -32600,
    tooLargeError: -32600,
  },
];
const RPC_ROUTES = ROUTES.filter((route) => route.name !== "/api/chat");

const post = (env, route, { headers = authHeader(env.DEMO_API_KEY_1), ...rest } = {}) => send(env, route.path, { method: "POST", headers, ...rest });
const rawJson = (env, route, rawBody, extra = {}) =>
  post(env, route, { headers: { ...authHeader(env.DEMO_API_KEY_1), ...JSON_HEADERS, ...extra }, rawBody });

/** The request was refused before the model and before any request budget. */
async function expectFailedClosed(env, res, label) {
  expect(res.status, label).toBeGreaterThanOrEqual(400);
  for (const [name] of res.headers) expect(name.toLowerCase().startsWith("access-control-"), `${label}: ${name}`).toBe(false);
  expect(env.AI.run, label).not.toHaveBeenCalled();
  expect((await getBudgetStats(env)).globalCount, `${label}: budget spent`).toBe(0);
}

/** Like expectFailedClosed, for JSON-RPC errors that the protocol answers with HTTP 200. */
async function expectRpcErrorWithoutSpend(env, res, label) {
  expect(res.status, label).toBe(200);
  for (const [name] of res.headers) expect(name.toLowerCase().startsWith("access-control-"), label).toBe(false);
  expect(env.AI.run, label).not.toHaveBeenCalled();
  expect((await getBudgetStats(env)).globalCount, `${label}: budget spent`).toBe(0);
}

describe.each(ROUTES)("$name: control", (route) => {
  it("a valid request is answered and does spend budget (so the checks below are meaningful)", async () => {
    const env = createTestEnv();
    const res = await post(env, route, { body: route.valid });
    expect(res.status).toBe(200);
    expect(env.AI.run).toHaveBeenCalledTimes(1);
    expect((await getBudgetStats(env)).globalCount).toBe(1);
  });
});

// --- Credentials -------------------------------------------------------------

describe.each(ROUTES)("$name: credentials", (route) => {
  it("no key: 401 with a challenge, nothing spent", async () => {
    const env = createTestEnv();
    const res = await post(env, route, { headers: {}, body: route.valid });
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain("Bearer");
    expect(route.errorCode(await res.json())).toBe(route.authError);
    await expectFailedClosed(env, res, route.name);
  });

  it.each([
    ["an unknown key", "Bearer not-a-real-key"],
    ["an empty token", "Bearer "],
    ["another auth scheme with a valid key", "Basic test-demo-key-1"],
    ["the key without a scheme", "test-demo-key-1"],
    ["a valid key with one character appended", "Bearer test-demo-key-1x"],
    ["a prefix of a valid key", "Bearer test-demo-key-"],
    ["the admin key (admin opens the statistics only)", "Bearer test-admin-key"],
    ["a 20,000 character token", `Bearer ${"A".repeat(20_000)}`],
  ])("%s: 401, nothing spent, the token is not echoed", async (_label, authorization) => {
    const env = createTestEnv();
    const res = await post(env, route, { headers: { Authorization: authorization }, body: route.valid });
    expect(res.status).toBe(401);
    const text = await res.clone().text();
    const token = authorization.replace(/^\S+\s?/, "");
    if (token.length > 8) expect(text).not.toContain(token);
    await expectFailedClosed(env, res, route.name);
  });

  it("a key in the query string or in a custom header is not a credential", async () => {
    const env = createTestEnv();
    for (const [url, headers] of [
      [`${route.path}?key=${env.DEMO_API_KEY_1}`, {}],
      [`${route.path}?access_token=${env.DEMO_API_KEY_1}`, {}],
      [route.path, { "X-Api-Key": env.DEMO_API_KEY_1 }],
      [route.path, { "Proxy-Authorization": `Bearer ${env.DEMO_API_KEY_1}` }],
    ]) {
      const res = await send(env, url, { method: "POST", headers, body: route.valid });
      expect(res.status, url).toBe(401);
      await expectFailedClosed(env, res, url);
    }
  });

  it("an expired evaluator key is refused before the model", async () => {
    const env = createTestEnv({ ACCESS_EXPIRES_AT: "2000-01-01T00:00:00Z" });
    const res = await post(env, route, { body: route.valid });
    expect(res.status).toBe(401);
    await expectFailedClosed(env, res, route.name);
  });

  it("authentication comes first: a bad key with an oversized or broken body still gets 401, not 413 or 400", async () => {
    const env = createTestEnv();
    for (const rawBody of ["x".repeat(MAX_BODY_BYTES + 10), "{broken"]) {
      const res = await send(env, route.path, { method: "POST", headers: { ...authHeader("wrong"), ...JSON_HEADERS }, rawBody });
      expect(res.status).toBe(401);
      await expectFailedClosed(env, res, route.name);
    }
  });

  it("an unauthenticated request never has its body read", async () => {
    const env = createTestEnv();
    let pulled = 0;
    const stream = new ReadableStream({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new TextEncoder().encode("x".repeat(1024)));
        if (pulled > 100) controller.close();
      },
    });
    const request = new Request(ORIGIN + route.path, { method: "POST", headers: { ...authHeader("wrong"), ...JSON_HEADERS }, body: stream, duplex: "half" });
    await new Promise((resolve) => setTimeout(resolve, 0)); // let the runtime's own read-ahead settle
    const pulledBeforeHandling = pulled;
    const res = await worker.fetch(request, env);
    expect(res.status).toBe(401);
    expect(pulled).toBe(pulledBeforeHandling);
    await expectFailedClosed(env, res, route.name);
  });
});

// --- Origin ------------------------------------------------------------------

describe.each(ROUTES)("$name: Origin", (route) => {
  const FOREIGN = ["https://evil.example", "null", "http://agent.test", "https://agent.test.evil.example", "https://agent.test:8443", "https://AGENT.test.evil.example/"];

  it("a browser session is refused when the request comes from another origin, or from none, or is marked cross-site", async () => {
    const env = createTestEnv();
    const Cookie = await loginCookie(env);
    const attempts = [
      ...FOREIGN.map((origin) => ({ Cookie, Origin: origin })),
      { Cookie }, // no Origin at all
      { Cookie, Origin: ORIGIN, "Sec-Fetch-Site": "cross-site" },
      { Cookie, Origin: ORIGIN, "Sec-Fetch-Site": "same-site" },
    ];
    for (const headers of attempts) {
      const res = await post(env, route, { headers, body: route.valid });
      expect(res.status, JSON.stringify(headers)).toBe(403);
      await expectFailedClosed(env, res, `${route.name} ${JSON.stringify(headers)}`);
    }
  });

  it("the same session from the page's own origin works (control)", async () => {
    const env = createTestEnv();
    const Cookie = await loginCookie(env);
    const res = await post(env, route, { headers: { Cookie, Origin: ORIGIN, "Sec-Fetch-Site": "same-origin" }, body: route.valid });
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });
});

describe("/mcp: Origin is checked even with a valid key (DNS-rebinding protection)", () => {
  it.each(["https://evil.example", "null", "http://agent.test", "https://agent.test.evil.example"])("Origin %s is refused before authentication and before the model", async (origin) => {
    const env = createTestEnv();
    const res = await post(env, ROUTES[1], { headers: { ...authHeader(env.DEMO_API_KEY_1), Origin: origin }, body: ROUTES[1].valid });
    expect(res.status).toBe(403);
    expect((await res.json()).error.message).toMatch(/origin/i);
    await expectFailedClosed(env, res, origin);
  });

  it("an Origin refusal comes before the key check (a foreign page learns nothing about keys)", async () => {
    const env = createTestEnv();
    const res = await post(env, ROUTES[1], { headers: { ...authHeader("wrong"), Origin: "https://evil.example" }, body: ROUTES[1].valid });
    expect(res.status).toBe(403);
    await expectFailedClosed(env, res, "wrong key + foreign origin");
  });

  it("a request with the server's own Origin and a valid key is accepted", async () => {
    const env = createTestEnv();
    const res = await post(env, ROUTES[1], { headers: { ...authHeader(env.DEMO_API_KEY_1), Origin: ORIGIN }, body: { jsonrpc: "2.0", id: 1, method: "ping" } });
    expect(res.status).toBe(200);
  });
});

// --- Malformed input -----------------------------------------------------------

describe.each(ROUTES)("$name: malformed bodies", (route) => {
  it.each([
    ["not JSON", "this is not json"],
    ["truncated JSON", '{"message": "abc'],
    ["an empty body", ""],
    ["JSON with a trailing comma", '{"message":"a",}'],
    ["a NUL byte", '{"message":"a\u0000"'],
  ])("%s: 400 with the route's parse error, nothing spent", async (_label, rawBody) => {
    const env = createTestEnv();
    const res = await rawJson(env, route, rawBody);
    expect(res.status).toBe(400);
    expect(route.errorCode(await res.json())).toBe(route.parseError);
    await expectFailedClosed(env, res, route.name);
  });

  it("bytes that are not valid UTF-8 are rejected as invalid JSON", async () => {
    const env = createTestEnv();
    const res = await rawJson(env, route, new Uint8Array([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d]));
    expect(res.status).toBe(400);
    await expectFailedClosed(env, res, route.name);
  });

  it.each([
    ["no Content-Type", {}],
    ["text/plain", { "Content-Type": "text/plain" }],
    ["a form", { "Content-Type": "application/x-www-form-urlencoded" }],
    ["JSON-like but not JSON", { "Content-Type": "application/jsonx" }],
  ])("%s: 415, nothing spent", async (_label, headers) => {
    const env = createTestEnv();
    const res = await post(env, route, { headers: { ...authHeader(env.DEMO_API_KEY_1), ...headers }, rawBody: JSON.stringify(route.valid) });
    expect(res.status).toBe(415);
    expect(route.errorCode(await res.json())).toBe(route.mediaError);
    await expectFailedClosed(env, res, route.name);
  });

  it("a JSON body that is not an object, or has no usable question, spends nothing", async () => {
    const env = createTestEnv();
    for (const rawBody of ["null", "[]", "42", '"text"', "true", "{}", '{"__proto__":{"message":"x"}}', '{"constructor":{"prototype":{"message":"x"}}}']) {
      const res = await rawJson(env, route, rawBody);
      expect(res.status, rawBody).toBeGreaterThanOrEqual(400);
    }
    expect(env.AI.run).not.toHaveBeenCalled();
    expect((await getBudgetStats(env)).globalCount).toBe(0);
  });

  it("a question of the wrong type or length is refused before the model and spends nothing", async () => {
    const env = createTestEnv();
    for (const text of [42, ["a"], { a: 1 }, null, true, "", "   \n\t  ", "z".repeat(2001)]) {
      const res = await post(env, route, { body: route.withText(text) });
      if (route.name === "/api/chat") {
        expect(res.status, String(text)).toBe(400);
      } else {
        // JSON-RPC carries the failure in the envelope; nothing was answered.
        const payload = await res.json();
        const failed = payload.error !== undefined || payload.result?.isError === true;
        expect(failed, JSON.stringify(text)).toBe(true);
      }
    }
    expect(env.AI.run).not.toHaveBeenCalled();
    expect((await getBudgetStats(env)).globalCount).toBe(0);
  });
});

describe.each(RPC_ROUTES)("$name: malformed JSON-RPC", (route) => {
  it.each([
    ["no jsonrpc member", { id: 1, method: "tools/list" }],
    ["jsonrpc 1.0", { jsonrpc: "1.0", id: 1, method: "tools/list" }],
    ["jsonrpc as a number", { jsonrpc: 2, id: 1, method: "tools/list" }],
    ["no method", { jsonrpc: "2.0", id: 1 }],
    ["a numeric method", { jsonrpc: "2.0", id: 1, method: 7 }],
    ["an object as method", { jsonrpc: "2.0", id: 1, method: { a: 1 } }],
    ["a batch", [{ jsonrpc: "2.0", id: 1, method: "message/send" }]],
    ["an empty batch", []],
    ["a bare string", "message/send"],
    ["null", null],
  ])("%s: 400 with -32600, nothing spent", async (_label, body) => {
    const env = createTestEnv();
    const res = await post(env, route, { body });
    expect(res.status).toBe(400);
    const payload = await res.json();
    expect(payload).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32600 } });
    await expectFailedClosed(env, res, route.name);
  });

  it("an unknown method answers -32601 and spends nothing", async () => {
    const env = createTestEnv();
    const res = await post(env, route, { body: { jsonrpc: "2.0", id: 9, method: "admin/dumpSecrets", params: {} } });
    const payload = await res.json();
    expect(payload).toMatchObject({ id: 9, error: { code: -32601 } });
    expect(payload.error.message.length).toBeLessThan(200);
    await expectFailedClosed(env, new Response(null, { status: 400, headers: res.headers }), route.name);
  });

  it("a very long method name is not echoed in full", async () => {
    const env = createTestEnv();
    const res = await post(env, route, { body: { jsonrpc: "2.0", id: 1, method: "m".repeat(5000) } });
    expect((await res.text()).length).toBeLessThan(1000);
  });

  it("an object-valued id does not crash the handler and spends nothing", async () => {
    const env = createTestEnv();
    const res = await post(env, route, { body: { jsonrpc: "2.0", id: { nested: [1, 2] }, method: "ping" } });
    expect(res.status).toBeLessThan(500);
    expect(env.AI.run).not.toHaveBeenCalled();
    expect((await getBudgetStats(env)).globalCount).toBe(0);
  });
});

describe("/mcp: malformed tool calls", () => {
  const mcp = ROUTES[1];
  const call = (env, params) => post(env, mcp, { body: { jsonrpc: "2.0", id: 1, method: "tools/call", params } });

  it.each([
    ["no params", undefined],
    ["params as a string", "ask_about_piotr_cv"],
    ["params as an array", []],
    ["no tool name", { arguments: { question: "x" } }],
    ["a numeric tool name", { name: 5, arguments: { question: "x" } }],
    ["an unknown tool", { name: "../../etc/passwd", arguments: {} }],
    ["a prototype name", { name: "__proto__", arguments: {} }],
  ])("%s: a JSON-RPC error, no model call, nothing spent", async (_label, params) => {
    const env = createTestEnv();
    const res = await call(env, params);
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.error?.code).toBe(-32602);
    await expectRpcErrorWithoutSpend(env, new Response(null, { status: 200, headers: res.headers }), "tool");
  });

  it.each([
    ["arguments missing", { name: "ask_about_piotr_cv" }],
    ["arguments as a string", { name: "ask_about_piotr_cv", arguments: "question" }],
    ["arguments as an array", { name: "ask_about_piotr_cv", arguments: ["question"] }],
    ["arguments as null", { name: "ask_about_piotr_cv", arguments: null }],
    ["question under another name", { name: "ask_about_piotr_cv", arguments: { message: "Kim jest Piotr?" } }],
  ])("%s: reported as a tool error, no model call, nothing spent", async (_label, params) => {
    const env = createTestEnv();
    const payload = await (await call(env, params)).json();
    expect(payload.result.isError).toBe(true);
    expect(env.AI.run).not.toHaveBeenCalled();
    expect((await getBudgetStats(env)).globalCount).toBe(0);
  });
});

describe("/a2a: malformed messages", () => {
  const a2a = ROUTES[2];
  const send1 = (env, params) => post(env, a2a, { body: { jsonrpc: "2.0", id: 1, method: "message/send", params } });

  it.each([
    ["no params", undefined],
    ["params as a string", "hi"],
    ["no message", {}],
    ["a message without parts", { message: { role: "user" } }],
    ["parts that is not an array", { message: { parts: "hello" } }],
    ["empty parts", { message: { parts: [] } }],
    ["only a file part", { message: { parts: [{ kind: "file", file: { uri: "https://evil.example/x" } }] } }],
    ["a text part with a non-string text", { message: { parts: [{ kind: "text", text: 42 }] } }],
    ["a whitespace-only text part", { message: { parts: [{ kind: "text", text: "  \n " }] } }],
    ["null parts", { message: { parts: [null, 1, "x"] } }],
  ])("%s: -32602, no model call, nothing spent", async (_label, params) => {
    const env = createTestEnv();
    const res = await send1(env, params);
    expect((await res.json()).error?.code).toBe(-32602);
    await expectRpcErrorWithoutSpend(env, new Response(null, { status: 200, headers: res.headers }), "a2a");
  });

  it.each([
    ["a path-like contextId", "../../admin"],
    ["a contextId with a space", "a b"],
    ["a 101 character contextId", "c".repeat(101)],
    ["a numeric contextId", 12345],
    ["an object contextId", { a: 1 }],
    ["an empty contextId", ""],
  ])("%s: refused without touching memory or the model", async (_label, contextId) => {
    const env = createTestEnv();
    const message = { kind: "message", role: "user", messageId: "m", parts: [{ kind: "text", text: "Kim jest Piotr?" }], contextId };
    const res = await send1(env, { message });
    const payload = await res.json();
    expect(payload.error?.code).toBe(-32602);
    await expectRpcErrorWithoutSpend(env, new Response(null, { status: 200, headers: res.headers }), "a2a");
  });
});

// --- Body size ---------------------------------------------------------------

/** A valid JSON body for the route whose serialized size is exactly `bytes` UTF-8 bytes. */
function bodyOfSize(route, bytes, fill = "a") {
  const fillBytes = new TextEncoder().encode(fill).length;
  const empty = new TextEncoder().encode(JSON.stringify(route.withText(""))).length;
  const count = Math.floor((bytes - empty) / fillBytes);
  let text = JSON.stringify(route.withText(fill.repeat(count)));
  // Pad with whitespace after the closing brace so the size is exact even with multi-byte fill.
  text += " ".repeat(bytes - new TextEncoder().encode(text).length);
  return text;
}

describe.each(ROUTES)("$name: body size limit", (route) => {
  it("a body of exactly the limit passes the size gate (it is refused later, for its content)", async () => {
    const env = createTestEnv();
    const rawBody = bodyOfSize(route, MAX_BODY_BYTES);
    expect(new TextEncoder().encode(rawBody).length).toBe(MAX_BODY_BYTES);
    const res = await rawJson(env, route, rawBody);
    expect(res.status).not.toBe(413);
    expect(env.AI.run).not.toHaveBeenCalled(); // the question inside is far longer than allowed
  });

  it("one byte over the limit: 413, nothing spent", async () => {
    const env = createTestEnv();
    const res = await rawJson(env, route, bodyOfSize(route, MAX_BODY_BYTES + 1));
    expect(res.status).toBe(413);
    expect(route.errorCode(await res.json())).toBe(route.tooLargeError);
    await expectFailedClosed(env, res, route.name);
  });

  it("the limit counts bytes, not characters: a body of two-byte characters under 32 K characters is still too large", async () => {
    const env = createTestEnv();
    const rawBody = bodyOfSize(route, MAX_BODY_BYTES + 100, "ł");
    expect(rawBody.length).toBeLessThan(MAX_BODY_BYTES);
    const res = await rawJson(env, route, rawBody);
    expect(res.status).toBe(413);
    await expectFailedClosed(env, res, route.name);
  });

  it("a Content-Length that understates the body does not get it past the limit", async () => {
    const env = createTestEnv();
    const res = await rawJson(env, route, bodyOfSize(route, MAX_BODY_BYTES * 4), { "Content-Length": "10" });
    expect(res.status).toBe(413);
    await expectFailedClosed(env, res, route.name);
  });

  it("a Content-Length that overstates the limit is refused without reading the body", async () => {
    const env = createTestEnv();
    const res = await rawJson(env, route, JSON.stringify(route.valid), { "Content-Length": String(MAX_BODY_BYTES + 1) });
    expect(res.status).toBe(413);
    await expectFailedClosed(env, res, route.name);
  });

  it("a streamed body without Content-Length is limited too", async () => {
    const env = createTestEnv();
    const chunk = new TextEncoder().encode("a".repeat(1024));
    let sent = 0;
    const stream = new ReadableStream({
      pull(controller) {
        sent += 1;
        controller.enqueue(chunk);
        if (sent >= (MAX_BODY_BYTES / 1024) * 3) controller.close();
      },
    });
    const request = new Request(ORIGIN + route.path, { method: "POST", headers: { ...authHeader(env.DEMO_API_KEY_1), ...JSON_HEADERS }, body: stream, duplex: "half" });
    expect(request.headers.get("Content-Length")).toBeNull();
    const res = await worker.fetch(request, env);
    expect(res.status).toBe(413);
    await expectFailedClosed(env, res, route.name);
  });

  it("a stream that fails half way is a clean 400, nothing spent", async () => {
    const env = createTestEnv();
    let sent = 0;
    const stream = new ReadableStream({
      pull(controller) {
        sent += 1;
        if (sent > 2) controller.error(new Error("connection reset"));
        else controller.enqueue(new TextEncoder().encode('{"message":"'));
      },
    });
    const request = new Request(ORIGIN + route.path, { method: "POST", headers: { ...authHeader(env.DEMO_API_KEY_1), ...JSON_HEADERS }, body: stream, duplex: "half" });
    const res = await worker.fetch(request, env);
    expect(res.status).toBe(400);
    await expectFailedClosed(env, res, route.name);
  });
});

// --- /api/profile ------------------------------------------------------------

describe("/api/profile", () => {
  const profile = (env, init = {}) => send(env, "/api/profile", init);

  it("no key: 401 with a challenge and the profile is not in the body", async () => {
    const env = createTestEnv();
    const res = await profile(env);
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain("Bearer");
    const payload = await res.json();
    expect(payload).toMatchObject({ success: false, error_code: "unauthorized" });
    expect(payload).not.toHaveProperty("data");
    await expectFailedClosed(env, res, "profile");
  });

  it.each([
    ["an unknown key", { Authorization: "Bearer nope" }],
    ["the admin key", { Authorization: "Bearer test-admin-key" }],
    ["a key with a different scheme", { Authorization: "Basic test-demo-key-1" }],
    ["a key in a custom header", { "X-Api-Key": "test-demo-key-1" }],
    ["a forged session cookie", { Cookie: "__Host-session=v1.9999999999999.abc.def" }],
    ["a garbage session cookie", { Cookie: "__Host-session=%%%" }],
  ])("%s: 401 and no profile data", async (_label, headers) => {
    const env = createTestEnv();
    const res = await profile(env, { headers });
    expect(res.status).toBe(401);
    expect(await res.clone().json()).not.toHaveProperty("data");
    await expectFailedClosed(env, res, "profile");
  });

  it("a key in the query string is refused", async () => {
    const env = createTestEnv();
    const res = await send(env, `/api/profile?key=${env.DEMO_API_KEY_1}`);
    expect(res.status).toBe(401);
    await expectFailedClosed(env, res, "profile");
  });

  it("an expired evaluator key is refused", async () => {
    const env = createTestEnv({ ACCESS_EXPIRES_AT: "2000-01-01T00:00:00Z" });
    const res = await profile(env, { headers: authHeader(env.DEMO_API_KEY_1) });
    expect(res.status).toBe(401);
    expect((await res.json()).error_code).toBe("access_expired");
  });

  it("with a key: 200, no model call, no budget spent, no CORS header, not cacheable", async () => {
    const env = createTestEnv();
    for (const Origin of [undefined, "https://evil.example"]) {
      const res = await profile(env, { headers: { ...authHeader(env.DEMO_API_KEY_1), ...(Origin ? { Origin } : {}) } });
      expect(res.status).toBe(200);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
      expect(res.headers.get("Cache-Control")).toBe("no-store");
    }
    expect(env.AI.run).not.toHaveBeenCalled();
    expect((await getBudgetStats(env)).globalCount).toBe(0);
  });

  it("only GET is routed: POST, PUT, DELETE and HEAD are 405 and carry no profile", async () => {
    const env = createTestEnv();
    for (const method of ["POST", "PUT", "DELETE", "HEAD"]) {
      const res = await profile(env, { method, headers: authHeader(env.DEMO_API_KEY_1), ...(method === "POST" || method === "PUT" ? { body: { x: 1 } } : {}) });
      expect(res.status, method).toBe(405);
      expect(res.headers.get("Allow")).toBe("GET");
    }
    await expectFailedClosed(env, new Response(null, { status: 405 }), "profile methods");
  });

  it("a cross-origin preflight gets no permission headers", async () => {
    const env = createTestEnv();
    const res = await profile(env, { method: "OPTIONS", headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "authorization" } });
    expect(res.status).toBe(204);
    for (const [name] of res.headers) expect(name.toLowerCase().startsWith("access-control-")).toBe(false);
  });
});

// --- Preflight on the POST routes ------------------------------------------------

describe.each(ROUTES)("$name: preflight", (route) => {
  it("an OPTIONS request from another site is answered without any Access-Control-* header and without the model", async () => {
    const env = createTestEnv();
    const res = await send(env, route.path, {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type" },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("Allow")).toContain("POST");
    for (const [name] of res.headers) expect(name.toLowerCase().startsWith("access-control-")).toBe(false);
    expect(env.AI.run).not.toHaveBeenCalled();
  });

  it("GET, PUT, PATCH and DELETE are 405 with Allow and spend nothing", async () => {
    const env = createTestEnv();
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      const res = await send(env, route.path, { method, headers: authHeader(env.DEMO_API_KEY_1) });
      expect(res.status, method).toBe(405);
      expect(res.headers.get("Allow")).toBe("POST");
      await expectFailedClosed(env, res, `${method} ${route.path}`);
    }
  });
});
