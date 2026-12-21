// Dashboard (aggregates only, from `stats`) and analytics (raw views, by
// cursor across the daily databases), plus their JSON and CSV forms.
import type { User } from "../auth.ts";
import { type Cursor, type Dashboard, type Kind, type ViewFilter, type ViewRow, dashboard, decodeCursor, encodeCursor, exportCsv, queryViews } from "../analytics.ts";
import type { Ctx } from "../context.ts";
import { fail, json } from "../http.ts";
import { addDays, dayOf, startOfDay } from "../settings.ts";
import { barChart, dataTable, rankList } from "./charts.ts";
import { type View, button, field, formatDateTime, formatDay, formatDuration, formatNumber, h, input, page, section, select, table } from "./ui.ts";

const PAGE_SIZE = 100;

function delta(view: View, current: number, previous: number): string {
  if (previous === 0) return `<span class="delta">${h(view.t("dashboard.noPrevious"))}</span>`;
  const change = Math.round(((current - previous) / previous) * 100);
  const kind = change > 0 ? "up" : change < 0 ? "down" : "";
  return `<span class="delta ${kind}">${h(view.t("dashboard.vsPrevious", { change: `${change > 0 ? "+" : ""}${change}%`, previous: formatNumber(view.lang, previous) }))}</span>`;
}

function kpi(view: View, label: string, current: number, previous: number | null): string {
  return `<div class="card kpi"><div class="label">${h(label)}</div><div class="value">${h(formatNumber(view.lang, current))}</div>${previous === null ? "" : delta(view, current, previous)}</div>`;
}

export function dashboardBody(view: View, data: Dashboard): string {
  const { t, lang } = view;
  const number = (value: number) => formatNumber(lang, Math.round(value));
  const days = data.days.map((day) => ({ label: formatDay(lang, day.day), value: day.views, title: day.day }));
  const hours = data.hours.map((hour) => ({ label: hour.label, value: hour.views, title: `${hour.label}h` }));
  return `<div class="grid">
${kpi(view, t("dashboard.today"), data.today.views, data.today.previous)}
${kpi(view, t("dashboard.yesterday"), data.yesterday.views, data.yesterday.previous)}
${kpi(view, t("dashboard.week"), data.week.views, data.week.previous)}
${kpi(view, t("dashboard.month"), data.month.views, data.month.previous)}
${kpi(view, t("dashboard.year"), data.year.views, data.year.previous)}
${kpi(view, t("dashboard.visitorsToday"), data.visitorsToday, null)}
</div>
${section(t("dashboard.perDay"), barChart(days, { ariaLabel: t("dashboard.perDay"), formatValue: number, labelEvery: 5 }) + dataTable(t("ui.showTable"), [t("dashboard.day"), t("dashboard.views")], days, number))}
${section(t("dashboard.perHour"), barChart(hours, { ariaLabel: t("dashboard.perHour"), formatValue: number, labelEvery: 3, height: 160 }) + dataTable(t("ui.showTable"), [t("dashboard.hour"), t("dashboard.views")], hours, number))}
<div class="grid">
${section(t("dashboard.topRoutes"), rankList(data.topRoutes.map((row) => ({ name: row.name, value: row.views })), number, t("ui.empty")))}
${section(t("dashboard.topReferers"), rankList(data.topReferers.map((row) => ({ name: row.name || "-", value: row.views })), number, t("ui.empty")))}
${section(t("dashboard.topCountries"), rankList(data.topCountries.map((row) => ({ name: row.name || "-", value: row.views })), number, t("ui.empty")))}
</div>
<p class="muted">${h(t("dashboard.note"))}</p>`;
}

export async function dashboardPage(ctx: Ctx, view: View): Promise<Response> {
  return page(view, view.t("nav.dashboard"), dashboardBody(view, await dashboard(ctx)));
}

export async function dashboardJson(ctx: Ctx): Promise<Response> {
  return json(await dashboard(ctx));
}

// ---------------------------------------------------------------- views

/** The filter from the query string: dates are days of the time zone, inclusive. */
export async function filterOf(ctx: Ctx, url: URL): Promise<{ filter: ViewFilter; from: string; to: string } | null> {
  const { timeZone } = await ctx.settings.get("general");
  const today = dayOf(Date.now(), timeZone);
  const param = (name: string) => (url.searchParams.get(name) ?? "").trim();
  const from = /^\d{4}-\d{2}-\d{2}$/.test(param("from")) ? param("from") : addDays(today, -6);
  const to = /^\d{4}-\d{2}-\d{2}$/.test(param("to")) ? param("to") : today;
  if (from > to) return null;
  const filter: ViewFilter = { from: startOfDay(from, timeZone), to: startOfDay(addDays(to, 1), timeZone) };
  if (param("ip")) filter.ip = param("ip").slice(0, 64);
  if (param("route")) filter.route = param("route").slice(0, 300);
  if (param("path")) filter.path = param("path").slice(0, 300);
  if (/^\d{3}$/.test(param("status"))) filter.status = Number(param("status"));
  if (["site", "api", "admin"].includes(param("kind"))) filter.kind = param("kind") as Kind;
  if (param("bot") === "1" || param("bot") === "0") filter.bot = param("bot") === "1";
  if (param("signed") === "1" || param("signed") === "0") filter.signedIn = param("signed") === "1";
  if (param("ua")) filter.userAgent = param("ua").slice(0, 200);
  return { filter, from, to };
}

