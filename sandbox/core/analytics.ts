// Analytics: every request that reaches the Worker is one view, with nothing
// left out (site pages, /api, /admin, 404, 500, 429, bots, people signed in).
// Columns like `is_bot` only mark a view, to filter by; they never drop it.
// Files of sandbox/public/ are served before the code runs, so they are not seen.
//
// Each view is written twice: to the raw database of its day
// ("views-2026-12-21", in the backoffice's time zone) and as +1 to the
// aggregates in "stats". One database per day keeps each one small, spreads
// the writes, and makes retention a `destroy()` per expired day. The dashboard
// reads only the aggregates.
import type { SqlParam } from "../../deps/databases.ts";
import type { Ctx } from "./context.ts";
import { client } from "./http.ts";
import { addDays, dayOf, startOfDay } from "./settings.ts";

export type Kind = "site" | "api" | "admin";

export interface View {
  ts: number;
  route: string;
  path: string;
  ip: string;
  method: string;
  status: number;
  kind: Kind;
  userAgent: string;
  isBot: boolean;
  userEmail: string | null;
  referer: string;
  country: string;
  durationMs: number;
  reason: string;
}

export interface ViewRow {
  id: number;
  ts: number;
  route: string;
  path: string;
  ip: string;
  method: string;
  status: number;
  kind: string;
  user_agent: string;
  is_bot: number;
  user_email: string | null;
  referer: string;
  country: string;
  duration_ms: number;
  reason: string;
  day: string;
}

const BOT_AGENT = /bot\b|bot\/|crawl|spider|slurp|bingpreview|facebookexternalhit|embedly|preview|headless|lighthouse|python-requests|python-urllib|curl\/|wget\/|httpclient|go-http-client|axios\/|node-fetch|okhttp|java\/|libwww|scrapy|ahrefs|semrush|mj12|dataforseo|petalbot|bytespider|gptbot|claudebot|ccbot|perplexity/i;

/** A heuristic: the user-agent of a known robot or tool, or the platform's verified-bot category. Only marks. */
export function isBot(request: Request): boolean {
  const agent = request.headers.get("User-Agent") ?? "";
  const cf = (request as Request & { cf?: { verifiedBotCategory?: string; botManagement?: { verifiedBot?: boolean } } }).cf;
  if (cf?.verifiedBotCategory || cf?.botManagement?.verifiedBot) return true;
  return agent.trim() === "" || BOT_AGENT.test(agent);
}

export function kindOf(path: string): Kind {
  if (path === "/admin" || path.startsWith("/admin/")) return "admin";
  if (path === "/api" || path.startsWith("/api/")) return "api";
  return "site";
}

export function countryOf(request: Request): string {
  const cf = (request as Request & { cf?: { country?: string } }).cf;
  return (cf?.country ?? request.headers.get("CF-IPCountry") ?? "").slice(0, 8);
}

/** The view of a request and its answer. */
export function viewOf(request: Request, response: Response, route: string, started: number, userEmail: string | null, reason: string): View {
  const url = new URL(request.url);
  const { ip, userAgent } = client(request);
  return {
    ts: started,
    route: route.slice(0, 300),
    path: url.pathname.slice(0, 1000),
    ip,
    method: request.method.slice(0, 10),
    status: response.status,
    kind: kindOf(url.pathname),
    userAgent,
    isBot: isBot(request),
    userEmail,
    referer: (request.headers.get("Referer") ?? "").slice(0, 1000),
    country: countryOf(request),
    durationMs: Math.max(0, Date.now() - started),
    reason: reason.slice(0, 100),
  };
}

/** The host of an external referer, or "" (no referer, or a page of this same site). */
function refererHost(referer: string, own: string): string {
  try {
    const host = new URL(referer).hostname;
    return host === own ? "" : host;
  } catch {
    return "";
  }
}

