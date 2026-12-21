# piotr-fde-agent

A recruiting agent that represents Piotr Potajallo, candidate for Forward
Deployed Engineer at MKM Labs. It answers questions about his experience,
projects, competencies, limitations, motivation and terms of cooperation. It
reasons from facts (for example, it estimates delivery time from his past
projects), says plainly what it does not know, and invents nothing.

One Cloudflare Worker serves four ways in: a web chat, a REST API, an MCP
server and an A2A server. All four share the same authorization, the same
limits and the same answer logic.

The model runs on Cloudflare Workers AI: `@cf/qwen/qwen3.8-27b`, with
`@cf/mistralai/mistral-small-3.1-24b-instruct` as the fallback. No external
LLM provider and no provider key are involved.

Live: `https://piotr-fde-agent.potajallo.workers.dev`

Design decisions and trade-offs: see `ARCHITECTURE.md`.

## Access

Access is by invitation only. There is no sign-up and no endpoint that hands
out keys.

- Each evaluator receives a personal access key by e-mail. The keys are
  separate from everything else: they are not LLM provider keys (none exist
  in this system), they only work for this agent, they are limited per day
  and they expire on the date in `ACCESS_EXPIRES_AT`.
- **In a browser:** open the personal link from the e-mail
  (`https://piotr-fde-agent.potajallo.workers.dev/#key=<key>`) or type the
  key into the login form. The page exchanges it once for a session cookie
  (`HttpOnly`, `Secure`, `SameSite=Strict`, 12 hours) and removes the key
  from the address bar. The key is never stored in the browser.
- **From a program or another agent:** send `Authorization: Bearer <key>`.
- A key is accepted in the `Authorization` header and in the login form,
  never in a query string. The personal link carries it after `#`, a part of
  the address that browsers do not send to any server.
- Signing out clears the cookie in that browser. The session token itself
  stays valid until it expires (12 hours at most); changing `SESSION_SECRET`
  ends all sessions at once.

Without a valid key or session every endpoint that reaches the model or the
candidate data answers `401`. The admin key opens the usage statistics and
nothing else.

## Endpoints

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/` | public | Web chat (login form until signed in) |
| POST | `/api/chat` | key or session | Ask a question |
| GET | `/api/profile` | key or session | Structured candidate profile (no model call, costs no quota) |
| GET, HEAD | `/api/health` | key or session | Health check |
| GET, POST, DELETE | `/api/session` | see below | Browser session: status, sign in, sign out |
| GET | `/api/admin/stats` | admin key | Today's usage |
| POST | `/mcp` | key or session | MCP, JSON-RPC 2.0 |
| POST | `/a2a` | key or session | A2A 0.3.0, JSON-RPC 2.0 |
| GET | `/.well-known/agent-card.json` | public | A2A agent card |
| GET | `/openapi.yaml` | public | OpenAPI 3 description |
| GET | `/.well-known/security.txt` | public | Security contact |

The public documents contain no secrets. The only candidate data in them is
the name and the contact e-mail (page footer and `security.txt`). Full
schemas: `GET /openapi.yaml`.

## Examples

Replace `<KEY>` with your access key. To check a key without spending an
answer, call `GET /api/profile` with the same `Authorization: Bearer <KEY>`
header: it returns the structured profile and makes no model call.

### REST

```bash
curl -s https://piotr-fde-agent.potajallo.workers.dev/api/chat \
  -H "Authorization: Bearer <KEY>" \
  -H "Content-Type: application/json" \
  -d '{"message": "Jaki projekt Piotr zrobiłby u nas w 2 tygodnie?"}'
```

```json
{
  "success": true,
  "data": { "reply": "...", "flagged": false },
  "meta": {
    "requests_used_today": 1, "daily_limit": 60,
    "key_requests_used_today": 1, "key_daily_limit": 40,
    "neurons_used_today": 219, "neuron_daily_budget": 9500
  }
}
```

Follow-up questions: send the earlier turns in `history`
(`[{"role":"user","content":"..."},{"role":"assistant","content":"..."}]`;
the last 6 entries are used, each shortened to 1,200 characters).

### MCP

Endpoint `https://piotr-fde-agent.potajallo.workers.dev/mcp`, transport
"Streamable HTTP" (request and response, no SSE stream), header
`Authorization: Bearer <KEY>`. Tools:

