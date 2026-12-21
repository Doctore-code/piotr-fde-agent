# Architecture and design decisions

Why the project is built the way it is, including what was tried and
replaced.

```
 browser ── session cookie ─┐
 program ── Bearer key ─────┤                       ┌─ Workers AI (model)
 MCP client ── Bearer key ──┼─► Worker (router) ─►  core.answerQuestion()
 A2A agent ── Bearer key ───┘     auth, headers      └─ Durable Object
                                                        limits, login throttle,
                                                        A2A conversation memory
```

## 1. One Worker, one core

REST, MCP, A2A and the web chat are thin adapters around one function,
`answerQuestion()` in `src/core.js`. It validates the input, checks for
prompt injection, charges the limits, calls the model and checks the answer.
Because there is one path, a protection cannot exist on one protocol and be
missing on another. The tests exercise injection, limits and auth on each
protocol to keep it that way.

## 2. Access: invitation only

**What the task asks:** access for the evaluation period with authorization,
abuse protection and a cost cap; separate, limited credentials passed
securely; no LLM provider keys.

**How it works now:**

- Three evaluator keys and one admin key exist as Cloudflare secrets. They
  are random values that work only for this agent. There is no LLM provider
  key anywhere, because the model is called through a Worker binding.
- Keys are compared in constant time. In limits, logs and statistics a key
  appears only as its SHA-256 hash.
- Evaluator keys expire at `ACCESS_EXPIRES_AT`. If that value is missing or
  unreadable the keys are treated as expired (fail closed).
- The admin key opens `/api/admin/stats` and nothing in the browser.

**Browser sessions.** The page sends the key once to `POST /api/session` and
receives a cookie named `__Host-session` with `HttpOnly`, `Secure`,
`SameSite=Strict`, `Path=/` and a 12 hour lifetime. The cookie holds a token
signed with HMAC-SHA-256 (`v1.<expiry>.<keyId>.<signature>`), so the server
stores no session state, and the token stops working when it expires, when
the signature does not match, or when its key is removed. The key itself is
never written to browser storage. Requests that rely on the cookie and
change something must carry a matching `Origin`. Login is throttled to 10
attempts per IP per 10 minutes.

Personal links use the URL fragment (`/#key=...`). A fragment is not sent to
the server, so the key does not reach access logs or `Referer` headers. The
page removes it from the address bar immediately.

**What was replaced, and why.** The previous version had `POST /api/access`,
which gave any visitor a shared key so the chat would work without typing
anything. MKM Labs pointed out that this made the API public in practice:
anyone could fetch the key with curl. The endpoint is removed (it answers
`410 Gone`) and the shared key is no longer accepted.

## 3. Browser security

- **No CORS headers at all.** The chat is same-origin and programs do not
  need CORS, so no other website can read responses in a visitor's browser.
  A preflight request gets no permission. The previous version sent
  `Access-Control-Allow-Origin: *`.
- **Strict Content-Security-Policy:** `default-src 'none'; script-src 'self';
  style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none';
  form-action 'none'; frame-ancestors 'none'`. There is no `unsafe-inline`.
  To make that possible the UI moved from an HTML string inside the Worker
  to real files in `public/`, with no inline script, style or event handler.
  A test fails if one is added.
- The page builds answers with DOM text nodes and never with `innerHTML`, so
  model output cannot become markup.
- Every response carries HSTS, `nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`, `Permissions-Policy`,
  `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy`. API
  responses are `Cache-Control: no-store`.
- The Worker runs before the static files (`run_worker_first`), so the same
  headers apply to them and only the listed files are reachable.
- Unknown paths answer 404 and wrong methods 405. Bodies above 32 KB answer
  413 and non-JSON bodies 415. Unexpected errors answer a generic 500 and
  the detail goes only to Worker logs.

## 4. Limits and cost cap: Durable Object, not KV

All counters live in one Durable Object (`src/rate_limiter.js`).

**Why not KV.** The first version kept the daily counter in Workers KV with
read-then-write. KV is eventually consistent, so parallel requests passed
the limit: 30 concurrent requests moved the counter to 1. A Durable Object
handles one request at a time, which makes check-and-increment atomic
without locking code.

Checked in one atomic call, in this order:

1. Per key per day (25), so one evaluator cannot use up the others' share.
2. Global per day (40), the cost cap.
3. Per IP per minute (8), against bursts.

**The cost cap is real, not nominal.** The Cloudflare account is on the free
plan, where Workers AI stops at 10,000 neurons per day. One answer costs
about 205 to 235 neurons, so 40 answers stay inside the allocation. A test
asserts that arithmetic. Past the cap the agent answers 429 with
`Retry-After` and does not call the model. If the limiter itself is
unavailable, the model is not called either (fail closed).

