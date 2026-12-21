// MCP (Model Context Protocol) server: JSON-RPC 2.0 over one HTTP POST
// endpoint, answered with plain JSON.
//
// Scope, stated plainly: this is the request/response part of the
// Streamable HTTP transport. There is no SSE stream and no server-initiated
// message, because neither tool needs one. GET /mcp therefore answers 405,
// which is what the spec asks of a server that offers no stream.
//
// Auth, limits and the model call are the same code as REST: every tool call
// goes through requireAuth() and answerQuestion().

import { requireAuth } from "./auth.js";
import { answerQuestion, MAX_MESSAGE_LENGTH, MAX_HISTORY_MESSAGES, MAX_HISTORY_MESSAGE_LENGTH } from "./core.js";
import { STRUCTURED_PROFILE } from "./profile.js";
import { json, empty, clientIp, readJsonBody } from "./http.js";

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const DEFAULT_PROTOCOL_VERSION = "2025-06-18";
const SERVER_INFO = { name: "piotr-fde-agent", title: "Agent rekrutacyjny Piotra Potajallo", version: "2.0.0" };

const ASK_TOOL = {
  name: "ask_about_piotr_cv",
  title: "Zapytaj o kandydata",
  description:
    "Zadaj pytanie o Piotra Potajallo, kandydata na Forward Deployed Engineer w MKM Labs: doświadczenie, projekty, " +
    "kompetencje, ograniczenia, motywacja, oczekiwania finansowe, dostępność, tryb pracy. Agent wnioskuje z faktów " +
    "(np. szacuje czas realizacji na podstawie projektów), mówi wprost, czego nie wie, i nie zmyśla. Odpowiada po polsku " +
    "lub po angielsku, zgodnie z językiem pytania. Każde wywołanie zużywa 1 zapytanie z dziennego limitu klucza.",
  inputSchema: {
    type: "object",
    properties: {
      question: { type: "string", description: "Pytanie o kandydata.", minLength: 1, maxLength: MAX_MESSAGE_LENGTH },
      history: {
        type: "array",
        description: `Opcjonalnie: poprzednie tury tej rozmowy, od najstarszej (uwzględniane jest ostatnie ${MAX_HISTORY_MESSAGES}). Pozwala zadawać pytania nawiązujące.`,
        items: {
          type: "object",
          properties: {
            role: { type: "string", enum: ["user", "assistant"] },
            content: { type: "string", description: `Treść tury. Dłuższa niż ${MAX_HISTORY_MESSAGE_LENGTH} znaków jest skracana.` },
          },
          required: ["role", "content"],
        },
      },
    },
    required: ["question"],
  },
  outputSchema: {
    type: "object",
    properties: {
      reply: { type: "string" },
      flagged: { type: "boolean", description: "true, gdy pytanie rozpoznano jako próbę prompt injection i odrzucono." },
    },
    required: ["reply", "flagged"],
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
};

const PROFILE_TOOL = {
  name: "get_candidate_profile",
  title: "Profil kandydata (dane strukturalne)",
  description:
    "Zwraca ustrukturyzowany profil Piotra Potajallo jako JSON: doświadczenie, umiejętności, projekty, warunki " +
    "(motywacja, finanse, tryb pracy, dostępność) i ograniczenia. Bez wywołania modelu: nie zużywa limitu zapytań.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

function rpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function toolError(id, text) {
  return rpcResult(id, { content: [{ type: "text", text }], isError: true });
}

async function callTool(id, params, env, auth, ip) {
  const args = params?.arguments && typeof params.arguments === "object" ? params.arguments : {};

  if (params?.name === PROFILE_TOOL.name) {
    return rpcResult(id, {
      content: [{ type: "text", text: JSON.stringify(STRUCTURED_PROFILE, null, 2) }],
      structuredContent: STRUCTURED_PROFILE,
      isError: false,
    });
  }

  if (params?.name === ASK_TOOL.name) {
    const result = await answerQuestion(env, {
      keyId: auth.keyId,
      ip,
      message: args.question,
      history: args.history,
      fieldName: "question",
    });
    // Tool-level failures (limit reached, bad input) are reported as a tool
    // result with isError, so the calling model can read and react to them.
    if (!result.ok) return toolError(id, result.error);
    return rpcResult(id, {
      content: [{ type: "text", text: result.reply }],
      structuredContent: { reply: result.reply, flagged: result.flagged },
      isError: false,
    });
  }

  return rpcError(id, -32602, `Unknown tool: ${String(params?.name).slice(0, 100)}`);
}

async function handleRpc(body, env, auth, ip) {
  const { id, method, params } = body;

  switch (method) {
    case "initialize": {
      const requested = params?.protocolVersion;
      return rpcResult(id, {
        protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : DEFAULT_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions:
          "Use ask_about_piotr_cv for any question about the candidate (it reasons and answers in Polish or English). " +
          "Use get_candidate_profile for structured facts without spending the daily question limit.",
      });
    }
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: [ASK_TOOL, PROFILE_TOOL] });
    case "tools/call":
      return callTool(id, params, env, auth, ip);
    default:
      return rpcError(id, -32601, `Method not found: ${String(method).slice(0, 100)}`);
  }
}

export async function handleMcp(request, env) {
  // Required by the MCP transport spec (DNS-rebinding protection): a browser
  // page on another origin must not be able to drive this endpoint.
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json(rpcError(null, -32600, "Origin not allowed"), 403);
  }

  const auth = await requireAuth(request, env);
  if (!auth.ok) {
    return json(rpcError(null, -32001, auth.error), auth.status, { "WWW-Authenticate": 'Bearer realm="piotr-fde-agent"' });
  }

  const parsed = await readJsonBody(request);
  if (!parsed.ok) {
    return json(rpcError(null, parsed.status === 400 ? -32700 : -32600, parsed.error), parsed.status);
  }
  const body = parsed.body;
  if (!body || typeof body !== "object" || Array.isArray(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return json(rpcError(null, -32600, "Invalid Request: expected a single JSON-RPC 2.0 request object (batches are not supported)."), 400);
  }

  // A notification has no id and gets no response body (202 Accepted).
  if (!("id" in body)) return empty(202);

  try {
    return json(await handleRpc(body, env, auth, clientIp(request)));
  } catch {
    return json(rpcError(body.id ?? null, -32603, "Internal error"));
  }
}
