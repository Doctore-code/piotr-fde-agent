import { describe, it, expect } from "vitest";
import { handleA2a, AGENT_CARD } from "../src/a2a.js";
import { createTestEnv, makeRequest, authHeader } from "./helpers.js";

const CORS = { "Access-Control-Allow-Origin": "*" };

async function callA2a(env, body, { auth = true } = {}) {
  const headers = { "Content-Type": "application/json", ...(auth ? authHeader(env.DEMO_API_KEY_1) : {}) };
  const req = makeRequest("https://x/a2a", { method: "POST", headers, body });
  return handleA2a(req, env, CORS);
}

describe("A2A server - agent card", () => {
  it("advertises the bearer security scheme and one skill", () => {
    expect(AGENT_CARD.securitySchemes.bearerAuth.scheme).toBe("bearer");
    expect(AGENT_CARD.skills).toHaveLength(1);
    expect(AGENT_CARD.skills[0].id).toBe("ask_about_piotr_cv");
  });
});

describe("A2A server - auth", () => {
  it("rejects requests with no Authorization header (401)", async () => {
    const env = createTestEnv();
    const res = await callA2a(env, { jsonrpc: "2.0", id: 1, method: "message/send", params: {} }, { auth: false });
    expect(res.status).toBe(401);
  });
});

describe("A2A server - message/send", () => {
  it("answers a text message and returns a completed task with a text artifact", async () => {
    const env = createTestEnv();
    const res = await callA2a(env, {
      jsonrpc: "2.0",
      id: 1,
      method: "message/send",
      params: { message: { parts: [{ kind: "text", text: "Jakie ma Piotr doswiadczenie?" }] } },
    });
    const json = await res.json();
    expect(json.result.status.state).toBe("completed");
    expect(json.result.artifacts[0].parts[0].kind).toBe("text");
    expect(typeof json.result.artifacts[0].parts[0].text).toBe("string");
  });

  it("surfaces a validation error (empty message) as a JSON-RPC error", async () => {
    const env = createTestEnv();
    const res = await callA2a(env, {
      jsonrpc: "2.0",
      id: 1,
      method: "message/send",
      params: { message: { parts: [] } },
    });
    const json = await res.json();
    expect(json.error).toBeTruthy();
  });
});

describe("A2A server - unknown method", () => {
  it("returns a JSON-RPC method-not-found error", async () => {
    const env = createTestEnv();
    const res = await callA2a(env, { jsonrpc: "2.0", id: 1, method: "message/stream", params: {} });
    const json = await res.json();
    expect(json.error.code).toBe(-32601);
  });
});
