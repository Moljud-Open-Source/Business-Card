// Encryption of what the backoffice stores and must never show again: the API
// keys of the models, the Turnstile secret and the template's secrets.
//
// AES-GCM (WebCrypto) with the key in the Worker secret MASTER_KEY: 32 random
// bytes in base64 (`openssl rand -base64 32`). Each value gets its own random
// 12-byte IV. Stored as "v1.<iv>.<ciphertext>", both base64url.
//
// The HMAC key of the agent's session tokens is derived from the same secret,
// so one secret is enough and rotating it also ends every session.
import type { Secrets } from "../../deps/secrets.ts";

export const MASTER_KEY = "MASTER_KEY";

export class MasterKeyMissing extends Error {
  constructor() {
    super("MASTER_KEY_MISSING");
  }
}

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

/** The 32 bytes of MASTER_KEY, or null when it is missing or not 32 bytes of base64. Never throws. */
export function masterKeyBytes(secrets: Secrets): Uint8Array<ArrayBuffer> | null {
  try {
    const bytes = fromB64(secrets.get(MASTER_KEY).trim());
    return bytes.length === 32 ? bytes : null;
  } catch {
    return null;
  }
}

export function hasMasterKey(secrets: Secrets): boolean {
  return masterKeyBytes(secrets) !== null;
}

const keys = new WeakMap<object, Promise<{ aes: CryptoKey; hmac: CryptoKey }>>();

function cryptoKeys(secrets: Secrets): Promise<{ aes: CryptoKey; hmac: CryptoKey }> {
  let found = keys.get(secrets);
  if (!found) {
    const raw = masterKeyBytes(secrets);
    if (!raw) throw new MasterKeyMissing();
    found = (async () => {
      const aes = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
      const base = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
      const hmac = await crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("business-card"), info: new TextEncoder().encode("agent-session") },
        base, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign", "verify"],
      );
      return { aes, hmac };
    })();
    keys.set(secrets, found);
  }
  return found;
}

export async function encrypt(secrets: Secrets, plain: string): Promise<string> {
  const { aes } = await cryptoKeys(secrets);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, new TextEncoder().encode(plain)));
  return `v1.${b64url(iv)}.${b64url(sealed)}`;
}

export async function decrypt(secrets: Secrets, stored: string): Promise<string> {
  const [version, iv, sealed] = stored.split(".");
  if (version !== "v1" || !iv || !sealed) throw new Error("not an encrypted value");
  const { aes } = await cryptoKeys(secrets);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(iv) }, aes, fromB64(sealed)));
}

export async function sign(secrets: Secrets, text: string): Promise<string> {
  const { hmac } = await cryptoKeys(secrets);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", hmac, new TextEncoder().encode(text))));
}

export async function verify(secrets: Secrets, text: string, signature: string): Promise<boolean> {
  const { hmac } = await cryptoKeys(secrets);
  try {
    return await crypto.subtle.verify("HMAC", hmac, fromB64(signature), new TextEncoder().encode(text));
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