- `ask_about_piotr_cv` (`question`, optional `history`): answers a question.
- `get_candidate_profile`: structured profile as JSON, no model call.

```bash
curl -s https://piotr-fde-agent.potajallo.workers.dev/mcp \
  -H "Authorization: Bearer <KEY>" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"ask_about_piotr_cv","arguments":{"question":"What are his weaknesses for this role?"}}}'
```

Client configuration (for example Claude Code or any MCP client that
supports HTTP servers):

```json
{
  "mcpServers": {
    "piotr-fde-agent": {
      "type": "http",
      "url": "https://piotr-fde-agent.potajallo.workers.dev/mcp",
      "headers": { "Authorization": "Bearer <KEY>" }
    }
  }
}
```

### A2A

Agent card: `GET /.well-known/agent-card.json`. Method `message/send`
returns a completed Task with the answer in `result.status.message` and in
`result.artifacts`. Send `result.contextId` back in the next message and the
agent remembers the conversation (last 6 messages, one hour).

```bash
curl -s https://piotr-fde-agent.potajallo.workers.dev/a2a \
  -H "Authorization: Bearer <KEY>" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"message/send","params":{"message":{"kind":"message","role":"user","messageId":"m1","parts":[{"kind":"text","text":"Jakie doświadczenie ma Piotr?"}]}}}'
```

## Limits and cost cap

| Limit | Value |
|---|---|
| **Model cost per day (the cost cap)** | **9,500 neurons**, about 35 answers a day in total, shared by all keys |
| Questions per key per day | 40 |
| Questions in total per day | 60 |
| Questions per IP per minute | 20 |
| Login attempts per IP per 10 minutes | 10 |
| Question length | 2,000 characters |
| Request body | 32 KB |
| Answer length | 600 tokens |

Whichever limit is reached first applies, and the agent then answers `429`
without calling the model. Counters reset at 00:00 UTC. Every answer reports
the current usage in `meta`.