/** Saves a view. Never throws: a view that cannot be saved is logged and the visitor's answer goes on. */
export async function record(ctx: Ctx, view: View, ownHost: string): Promise<void> {
  try {
    const { timeZone } = await ctx.settings.get("general");
    const day = dayOf(view.ts, timeZone);
    const hour = Math.floor(view.ts / 3_600_000) * 3_600_000;
    const host = refererHost(view.referer, ownHost);
    const aggregates: [string, ...SqlParam[]][] = [
      ["INSERT INTO hourly (hour, route, kind, views) VALUES (?, ?, ?, 1) ON CONFLICT (hour, route, kind) DO UPDATE SET views = views + 1", hour, view.route, view.kind],
      ["INSERT INTO days (day, first_ts) VALUES (?, ?) ON CONFLICT (day) DO NOTHING", day, view.ts],
      ["INSERT INTO daily (day, dim, value, views) VALUES (?, 'country', ?, 1) ON CONFLICT (day, dim, value) DO UPDATE SET views = views + 1", day, view.country || "??"],
    ];
    if (host) aggregates.push(["INSERT INTO daily (day, dim, value, views) VALUES (?, 'referer', ?, 1) ON CONFLICT (day, dim, value) DO UPDATE SET views = views + 1", day, host]);
    await Promise.all([
      ctx.stores.views(day).query(
        "INSERT INTO views (ts, route, path, ip, method, status, kind, user_agent, is_bot, user_email, referer, country, duration_ms, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        view.ts, view.route, view.path, view.ip, view.method, view.status, view.kind, view.userAgent, view.isBot, view.userEmail, view.referer, view.country, view.durationMs, view.reason,
      ),
      ctx.stores.stats.batch(aggregates),
    ]);
  } catch (error) {
    console.error("analytics: could not save a view:", error);
  }
}

// ---------------------------------------------------------------- dashboard

export interface Period {
  views: number;
  previous: number;
}

export interface Dashboard {
  today: Period;
  yesterday: Period;
  week: Period;
  month: Period;
  year: Period;
  /** Views per hour of today, 24 values (hour 0 to 23 of the time zone). */
  hours: { label: string; views: number }[];
  /** Views per day for the last 30 days, oldest first. */
  days: { day: string; views: number; visitors: number | null }[];
  topRoutes: { name: string; views: number }[];
  topReferers: { name: string; views: number }[];
  topCountries: { name: string; views: number }[];
  /** Distinct addresses today, read from the raw views. */
  visitorsToday: number;
}

async function sum(ctx: Ctx, from: number, to: number): Promise<number> {
  const [row] = await ctx.stores.stats.query<{ views: number | null }>("SELECT SUM(views) AS views FROM hourly WHERE hour >= ? AND hour < ?", from, to);
  return row?.views ?? 0;
}

export async function dashboard(ctx: Ctx, now = Date.now(), days = 30): Promise<Dashboard> {
  const { timeZone } = await ctx.settings.get("general");
  const today = dayOf(now, timeZone);
  const start = (day: string) => startOfDay(day, timeZone);
  const todayStart = start(today);
  /** Views from the start of `from` until now, and in the same length of time from the start of `previousFrom`. */
  const period = async (from: string, previousFrom: string): Promise<Period> => {
    const a = start(from);
    const b = start(previousFrom);
    const [views, previous] = await Promise.all([sum(ctx, a, now + 1), sum(ctx, b, b + (now + 1 - a))]);
    return { views, previous };
  };
  const yesterday = addDays(today, -1);
  const [todayP, yesterdayP, week, month, year] = await Promise.all([
    period(today, yesterday),
    Promise.all([sum(ctx, start(yesterday), todayStart), sum(ctx, start(addDays(today, -2)), start(yesterday))]).then(([views, previous]) => ({ views, previous })),
    period(addDays(today, -6), addDays(today, -13)),
    period(addDays(today, -29), addDays(today, -59)),
    period(addDays(today, -364), addDays(today, -729)),
  ]);

  const firstDay = addDays(today, -(days - 1));
  const rangeStart = start(firstDay);
  const [hourRows, routeRows, refRows, countryRows, uniqueRows, visitorsToday] = await Promise.all([
    ctx.stores.stats.query<{ hour: number; views: number }>("SELECT hour, SUM(views) AS views FROM hourly WHERE hour >= ? GROUP BY hour", rangeStart),
    ctx.stores.stats.query<{ name: string; views: number }>("SELECT route AS name, SUM(views) AS views FROM hourly WHERE hour >= ? GROUP BY route ORDER BY views DESC LIMIT 10", rangeStart),
    ctx.stores.stats.query<{ name: string; views: number }>("SELECT value AS name, SUM(views) AS views FROM daily WHERE dim = 'referer' AND day >= ? GROUP BY value ORDER BY views DESC LIMIT 10", firstDay),
    ctx.stores.stats.query<{ name: string; views: number }>("SELECT value AS name, SUM(views) AS views FROM daily WHERE dim = 'country' AND day >= ? GROUP BY value ORDER BY views DESC LIMIT 10", firstDay),
    ctx.stores.stats.query<{ day: string; visitors: number }>("SELECT day, visitors FROM uniques WHERE route = '' AND day >= ?", firstDay),
    distinctVisitors(ctx, today),
  ]);

  const perDay = new Map<string, number>();
  const perHour = new Array<number>(24).fill(0);
  for (const row of hourRows) {
    const day = dayOf(row.hour, timeZone);
    perDay.set(day, (perDay.get(day) ?? 0) + row.views);
    if (day === today) {
      const hourOfDay = Math.floor((row.hour - todayStart) / 3_600_000);
      if (hourOfDay >= 0 && hourOfDay < 24) perHour[hourOfDay]! += row.views;
    }
  }
  const uniques = new Map(uniqueRows.map((row) => [row.day, row.visitors]));
  uniques.set(today, visitorsToday);
  const series: Dashboard["days"] = [];
  for (let day = firstDay; day <= today; day = addDays(day, 1)) series.push({ day, views: perDay.get(day) ?? 0, visitors: uniques.get(day) ?? null });

  return {
    today: todayP,
    yesterday: yesterdayP,
    week,
    month,
    year,
    hours: perHour.map((views, hour) => ({ label: String(hour).padStart(2, "0"), views })),
    days: series,
    topRoutes: routeRows,
    topReferers: refRows,
    topCountries: countryRows,
    visitorsToday,
  };
}

