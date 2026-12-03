import { describe, it, expect } from "vitest";
import { handleMcp } from "../src/mcp.js";
import { createTestEnv, makeRequest, authHeader } from "./helpers.js";

const CORS = { "Access-Control-Allow-Origin": "*" };

async function callMcp(env, body, { auth = true } = {}) {
  const headers = { "Content-Type": "application/json", ...(auth ? authHeader(env.DEMO_API_KEY_1) : {}) };
  const req = makeRequest("https://x/mcp", { method: "POST", headers, body });
  return handleMcp(req, env, CORS);
}

describe("MCP server - auth", () => {
  it("rejects requests with no Authorization header (401)", async () => {
    const env = createTestEnv();
    const res = await callMcp(env, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { auth: false });
    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json.error).toBeTruthy();
  });

  it("accepts a valid demo key", async () => {
    const env = createTestEnv();
    const res = await callMcp(env, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(200);
  });
});

describe("MCP server - initialize", () => {
  it("defaults to protocolVersion 2025-06-18 when the client does not request one", async () => {
    const env = createTestEnv();
    const res = await callMcp(env, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    const json = await res.json();
    expect(json.result.protocolVersion).toBe("2025-06-18");
  });

  it("echoes back a supported protocolVersion the client explicitly requests", async () => {
    const env = createTestEnv();
    const res = await callMcp(env, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05" },
    });
    const json = await res.json();
    expect(json.result.protocolVersion).toBe("2024-11-05");
  });

  it("falls back to the default for an unsupported requested version", async () => {
    const env = createTestEnv();
    const res = await callMcp(env, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "1999-01-01" },
    });
    const json = await res.json();
    expect(json.result.protocolVersion).toBe("2025-06-18");
  });
});

describe("MCP server - notifications (M1 regression)", () => {
  it("responds 202 with an empty body to a notification (no 'id' field)", async () => {
    const env = createTestEnv();
    const req = makeRequest("https://x/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeader(env.DEMO_API_KEY_1) },
      body: { jsonrpc: "2.0", method: "notifications/initialized", params: {} },
    });
    const res = await handleMcp(req, env, CORS);
    expect(res.status).toBe(202);
    const text = await res.text();
    expect(text).toBe("");
  });
});

describe("MCP server - tools/list", () => {
  it("lists exactly the ask_about_piotr_cv tool with a schema", async () => {
    const env = createTestEnv();
    const res = await callMcp(env, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    const json = await res.json();
    expect(json.result.tools).toHaveLength(1);
    expect(json.result.tools[0].name).toBe("ask_about_piotr_cv");
    expect(json.result.tools[0].inputSchema.required).toContain("question");
  });
});

describe("MCP server - tools/call", () => {
  it("calls the tool and returns a reply via content[0].text and structuredContent", async () => {
    const env = createTestEnv();
    const res = await callMcp(env, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "ask_about_piotr_cv", arguments: { question: "Jakie ma Piotr doswiadczenie?" } },
    });
    const json = await res.json();
    expect(json.result.isError).toBe(false);
    expect(json.result.content[0].type).toBe("text");
    expect(typeof json.result.content[0].text).toBe("string");
    expect(json.result.structuredContent.flagged).toBe(false);
  });

  it("reports a validation error (missing 'question') as an isError tool result, mentioning the right field", async () => {
    const env = createTestEnv();
    const res = await callMcp(env, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "ask_about_piotr_cv", arguments: {} },
    });
    const json = await res.json();
    expect(json.result.isError).toBe(true);
    expect(json.result.content[0].text).toContain("'question'");
  });

  it("rejects an unknown tool name", async () => {
    const env = createTestEnv();
    const res = await callMcp(env, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "delete_everything", arguments: {} },
    });
    const json = await res.json();
    expect(json.error).toBeTruthy();
    expect(json.error.code).toBe(-32602);
  });
});

describe("MCP server - unknown method", () => {
  it("returns a JSON-RPC method-not-found error", async () => {
    const env = createTestEnv();
    const res = await callMcp(env, { jsonrpc: "2.0", id: 1, method: "something/unsupported" });
    const json = await res.json();
    expect(json.error.code).toBe(-32601);
  });
});