**How the cost cap works.** Workers AI bills in "neurons". Before each model
call the Worker reserves the most that call can cost (prompt size in bytes
and the full answer length, at the model's listed price). If the reservation
does not fit in what is left of the day's 9,500 neurons, the model is not
called. After the call the reservation is replaced with the cost the
platform reported. In a test run of 28 questions with the earlier, shorter
prompt an answer cost about 220 neurons on average (roughly 200 to 265). The
prompt has grown by about 15% since, so an answer is now about 250 neurons
and the reservation for a short question about 950.

The per-key and total limits count requests; the cost cap counts what the
model really used. In practice the cost cap is reached first, so plan for
about 35 answers a day across all keys, not 40 per key.

**Why the cost is zero.** The Cloudflare account is on the Workers Free plan.
Its Workers AI allocation is 10,000 neurons a day; beyond that the platform
rejects calls with an error and bills nothing. The app's own budget sits
below that line, so it normally stops first with a clear message. The
allocation belongs to the account, not to this Worker: if other Workers on
the account use it up, this agent answers `429` earlier than its own budget
would require.

## Project layout

```
public/            Web chat: index.html, app.js, app.css (static, no inline code)
src/
  index.js         Router and REST handlers
  core.js          Answer logic shared by REST, MCP and A2A
  tripwire.js      Fixed refusal for obvious attacks, before any model call
  prompt.js        System prompt and framing of untrusted input
  profile.js       Knowledge base: CV, recruitment answers, project notes, limitations
  auth.js          Access keys, expiry, same-origin check
  session.js       Signed browser session cookie
  rate_limiter.js  Durable Object: cost budget, limits, login throttle, A2A conversation memory
  limiter_client.js  Calls into the Durable Object
  http.js          Response helpers, security headers, body limits
  mcp.js           MCP server
  a2a.js           A2A server and agent card
  openapi.js       OpenAPI document
tests/             Vitest suite (about 750 tests)
evals/             Conversation-quality question set, grader and manual runner
wrangler.toml      Worker configuration
```

## Tests

```bash
npm install
npm test
```

The suite sends requests through the real Worker entry point with the model
and the Durable Object runtime replaced by in-memory stand-ins. It covers
access (keys, expiry, sessions, cookie flags, cross-origin requests, login
throttling), the cost budget (reservation, settlement, concurrency, model
errors and timeouts, the platform's own cap), limits (per key, global, per
IP, day rollover), prompt-injection handling (input check, output check, forged history),
MCP and A2A behaviour including follow-up memory, the HTTP surface (no CORS
header anywhere, strict CSP, no inline code in the page, 404/405/410/413/415)
and that the OpenAPI document matches the routes that exist.

`tests/helpers.js` states what the concurrency test does and does not prove
outside the Cloudflare runtime.

### Conversation quality

The suite above shows that the code does what it should. It does not show
that the model answers well, because the model is scripted there. For that
there is a fixed set of 15 questions in Polish and English (knowledge of
the candidate, follow-ups, estimates, a false premise, an off-topic
request, injection, extraction of the prompt and of keys, private data) with an automatic grader and a scoring rubric in
[`evals/`](evals/README.md). The grader and the runner are themselves
covered by `tests/evals.test.js` without any model call. A real run spends
the shared daily allocation, so it is a manual step that needs an explicit
flag; see the README in that directory.

### Manual review of the web chat

A short pass for a reviewer, in a browser. Steps 1 to 3 and 7 call no model.

1. **Personal link.** Open `/#key=<key>`. The chat opens and the key
   disappears from the address bar.
2. **Login form.** Open `/` in a private window. Submitting an empty form
   says "Wpisz kod dostępu z wiadomości e-mail."; a wrong code shows an
   error under the field and the chat does not open.
3. **Key in the wrong place.** Open `/?key=<key>`. The key is not accepted
   and the form says to paste it instead.
4. **Language.** Ask one question in Polish and one in English. Each answer
   comes back in the language of its question, and "Pozostało pytań dziś"
   goes down by one each time.
5. **Follow-up.** Ask about one project, then "A co było w nim
   najtrudniejsze?". The answer is about that project.
6. **New conversation.** "Nowa rozmowa" clears the transcript and brings
   the suggested questions back; a follow-up asked now has no earlier
   context to lean on.
7. **Keyboard and width.** Enter sends, Shift+Enter starts a new line, the
   counter under the box runs to 2000. Tab reaches every control with a
   visible focus ring. At a width of 375 px nothing scrolls sideways.
8. **Expired session.** Delete the session cookie in the browser's developer
   tools and send a question. The login form returns with "Sesja wygasła...";
   after logging in, the question is back in the box.
9. **Limit reached.** Only visible once a limit is hit (`429`): the reason
   appears as an error message, the question returns to the box and the
   counter updates. `tests/ui-static.test.js` covers this path, so there is
   no need to exhaust the allocation to see it.
10. **Log out.** "Wyloguj" returns to the login form and the conversation is
    gone, also after a reload.

## Deploying

```bash
npx wrangler secret put DEMO_API_KEY_1   # evaluator keys: any of _1 to _6
npx wrangler secret put ADMIN_API_KEY
npx wrangler secret put SESSION_SECRET   # 32+ random characters
npx wrangler deploy
```

Generate every key and the session secret randomly, for example with
`openssl rand -hex 24` (48 characters). Use only letters, digits, `-` and
`_` in evaluator keys, so that a key can be put into the personal link
(`/#key=<key>`) and into a header without escaping. Length matters: the
login form is throttled per IP, but failed `Authorization: Bearer` attempts
are not, so what stops guessing is the length of the key (a random key of 32
or more characters cannot be guessed).

No LLM provider key is needed or used. Secrets are stored only in
Cloudflare; none is in this repository.
