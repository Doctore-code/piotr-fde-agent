// Documentation contract: the programmatic-access examples in README.md are
// parsed out of the file and replayed against the Worker, so the README cannot
// promise a request or response shape the code does not honour. The examples
// are read from the README itself (not copied here), so when the README
// changes the test follows it.
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createTestEnv, authHeader, send } from "./helpers.js";
import { MAX_BODY_BYTES } from "../src/http.js";
import { MAX_MESSAGE_LENGTH, MAX_HISTORY_MESSAGES, MAX_HISTORY_MESSAGE_LENGTH, MAX_OUTPUT_TOKENS } from "../src/core.js";
import {
  DAILY_NEURON_BUDGET,
  GLOBAL_DAILY_LIMIT,
  PER_KEY_DAILY_LIMIT,
  IP_BURST_LIMIT,
  LOGIN_ATTEMPT_LIMIT,
  LOGIN_ATTEMPT_WINDOW_MS,
  CONTEXT_MAX_MESSAGES,
  CONTEXT_TTL_MS,
} from "../src/rate_limiter.js";
import { SESSION_TTL_MS } from "../src/session.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const README = readFileSync(ROOT + "README.md", "utf8").replaceAll("\r\n", "\n");

// --- README parsing ----------------------------------------------------------

function codeBlocks(lang) {
  return [...README.matchAll(new RegExp("```" + lang + "\\n([\\s\\S]*?)```", "g"))].map((m) => m[1]);
}

