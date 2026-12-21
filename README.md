# piotr-fde-agent

A recruiting agent that represents Piotr Potajallo, candidate for Forward
Deployed Engineer at MKM Labs. It answers questions about his experience,
projects, competencies, limitations, motivation and terms of cooperation. It
reasons from facts (for example, it estimates delivery time from his past
projects), says plainly what it does not know, and invents nothing.

One Cloudflare Worker serves four ways in: a web chat, a REST API, an MCP
server and an A2A server. All four share the same authorization, the same
limits and the same answer logic.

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

Without a valid key or session every endpoint that reaches the model or the
candidate data answers `401`.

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

The public documents contain no secrets and no candidate data beyond the
name. Full schemas: `GET /openapi.yaml`.

## Examples

Replace `<KEY>` with your access key.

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
  "meta": { "requests_used_today": 1, "daily_limit": 40, "key_requests_used_today": 1, "key_daily_limit": 25 }
}
```

Follow-up questions: send the earlier turns in `history`
(`[{"role":"user","content":"..."},{"role":"assistant","content":"..."}]`,
the last 6 entries are used).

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
| Questions per key per day | 25 |
| Questions in total per day (cost cap) | 40 |
| Questions per IP per minute | 8 |
| Login attempts per IP per 10 minutes | 10 |
| Question length | 2,000 characters |
| Request body | 32 KB |
| Answer length | 600 tokens |

The model runs on the Cloudflare Workers AI free allocation, so the cost of
this agent is zero and cannot rise: the global daily cap keeps usage inside
the free allocation, and when the cap is reached the agent answers `429`
instead of calling the model. Counters reset at 00:00 UTC.

## Project layout

```
public/            Web chat: index.html, app.js, app.css (static, no inline code)
src/
  index.js         Router and REST handlers
  core.js          Answer logic shared by REST, MCP and A2A
  prompt.js        System prompt and framing of untrusted input
  profile.js       Knowledge base: CV, recruitment answers, project notes, limitations
  auth.js          Access keys, expiry, same-origin check
  session.js       Signed browser session cookie
  rate_limiter.js  Durable Object: limits, login throttle, A2A conversation memory
  limiter_client.js  Calls into the Durable Object
  http.js          Response helpers, security headers, body limits
  mcp.js           MCP server
  a2a.js           A2A server and agent card
  openapi.js       OpenAPI document
tests/             Vitest suite (122 tests)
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
throttling), limits (per key, global, per IP, concurrency, day rollover),
prompt-injection handling (input check, output check, forged history),
MCP and A2A behaviour including follow-up memory, the HTTP surface (no CORS
header anywhere, strict CSP, no inline code in the page, 404/405/410/413/415)
and that the OpenAPI document matches the routes that exist.

`tests/helpers.js` states what the concurrency test does and does not prove
outside the Cloudflare runtime.

## Deploying

```bash
npx wrangler secret put DEMO_API_KEY_1   # likewise _2, _3
npx wrangler secret put ADMIN_API_KEY
npx wrangler secret put SESSION_SECRET   # 32+ random characters
npx wrangler deploy
```

No LLM provider key is needed or used. Secrets are stored only in
Cloudflare; none is in this repository.
