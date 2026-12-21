// The cache of outbound calls: `fetch` in templates and the agent's APIs.
//
// The key is the method, the address, a hash of the body and the name and
// version of each secret the request used; never a secret's value. Replacing a
// secret bumps its version, so the old answers stop matching (and are deleted).
// When an address fails and an expired copy exists, the copy is served
// (stale-if-error). Rendered pages are not cached, only these calls.
import type { Ctx } from "./context.ts";
import { sha256 } from "./crypto.ts";

export interface CacheRule {
  id: number;
  pattern: string;
  ttl: number;
}

export interface Cached {
  status: number;
  contentType: string;
  body: string;
  expiresAt: number;
  storedAt: number;
}

const MAX_BODY = 1024 * 1024;

/** `*` matches anything (including "/"); the rest is literal. */
export function patternToRegExp(pattern: string): RegExp {
  return new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
}

export async function cacheRules(ctx: Ctx): Promise<CacheRule[]> {
  return ctx.stores.config.query<CacheRule>("SELECT id, pattern, ttl FROM cache_rules ORDER BY length(pattern) DESC, id");
}

/** Seconds to keep an answer from `url`: the most specific rule that matches (the longest pattern), else the default. */
export async function ttlFor(ctx: Ctx, url: string): Promise<number> {
  const rules = await cacheRules(ctx);
  const rule = rules.find((candidate) => patternToRegExp(candidate.pattern).test(url));
  return rule ? rule.ttl : (await ctx.settings.get("cache")).defaultTtl;
}

export async function cacheKey(method: string, url: string, body: string, secrets: { name: string; version: number }[]): Promise<{ key: string; tag: string }> {
  const tag = secrets.length === 0 ? "" : `|${secrets.map((secret) => `${secret.name}@${secret.version}`).sort().join("|")}|`;
  return { key: await sha256(`${method.toUpperCase()} ${url}\n${await sha256(body)}\n${tag}`), tag };
}

export async function readCache(ctx: Ctx, key: string): Promise<Cached | null> {
  const [row] = await ctx.stores.cache.query<{ status: number; content_type: string; body: string; expires_at: number; stored_at: number }>(
    "SELECT status, content_type, body, expires_at, stored_at FROM entries WHERE key = ?", key,
  );
  return row ? { status: row.status, contentType: row.content_type, body: row.body, expiresAt: row.expires_at, storedAt: row.stored_at } : null;
}

export async function writeCache(ctx: Ctx, key: string, url: string, tag: string, entry: { status: number; contentType: string; body: string }, ttlSeconds: number): Promise<void> {
  if (ttlSeconds <= 0 || entry.body.length > MAX_BODY) return;
  const now = Date.now();
  await ctx.stores.cache.query(
    "INSERT INTO entries (key, url, secrets, status, content_type, body, stored_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET status = excluded.status, content_type = excluded.content_type, body = excluded.body, stored_at = excluded.stored_at, expires_at = excluded.expires_at",
    key, url.slice(0, 2000), tag, entry.status, entry.contentType.slice(0, 200), entry.body, now, now + ttlSeconds * 1000,
  );
}

/** Empties the cache, or only the answers whose address matches `pattern`. Returns how many went. */
export async function clearCache(ctx: Ctx, pattern?: string): Promise<number> {
  if (!pattern) {
    const [row] = await ctx.stores.cache.query<{ n: number }>("SELECT COUNT(*) AS n FROM entries");
    await ctx.stores.cache.query("DELETE FROM entries");
    return row?.n ?? 0;
  }
  const like = pattern.replace(/[\\%_]/g, "\\$&").replaceAll("*", "%");
  const deleted = await ctx.stores.cache.query("DELETE FROM entries WHERE url LIKE ? ESCAPE '\\' RETURNING key", like);
  return deleted.length;
}

export async function cacheSize(ctx: Ctx): Promise<{ entries: number; fresh: number; bytes: number }> {
  const [row] = await ctx.stores.cache.query<{ entries: number; fresh: number | null; bytes: number | null }>(
    "SELECT COUNT(*) AS entries, SUM(expires_at > ?) AS fresh, SUM(length(body)) AS bytes FROM entries", Date.now(),
  );
  return { entries: row?.entries ?? 0, fresh: row?.fresh ?? 0, bytes: row?.bytes ?? 0 };
}

/** Answers kept for stale-if-error are dropped a week after they expire. */
export async function pruneCache(ctx: Ctx, now: number): Promise<void> {
  await ctx.stores.cache.query("DELETE FROM entries WHERE expires_at < ?", now - 7 * 86_400_000);
}

/** A cache pattern: an address with `*` as the only wildcard, starting with http(s)://. */
export function validPattern(pattern: string): boolean {
  return /^https?:\/\/[^\s]+$/.test(pattern) && pattern.length <= 500;
}
