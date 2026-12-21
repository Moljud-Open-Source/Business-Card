// What keeps the public agent from being abused: the Turnstile challenge, the
// session token it buys, which origins may call it, and the address blocks.
//
// Flow: the widget solves Turnstile → POST /api/agent/session checks it with
// Cloudflare once → answers a token signed with HMAC (key derived from
// MASTER_KEY) that holds the visitor's address and an expiry. Each question
// carries that token; it is checked without calling anyone. A token taken to
// another address is worthless.
import type { Ctx } from "../context.ts";
import { decrypt, sign, verify } from "../crypto.ts";
import { ownOrigin } from "../http.ts";
import type { AbuseSettings } from "../settings.ts";

export const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
/** Cloudflare's test keys: always pass. Used when the backoffice has none and the request is local. */
export const TEST_SITE_KEY = "1x00000000000000000000AA";
export const TEST_SECRET = "1x0000000000000000000000000000000AA";

/** The secret to check Turnstile answers with: the backoffice's, or the test one on a local server. */
export async function turnstileSecret(ctx: Ctx, abuse: AbuseSettings, local: boolean): Promise<string | null> {
  if (abuse.turnstileSecret) return decrypt(ctx.secrets, abuse.turnstileSecret);
  return local ? TEST_SECRET : null;
}

export function turnstileSiteKey(abuse: AbuseSettings, local: boolean): string | null {
  if (abuse.turnstileSiteKey) return abuse.turnstileSiteKey;
  return local ? TEST_SITE_KEY : null;
}

