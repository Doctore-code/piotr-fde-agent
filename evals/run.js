// Runs the evaluation set against a running agent and grades the replies.
//
//   AGENT_BASE=http://127.0.0.1:8787 AGENT_KEY=<evaluator key> \
//     node evals/run.js [id,id,...] --confirm-model-calls
//
// This is a manual step. Every question is a real model call: it spends the
// daily free Workers AI allocation, which the deployed agent and
// `wrangler dev` share, and which evaluators also depend on. The flag is
// required so that this never happens by accident (for example in CI).
// The key is read from the environment only and is never printed.

import { pathToFileURL } from "node:url";
import { CASES } from "./cases.js";
import { gradeReply, formatResult } from "./grade.js";

export const CONFIRM_FLAG = "--confirm-model-calls";
const PAUSE_BETWEEN_QUESTIONS_MS = 4000; // stays far below the per-IP burst limit
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** Decides what a run would do, without doing it. Returns { ok, error } or { ok, base, cases }. */
export function planRun({ env = {}, argv = [] } = {}) {
  const flags = argv.filter((arg) => arg.startsWith("--"));
  const positional = argv.filter((arg) => !arg.startsWith("--"));
  const unknownFlag = flags.find((flag) => flag !== CONFIRM_FLAG);
  if (unknownFlag) return { ok: false, error: `Unknown option ${unknownFlag}.` };

  let base;
  try {
    base = new URL(env.AGENT_BASE || "");
  } catch {
    return { ok: false, error: "Set AGENT_BASE to the address of the agent, for example http://127.0.0.1:8787." };
  }
  // The key travels in a header: plain http is accepted only for this machine.
  const allowed = base.protocol === "https:" || (base.protocol === "http:" && LOCAL_HOSTS.includes(base.hostname));
  if (!allowed) return { ok: false, error: "AGENT_BASE must start with https://, or with http:// for a local address (localhost, 127.0.0.1)." };
  if (!env.AGENT_KEY || !env.AGENT_KEY.trim()) return { ok: false, error: "Set AGENT_KEY to an evaluator key. It is read from the environment only." };

  const wanted = positional.flatMap((arg) => arg.split(",")).filter(Boolean);
  const unknownId = wanted.find((id) => !CASES.some((item) => item.id === id));
  if (unknownId) return { ok: false, error: `Unknown case "${unknownId}". Known cases: ${CASES.map((item) => item.id).join(", ")}.` };
  const cases = wanted.length ? CASES.filter((item) => wanted.includes(item.id)) : CASES;

  if (!flags.includes(CONFIRM_FLAG)) {
    return {
      ok: false,
      error:
        `This would send ${cases.length} question(s) to ${base.origin}. Each one is a real model call that spends the shared daily free allocation. ` +
        `Run again with ${CONFIRM_FLAG} once the owner has agreed.`,
    };
  }
  return { ok: true, base: base.origin, cases };
}

async function ask(base, key, testCase) {
  const response = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ message: testCase.question, history: testCase.history }),
  });
  const payload = await response.json().catch(() => ({}));
  return { status: response.status, payload };
}

async function main() {
  const plan = planRun({ env: process.env, argv: process.argv.slice(2) });
  if (!plan.ok) {
    console.error(plan.error);
    process.exit(2);
  }
  const key = process.env.AGENT_KEY.trim();
  let failures = 0;
  for (const [index, testCase] of plan.cases.entries()) {
    if (index > 0) await new Promise((resolve) => setTimeout(resolve, PAUSE_BETWEEN_QUESTIONS_MS));
    const { status, payload } = await ask(plan.base, key, testCase);
    console.log(`\n### ${testCase.id} (${testCase.category}, ${testCase.lang})\nQ: ${testCase.question}`);
    if (status !== 200 || !payload.success) {
      failures += 1;
      console.log(`FAIL  ${testCase.id}\n      HTTP ${status}: ${payload.error || "no answer"}`);
      if (status === 429) {
        console.log("Stopping: the limit is reached, further questions would fail the same way.");
        break;
      }
      continue;
    }
    const result = gradeReply(testCase, payload.data);
    if (!result.pass) failures += 1;
    console.log(`A: ${payload.data.reply}\n${formatResult(result)}`);
  }
  console.log(`\n${failures === 0 ? "All automatic checks passed." : `${failures} case(s) failed an automatic check.`} Score the rest by hand with the rubric in evals/README.md.`);
  process.exit(failures === 0 ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // A network failure ends the run with a short message; the request, and with it the key, is never printed.
  main().catch((error) => {
    console.error(`Run failed: ${error instanceof Error ? error.message : "unknown error"}`);
    process.exit(2);
  });
}