async function distinctVisitors(ctx: Ctx, day: string, route?: string): Promise<number> {
  const [row] = route === undefined
    ? await ctx.stores.views(day).query<{ visitors: number }>("SELECT COUNT(DISTINCT ip) AS visitors FROM views")
    : await ctx.stores.views(day).query<{ visitors: number }>("SELECT COUNT(DISTINCT ip) AS visitors FROM views WHERE route = ?", route);
  return row?.visitors ?? 0;
}

// ---------------------------------------------------------------- raw views

export interface ViewFilter {
  from: number;
  to: number;
  ip?: string;
  route?: string;
  path?: string;
  status?: number;
  kind?: Kind;
  bot?: boolean;
  signedIn?: boolean;
  userAgent?: string;
}

export interface Cursor {
  day: string;
  ts: number;
  id: number;
}

export function encodeCursor(cursor: Cursor): string {
  return `${cursor.day}.${cursor.ts}.${cursor.id}`;
}

export function decodeCursor(text: string | null): Cursor | null {
  const match = /^(\d{4}-\d{2}-\d{2})\.(\d{1,16})\.(\d{1,16})$/.exec(text ?? "");
  return match ? { day: match[1]!, ts: Number(match[2]), id: Number(match[3]) } : null;
}

/** The days that still have raw views (not yet past the retention), newest first. */
export async function rawDays(ctx: Ctx): Promise<string[]> {
  const rows = await ctx.stores.stats.query<{ day: string }>("SELECT day FROM days WHERE destroyed = 0 ORDER BY day DESC");
  return rows.map((row) => row.day);
}

/**
 * One page of raw views, newest first, paged by cursor (never OFFSET): the
 * cursor is the day, time and id of the last row shown. A page that crosses
 * days reads the daily databases in order until it is full.
 */
export async function queryViews(ctx: Ctx, filter: ViewFilter, cursor: Cursor | null, limit: number): Promise<{ rows: ViewRow[]; next: Cursor | null }> {
  const { timeZone } = await ctx.settings.get("general");
  const firstDay = dayOf(filter.from, timeZone);
  const lastDay = dayOf(Math.max(filter.from, filter.to - 1), timeZone);
  const days = (await rawDays(ctx)).filter((day) => day >= firstDay && day <= lastDay && (!cursor || day <= cursor.day));
  const where: string[] = ["ts >= ?", "ts < ?"];
  const params: SqlParam[] = [filter.from, filter.to];
  if (filter.ip) where.push("ip = ?"), params.push(filter.ip);
  if (filter.route) where.push("route = ?"), params.push(filter.route);
  if (filter.path) where.push("path = ?"), params.push(filter.path);
  if (filter.status !== undefined) where.push("status = ?"), params.push(filter.status);
  if (filter.kind) where.push("kind = ?"), params.push(filter.kind);
  if (filter.bot !== undefined) where.push("is_bot = ?"), params.push(filter.bot);
  if (filter.signedIn !== undefined) where.push(filter.signedIn ? "user_email IS NOT NULL" : "user_email IS NULL");
  if (filter.userAgent) where.push("instr(lower(user_agent), lower(?)) > 0"), params.push(filter.userAgent);

  const rows: ViewRow[] = [];
  for (const day of days) {
    const need = limit + 1 - rows.length;
    if (need <= 0) break;
    const conditions = [...where];
    const values = [...params];
    if (cursor && day === cursor.day) {
      conditions.push("(ts < ? OR (ts = ? AND id < ?))");
      values.push(cursor.ts, cursor.ts, cursor.id);
    }
    const found = await ctx.stores.views(day).query<Omit<ViewRow, "day">>(
      `SELECT id, ts, route, path, ip, method, status, kind, user_agent, is_bot, user_email, referer, country, duration_ms, reason FROM views WHERE ${conditions.join(" AND ")} ORDER BY ts DESC, id DESC LIMIT ?`,
      ...values, need,
    );
    for (const row of found) rows.push({ ...row, day });
  }
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { rows: page, next: rows.length > limit && last ? { day: last.day, ts: last.ts, id: last.id } : null };
}

