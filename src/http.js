// Response and request helpers shared by every route, so that headers and
// body limits cannot differ between REST, MCP and A2A.

export const MAX_BODY_BYTES = 32 * 1024;

// Sent with every response. Deliberately no Access-Control-Allow-* headers:
// the web chat is same-origin and the API is meant for server-side callers,
// so no other website may read responses from a visitor's browser.
const BASE_SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
};

// The page loads only its own files: no inline script or style, no third
// parties, no eval. That is why the UI lives in real files under public/.
const PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// JSON and YAML responses are data and never need to load anything.
const DATA_CSP = "default-src 'none'; frame-ancestors 'none'";

export function pageHeaders() {
  return { ...BASE_SECURITY_HEADERS, "Content-Security-Policy": PAGE_CSP };
}

export function dataHeaders() {
  return { ...BASE_SECURITY_HEADERS, "Content-Security-Policy": DATA_CSP, "Cache-Control": "no-store" };
}

export function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...dataHeaders(), ...extraHeaders },
  });
}

export function empty(status, extraHeaders = {}) {
  return new Response(null, { status, headers: { ...dataHeaders(), ...extraHeaders } });
}

export function fail(status, errorCode, error, { headers = {}, meta } = {}) {
  const extra = status === 401 ? { "WWW-Authenticate": 'Bearer realm="piotr-fde-agent"', ...headers } : headers;
  return json({ success: false, error, error_code: errorCode, ...(meta ? { meta } : {}) }, status, extra);
}

export function authFailure(auth) {
  return fail(auth.status, auth.errorCode, auth.error);
}

export function clientIp(request) {
  return request.headers.get("CF-Connecting-IP") || "unknown";
}

/**
 * Reads a JSON body with a size limit. Returns { ok: true, body } or
 * { ok: false, status, errorCode, error } - it never throws on bad input.
 */
export async function readJsonBody(request) {
  const contentType = request.headers.get("Content-Type") || "";
  if (!/^application\/json\b/i.test(contentType)) {
    return { ok: false, status: 415, errorCode: "unsupported_media_type", error: "Wymagany nagłówek 'Content-Type: application/json'." };
  }
  const tooLarge = { ok: false, status: 413, errorCode: "payload_too_large", error: `Treść żądania jest za duża (maks. ${MAX_BODY_BYTES / 1024} KB).` };
  if (Number(request.headers.get("Content-Length") || 0) > MAX_BODY_BYTES) return tooLarge;

  let bytes;
  try {
    bytes = await request.arrayBuffer();
  } catch {
    return { ok: false, status: 400, errorCode: "invalid_json", error: "Nie udało się odczytać treści żądania." };
  }
  if (bytes.byteLength > MAX_BODY_BYTES) return tooLarge;

  try {
    return { ok: true, body: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { ok: false, status: 400, errorCode: "invalid_json", error: "Nieprawidłowy JSON w treści żądania." };
  }
}