export async function viewsJson(ctx: Ctx, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const parsed = await filterOf(ctx, url);
  if (!parsed) return fail(400, "BAD_RANGE");
  const cursorText = url.searchParams.get("cursor");
  const cursor = decodeCursor(cursorText);
  if (cursorText && !cursor) return fail(400, "BAD_CURSOR");
  const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get("limit")) || PAGE_SIZE));
  const result = await queryViews(ctx, parsed.filter, cursor, limit);
  return json({ views: result.rows, next: result.next ? encodeCursor(result.next) : null });
}

export async function viewsCsv(ctx: Ctx, request: Request): Promise<Response> {
  const parsed = await filterOf(ctx, new URL(request.url));
  if (!parsed) return fail(400, "BAD_RANGE");
  return new Response(exportCsv(ctx, parsed.filter), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="views-${parsed.from}-${parsed.to}.csv"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function analyticsPage(ctx: Ctx, view: View, request: Request): Promise<Response> {
  const { t, lang } = view;
  const url = new URL(request.url);
  const parsed = await filterOf(ctx, url);
  const { timeZone } = await ctx.settings.get("general");
  const p = (name: string) => url.searchParams.get(name) ?? "";
  const filters = `<form method="get" action="/admin/analytics" class="card"><div class="row">
${field(t("analytics.from"), input("from", parsed?.from ?? p("from"), { type: "date" }))}
${field(t("analytics.to"), input("to", parsed?.to ?? p("to"), { type: "date" }))}
${field(t("analytics.ip"), input("ip", p("ip")))}
${field(t("analytics.route"), input("route", p("route"), { placeholder: "/docs/:slug" }))}
${field(t("analytics.path"), input("path", p("path")))}
</div><div class="row">
${field(t("analytics.status"), input("status", p("status"), { placeholder: "404", pattern: "\\d{3}" }))}
${field(t("analytics.kind"), select("kind", p("kind"), [["", t("ui.all")], ["site", t("analytics.kinds.site")], ["api", t("analytics.kinds.api")], ["admin", t("analytics.kinds.admin")]]))}
${field(t("analytics.bot"), select("bot", p("bot"), [["", t("ui.all")], ["1", t("ui.yes")], ["0", t("ui.no")]]))}
${field(t("analytics.signedIn"), select("signed", p("signed"), [["", t("ui.all")], ["1", t("ui.yes")], ["0", t("ui.no")]]))}
${field(t("analytics.userAgent"), input("ua", p("ua")))}
</div><div class="actions">${button(t("analytics.apply"))}<a class="btn ghost" href="/admin/analytics">${h(t("analytics.clear"))}</a></div></form>`;
  if (!parsed) return page(view, t("nav.analytics"), `${filters}<p class="flash error">${h(t("error.BAD_RANGE"))}</p>`);

  const cursorText = p("cursor");
  const cursor: Cursor | null = decodeCursor(cursorText);
  const result = await queryViews(ctx, parsed.filter, cursor, PAGE_SIZE);
  const rows = result.rows.map((row: ViewRow) => [
    `<span class="mono">${h(formatDateTime(lang, timeZone, row.ts))}</span>`,
    `${h(row.method)} <span class="mono">${h(row.path)}</span><br><span class="muted">${h(row.route)}</span>`,
    `<span class="tag${row.status >= 500 ? " hi" : row.status >= 400 ? " mid" : ""}">${row.status}</span>${row.reason ? ` <span class="muted">${h(row.reason)}</span>` : ""}`,
    `<span class="mono">${h(row.ip)}</span> ${h(row.country)}`,
    `${h(t(`analytics.kinds.${row.kind}`))}${row.is_bot ? ` <span class="tag">${h(t("analytics.botTag"))}</span>` : ""}${row.user_email ? `<br><span class="muted">${h(row.user_email)}</span>` : ""}`,
    `<span class="num">${h(formatDuration(lang, row.duration_ms))}</span>`,
    `<span class="muted">${h(row.user_agent.slice(0, 80))}</span>`,
  ]);
  const query = new URLSearchParams(url.searchParams);
  query.delete("cursor");
  const csv = `/admin/analytics.csv?${query}`;
  query.set("cursor", result.next ? encodeCursor(result.next) : "");
  const pager = `<div class="pager">${cursor ? `<a class="btn ghost sm" href="/admin/analytics?${(() => { const q = new URLSearchParams(query); q.delete("cursor"); return q; })()}">${h(t("analytics.first"))}</a>` : "<span></span>"}${result.next ? `<a class="btn ghost sm" href="/admin/analytics?${query}">${h(t("analytics.next"))}</a>` : ""}</div>`;
  const body = `${filters}
<div class="actions"><a class="btn ghost" href="${h(csv)}">${h(t("analytics.export"))}</a></div>
${section(t("analytics.views"), table([t("analytics.time"), t("analytics.request"), t("analytics.status"), t("analytics.ip"), t("analytics.kind"), t("analytics.duration"), t("analytics.userAgent")], rows, t("analytics.none")) + pager)}`;
  return page(view, t("nav.analytics"), body);
}

export type { User };
