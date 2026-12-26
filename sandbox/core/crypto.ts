// What the backoffice stores and must never show again (the API keys of the
// models, the Turnstile secret, the template's secrets) is saved as typed in the
// `config` database: no Worker secret is needed. Whoever can read that database
// can read the values.
//
// The HMAC key of the agent's session tokens is random, created on first use and
// kept in the same database.
import type { Database } from "../../deps/databases.ts";
import type { Secrets } from "../../deps/secrets.ts";

function b64url(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function fromB64(text: string): Uint8Array<ArrayBuffer> {
  const normal = text.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(normal + "=".repeat((4 - (normal.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** How versions up to 0.2.0 stored a value: AES-GCM with the Worker secret MASTER_KEY, "v1.<12-byte iv>.<ciphertext>". */
const LEGACY = /^v1\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{22,})$/;

/**
 * The value behind what is stored: the text itself, or, for one saved by a
 * version up to 0.2.0, what MASTER_KEY opens. Throws when that key is gone.
 */
export async function readStored(secrets: Secrets, stored: string): Promise<string> {
  const legacy = LEGACY.exec(stored);
  if (!legacy) return stored;
  const aes = await crypto.subtle.importKey("raw", fromB64(secrets.get("MASTER_KEY").trim()), "AES-GCM", false, ["decrypt"]);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(legacy[1]!) }, aes, fromB64(legacy[2]!)));
}

const SESSION_KEY = "session_key";
// Only finished keys are kept: on Workers, a request may not wait for another's pending work.
const sessionKeys = new WeakMap<Database, CryptoKey>();

async function sessionKey(config: Database): Promise<CryptoKey> {
  const kept = sessionKeys.get(config);
  if (kept) return kept;
  const read = () => config.query<{ value: string }>("SELECT value FROM settings WHERE key = ?", SESSION_KEY);
  let [row] = await read();
  if (!row) {
    // Two copies of the app may get here together: the first insert wins and both read it.
    await config.query("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO NOTHING", SESSION_KEY, randomToken(), Date.now());
    [row] = await read();
  }
  const key = await crypto.subtle.importKey("raw", fromB64(row!.value), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  sessionKeys.set(config, key);
  return key;
}

export async function sign(config: Database, text: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", await sessionKey(config), new TextEncoder().encode(text))));
}

export async function verify(config: Database, text: string, signature: string): Promise<boolean> {
  const key = await sessionKey(config);
  try {
    return await crypto.subtle.verify("HMAC", key, fromB64(signature), new TextEncoder().encode(text));
  } catch {
    return false;
  }
}

export async function sha256(text: string | Uint8Array<ArrayBuffer>): Promise<string> {
  const bytes = typeof text === "string" ? new TextEncoder().encode(text) : text;
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

/** 32 random bytes as base64url: 43 characters. */
export function randomToken(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** Compares in time that depends only on the lengths, never on where the texts differ. */
export function safeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
  return diff === 0;
}

/** The last 4 characters, the only part of a stored key the backoffice ever shows. */
export function last4(value: string): string {
  return value.length <= 4 ? "••••" : value.slice(-4);
}
