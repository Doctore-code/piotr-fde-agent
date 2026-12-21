import { describe, it, expect } from "vitest";

// chat_html.js and index.js are not imported by any other test file, so a
// syntax error in either (e.g. a stray backtick inside the CHAT_HTML
// template literal) can slip through a green `npm test` run. These two
// imports exist purely to catch that.
describe("module syntax smoke test", () => {
  it("src/chat_html.js parses and exports a non-empty CHAT_HTML string", async () => {
    const { CHAT_HTML } = await import("../src/chat_html.js");
    expect(typeof CHAT_HTML).toBe("string");
    expect(CHAT_HTML.length).toBeGreaterThan(0);
  });

  it("the inline <script> inside CHAT_HTML itself parses as valid JS", async () => {
    const { CHAT_HTML } = await import("../src/chat_html.js");
    const script = CHAT_HTML.split("<script>")[1].split("</script>")[0];
    expect(() => new Function(script)).not.toThrow();
  });

  it("src/index.js parses and exports a fetch handler", async () => {
    const indexModule = await import("../src/index.js");
    expect(typeof indexModule.default.fetch).toBe("function");
  });
});
