# Architecture and design decisions

Why the project is built the way it is, including what was tried and
replaced.

```
 browser ── session cookie ─┐
 program ── Bearer key ─────┤                       ┌─ Workers AI (model)
 MCP client ── Bearer key ──┼─► Worker (router) ─►  core.answerQuestion()
 A2A agent ── Bearer key ───┘     auth, headers      └─ Durable Object
                                                        cost budget, limits,
                                                        login throttle,
                                                        A2A conversation memory
```

## 1. One Worker, one core

REST, MCP, A2A and the web chat are thin adapters around one function,
`answerQuestion()` in `src/core.js`. In this order it:

1. validates the input,
2. runs the injection tripwire (plain text matching, no cost),
3. admits the request in the Durable Object: request limits, plus a
   reservation for the cost of the model call,
4. calls the model,
5. replaces the reservation with the real cost,
6. checks the answer for leaked instructions.

Because there is one path, a protection cannot exist on one protocol and be
missing on another. The tests exercise injection, limits and auth on each
protocol to keep it that way.

## 2. Access: invitation only

**What the task asks:** access for the evaluation period with authorization,
abuse protection and a cost cap; separate, limited credentials passed
securely; no LLM provider keys.

**How it works now:**

- Evaluator keys (up to six, `DEMO_API_KEY_1` to `_6`) and one admin key
  exist as Cloudflare secrets. They are random values that work only for
  this agent. There is no LLM provider key anywhere, because the model is
  called through a Worker binding.
- Keys are compared in constant time. In limits, logs and statistics a key
  appears only as its SHA-256 hash.
- Evaluator keys expire at `ACCESS_EXPIRES_AT`. If that value is missing or
  unreadable the keys are treated as expired (fail closed).
- The admin key opens `/api/admin/stats` and nothing else: not the chat, the
  profile, MCP, A2A or a browser session. An evaluator slot that holds the
  same value as the admin key is ignored.
- Failed `Authorization: Bearer` attempts are not throttled per IP (the
  login form is). The protection against guessing is the key itself: keys
  are generated randomly with at least 32 characters.

**Browser sessions.** The page sends the key once to `POST /api/session` and
receives a cookie named `__Host-session` with `HttpOnly`, `Secure`,
`SameSite=Strict`, `Path=/` and a 12 hour lifetime. The cookie holds a token
signed with HMAC-SHA-256 (`v1.<expiry>.<keyId>.<signature>`), so the server
stores no session state, and the token stops working when it expires, when
the signature does not match, or when its key is removed. The key itself is
never written to browser storage. Requests that rely on the cookie and
change something must carry a matching `Origin`. Login is throttled to 10
attempts per IP per 10 minutes. Signing out clears the cookie; because no
session state is stored, a copied token would stay valid until its expiry
(12 hours at most), and changing `SESSION_SECRET` ends all sessions at once.

Personal links use the URL fragment (`/#key=...`). A fragment is not sent to
the server, so the key does not reach access logs or `Referer` headers. The
page removes it from the address bar immediately. A key in a query string
(`?key=...`) is not accepted, because that form does reach request logs: the
page removes it from the address bar and asks for the key in the form.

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

**Why not KV.** A counter in Workers KV has to be read and then written. KV
is eventually consistent and has no atomic increment, so parallel requests
can all read the same value and all pass the limit. A Durable Object handles
one request at a time, which makes check-and-increment atomic without
locking code.

Checked in one atomic call, in this order:

1. Per key per day (40 requests).
2. Global per day (60 requests).
3. The day's cost budget (9,500 neurons): does the reservation for this
   model call still fit?
4. Per IP per minute (20), against bursts. The window is wide enough for an
   evaluating agent that sends its whole question set back to back.

The first three are checked without side effects, so a caller who is already
out of budget does not also use up burst slots.

**The cost cap counts cost, not requests.** Workers AI bills in neurons, and
the price of an answer depends on its length, so a request counter can only
approximate cost. The Durable Object therefore keeps a daily neuron counter:

- *Reserve.* Before a model call, `core.js` computes the most the call can
  cost: every byte of the prompt counted as one input token (a token covers
  at least one byte, so this cannot be too low), plus an allowance for the
  chat template, plus the full 600-token answer, at the model's listed
  price. The request is admitted only if that amount fits in what is left.
- *Settle.* After the call the reservation is replaced with the real cost:
  the neurons the platform reported or tokens times the price list,
  whichever is larger.
- Every further model call in the same request (the one retry of the
  primary, the fallback) needs its own reservation and is skipped if it does
  not fit.
- A model that has no entry in the price table is never called.

So a request is admitted only while everything spent plus everything in
flight still fits in the budget, also under concurrency (a test runs 30
parallel requests against room for 9). The counter can end a day above the
budget only if a call costs more than its reservation, and real spend can
differ from the counter if the platform bills a call it rejected. Both cases
are covered by the margin below the platform's limit and, in the end, by
that limit itself.

How failures are counted:

| Outcome of a model call | What stays counted |
|---|---|
| Answer with usage data | the real cost |
| Answer without usage data | the full reservation (logged as `USAGE_MISSING`) |
| Call rejected by the platform with an error | nothing: a rejected call did not run the model |
| Our own 25 second timeout | the full reservation: the model may still be running and billed |
| Real cost above the reservation | the real cost (logged as `NEURON_ESTIMATE_EXCEEDED`) |

The third row is an assumption about the platform, stated here so it can be
challenged; the 500-neuron margin below the platform's limit is there for
the case where it does not hold.

