// A2A (Agent2Agent) server, protocol version 0.3.0, JSON-RPC binding.
//
// Scope, stated plainly: the agent card plus the synchronous "message/send"
// method. Every call returns a Task that is already "completed". There is no
// streaming, no push notification and no task store ("tasks/get" answers
// TaskNotFound) - a recruiter's agent asks a question and gets the answer in
// the same round trip.
//
// Follow-up questions work: send the contextId from the previous Task and
// the agent remembers the last turns of that conversation (kept in the
// Durable Object for an hour, per access key).

import { requireAuth, sha256Hex } from "./auth.js";
import { answerQuestion } from "./core.js";
import { getContext, appendContext } from "./limiter_client.js";
import { json, clientIp, readJsonBody } from "./http.js";

// Standard JSON-RPC codes plus the A2A-specific ones this server can return.
const CODE = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  taskNotFound: -32001,
  unsupportedOperation: -32004,
  // Implementation-defined (JSON-RPC server-error range).
  unauthorized: -32010,
  rateLimited: -32011,
  upstreamUnavailable: -32012,
};

const CONTEXT_ID_PATTERN = /^[A-Za-z0-9._:-]{1,100}$/;

export function buildAgentCard(origin) {
  return {
    protocolVersion: "0.3.0",
    name: "piotr-fde-agent",
    description:
      "Agent rekrutacyjny Piotra Potajallo, kandydata na Forward Deployed Engineer w MKM Labs. Odpowiada na pytania o " +
      "doświadczenie, projekty, kompetencje, ograniczenia, motywację i warunki współpracy. Wnioskuje z faktów, nie zmyśla.",
    url: `${origin}/a2a`,
    preferredTransport: "JSONRPC",
    version: "2.0.0",
    provider: { organization: "Piotr Potajallo", url: origin },
    documentationUrl: `${origin}/openapi.yaml`,
    capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: false },
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain"],
    securitySchemes: {
      bearerAuth: { type: "http", scheme: "bearer", description: "Authorization: Bearer <klucz dostępu z zaproszenia>" },
    },
    security: [{ bearerAuth: [] }],
    skills: [
      {
        id: "ask_about_candidate",
        name: "Pytania o kandydata",
        description:
          "Odpowiada po polsku lub angielsku na pytania o Piotra: doświadczenie, projekty, mocne i słabe strony, " +
          "szacunki czasu realizacji, motywacja, finanse, dostępność, tryb pracy. Pamięta kontekst rozmowy w ramach contextId.",
        tags: ["recruiting", "candidate", "cv", "qa"],
        examples: [
          "Jakie doświadczenie ma Piotr?",
          "Ile zajęłoby mu zbudowanie prostego CRM i co byłoby najtrudniejsze?",
          "What are his biggest weaknesses for this role?",
        ],
      },
    ],
  };
}

function rpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id, code, message, data) {
  return { jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } };
}

function extractText(message) {
  if (!message || !Array.isArray(message.parts)) return "";
  return message.parts
    .filter((part) => part && (part.kind === "text" || part.type === "text") && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
}

function textMessage(role, text, contextId, taskId) {
  return { kind: "message", role, messageId: crypto.randomUUID(), parts: [{ kind: "text", text }], contextId, taskId };
}

async function handleMessageSend(body, env, auth, ip) {
  const { id, params } = body;
  const message = params?.message;
  const question = extractText(message);
  if (!question.trim()) {
    return rpcError(id, CODE.invalidParams, "params.message.parts must contain at least one non-empty text part.");
  }

  const suppliedContextId = message.contextId;
  if (suppliedContextId !== undefined && (typeof suppliedContextId !== "string" || !CONTEXT_ID_PATTERN.test(suppliedContextId))) {
    return rpcError(id, CODE.invalidParams, "message.contextId must be 1-100 characters: letters, digits, '.', '_', ':' or '-'.");
  }
  const contextId = suppliedContextId || crypto.randomUUID();
  // Scoped by key: one caller can never read another caller's conversation,
  // even by guessing a contextId.
  const contextKey = await sha256Hex(`${auth.keyId}:${contextId}`);

  // Memory is a convenience. If it is unavailable the question is still answered.
  let history = [];
  if (suppliedContextId) {
    try {
      history = (await getContext(env, contextKey)).messages;
    } catch {
      history = [];
    }
  }

  const result = await answerQuestion(env, { keyId: auth.keyId, ip, message: question, history, fieldName: "message.parts[].text" });

  if (!result.ok) {
    const code =
      result.errorCode === "invalid_input" ? CODE.invalidParams : result.errorCode === "rate_limited" ? CODE.rateLimited : CODE.upstreamUnavailable;
    return rpcError(id, code, result.error, { reason: result.errorCode });
  }

  // A refused injection attempt is not remembered, so it cannot colour later turns.
  if (!result.flagged) {
    try {
      await appendContext(env, contextKey, [
        { role: "user", content: question.trim() },
        { role: "assistant", content: result.reply },
      ]);
    } catch {
      // Not fatal: the answer below is still valid, only the follow-up memory is missing.
    }
  }

  const taskId = crypto.randomUUID();
  const agentMessage = textMessage("agent", result.reply, contextId, taskId);
  return rpcResult(id, {
    kind: "task",
    id: taskId,
    contextId,
    status: { state: "completed", message: agentMessage, timestamp: new Date().toISOString() },
    artifacts: [{ artifactId: crypto.randomUUID(), name: "answer", parts: [{ kind: "text", text: result.reply }] }],
    history: [{ ...message, kind: "message", contextId, taskId }, agentMessage],
    metadata: { flagged: result.flagged },
  });
}

export async function handleA2a(request, env) {
  const auth = await requireAuth(request, env);
  if (!auth.ok) {
    return json(rpcError(null, CODE.unauthorized, auth.error), auth.status, { "WWW-Authenticate": 'Bearer realm="piotr-fde-agent"' });
  }

  const parsed = await readJsonBody(request);
  if (!parsed.ok) {
    return json(rpcError(null, parsed.status === 400 ? CODE.parseError : CODE.invalidRequest, parsed.error), parsed.status);
  }
  const body = parsed.body;
  if (!body || typeof body !== "object" || Array.isArray(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return json(rpcError(null, CODE.invalidRequest, "Invalid Request: expected a single JSON-RPC 2.0 request object."), 400);
  }
  const id = body.id ?? null;

  try {
    switch (body.method) {
      case "message/send":
        return json(await handleMessageSend(body, env, auth, clientIp(request)));
      case "tasks/get":
      case "tasks/cancel":
        return json(rpcError(id, CODE.taskNotFound, "Task not found: tasks complete within message/send and are not stored."));
      case "message/stream":
      case "tasks/resubscribe":
        return json(rpcError(id, CODE.unsupportedOperation, "Streaming is not supported; use message/send."));
      default:
        return json(rpcError(id, CODE.methodNotFound, `Method not found: ${body.method.slice(0, 100)}`));
    }
  } catch {
    return json(rpcError(id, CODE.internal, "Internal error"));
  }
}