/** Turns a `curl` example into { path, headers, body } with <KEY> replaced. */
function parseCurl(block, key) {
  const url = block.match(/curl[^\n]*?(https:\/\/[^\s\\"']+)/)?.[1] ?? block.match(/(https:\/\/[^\s\\"']+)/)[1];
  const path = new URL(url).pathname;
  const headers = {};
  for (const [, name, value] of block.matchAll(/-H\s+"([^:"]+):\s*([^"]*)"/g)) headers[name] = value.replaceAll("<KEY>", key);
  const body = block.match(/-d\s+'([\s\S]*?)'\s*$/m)?.[1];
  return { path, headers, body: body === undefined ? undefined : JSON.parse(body) };
}

const curls = codeBlocks("bash").filter((block) => block.includes("curl"));
const exampleFor = (pathname) => curls.find((block) => new URL(block.match(/https:\/\/[^\s\\"']+/)[0]).pathname === pathname);

async function replay(env, block) {
  const { path, headers, body } = parseCurl(block, env.DEMO_API_KEY_1);
  return send(env, path, { method: "POST", headers, body });
}

const METER_KEYS = ["requests_used_today", "daily_limit", "key_requests_used_today", "key_daily_limit", "neurons_used_today", "neuron_daily_budget"];

// --- Examples ----------------------------------------------------------------

describe("README: the curl examples exist and are well formed", () => {
  it("has a REST, an MCP and an A2A example, each with Bearer auth and JSON content type", () => {
    expect(curls).toHaveLength(3);
    for (const path of ["/api/chat", "/mcp", "/a2a"]) {
      const block = exampleFor(path);
      expect(block, path).toBeDefined();
      const { headers, body } = parseCurl(block, "k");
      expect(headers.Authorization).toBe("Bearer k");
      expect(headers["Content-Type"]).toBe("application/json");
      expect(body).toBeTypeOf("object");
    }
  });
});

describe("README: REST example", () => {
  it("returns the documented envelope, with exactly the documented usage counters", async () => {
    const env = createTestEnv();
    const res = await replay(env, exampleFor("/api/chat"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/^application\/json/);
    const payload = await res.json();

    const documented = JSON.parse(codeBlocks("json").find((block) => block.includes('"requests_used_today"')));
    expect(Object.keys(payload).sort()).toEqual(Object.keys(documented).sort());
    expect(Object.keys(payload.data).sort()).toEqual(Object.keys(documented.data).sort());
    expect(Object.keys(payload.meta).sort()).toEqual(Object.keys(documented.meta).sort());
    expect(Object.keys(payload.meta).sort()).toEqual([...METER_KEYS].sort());
    expect(payload.success).toBe(true);
    expect(payload.data).toEqual({ reply: "MOCK_REPLY", flagged: false });
    expect(env.AI.run).toHaveBeenCalledTimes(1);
  });

  it("accepts the documented history shape and honours the documented limits on it", async () => {
    expect(README).toContain(`the last ${MAX_HISTORY_MESSAGES} entries`);
    expect(README).toContain(`each shortened to ${MAX_HISTORY_MESSAGE_LENGTH.toLocaleString("en-US")} characters`);
    const env = createTestEnv();
    const history = Array.from({ length: MAX_HISTORY_MESSAGES + 4 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `T${String(i).padStart(2, "0")}-` + "x".repeat(MAX_HISTORY_MESSAGE_LENGTH + 50),
    }));
    const res = await send(env, "/api/chat", { method: "POST", headers: authHeader(env.DEMO_API_KEY_1), body: { message: "A co dalej?", history } });
    expect(res.status).toBe(200);
    const turn = env.AI.run.mock.calls[0][1].messages[1].content;
    expect(turn).toContain("T04-");
    expect(turn).toContain(`T${String(history.length - 1).padStart(2, "0")}-`);
    expect(turn).not.toContain("T03-");
    expect(turn).not.toContain("x".repeat(MAX_HISTORY_MESSAGE_LENGTH + 1));
  });
});

describe("README: MCP example (initialize, tools/list, tools/call)", () => {
  const rpc = (env, body) => send(env, "/mcp", { method: "POST", headers: authHeader(env.DEMO_API_KEY_1), body });

  it("the README tools/call example answers with a JSON-RPC result carrying the text and the structured reply", async () => {
    const env = createTestEnv();
    const example = parseCurl(exampleFor("/mcp"), env.DEMO_API_KEY_1);
    expect(example.body).toMatchObject({ jsonrpc: "2.0", method: "tools/call", params: { name: "ask_about_piotr_cv" } });
    const res = await replay(env, exampleFor("/mcp"));
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload).toMatchObject({ jsonrpc: "2.0", id: example.body.id });
    expect(payload.result.isError).toBe(false);
    expect(payload.result.content[0]).toEqual({ type: "text", text: "MOCK_REPLY" });
    expect(payload.result.structuredContent).toEqual({ reply: "MOCK_REPLY", flagged: false });
    expect(env.AI.run).toHaveBeenCalledTimes(1);
  });

  it("the full handshake works: initialize, notifications/initialized, tools/list, tools/call", async () => {
    const env = createTestEnv();
    const init = await (
      await rpc(env, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "readme-check", version: "1.0.0" } },
      })
    ).json();
    expect(init).toMatchObject({ jsonrpc: "2.0", id: 1 });
    expect(init.result.protocolVersion).toBe("2025-06-18");
    expect(init.result.serverInfo.name).toBe("piotr-fde-agent");
    expect(init.result.capabilities).toHaveProperty("tools");

    const initialized = await rpc(env, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(initialized.status).toBe(202);

    const list = await (await rpc(env, { jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
    const tools = Object.fromEntries(list.result.tools.map((tool) => [tool.name, tool]));
    // Exactly the tools the README lists, with the argument names it documents.
    for (const name of [...README.matchAll(/^- `([a-z_]+)`/gm)].map((m) => m[1])) expect(tools, name).toHaveProperty(name);
    expect(Object.keys(tools).sort()).toEqual(["ask_about_piotr_cv", "get_candidate_profile"]);
    expect(Object.keys(tools.ask_about_piotr_cv.inputSchema.properties).sort()).toEqual(["history", "question"]);
    expect(tools.ask_about_piotr_cv.inputSchema.required).toEqual(["question"]);

    const profile = await (await rpc(env, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_candidate_profile", arguments: {} } })).json();
    expect(profile.result.isError).toBe(false);
    expect(profile.result.structuredContent).toBeTypeOf("object");
    expect(JSON.parse(profile.result.content[0].text)).toEqual(profile.result.structuredContent);
    expect(env.AI.run).not.toHaveBeenCalled(); // "no model call"
  });

  it("the documented client configuration points at a real endpoint and uses Bearer auth", async () => {
    const config = JSON.parse(codeBlocks("json").find((block) => block.includes("mcpServers")));
    const server = Object.values(config.mcpServers)[0];
    expect(server.type).toBe("http");
    expect(server.headers.Authorization).toBe("Bearer <KEY>");
    const env = createTestEnv();
    const res = await send(env, new URL(server.url).pathname, {
      method: "POST",
      headers: { Authorization: server.headers.Authorization.replace("<KEY>", env.DEMO_API_KEY_1) },
      body: { jsonrpc: "2.0", id: 1, method: "ping" },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).result).toEqual({});
  });
});

describe("README: A2A example", () => {
  const card = async (env) => (await send(env, "/.well-known/agent-card.json")).json();

  it("the agent card is public at the documented path and points at the endpoint of the example", async () => {
    expect(README).toContain("`GET /.well-known/agent-card.json`");
    const env = createTestEnv();
    const res = await send(env, "/.well-known/agent-card.json");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(new URL(body.url).pathname).toBe(new URL(exampleFor("/a2a").match(/https:\/\/[^\s\\"']+/)[0]).pathname);
    expect(body.protocolVersion).toBe("0.3.0");
    expect(README).toContain(`A2A ${body.protocolVersion}`);
  });

  it("message/send returns a completed Task with the answer in result.status.message and result.artifacts", async () => {
    const env = createTestEnv();
    const example = parseCurl(exampleFor("/a2a"), env.DEMO_API_KEY_1);
    const res = await replay(env, exampleFor("/a2a"));
    expect(res.status).toBe(200);
    const { jsonrpc, id, result } = await res.json();
    expect({ jsonrpc, id }).toEqual({ jsonrpc: "2.0", id: example.body.id });
    expect(result.kind).toBe("task");
    expect(result.status.state).toBe("completed");
    expect(result.status.message.parts[0].text).toBe("MOCK_REPLY");
    expect(result.artifacts[0].parts[0].text).toBe("MOCK_REPLY");
    expect(result.contextId).toBeTypeOf("string");
  });

  it("sending result.contextId back makes the agent remember the conversation", async () => {
    const env = createTestEnv();
    const first = await (await replay(env, exampleFor("/a2a"))).json();
    const example = parseCurl(exampleFor("/a2a"), env.DEMO_API_KEY_1);
    const followUp = structuredClone(example.body);
    followUp.params.message.messageId = "m2";
    followUp.params.message.parts = [{ kind: "text", text: "A co jeszcze?" }];
    followUp.params.message.contextId = first.result.contextId;
    const res = await send(env, "/a2a", { method: "POST", headers: authHeader(env.DEMO_API_KEY_1), body: followUp });
    expect(res.status).toBe(200);
    const second = await res.json();
    expect(second.result.contextId).toBe(first.result.contextId);
    const turn = env.AI.run.mock.calls[1][1].messages[1].content;
    expect(turn).toContain(example.body.params.message.parts[0].text); // the first question came back as history
    expect(turn).toContain("MOCK_REPLY");
  });

  it("the memory limits stated in the README match the code (last 6 messages, one hour)", () => {
    expect(README).toContain(`last ${CONTEXT_MAX_MESSAGES} messages, one hour`);
    expect(CONTEXT_TTL_MS).toBe(60 * 60 * 1000);
  });

  it("the card declares bearer auth, the way the README tells callers to authenticate", async () => {
    const body = await card(createTestEnv());
    expect(body.securitySchemes.bearerAuth).toMatchObject({ type: "http", scheme: "bearer" });
  });
});

// --- Endpoint table ----------------------------------------------------------

/** Rows of the README "Endpoints" table: { methods, path, access }. */
function endpointRows() {
  const section = README.split("## Endpoints")[1].split("##")[0];
  return [...section.matchAll(/^\|\s*([A-Z, ]+?)\s*\|\s*`([^`]+)`\s*\|\s*([^|]+?)\s*\|/gm)].map((m) => ({
    methods: m[1].split(",").map((method) => method.trim()),
    path: m[2],
    access: m[3],
  }));
}

describe("README: endpoint table", () => {
  const rows = endpointRows();

  it("lists every route the Worker has", () => {
    expect(rows.map((row) => row.path).sort()).toEqual(
      ["/", "/api/chat", "/api/profile", "/api/health", "/api/session", "/api/admin/stats", "/mcp", "/a2a", "/.well-known/agent-card.json", "/openapi.yaml", "/.well-known/security.txt"].sort()
    );
  });

  it("every documented method is routed (never 404/405), and every other method on the path is 405", async () => {
    const env = createTestEnv();
    for (const row of rows) {
      for (const method of row.methods) {
        const res = await send(env, row.path, { method });
        expect([404, 405], `${method} ${row.path}`).not.toContain(res.status);
      }
      // PUT is documented nowhere, so it is refused everywhere.
      const put = await send(env, row.path, { method: "PUT" });
      expect(put.status, `PUT ${row.path}`).toBe(405);
    }
  });

  it("'public' rows answer without a key, 'key or session' rows answer 401 without one", async () => {
    const env = createTestEnv();
    for (const row of rows) {
      if (row.access !== "public" && row.access !== "key or session") continue;
      const method = row.methods[0];
      const res = await send(env, row.path, { method, ...(method === "POST" ? { body: { message: "x" } } : {}) });
      expect(res.status, `${method} ${row.path}`).toBe(row.access === "public" ? 200 : 401);
    }
    expect(env.AI.run).not.toHaveBeenCalled();
  });

  it("the admin row opens with the admin key and refuses an evaluator key", async () => {
    const env = createTestEnv();
    const row = rows.find((r) => r.access === "admin key");
    expect((await send(env, row.path, { headers: authHeader(env.ADMIN_API_KEY) })).status).toBe(200);
    expect((await send(env, row.path, { headers: authHeader(env.DEMO_API_KEY_1) })).status).toBe(401);
  });

  it("a key opens the 'key or session' routes and /api/profile makes no model call", async () => {
    const env = createTestEnv();
    const headers = authHeader(env.DEMO_API_KEY_1);
    expect((await send(env, "/api/profile", { headers })).status).toBe(200);
    expect((await send(env, "/api/health", { headers })).status).toBe(200);
    expect((await send(env, "/api/health", { method: "HEAD", headers })).status).toBe(200);
    expect(env.AI.run).not.toHaveBeenCalled();
  });
});

// --- Access rules stated in the README ----------------------------------------

describe("README: access rules", () => {
  it("a key in a query string is never accepted", async () => {
    expect(README).toMatch(/never in a query string/);
    const env = createTestEnv();
    for (const param of ["key", "api_key", "access_token"]) {
      const res = await send(env, `/api/profile?${param}=${env.DEMO_API_KEY_1}`);
      expect(res.status, param).toBe(401);
    }
  });

  it("the browser session cookie has the documented flags and lifetime", async () => {
    const env = createTestEnv();
    const res = await send(env, "/api/session", { method: "POST", headers: { Origin: "https://agent.test" }, body: { key: env.DEMO_API_KEY_1 } });
    const cookie = res.headers.get("Set-Cookie");
    for (const flag of ["HttpOnly", "Secure", "SameSite=Strict"]) {
      expect(README).toContain(flag);
      expect(cookie).toContain(flag);
    }
    expect(README).toContain(`${SESSION_TTL_MS / 3_600_000} hours`);
    expect(cookie).toContain(`Max-Age=${SESSION_TTL_MS / 1000}`);
    expect(cookie).not.toContain(env.DEMO_API_KEY_1);
  });

  it("there is no endpoint that hands out keys: the old one is gone", async () => {
    expect(README).toMatch(/no endpoint that hands\s+out keys/);
    const env = createTestEnv();
    for (const method of ["GET", "POST"]) expect((await send(env, "/api/access", { method })).status).toBe(410);
  });

  it("environment and secret names mentioned in the README are the ones the code reads", () => {
    const sources = ["auth.js", "session.js", "index.js"].map((file) => readFileSync(ROOT + "src/" + file, "utf8")).join("\n");
    for (const name of ["ADMIN_API_KEY", "SESSION_SECRET", "ACCESS_EXPIRES_AT"]) {
      expect(README, name).toContain(name);
      expect(sources, name).toContain(name);
    }
    expect(README).toContain("DEMO_API_KEY_1");
    expect(sources).toContain("DEMO_API_KEY_");
    expect(readFileSync(ROOT + "wrangler.toml", "utf8")).toContain("ACCESS_EXPIRES_AT");
  });
});

// --- Limits table ------------------------------------------------------------

/** "9,500 neurons" -> 9500; "32 KB" -> 32. Reads the first number in a table cell. */
function limitsTable() {
  const section = README.split("## Limits and cost cap")[1].split("**How the cost cap works.**")[0];
  const rows = {};
  for (const [, label, value] of section.matchAll(/^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*$/gm)) {
    rows[label.replaceAll("*", "")] = Number(value.replaceAll("*", "").match(/[\d,]+/)?.[0].replaceAll(",", ""));
  }
  return rows;
}

describe("README: limits table matches the code constants", () => {
  const table = limitsTable();
  const value = (label) => {
    const key = Object.keys(table).find((name) => name.toLowerCase().includes(label.toLowerCase()));
    expect(key, label).toBeDefined();
    return table[key];
  };

  it.each([
    ["Model cost per day", DAILY_NEURON_BUDGET],
    ["per key per day", PER_KEY_DAILY_LIMIT],
    ["in total per day", GLOBAL_DAILY_LIMIT],
    ["per IP per minute", IP_BURST_LIMIT],
    ["Login attempts", LOGIN_ATTEMPT_LIMIT],
    ["Question length", MAX_MESSAGE_LENGTH],
    ["Answer length", MAX_OUTPUT_TOKENS],
  ])("%s", (label, expected) => {
    expect(value(label)).toBe(expected);
  });

  it("request body limit (KB) and login window (minutes)", () => {
    expect(value("Request body") * 1024).toBe(MAX_BODY_BYTES);
    expect(README).toContain(`per IP per ${LOGIN_ATTEMPT_WINDOW_MS / 60_000} minutes`);
  });
});

// --- Files the README names ---------------------------------------------------

describe("README: project layout", () => {
  it("every file named in the layout block exists", () => {
    const layout = README.match(/```\n(public\/[\s\S]*?)```/)[1];
    const names = [...layout.matchAll(/^\s{2}([a-z_]+\.js)\s/gm)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(8);
    for (const name of names) expect(existsSync(ROOT + "src/" + name), `src/${name}`).toBe(true);
    for (const file of ["index.html", "app.js", "app.css"]) expect(existsSync(ROOT + "public/" + file), file).toBe(true);
    expect(existsSync(ROOT + "wrangler.toml")).toBe(true);
    expect(existsSync(ROOT + "ARCHITECTURE.md")).toBe(true);
  });
});
