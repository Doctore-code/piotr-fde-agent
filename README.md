# piotr-fde-agent

A small recruiting agent representing Piotr Potajallo (candidate for Forward
Deployed Engineer at MKM Labs). It answers questions about his CV,
experience, projects, competencies and limitations - strictly grounded in
the CV text, with no fabrication. Available as a web chat (zero manual
key-copying - access is issued automatically per browser session), a REST
API, an MCP (Model Context Protocol) tool server, and an A2A (Agent2Agent)
server, all behind the same authorization and rate-limiting.

Live deployment: `https://piotr-fde-agent.potajallo.workers.dev`

See `ARCHITECTURE.md` for the design decisions and trade-offs behind this.

## Endpoints

| Method | Path                 | Auth required          | Purpose |
|--------|----------------------|-------------------------|---------|
| GET    | `/`                  | none                     | Web chat UI (self-service access, no key-pasting) |
| POST   | `/api/access`        | none (IP-rate-limited)   | Issues a demo API key automatically to the browser |
| GET    | `/openapi.yaml`      | none (docs, no secrets)  | OpenAPI spec |
| GET    | `/.well-known/agent-card.json` | none (docs, no secrets) | A2A agent card |
| POST   | `/api/chat`          | Bearer (demo or admin)   | Ask a question about Piotr's CV |
| GET/HEAD | `/api/health`      | Bearer (demo or admin)   | Health check |
| GET    | `/api/admin/stats`   | Bearer (admin only)      | Daily budget usage stats |
| POST   | `/mcp`               | Bearer (demo or admin)   | MCP JSON-RPC 2.0 (tool: `ask_about_piotr_cv`) |
| POST   | `/a2a`               | Bearer (demo or admin)   | A2A JSON-RPC 2.0 (method: `message/send`) |

Full request/response schemas: `GET /openapi.yaml` (or see `src/openapi.js`).

Every endpoint except the static chat page, `/api/access`, the OpenAPI doc,
and the A2A agent card requires `Authorization: Bearer <api_key>`. There is
no unauthenticated path to the model or to any data.

`/api/access` hands out a dedicated `DEMO_API_KEY_PUBLIC` to anonymous web
visitors (own 15/day cap, separate from the three evaluator keys' reserved
60/day) and is itself rate-limited per IP (5 issuances/hour) so it can't be
used to mint unlimited fresh keys. A visitor given a direct link with
`?key=<their own demo key>` (e.g. `/?key=<evaluator_key>`) uses that key
outright and never touches the shared public pool at all - that's the link
to send to a specific evaluator so a stray visitor can't burn their budget.

### Example: REST API

```bash
curl -s -X POST https://piotr-fde-agent.potajallo.workers.dev/api/chat \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <YOUR_API_KEY>" \
  -d '{"message": "What QA experience does Piotr have?"}'
```

### Example: MCP

```bash
curl -s -X POST https://piotr-fde-agent.potajallo.workers.dev/mcp \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <YOUR_API_KEY>" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"ask_about_piotr_cv","arguments":{"question":"What QA experience does Piotr have?"}}}'
```

### Example: A2A

```bash
curl -s -X POST https://piotr-fde-agent.potajallo.workers.dev/a2a \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <YOUR_API_KEY>" \
  -d '{"jsonrpc":"2.0","id":1,"method":"message/send","params":{"message":{"parts":[{"kind":"text","text":"What QA experience does Piotr have?"}]}}}'
```

Agent card (no auth): `GET /.well-known/agent-card.json`.

## Project layout

```
src/
  index.js        Worker entrypoint: routing, REST handlers, security/CORS headers
  core.js         Shared "answer a CV question" logic (system prompt, tripwire, model call)
  auth.js         Bearer-key auth + Durable Object rate-limiter client
  rate_limiter.js RateLimiter Durable Object (atomic global/per-key/per-IP budget)
  mcp.js          MCP JSON-RPC 2.0 handler (tools/list, tools/call, initialize, notifications)
  a2a.js          A2A JSON-RPC 2.0 handler (message/send) + agent card
  openapi.js      OpenAPI 3.0 spec, served at /openapi.yaml
  cv.js           The CV text itself - the only source of truth the agent can draw on
  chat_html.js    Static web chat page
tests/            Vitest suite (see "Tests" below)
wrangler.toml     Cloudflare Worker config (Workers AI binding, Durable Object binding)
```

## Running locally

```bash
npm install
npx wrangler dev
```

This runs the Worker locally via `wrangler dev`. Note: the `AI` binding
(Cloudflare Workers AI) and the `RATE_LIMITER` Durable Object binding both
require a Cloudflare account; `wrangler dev` will proxy AI calls to your
real Cloudflare account unless you set up local mocking. For fully offline
development/testing, use the test suite instead (see below), which mocks
both the AI binding and the rate limiter.

You'll also need local secrets for a full local run - either set them via
`wrangler dev`'s `.dev.vars` file (not committed) or `wrangler secret put`
against your own account:

- `ADMIN_API_KEY`
- `DEMO_API_KEY_1`, `DEMO_API_KEY_2`, `DEMO_API_KEY_3` - reserved for named evaluators, 20/day each
- `DEMO_API_KEY_PUBLIC` - **required**, issued automatically by `/api/access` to anonymous web
  visitors, capped at its own 15/day so it can never draw down the evaluator keys' budget above.
  If this secret is missing, `/api/access` falls back to handing out one of the evaluator keys
  instead, which defeats the whole point of having a separate public pool - always set it.

## Tests

```bash
npm test
```

Runs the Vitest suite (`tests/`): auth (401/200 paths) including
`issueAccessKey`'s own per-IP issuance limit and cross-IP isolation,
rate-limiter atomicity and per-key/per-IP isolation, the prompt-injection
tripwire (including the F1 regression - history must never be scanned,
only the current message), MCP protocol behavior (`initialize`,
`tools/list`, `tools/call`, notifications), A2A protocol behavior (agent
card contents, `message/send` success/validation/auth paths, unknown
method handling), and OpenAPI YAML validity. The AI binding and the
Durable Object are mocked (see `tests/helpers.js` for the honest caveat on
what the rate-limiter "concurrency" test does and doesn't prove in a plain
Node process vs. the real Cloudflare Durable Objects runtime).

## Deploying

```bash
npx wrangler deploy
```

Requires `wrangler login` against the target Cloudflare account, plus the
secrets above already set via `wrangler secret put <NAME>`. No external LLM
API key is required - the model runs on Cloudflare Workers AI, bound
directly into the Worker.