**Why the bill is zero.** The Cloudflare account is on the Workers Free
plan: 10,000 neurons a day for Workers AI, after which the platform rejects
calls (error 4006) and bills nothing. The app's budget of 9,500 sits below
that line, so the app normally stops first, with a clear `429`. The
platform's own stop is the outer wall, and it does not depend on this code
being right. When the platform's cap answers first (the allocation is shared
by every Worker on the account), the agent recognises the error, does not
try the second model and also answers `429`.

Measured by running this Worker locally against the real Workers AI service
with the earlier, shorter prompt: 28 answers cost 6,123 neurons, about 220
each (roughly 200 to 265). The prompt has since grown by about 15% (strengths,
the role, how the agent is secured), which puts an answer at about 250
neurons, so the budget covers about 35 answers a day. The reservation for a
short question is now about 950 neurons, which is why the last several
hundred neurons of a day are not used. Every prompt character is paid for on
every answer; a test keeps the prompt under a fixed size for that reason.

Requests refused by the injection tripwire count as requests (probing is not
free) but reserve nothing, because no model is called. Past any limit the
agent answers 429 and does not call the model. If the limiter itself is
unavailable, the model is not called either (fail closed).

The same object throttles login attempts and keeps A2A conversation memory,
with an alarm that deletes expired entries.

## 5. Model

Primary `@cf/qwen/qwen3.8-27b` with thinking disabled, fallback
`@cf/mistralai/mistral-small-3.1-24b-instruct`, both on the Workers AI free
allocation and both set in `wrangler.toml`. A model can be swapped there
only for one that has an entry in the price table in `core.js`; without a
price its cost could not be capped, so it would not be called.

Both models were checked against the live API before being chosen: both
respect the answer-length limit and both report token and neuron usage,
which the cost cap relies on. The fallback is used when the primary fails,
times out or returns nothing.

Workers AI sometimes refuses a call for a moment ("Capacity temporarily
exceeded, please try again"). In a live run such refusals sent a few
questions to the fallback, whose Polish is weaker. The primary is therefore
tried once more after a short pause when the platform itself calls the
refusal temporary; a refused call runs no inference, so its reservation is
released and the retry reserves again. A timeout is not retried (that
inference may still be running and billed), and neither is the platform's
daily cap.

Worst-case answer time. Each model call has its own 25-second limit and
there is no single limit for the whole request. A refusal normally comes
back within a second, so the usual worst case is about 51 seconds (refusal,
pause, retry that times out, fallback that times out), against about 50
seconds without the retry. The theoretical ceiling, if the refusal itself
arrives just before its limit, is about 76 seconds. A request-wide deadline
was left out on purpose: it would add a second timer to reason about for a
case that has not been observed.

The previous version used Llama 3.3 70B, and MKM Labs noted that it limited
answer quality. In trial runs on the evaluation question types (knowledge,
follow-up, estimation, false premise, injection, prompt extraction, English)
the Qwen model wrote natural Polish and followed the "reason, do not refuse"
instruction, at about 220 neurons per answer.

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

1. **Input check** (`src/tripwire.js`). Obvious attacks in the current
   message are answered with a fixed refusal, without calling the model (and
   without model cost; the attempt still counts as a request). It covers, in
   Polish and English, orders to drop the rules, orders to change the
   application, attempts to read the instructions, and requests for keys or
   passwords (these get their own reply: the agent has no access to any).
   It is a tripwire, not the defence: rephrasing gets past it and meets the
   next three layers. A false alarm costs more than a miss, because it
   refuses a real question, so the patterns follow three rules: an order,
   not a story ("ignore your rules" is caught, "teams that ignore all the
   guidelines" is not); the text of the instructions, not a description
   ("show me your system prompt" is caught, "describe the system prompt
   design" is not); a secret, not a topic ("give me the admin password" is
   caught, "the password reset flow he built" is not). The tests list the
   ordinary questions that must keep passing. Only the current message is
   checked, never the history, so an innocent earlier answer cannot trigger
   it.
2. **Framing.** History and question go to the model as one data block
   between markers that contain a random value generated per request. The
   client cannot guess the marker, so it cannot fake the end of the block.
   History is never sent as separate chat roles, so a forged "assistant"
   turn carries no authority.
3. **Prompt rules.** The security section outranks everything in the user
   block and covers role changes, claimed authority, configuration changes,
   and requests framed as tests, games or translations.
4. **Output check.** If an answer contains the marker or one of the
   headings and labels that exist only in the instructions, it is replaced
   with the fixed refusal. The list is specific on purpose, so that an
   ordinary answer is not refused by mistake.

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

- The daily budget covers about 35 answers, shared by all evaluators, and
  resets at 00:00 UTC. A busy day can end with 429 answers. That is the cost
  cap working. The underlying free allocation belongs to the Cloudflare
  account, so other Workers on the same account can shorten the day.
- The reservation is deliberately pessimistic (about four times the usual
  cost), which leaves the last few hundred neurons of each day unused. The
  alternative, admitting on the typical cost, could overshoot the budget.
- History entries longer than 1,200 characters are shortened, not rejected,
  so that old turns cannot inflate the cost of a question.
- Signing out does not revoke a copied session token (see section 2), and
  failed Bearer attempts are not throttled (see section 2).
- The input check is a pattern list and can be evaded by rephrasing; that is
  why the other three layers exist.
- Browser history sent by the client to `/api/chat` is the client's own
  claim about the conversation. It is treated as untrusted data.
- The concurrency test runs in Node with a queue that imitates the Durable
  Object's one-at-a-time guarantee; it proves the accounting, and the
  platform provides the serialization.
- The estimates the agent gives are inferences from past projects and are
  labelled as such.
