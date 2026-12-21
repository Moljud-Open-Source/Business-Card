// The agent's limits, kept in the "agent-usage" database.
//
// Tokens: before a call, the most it can spend (max_tokens + an estimate of the
// input) is reserved against the address's and the global daily limit in one
// statement, so parallel calls cannot together pass them. After the call, the
// reservation is settled with the real usage the provider reported. The "day"
// is the backoffice's time zone, so the counters start over at its midnight.
//
// Requests: counters per address per minute and per hour.
import type { Ctx } from "../context.ts";
import { dayOf, untilMidnight } from "../settings.ts";

const GLOBAL = "*";
const ipKey = (ip: string) => `ip:${ip}`;

export interface Reservation {
  day: string;
  ip: string;
  tokens: number;
}

export type LimitHit = { limit: "ip" | "global"; retryAfter: number };

/** Reserves `tokens`, or says which daily limit it would pass. 0 means no limit. */
export async function reserveTokens(ctx: Ctx, ip: string, tokens: number, now = Date.now()): Promise<Reservation | LimitHit> {
  const { timeZone } = await ctx.settings.get("general");
  const { ipDailyTokens, dailyTokens } = await ctx.settings.get("agent");
  const day = dayOf(now, timeZone);
  const ipLimit = ipDailyTokens > 0 ? ipDailyTokens : Number.MAX_SAFE_INTEGER;
  const globalLimit = dailyTokens > 0 ? dailyTokens : Number.MAX_SAFE_INTEGER;
  const [, , updated, , usage] = await ctx.stores.usage.batch([
    ["INSERT INTO tokens (day, key, tokens) VALUES (?, ?, 0) ON CONFLICT (day, key) DO NOTHING", day, ipKey(ip)],
    ["INSERT INTO tokens (day, key, tokens) VALUES (?, ?, 0) ON CONFLICT (day, key) DO NOTHING", day, GLOBAL],
    // The address's row moves only if both limits hold; the global row follows it (changes() is the previous statement's).
    [`UPDATE tokens SET tokens = tokens + ? WHERE day = ? AND key = ?
        AND tokens + ? <= ?
        AND (SELECT tokens FROM tokens WHERE day = ? AND key = ?) + ? <= ? RETURNING key`,
      tokens, day, ipKey(ip), tokens, ipLimit, day, GLOBAL, tokens, globalLimit],
    ["UPDATE tokens SET tokens = tokens + ? WHERE day = ? AND key = ? AND changes() = 1 RETURNING key", tokens, day, GLOBAL],
    ["SELECT key, tokens FROM tokens WHERE day = ? AND key IN (?, ?)", day, ipKey(ip), GLOBAL],
  ]);
  if (updated!.length === 1) return { day, ip, tokens };
  const used = new Map(usage!.map((row) => [row.key as string, row.tokens as number]));
  const limit = (used.get(ipKey(ip)) ?? 0) + tokens > ipLimit ? "ip" : "global";
  return { limit, retryAfter: Math.ceil(untilMidnight(now, timeZone) / 1000) };
}

/** Moves the reservation to what was really used (may give tokens back). */
export async function settleTokens(ctx: Ctx, reservation: Reservation, used: number): Promise<void> {
  const delta = Math.round(used) - reservation.tokens;
  if (delta === 0) return;
  await ctx.stores.usage.query("UPDATE tokens SET tokens = MAX(0, tokens + ?) WHERE day = ? AND key IN (?, ?)", delta, reservation.day, ipKey(reservation.ip), GLOBAL);
}

/** Counts one request of this address; null when it is within the limits, else the seconds to wait. */
export async function countRequest(ctx: Ctx, ip: string, perMinute: number, perHour: number, now = Date.now()): Promise<number | null> {
  const minute = Math.floor(now / 60_000);
  const hour = Math.floor(now / 3_600_000);
  const [[m], [h]] = await ctx.stores.usage.batch([
    ["INSERT INTO hits (bucket, ip, count) VALUES (?, ?, 1) ON CONFLICT (bucket, ip) DO UPDATE SET count = count + 1 RETURNING count", `m:${minute}`, ip],
    ["INSERT INTO hits (bucket, ip, count) VALUES (?, ?, 1) ON CONFLICT (bucket, ip) DO UPDATE SET count = count + 1 RETURNING count", `h:${hour}`, ip],
  ]);
  if (perMinute > 0 && Number(m!.count) > perMinute) return Math.max(1, Math.ceil(((minute + 1) * 60_000 - now) / 1000));
  if (perHour > 0 && Number(h!.count) > perHour) return Math.max(1, Math.ceil(((hour + 1) * 3_600_000 - now) / 1000));
  return null;
}

/** Today's tokens: the total and the addresses that used the most. */
export async function usageToday(ctx: Ctx, now = Date.now()): Promise<{ day: string; total: number; top: { ip: string; tokens: number }[] }> {
  const { timeZone } = await ctx.settings.get("general");
  const day = dayOf(now, timeZone);
  const rows = await ctx.stores.usage.query<{ key: string; tokens: number }>(
    "SELECT key, tokens FROM tokens WHERE day = ? AND (key = '*' OR key IN (SELECT key FROM tokens WHERE day = ? AND key != '*' ORDER BY tokens DESC LIMIT 20)) ORDER BY tokens DESC", day, day,
  );
  return {
    day,
    total: rows.find((row) => row.key === GLOBAL)?.tokens ?? 0,
    top: rows.filter((row) => row.key !== GLOBAL).map((row) => ({ ip: row.key.slice(3), tokens: row.tokens })),
  };
}

/** Counts one call to an API of the agent, by day; never its content. */
export async function countApiCall(ctx: Ctx, name: string, failed: boolean, now = Date.now()): Promise<void> {
  const { timeZone } = await ctx.settings.get("general");
  await ctx.stores.usage.query(
    "INSERT INTO api_calls (day, name, calls, failures) VALUES (?, ?, 1, ?) ON CONFLICT (day, name) DO UPDATE SET calls = calls + 1, failures = failures + excluded.failures",
    dayOf(now, timeZone), name, failed ? 1 : 0,
  );
}

export async function apiCallStats(ctx: Ctx, days = 7): Promise<{ day: string; name: string; calls: number; failures: number }[]> {
  return ctx.stores.usage.query("SELECT day, name, calls, failures FROM api_calls ORDER BY day DESC, name LIMIT ?", days * 50);
}

/** Old counters go: request buckets after two days, strikes after a day, tokens after 400 days. */
export async function pruneUsage(ctx: Ctx, now: number): Promise<void> {
  const minute = Math.floor(now / 60_000) - 2 * 1440;
  const hour = Math.floor(now / 3_600_000) - 48;
  await ctx.stores.usage.batch([
    ["DELETE FROM hits WHERE (bucket LIKE 'm:%' AND CAST(substr(bucket, 3) AS INTEGER) < ?) OR (bucket LIKE 'h:%' AND CAST(substr(bucket, 3) AS INTEGER) < ?)", minute, hour],
    ["DELETE FROM strikes WHERE ts < ?", now - 86_400_000],
    ["DELETE FROM tokens WHERE day < ?", new Date(now - 400 * 86_400_000).toISOString().slice(0, 10)],
  ]);
}