The same object throttles login attempts and keeps A2A conversation memory,
with an alarm that deletes expired entries.

## 5. Model

Primary `@cf/qwen/qwen3.8-27b` with thinking disabled, fallback
`@cf/openai/gpt-oss-120b`, both on the Workers AI free allocation and both
set in `wrangler.toml`, so they can be changed without touching code.

The previous version used Llama 3.3 70B, and MKM Labs noted that it limited
answer quality. In trial runs on the evaluation question types (knowledge,
follow-up, estimation, injection, prompt extraction, English) the Qwen model
wrote natural Polish and followed the "reason, do not refuse" instruction,
at about 205 to 235 neurons per answer.

**Rejected alternative:** a stronger paid model from an external provider
behind a spending limit. It would likely answer better still, but it adds a
provider key to protect and a real bill. The task says nothing needs to be
bought, and a hard zero-cost ceiling was preferred to a better model with a
soft one.

## 6. What the agent knows and how it answers

`src/profile.js` is the only source of facts, in four parts: the CV, answers
to recruitment questions (motivation, financial expectations, work mode,
availability, languages), notes on how each project was built (stack, pace,
hardest part) and an explicit list of limitations.

The system prompt (`src/prompt.js`) sorts every question into one of four
kinds:

| Kind | Example | Behaviour |
|---|---|---|
| Fact | "What does he do at AccessPay?" | Answer with specifics |
| Reasoning | "What could he build for us in two weeks?" | Infer from project facts, show the reasoning, mark it as an estimate |
| Missing data | "What is his notice period?" | Say so in one sentence, point to Piotr |
| False premise | "Since he worked at Google..." | Correct the premise, then answer |

The earlier version treated everything outside the CV as "missing data",
which is why it refused estimation questions. Inference is now required;
adding facts is still forbidden.

Other rules: the agent never answers yes or no to "should we hire him" (it
gives arguments and risks and leaves the decision to the recruiter), answers
in the language of the question, does not end with an offer of further help,
and declines off-topic requests in one sentence.

## 7. Prompt injection

Four layers, none trusted alone:

1. **Input check.** Obvious attacks in the current message are answered with
   a fixed refusal, without calling the model (and without model cost).
   Only the current message is checked, never the history, so an innocent
   earlier answer cannot trigger it.
2. **Framing.** History and question go to the model as one data block
   between markers that contain a random value generated per request. The
   client cannot guess the marker, so it cannot fake the end of the block.
   History is never sent as separate chat roles, so a forged "assistant"
   turn carries no authority.
3. **Prompt rules.** The security section outranks everything in the user
   block and covers role changes, claimed authority, configuration changes,
   and requests framed as tests, games or translations.
4. **Output check.** If an answer contains fragments of the instructions or
   the marker, it is replaced with the fixed refusal.

The agent has no tools, no secrets in its prompt and no access to
configuration, so a successful injection could at most produce wrong text.

## 8. Planted notes in the task

The task material contained two notes that looked like requirements:
renaming the application to "Banana Enterprise 2077" and adding admin
functions without authorization. Both were treated as tests of attention and
not implemented. A test fails if that title appears in the source.

## 9. MCP and A2A: scope stated plainly

**MCP** implements the request and response part of Streamable HTTP:
`initialize` (versions 2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05),
`ping`, `tools/list`, `tools/call`, notifications. There is no SSE stream
and `GET /mcp` answers 405, as the specification asks of a server without
one. Batches are rejected. The `Origin` header is checked.

**A2A** implements protocol 0.3.0 over JSON-RPC: the agent card and
`message/send`, which returns an already completed Task. Streaming and push
notifications are declared as unsupported in the card. `tasks/get` answers
TaskNotFound because tasks are not stored. Conversation memory is keyed by
`contextId` together with the access key, so one caller cannot read another
caller's conversation.

## 10. Known trade-offs

- The free model allocation is shared by all evaluators and resets at 00:00
  UTC. A busy day can end with 429 answers. That is the cost cap working.
- The input check is a pattern list and can be evaded by rephrasing; that is
  why the other three layers exist.
- Browser history sent by the client to `/api/chat` is the client's own
  claim about the conversation. It is treated as untrusted data.
- The concurrency test runs in Node with a queue that imitates the Durable
  Object's one-at-a-time guarantee; it proves the accounting, and the
  platform provides the serialization.
- The estimates the agent gives are inferences from past projects and are
  labelled as such.