const CSV_COLUMNS: (keyof ViewRow)[] = ["ts", "route", "path", "ip", "method", "status", "kind", "user_agent", "is_bot", "user_email", "referer", "country", "duration_ms", "reason"];

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`; // no formulas when opened in a spreadsheet
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** The filtered views as CSV, streamed page by page. */
export function exportCsv(ctx: Ctx, filter: ViewFilter, maxRows = 1_000_000): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let cursor: Cursor | null = null;
  let sent = 0;
  let started = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!started) {
        started = true;
        controller.enqueue(encoder.encode(`${CSV_COLUMNS.map((column) => (column === "ts" ? "time" : column)).join(",")}\n`));
        return;
      }
      const page = await queryViews(ctx, filter, cursor, 1000);
      const lines = page.rows.map((row) => CSV_COLUMNS.map((column) => csvCell(column === "ts" ? new Date(row.ts).toISOString() : row[column])).join(",")).join("\n");
      if (lines) controller.enqueue(encoder.encode(`${lines}\n`));
      sent += page.rows.length;
      cursor = page.next;
      if (!cursor || sent >= maxRows) controller.close();
    },
  });
}

// ---------------------------------------------------------------- retention

/**
 * The daily housekeeping (an hourly cron, so a missed run is made up): for every
 * past day, save its distinct visitors per route in `stats`; for every day past
 * the retention, delete its raw database. Returns what it did, for tests.
 */
export async function housekeeping(ctx: Ctx, now: number): Promise<{ counted: string[]; destroyed: string[] }> {
  const { timeZone, retentionDays } = await ctx.settings.get("general");
  const today = dayOf(now, timeZone);
  const oldestKept = addDays(today, -(Math.max(1, retentionDays) - 1));
  const pending = await ctx.stores.stats.query<{ day: string; uniques_done: number }>("SELECT day, uniques_done FROM days WHERE destroyed = 0 AND day < ? ORDER BY day", today);
  const counted: string[] = [];
  const destroyed: string[] = [];
  for (const { day, uniques_done } of pending) {
    if (!uniques_done) {
      const db = ctx.stores.views(day);
      const perRoute = await db.query<{ route: string; visitors: number }>("SELECT route, COUNT(DISTINCT ip) AS visitors FROM views GROUP BY route");
      const [all] = await db.query<{ visitors: number }>("SELECT COUNT(DISTINCT ip) AS visitors FROM views");
      await ctx.stores.stats.batch([
        ...perRoute.map((row): [string, ...SqlParam[]] => ["INSERT INTO uniques (day, route, visitors) VALUES (?, ?, ?) ON CONFLICT (day, route) DO UPDATE SET visitors = excluded.visitors", day, row.route, row.visitors]),
        ["INSERT INTO uniques (day, route, visitors) VALUES (?, '', ?) ON CONFLICT (day, route) DO UPDATE SET visitors = excluded.visitors", day, all?.visitors ?? 0],
        ["UPDATE days SET uniques_done = 1 WHERE day = ?", day],
      ]);
      counted.push(day);
    }
    if (day < oldestKept) {
      await ctx.stores.views(day).destroy();
      await ctx.stores.stats.query("UPDATE days SET destroyed = 1 WHERE day = ?", day);
      destroyed.push(day);
    }
  }
  return { counted, destroyed };
}
