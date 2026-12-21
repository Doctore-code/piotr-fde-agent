// Minimal A2A (Agent2Agent) server, third protocol alongside REST (/api/chat)
// and MCP (/mcp) - all three share the exact same answerCvQuestion() core,
// so auth, rate-limiting and the model/prompt behave identically no matter
// which protocol a caller uses.
//
// Scope, stated honestly (same style as mcp.js): this implements the A2A
// agent card discovery document plus the synchronous "message/send" JSON-RPC
// method only. It does NOT implement "message/stream" (SSE), push
// notifications, or server-side task persistence/"tasks/get" - every call
// is answered in one request/response round trip and the returned Task is
// always already in its final ("completed") state. That covers the common
// "call this remote agent, get an answer" case; a stateful, streaming A2A
// server was out of scope for the time available here.

import { requireAuth } from "./auth.js";
import { answerCvQuestion } from "./core.js";

// Served unauthenticated at /.well-known/agent-card.json (and the older
// /.well-known/agent.json path, for clients still on the pre-rename spec) -
// it is a public capability description, not data, same reasoning as
// /openapi.yaml.
export const AGENT_CARD = {
  protocolVersion: "0.2.1",
  name: "piotr-fde-agent",
  description:
    "Agent rekrutacyjny reprezentujący Piotra Potajallo (kandydat na Forward Deployed Engineer). " +
    "Odpowiada na pytania o CV, doświadczenie, projekty i ograniczenia kandydata, wyłącznie na podstawie dostarczonego CV.",
  url: "https://piotr-fde-agent.potajallo.workers.dev/a2a",
  version: "1.0.0",
  capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: false },
  defaultInputModes: ["text/plain"],
  defaultOutputModes: ["text/plain"],
  securitySchemes: {
    bearerAuth: { type: "http", scheme: "bearer", description: "Authorization: Bearer <api_key>" },
  },
  security: [{ bearerAuth: [] }],
  skills: [
    {
      id: "ask_about_piotr_cv",
      name: "Ask about Piotr's CV",
      description:
        "Odpowiada na pytania o CV, doświadczenie zawodowe, projekty, kompetencje i ograniczenia Piotra Potajallo.",
      tags: ["recruiting", "cv", "qa"],
      examples: ["What QA experience does Piotr have?", "Jakie projekty budował Piotr samodzielnie?"],
    },
  ],
};

function rpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function extractText(message) {
  if (!message || !Array.isArray(message.parts)) return "";
  return message.parts
    .filter((p) => p && p.kind === "text" && typeof p.text === "string")
    .map((p) => p.text)
    .join("\n");
}

async function handleMessageSend(body, env, auth, ip) {
  const { id, params } = body;
  const question = extractText(params?.message);

  const result = await answerCvQuestion(env, {
    token: auth.token,
    ip,
    message: question,
    history: [],
    fieldName: "message.parts[].text",
  });

  if (!result.ok) {
    return rpcError(id, -32000, result.error);
  }

  const task = {
    id: crypto.randomUUID(),
    contextId: params?.message?.contextId || crypto.randomUUID(),
    status: { state: "completed" },
    kind: "task",
    history: [params?.message].filter(Boolean),
    artifacts: [
      {
        artifactId: crypto.randomUUID(),
        parts: [{ kind: "text", text: result.reply }],
      },
    ],
  };

  return rpcResult(id, task);
}

export async function handleA2a(request, env, corsHeaders) {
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

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";

  let response;
  try {
    if (body?.method === "message/send") {
      response = await handleMessageSend(body, env, auth, ip);
    } else {
      response = rpcError(body?.id ?? null, -32601, `Method not supported: ${body?.method}`);
    }
  } catch {
    response = rpcError(body?.id ?? null, -32603, "Internal error");
  }

  return new Response(JSON.stringify(response, null, 2), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders },
  });
}
