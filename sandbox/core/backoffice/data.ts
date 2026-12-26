// Cache, environment variables, general settings and the "about" page.
import type { User } from "../auth.ts";
import { apiEnv, listApis } from "../agent/apis.ts";
import { cacheRules, cacheSize, clearCache, validPattern } from "../cache.ts";
import type { Ctx } from "../context.ts";
import { readForm } from "../http.ts";
import { rawDays } from "../analytics.ts";
import type { EnvVar, UndeclaredValue } from "../env.ts";
import { validTimeZone } from "../settings.ts";
import { type View, button, done, field, form, formatBytes, formatDateTime, formatNumber, h, input, page, section, select, table } from "./ui.ts";

function int(text: string, fallback: number, min: number, max: number): number {
  const value = Number(text);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

// ---------------------------------------------------------------- cache

export async function cachePage(ctx: Ctx, view: View): Promise<Response> {
  const { t, lang, user } = view;
  const [size, rules, settings] = await Promise.all([cacheSize(ctx), cacheRules(ctx), ctx.settings.get("cache")]);
  const off = !user.can.write;
  const ruleRows = rules.map((rule) => [
    `<span class="mono">${h(rule.pattern)}</span>`,
    `<span class="num">${h(formatNumber(lang, rule.ttl))} s</span>`,
    off ? "" : form("/admin/cache/rules/delete", `<input type="hidden" name="id" value="${rule.id}">${button(t("ui.remove"), "ghost")}`),
  ]);
  const body = `<div class="grid">
<div class="card kpi"><div class="label">${h(t("cache.entries"))}</div><div class="value">${h(formatNumber(lang, size.entries))}</div><span class="delta">${h(t("cache.fresh", { count: formatNumber(lang, size.fresh) }))}</span></div>
<div class="card kpi"><div class="label">${h(t("cache.size"))}</div><div class="value">${h(formatBytes(lang, size.bytes))}</div></div>
</div>
${section(t("cache.default"), form("/admin/cache/settings", `${field(t("cache.defaultTtl"), input("defaultTtl", settings.defaultTtl, { type: "number", min: 0, max: 604800, disabled: off }), t("cache.defaultHint"))}${off ? "" : button(t("ui.save"))}`))}
${section(t("cache.rules"), `<p class="muted">${h(t("cache.rulesHint"))}</p>${table([t("cache.pattern"), t("cache.ttl"), ""], ruleRows, t("ui.empty"))}${off ? "" : form("/admin/cache/rules", `<div class="row">${field(t("cache.pattern"), input("pattern", "", { required: true, placeholder: "https://api.example.com/*" }))}${field(t("cache.ttl"), input("ttl", 300, { type: "number", min: 0, max: 604800 }))}</div>${button(t("cache.addRule"))}`)}`)}
${off ? "" : section(t("cache.clear"), form("/admin/cache/clear", `${field(t("cache.clearPattern"), input("pattern", "", { placeholder: "https://api.example.com/*" }), t("cache.clearHint"))}${button(t("cache.clearButton"), "danger")}`, { confirm: t("cache.confirmClear") }))}`;
  return page(view, t("nav.cache"), body);
}

export async function saveCacheSettings(ctx: Ctx, request: Request, user: User): Promise<Response> {
  const data = await readForm(request);
  const settings = await ctx.settings.get("cache");
  settings.defaultTtl = int(data.get("defaultTtl"), settings.defaultTtl, 0, 604_800);
  await ctx.settings.set("cache", settings, user.email);
  return done("/admin/cache", { ok: "saved" });
}

export async function addCacheRule(ctx: Ctx, request: Request): Promise<Response> {
  const data = await readForm(request);
  const pattern = data.get("pattern").trim();
  if (!validPattern(pattern)) return done("/admin/cache", { error: "PATTERN_INVALID" });
  const ttl = int(data.get("ttl"), -1, 0, 604_800);
  if (ttl < 0) return done("/admin/cache", { error: "TTL_INVALID" });
  await ctx.stores.config.query("INSERT INTO cache_rules (pattern, ttl, created_at) VALUES (?, ?, ?) ON CONFLICT (pattern) DO UPDATE SET ttl = excluded.ttl", pattern, ttl, Date.now());
  return done("/admin/cache", { ok: "saved" });
}

export async function deleteCacheRule(ctx: Ctx, request: Request): Promise<Response> {
  const data = await readForm(request);
  const rows = await ctx.stores.config.query("DELETE FROM cache_rules WHERE id = ? RETURNING id", Number(data.get("id")));
  return done("/admin/cache", rows.length ? { ok: "removed" } : { error: "NOT_FOUND" });
}

export async function clearCacheAction(ctx: Ctx, request: Request): Promise<Response> {
  const data = await readForm(request);
  const pattern = data.get("pattern").trim();
  if (pattern && !validPattern(pattern)) return done("/admin/cache", { error: "PATTERN_INVALID" });
  const count = await clearCache(ctx, pattern || undefined);
  return done("/admin/cache", { ok: "cleared", count });
}

// ---------------------------------------------------------------- environment variables

/** Names outside env.json that still show up: with a saved value, or used by an API of the agent. */
async function undeclaredEnv(ctx: Ctx): Promise<(Partial<UndeclaredValue> & { name: string; usedBy: string[] })[]> {
  const found = new Map<string, Partial<UndeclaredValue> & { name: string; usedBy: string[] }>();
  for (const value of await ctx.env.undeclared()) found.set(value.name, { ...value, usedBy: [] });
  for (const api of await listApis(ctx)) {
    for (const name of apiEnv(api)) {
      if (ctx.env.declared(name)) continue;
      const item = found.get(name) ?? { name, usedBy: [] };
      item.usedBy.push(api.name);
      found.set(name, item);
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function envPage(ctx: Ctx, view: View): Promise<Response> {
  const { t, lang, user } = view;
  const { timeZone } = await ctx.settings.get("general");
  const [variables, undeclared] = await Promise.all([ctx.env.list(), undeclaredEnv(ctx)]);
  const canWrite = user.can.write;
  const named = (item: { name: string; description?: string }) => `<span class="mono">${h(item.name)}</span>${item.description ? `<br><span class="muted">${h(item.description)}</span>` : ""}`;
  // A value may be a key: only who may change it sees it.
  const shown = ({ value, state }: EnvVar) => [
    value === null ? "" : `<span class="mono">${canWrite ? h(value.length > 80 ? `${value.slice(0, 80)}…` : value) : "••••••••"}</span>`,
    state === "saved" ? "" : `<span class="tag${state === "default" ? "" : " mid"}">${h(t(`env.states.${state}`))}</span>`,
  ].filter(Boolean).join(" ");
  const changed = (item: { updatedAt?: number; updatedBy?: string }) => (item.updatedAt ? `<span class="muted">${h(formatDateTime(lang, timeZone, item.updatedAt))} · ${h(item.updatedBy)}</span>` : "");
  const remove = (item: { name: string; updatedAt?: number }) =>
    user.can.admin && item.updatedAt ? form(`/admin/env/${item.name}/delete`, button(t("ui.delete"), "danger"), { confirm: t("env.confirmDelete", { name: item.name }) }) : "";
  const rows = variables.map((variable) => [
    named(variable),
    shown(variable),
    changed(variable),
    `<div class="actions">${canWrite ? `<a class="btn ghost sm" href="/admin/env/${h(variable.name)}">${h(t("ui.edit"))}</a>` : ""}${remove(variable)}</div>`,
  ]);
  const outside = undeclared.length
    ? section(t("env.undeclared"), `<p class="muted">${h(t("env.undeclaredHint"))}</p>${table([t("env.name"), t("env.usedBy"), t("env.changed"), ""], undeclared.map((item) => [named(item), h(item.usedBy.join(", ")), changed(item), `<div class="actions">${remove(item)}</div>`]), "")}`)
    : "";
  const history = user.can.admin
    ? section(t("env.history"), table([t("env.when"), t("env.name"), t("env.action"), t("env.who")], (await ctx.env.history(100)).map((row) => [h(formatDateTime(lang, timeZone, row.ts)), `<span class="mono">${h(row.name)}</span>`, h(t(`env.actions.${row.action}`)), h(row.actor)]), t("ui.empty")))
    : "";
  return page(view, t("nav.env"), `<p class="muted">${h(t("env.intro"))}</p>${section(t("env.list"), table([t("env.name"), t("env.value"), t("env.changed"), ""], rows, t("env.empty")))}${outside}${history}`);
}

function envInput(variable: EnvVar): string {
  const current = variable.saved ?? variable.value ?? "";
  if (variable.options) {
    const choices = variable.options.map((option): [string, string] => [option, option]);
    return select("value", current, variable.options.includes(current) ? choices : [["", "—"], ...choices]);
  }
  if (variable.type === "url") return input("value", current, { required: true, type: "url", placeholder: "https://" });
  return input("value", current, { required: true, pattern: variable.type === "number" ? "-?[0-9]+(\\.[0-9]+)?" : undefined });
}

export async function envFormPage(ctx: Ctx, view: View, name: string): Promise<Response> {
  const { t } = view;
  const variable = (await ctx.env.list()).find((item) => item.name === name);
  if (!variable) return page(view, t("nav.env"), `<p class="flash error">${h(t("error.ENV_NOT_DECLARED"))}</p>`, 404);
  const warning = variable.state === "unreadable" ? t("env.unreadableHint") : variable.state === "invalid" ? t("env.invalidHint") : "";
  const hint = [variable.default === undefined ? "" : t("env.defaultHint", { value: variable.default }), t("env.valueHint")].filter(Boolean).join(" ");
  return page(view, variable.name, `<p><a href="/admin/env">← ${h(t("nav.env"))}</a></p>${warning ? `<p class="flash error">${h(warning)}</p>` : ""}${section(t("ui.edit"), `${variable.description ? `<p class="muted">${h(variable.description)}</p>` : ""}${form(`/admin/env/${variable.name}`, `${field(t("env.value"), envInput(variable), hint)}${button(t("ui.save"))}`)}`)}`);
}

export async function saveEnvAction(ctx: Ctx, request: Request, user: User, name: string): Promise<Response> {
  const data = await readForm(request);
  const problem = await ctx.env.save(name, data.get("value").trim(), user.email);
  if (!problem) return done("/admin/env", { ok: "saved" });
  return done(problem === "ENV_NOT_DECLARED" ? "/admin/env" : `/admin/env/${name}`, { error: problem });
}

export async function deleteEnvAction(ctx: Ctx, user: User, name: string): Promise<Response> {
  const problem = await ctx.env.remove(name, user.email);
  return done("/admin/env", problem ? { error: problem } : { ok: "deleted" });
}

// ---------------------------------------------------------------- settings (admin)

export async function settingsPage(ctx: Ctx, view: View): Promise<Response> {
  const { t, lang } = view;
  const general = await ctx.settings.get("general");
  const days = await rawDays(ctx);
  const changed = await ctx.settings.changed("general");
  const body = section(t("settings.general"), form("/admin/settings", `
${field(t("settings.timeZone"), input("timeZone", general.timeZone, { required: true }), t("settings.timeZoneHint"))}
${field(t("settings.retention"), input("retentionDays", general.retentionDays, { type: "number", min: 1, max: 3650, required: true }), t("settings.retentionHint"))}
${button(t("ui.save"))}`, { confirm: t("settings.confirm") }) + `<p class="muted">${h(t("settings.rawDays", { count: formatNumber(lang, days.length), oldest: days.at(-1) ?? "-" }))}</p>${changed ? `<p class="muted">${h(t("ui.lastChange", { when: formatDateTime(lang, general.timeZone, changed.at), who: changed.by }))}</p>` : ""}`);
  return page(view, t("nav.settings"), body);
}

export async function saveSettings(ctx: Ctx, request: Request, user: User): Promise<Response> {
  const data = await readForm(request);
  const general = await ctx.settings.get("general");
  const zone = data.get("timeZone").trim();
  if (!validTimeZone(zone)) return done("/admin/settings", { error: "TIME_ZONE_INVALID" });
  const retention = int(data.get("retentionDays"), -1, 1, 3650);
  if (retention < 0) return done("/admin/settings", { error: "RETENTION_INVALID" });
  general.timeZone = zone;
  general.retentionDays = retention;
  await ctx.settings.set("general", general, user.email);
  return done("/admin/settings", { ok: "saved" });
}

// ---------------------------------------------------------------- about

export function aboutPage(ctx: Ctx, view: View): Response {
  const { t } = view;
  return page(view, t("nav.about"), `${section(t("about.version"), `<p>${h(t("about.versionText", { version: ctx.version }))}</p><p class="muted">${h(t("about.updateHint"))}</p>`)}${section(t("about.permissions"), `<ul><li>${h(t("about.permRead"))}</li><li>${h(t("about.permWrite"))}</li><li>${h(t("about.permAdmin"))}</li></ul>`)}`);
}
