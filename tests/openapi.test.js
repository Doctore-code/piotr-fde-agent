import { describe, it, expect } from "vitest";
import { load } from "js-yaml";
import { OPENAPI_YAML } from "../src/openapi.js";

describe("OPENAPI_YAML", () => {
  it("parses as valid YAML", () => {
    expect(() => load(OPENAPI_YAML)).not.toThrow();
  });

  it("describes the documented endpoints with the expected OpenAPI structure", () => {
    const doc = load(OPENAPI_YAML);
    expect(doc.openapi).toMatch(/^3\./);
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining(["/api/chat", "/api/health", "/api/admin/stats", "/mcp"])
    );
    expect(doc.paths["/api/chat"].post.responses).toHaveProperty("401");
    expect(doc.paths["/api/chat"].post.responses).toHaveProperty("429");
    expect(doc.components.securitySchemes.bearerAuth.scheme).toBe("bearer");
  });
});