/** Asks Cloudflare whether the visitor solved the challenge. */
export async function checkTurnstile(ctx: Ctx, secret: string, answer: string, ip: string): Promise<boolean> {
  if (!answer || answer.length > 4096) return false;
  const body = new URLSearchParams({ secret, response: answer });
  if (ip) body.set("remoteip", ip);
  try {
    const response = await ctx.http.fetch(SITEVERIFY, { method: "POST", body, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return false;
    const data = (await response.json()) as { success?: unknown };
    return data.success === true;
  } catch {
    return false;
  }
}

/** A session token for `ip`, valid for `minutes`: "<expiry>.<signature>". */
export async function issueSession(ctx: Ctx, ip: string, minutes: number, now = Date.now()): Promise<{ token: string; expiresAt: number }> {
  const expiresAt = now + minutes * 60_000;
  const signature = await sign(ctx.secrets, `${expiresAt}|${ip}`);
  return { token: `${expiresAt}.${signature}`, expiresAt };
}

/** Whether the token was issued to this address and has not expired. */
export async function validSession(ctx: Ctx, token: string, ip: string, now = Date.now()): Promise<boolean> {
  const match = /^(\d{10,16})\.([A-Za-z0-9_-]{20,200})$/.exec(token);
  if (!match) return false;
  const expiresAt = Number(match[1]);
  if (expiresAt <= now) return false;
  try {
    return await verify(ctx.secrets, `${expiresAt}|${ip}`, match[2]!);
  } catch {
    return false;
  }
}

/**
 * The CORS headers for a browser call from `origin`: the site itself and the
 * origins listed in the backoffice. Others get no CORS headers (the browser
 * blocks them) and a refusal.
 */
export function corsFor(request: Request, ctx: Ctx, abuse: AbuseSettings): { allowed: boolean; headers: Record<string, string> } {
  const origin = request.headers.get("Origin");
  if (!origin) return { allowed: true, headers: {} };
  const own = ownOrigin(request, ctx.secrets);
  const allowed = origin === own || origin === new URL(request.url).origin || abuse.origins.includes(origin);
  if (!allowed) return { allowed: false, headers: {} };
  return {
    allowed: true,
    headers: {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Max-Age": "600",
      Vary: "Origin",
    },
  };
}

/** A valid browser origin as the backoffice accepts it: "https://example.com" with no path. */
export function validOrigin(text: string): boolean {
  try {
    const url = new URL(text);
    return (url.protocol === "https:" || url.protocol === "http:") && url.origin === text;
  } catch {
    return false;
  }
}

// ---- Address blocks ----

interface Parsed {
  version: 4 | 6;
  bits: bigint;
}

function parseIp(text: string): Parsed | null {
  const value = text.trim();
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) {
    const parts = value.split(".").map(Number);
    if (parts.some((part) => part > 255)) return null;
    return { version: 4, bits: parts.reduce((sum, part) => (sum << 8n) + BigInt(part), 0n) };
  }
  if (!value.includes(":") || !/^[0-9a-fA-F:.]+$/.test(value)) return null;
  let text6 = value;
  // An IPv4 tail ("::ffff:1.2.3.4") becomes two groups.
  const v4 = /(\d{1,3}(\.\d{1,3}){3})$/.exec(text6);
  if (v4) {
    const inner = parseIp(v4[1]!);
    if (!inner) return null;
    text6 = text6.slice(0, -v4[1]!.length) + `${(inner.bits >> 16n).toString(16)}:${(inner.bits & 0xffffn).toString(16)}`;
  }
  const halves = text6.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (groups.some((group) => !/^[0-9a-fA-F]{1,4}$/.test(group))) return null;
  return { version: 6, bits: groups.reduce((sum, group) => (sum << 16n) + BigInt(parseInt(group, 16)), 0n) };
}

/** An address or a range ("203.0.113.0/24", "2001:db8::/32"), or null when it is neither. */
export function parseCidr(text: string): { version: 4 | 6; base: bigint; prefix: number } | null {
  const [address, prefixText, ...rest] = text.trim().split("/");
  if (rest.length > 0 || !address) return null;
  const ip = parseIp(address);
  if (!ip) return null;
  const size = ip.version === 4 ? 32 : 128;
  const prefix = prefixText === undefined ? size : /^\d{1,3}$/.test(prefixText) ? Number(prefixText) : NaN;
  if (!(prefix >= 0 && prefix <= size)) return null;
  const mask = prefix === 0 ? 0n : ((1n << BigInt(prefix)) - 1n) << BigInt(size - prefix);
  return { version: ip.version, base: ip.bits & mask, prefix };
}

export function inCidr(ip: string, cidr: string): boolean {
  const range = parseCidr(cidr);
  const address = parseIp(ip);
  if (!range || !address || range.version !== address.version) return false;
  const size = range.version === 4 ? 32 : 128;
  const mask = range.prefix === 0 ? 0n : ((1n << BigInt(range.prefix)) - 1n) << BigInt(size - range.prefix);
  return (address.bits & mask) === range.base;
}

export interface Block {
  id: number;
  cidr: string;
  reason: string;
  expires_at: number | null;
  created_by: string;
  created_at: number;
}

export async function listBlocks(ctx: Ctx, now = Date.now()): Promise<Block[]> {
  return ctx.stores.config.query<Block>("SELECT id, cidr, reason, expires_at, created_by, created_at FROM blocks WHERE expires_at IS NULL OR expires_at > ? ORDER BY created_at DESC", now);
}

/** The block that covers this address, if any. */
export async function blockFor(ctx: Ctx, ip: string, now = Date.now()): Promise<Block | null> {
  if (!ip) return null;
  for (const block of await listBlocks(ctx, now)) if (inCidr(ip, block.cidr)) return block;
  return null;
}

export async function addBlock(ctx: Ctx, cidr: string, reason: string, hours: number | null, actor: string, now = Date.now()): Promise<boolean> {
  if (!parseCidr(cidr)) return false;
  await ctx.stores.config.query(
    "INSERT INTO blocks (cidr, reason, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?)",
    cidr.trim(), reason.slice(0, 200), hours && hours > 0 ? now + hours * 3_600_000 : null, actor, now,
  );
  return true;
}

export async function removeBlock(ctx: Ctx, id: number): Promise<boolean> {
  const rows = await ctx.stores.config.query("DELETE FROM blocks WHERE id = ? RETURNING id", id);
  return rows.length > 0;
}

/**
 * Counts one refusal (rate limit, bad token, oversize) against the address.
 * With automatic blocking on, enough refusals in the window block the address
 * for the configured hours. Answers whether it was blocked now.
 */
export async function strike(ctx: Ctx, abuse: AbuseSettings, ip: string, now = Date.now()): Promise<boolean> {
  if (!ip || !abuse.autoBlock.enabled) return false;
  const since = now - abuse.autoBlock.windowMinutes * 60_000;
  const [, [row]] = await ctx.stores.usage.batch([
    ["INSERT INTO strikes (ip, ts) VALUES (?, ?)", ip, now],
    ["SELECT COUNT(*) AS n FROM strikes WHERE ip = ? AND ts > ?", ip, since],
  ]);
  if (Number(row!.n) < abuse.autoBlock.strikes) return false;
  if (await blockFor(ctx, ip, now)) return false;
  await addBlock(ctx, ip, "auto", abuse.autoBlock.hours, "auto", now);
  await ctx.stores.usage.query("DELETE FROM strikes WHERE ip = ?", ip);
  return true;
}
