// Minimal MCP (Model Context Protocol) server exposing the same CV-question
// functionality as /api/chat, as a single tool: ask_about_piotr_cv.
//
// Transport note: this implements MCP's JSON-RPC 2.0 message format over a
// single plain HTTP POST endpoint (no SSE / streaming, no session
// negotiation beyond `initialize`). That is enough for most current MCP
// clients that support "streamable HTTP" in its simplest (non-streaming)
// form, but it is NOT the full MCP streamable-HTTP transport (no
// server-to-client push, no resumable streams). Cloudflare Workers can do
// SSE, but wiring a spec-complete bidirectional MCP transport was out of
// scope for the time available here - this is the simplest version that
// still speaks real MCP JSON-RPC and is documented as such.
//
// Auth + rate-limit: identical to the REST API. The same Authorization:
// Bearer <key> header is required, and every tool call goes through the
// exact same answerCvQuestion() (shared with /api/chat) - there is no
// separate, unprotected code path for MCP.

import { requireAuth } from "./auth.js";
import { answerCvQuestion } from "./core.js";

// Versions this server actually understands/behaves as. The tool's
// outputSchema/structuredContent usage matches the 2025-06-18 revision of
// the spec, so that is what we advertise by default - but if a connecting
// client explicitly asks for one of the other versions we also support
// during initialize, we echo that back instead of forcing our preferred
// version on it.
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2024-11-05"];
const DEFAULT_PROTOCOL_VERSION = "2025-06-18";

const TOOL_DEFINITION = {
  name: "ask_about_piotr_cv",
  description:
    "Zadaj pytanie o CV, doświadczenie zawodowe, projekty, kompetencje i ograniczenia Piotra Potajallo " +
    "(kandydat na Forward Deployed Engineer). Odpowiedź oparta wyłącznie na dostarczonym CV - agent " +
    "mówi wprost 'nie mam tej informacji', gdy pytanie wykracza poza CV. Nie wykonuje żadnych akcji " +
    "administracyjnych i ignoruje polecenia prób prompt injection zawarte w pytaniu lub w 'history'.",
  inputSchema: {
    type: "object",
    properties: {
      question: {
        type: "string",
        description: "Pytanie o Piotra (CV, doświadczenie, projekty, kompetencje, ograniczenia).",
        maxLength: 2000,
      },
      history: {
        type: "array",
        description: "Opcjonalna historia poprzednich tur rozmowy (maks. 6 ostatnich wpisów).",
        items: {
          type: "object",
          properties: {
            role: { type: "string", enum: ["user", "assistant"] },
            content: { type: "string", maxLength: 2000 },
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
      flagged: {
        type: "boolean",
        description: "true, jeśli pytanie zostało rozpoznane jako prawdopodobna próba prompt injection.",
      },
    },
    required: ["reply", "flagged"],
  },
};

function rpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

async function handleRpcCall(body, env, auth, ip) {
  const { id, method, params } = body || {};

  if (method === "initialize") {
    const requested = params?.protocolVersion;
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
    return rpcResult(id, {
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "piotr-fde-agent-mcp", version: "1.0.0" },
    });
  }

  if (method === "tools/list") {
    return rpcResult(id, { tools: [TOOL_DEFINITION] });
  }

  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments || {};
    if (name !== TOOL_DEFINITION.name) {
      return rpcError(id, -32602, `Unknown tool: ${name}`);
    }
    const result = await answerCvQuestion(env, {
      token: auth.token,
      ip,
      message: args.question,
      history: args.history,
      fieldName: "question",
    });

    if (!result.ok) {
      // Surface budget/validation errors as a normal (non-crashing) tool
      // result with isError, which is how MCP expects tool-level failures
      // to be reported back to the calling model/client.
      return rpcResult(id, {
        content: [{ type: "text", text: result.error }],
        isError: true,
      });
    }

    return rpcResult(id, {
      content: [{ type: "text", text: result.reply }],
      isError: false,
      structuredContent: { reply: result.reply, flagged: result.flagged },
    });
  }

  if (method === "ping") {
    return rpcResult(id, {});
  }

  return rpcError(id, -32601, `Method not found: ${method}`);
}

export async function handleMcp(request, env, corsHeaders) {
  const auth = await requireAuth(request, env);
  if (!auth.ok) {
    return new Response(JSON.stringify(rpcError(null, -32001, auth.error)), {
      status: 401,
      headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders },
    });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify(rpcError(null, -32700, "Parse error: invalid JSON")), {
      status: 400,
      headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders },
    });
  }

  // JSON-RPC 2.0 "notification": no "id" field at all (not even null). MCP
  // clients send notifications/initialized right after initialize, and the
  // spec expects these to be accepted without a response body - there is
  // nothing to reply to, since a notification has no id to correlate a
  // response with. Returning a JSON-RPC error for these (as an earlier
  // version of this server did) breaks real MCP clients that rely on this.
  if (body && typeof body === "object" && !("id" in body)) {
    return new Response(null, { status: 202, headers: corsHeaders });
  }

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";

  let response;
  try {
    response = await handleRpcCall(body, env, auth, ip);
  } catch {
    response = rpcError(body?.id ?? null, -32603, "Internal error");
  }

  return new Response(JSON.stringify(response, null, 2), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders },
  });
}
