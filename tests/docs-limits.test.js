// The numbers an evaluator reads in the documentation must be the numbers the
// code enforces. Each one is taken from the source constant, so a change of a
// limit without a change of the docs fails here.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { DAILY_NEURON_BUDGET, GLOBAL_DAILY_LIMIT, PER_KEY_DAILY_LIMIT, IP_BURST_LIMIT, IP_BURST_WINDOW_MS } from "../src/rate_limiter.js";
import { MAX_MESSAGE_LENGTH, MAX_OUTPUT_TOKENS, DEFAULT_PRIMARY_MODEL, DEFAULT_FALLBACK_MODEL } from "../src/core.js";
import { OPENAPI_YAML } from "../src/openapi.js";

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const README = read("README.md");
const ARCHITECTURE = read("ARCHITECTURE.md");
const WRANGLER = read("wrangler.toml");
const thousands = (n) => n.toLocaleString("en-US");

describe("documented limits match the code", () => {
  it("README limits table", () => {
    expect(README).toContain(`**${thousands(DAILY_NEURON_BUDGET)} neurons**`);
    expect(README).toContain(`| Questions per key per day | ${PER_KEY_DAILY_LIMIT} |`);
    expect(README).toContain(`| Questions in total per day | ${GLOBAL_DAILY_LIMIT} |`);
    expect(README).toContain(`| Questions per IP per minute | ${IP_BURST_LIMIT} |`);
    expect(README).toContain(`| Question length | ${thousands(MAX_MESSAGE_LENGTH)} characters |`);
    expect(README).toContain(`| Answer length | ${MAX_OUTPUT_TOKENS} tokens |`);
    expect(IP_BURST_WINDOW_MS).toBe(60_000);
  });

  it("ARCHITECTURE order of checks", () => {
    expect(ARCHITECTURE).toContain(`Per key per day (${PER_KEY_DAILY_LIMIT} requests)`);
    expect(ARCHITECTURE).toContain(`Global per day (${GLOBAL_DAILY_LIMIT} requests)`);
    expect(ARCHITECTURE).toContain(`The day's cost budget (${thousands(DAILY_NEURON_BUDGET)} neurons)`);
    expect(ARCHITECTURE).toContain(`Per IP per minute (${IP_BURST_LIMIT})`);
  });

  it("OpenAPI description", () => {
    const yaml = OPENAPI_YAML;
    expect(yaml).toContain(`dzienny budżet ${DAILY_NEURON_BUDGET} neuronów`);
    expect(yaml).toContain(`${PER_KEY_DAILY_LIMIT} zapytań`);
    expect(yaml).toContain(`${GLOBAL_DAILY_LIMIT} dziennie łącznie`);
    expect(yaml).toContain(`${IP_BURST_LIMIT} na minutę z jednego adresu IP`);
  });

  it("a recruiter's agent can ask a full set of questions in a row without tripping the burst limit", () => {
    // An automated evaluation sends its questions back to back; 15 is the size of the known test set.
    expect(IP_BURST_LIMIT).toBeGreaterThanOrEqual(15);
    expect(IP_BURST_LIMIT).toBeLessThanOrEqual(PER_KEY_DAILY_LIMIT);
  });

  it("says the same about capacity everywhere, and says it is shared", () => {
    const readme = README.match(/about (\d+) answers/);
    const architecture = [...ARCHITECTURE.matchAll(/about (\d+) answers/g)].map((m) => m[1]);
    expect(readme).not.toBeNull();
    expect(architecture.length).toBeGreaterThanOrEqual(2);
    for (const figure of architecture) expect(figure).toBe(readme[1]);
    expect(Number(readme[1])).toBeLessThanOrEqual(PER_KEY_DAILY_LIMIT);
    expect(README).toMatch(/about \d+ answers a day in total, shared by all keys/);
  });
});

describe("documented models match the configuration", () => {
  it("wrangler.toml, README and ARCHITECTURE name the models the code defaults to", () => {
    expect(WRANGLER).toContain(`MODEL_PRIMARY = "${DEFAULT_PRIMARY_MODEL}"`);
    expect(WRANGLER).toContain(`MODEL_FALLBACK = "${DEFAULT_FALLBACK_MODEL}"`);
    for (const doc of [README, ARCHITECTURE]) {
      expect(doc).toContain(DEFAULT_PRIMARY_MODEL);
      expect(doc).toContain(DEFAULT_FALLBACK_MODEL);
    }
  });
});

describe("key advice in the README", () => {
  it("recommends keys that survive being put into the personal link", () => {
    expect(README).toMatch(/openssl rand -hex \d+/);
    expect(README).not.toMatch(/openssl rand -base64/);
  });
});
