// Browser sessions.
//
// The web chat never keeps the access key. It sends the key once to
// POST /api/session and gets back a cookie that JavaScript cannot read
// (HttpOnly), that is sent only over HTTPS (Secure), only to this host
// (__Host- prefix) and never on cross-site requests (SameSite=Strict).
//
// The cookie value is a signed token, not a database row:
//   v1.<expiry in ms>.<keyId>.<HMAC-SHA256 over "v1.<expiry>.<keyId>">
// keyId is the SHA-256 of the access key, so the cookie does not contain the
// key and the per-key daily limit still applies to browser traffic. On every
// request the keyId must still match a currently configured key, so removing
// or rotating a key ends its sessions immediately.

import { evaluatorKeys, sha256Hex } from "./auth.js";

export const SESSION_COOKIE = "__Host-session";
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MIN_SECRET_LENGTH = 32;

function toBase64Url(bytes) {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text) {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** Sessions are unavailable (fail closed) until a long enough secret is provisioned. */
export function sessionsConfigured(env) {
  return typeof env.SESSION_SECRET === "string" && env.SESSION_SECRET.length >= MIN_SECRET_LENGTH;
}

function hmacKey(env) {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(env.SESSION_SECRET), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

export async function createSessionToken(env, keyId, now = Date.now()) {
  const expiresAt = now + SESSION_TTL_MS;
  const payload = `v1.${expiresAt}.${keyId}`;
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(env), new TextEncoder().encode(payload));
  return { token: `${payload}.${toBase64Url(signature)}`, expiresAt };
}

export function sessionCookie(token) {
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${SESSION_TTL_MS / 1000}; HttpOnly; Secure; SameSite=Strict`;
}

export function clearedSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
}

function cookieValue(request, name) {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index > -1 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}

/** Returns { keyId, expiresAt } for a valid, unexpired session whose key still exists, otherwise null. */
export async function readSession(request, env, now = Date.now()) {
  if (!sessionsConfigured(env)) return null;
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token) return null;

  const parts = token.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") return null;
  const [version, expiryText, keyId, signatureText] = parts;
  if (!/^\d{1,16}$/.test(expiryText) || !/^[0-9a-f]{64}$/.test(keyId)) return null;

  let signature;
  try {
    signature = fromBase64Url(signatureText);
  } catch {
    return null;
  }
  const payload = new TextEncoder().encode(`${version}.${expiryText}.${keyId}`);
  // crypto.subtle.verify compares in constant time.
  const valid = await crypto.subtle.verify("HMAC", await hmacKey(env), signature, payload);
  if (!valid) return null;

  const expiresAt = Number(expiryText);
  if (now > expiresAt) return null;

  const currentKeyIds = await Promise.all(evaluatorKeys(env).map(sha256Hex));
  if (!currentKeyIds.includes(keyId)) return null;

  return { keyId, expiresAt };
}
