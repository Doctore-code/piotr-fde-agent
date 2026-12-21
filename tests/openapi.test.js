import { describe, it, expect } from "vitest";
import { load } from "js-yaml";
import { OPENAPI_YAML } from "../src/openapi.js";
import { createTestEnv, send, authHeader } from "./helpers.js";

const doc = load(OPENAPI_YAML);
const HTTP_METHODS = ["get", "post", "delete", "head", "put", "patch"];

describe("OpenAPI document", () => {
  it("is valid YAML with the OpenAPI 3 structure and bearer auth", () => {
    expect(doc.openapi).toMatch(/^3\./);
    expect(doc.components.securitySchemes.bearerAuth.scheme).toBe("bearer");
    expect(doc.paths["/api/chat"].post.responses).toEqual(expect.objectContaining({ 200: expect.anything(), 400: expect.anything(), 401: expect.anything(), 429: expect.anything() }));
  });

  it("is served publicly as YAML", async () => {
    const res = await send(createTestEnv(), "/openapi.yaml");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("yaml");
    expect(await res.text()).toBe(OPENAPI_YAML);
  });

  it("documents only routes that exist, with methods the server accepts", async () => {
    const env = createTestEnv();
    for (const [path, item] of Object.entries(doc.paths)) {
      for (const method of HTTP_METHODS.filter((m) => item[m])) {
        const res = await send(env, path, { method: method.toUpperCase(), headers: authHeader(env.DEMO_API_KEY_1) });
        expect([404, 405], `${method.toUpperCase()} ${path}`).not.toContain(res.status);
      }
    }
  });

  it("documents the usage counters every answer carries, including the cost budget", () => {
    expect(Object.keys(doc.components.schemas.Usage.properties)).toEqual(
      expect.arrayContaining(["requests_used_today", "daily_limit", "key_requests_used_today", "key_daily_limit", "neurons_used_today", "neuron_daily_budget"])
    );
  });

  it("does not document the removed key-issuing endpoint or any secret value", () => {
    expect(doc.paths).not.toHaveProperty("/api/access");
    expect(OPENAPI_YAML).not.toMatch(/DEMO_API_KEY|ADMIN_API_KEY|SESSION_SECRET/);
  });
});
