// Cache, environment variables, general settings and the "about" page.
import type { User } from "../auth.ts";
import { apiEnv, listApis } from "../agent/apis.ts";
import { cacheRules, cacheSize, clearCache, validPattern } from "../cache.ts";
import type { Ctx } from "../context.ts";
import { readForm } from "../http.ts";
import { rawDays } from "../analytics.ts";
import { ENV_NAME, type EnvVar } from "../env.ts";
import { validTimeZone } from "../settings.ts";
import { type View, button, done, field, form, formatBytes, formatDateTime, formatNumber, h, input, page, section, table, textarea } from "./ui.ts";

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

/** Variables used (by env.NAME in site/ or by an API) that are not configured. */
async function missingEnv(ctx: Ctx, configured: Set<string>): Promise<{ name: string; usedBy: string[] }[]> {
  const used = new Map<string, string[]>();
  for (const name of ctx.manifest.env) used.set(name, ["site/"]);
  for (const api of await listApis(ctx)) for (const name of apiEnv(api)) used.set(name, [...(used.get(name) ?? []), `api:${api.name}`]);
  return [...used].filter(([name]) => !configured.has(name)).map(([name, usedBy]) => ({ name, usedBy })).sort((a, b) => a.name.localeCompare(b.name));
}

export async function envPage(ctx: Ctx, view: View): Promise<Response> {
  const { t, lang, user } = view;
  const { timeZone } = await ctx.settings.get("general");
  const variables = await ctx.env.list();
  const missing = await missingEnv(ctx, new Set(variables.map((variable) => variable.name)));
  const canWrite = user.can.write;
  // A value may be a key: only who may change it sees it.
  const shown = (value: string | null) => {
    if (value === null) return `<span class="tag mid">${h(t("env.unreadable"))}</span>`;
    return `<span class="mono">${canWrite ? h(value.length > 80 ? `${value.slice(0, 80)}…` : value) : "••••••••"}</span>`;
  };
  const rows = variables.map((variable) => [
    `<span class="mono">${h(variable.name)}</span>${variable.description ? `<br><span class="muted">${h(variable.description)}</span>` : ""}`,
    shown(variable.value),
    `<span class="muted">${h(formatDateTime(lang, timeZone, variable.updatedAt))} · ${h(variable.updatedBy)}</span>`,
    `<div class="actions">${canWrite ? `<a class="btn ghost sm" href="/admin/env/${h(variable.name)}">${h(t("ui.edit"))}</a>` : ""}${user.can.admin ? form(`/admin/env/${variable.name}/delete`, button(t("ui.delete"), "danger"), { confirm: t("env.confirmDelete", { name: variable.name }) }) : ""}</div>`,
  ]);
  const missingBlock = missing.length
    ? section(t("env.missing"), `<p class="muted">${h(t("env.missingHint"))}</p>${table([t("env.name"), t("env.usedBy")], missing.map((item) => [`<span class="mono">${h(item.name)}</span>`, h(item.usedBy.join(", "))]), "")}`)
    : "";
  const create = canWrite ? section(t("env.add"), form("/admin/env", envFields(view, null))) : "";
  const history = user.can.admin
    ? section(t("env.history"), table([t("env.when"), t("env.name"), t("env.action"), t("env.who")], (await ctx.env.history(100)).map((row) => [h(formatDateTime(lang, timeZone, row.ts)), `<span class="mono">${h(row.name)}</span>`, h(t(`env.actions.${row.action}`)), h(row.actor)]), t("ui.empty")))
    : "";
  return page(view, t("nav.env"), `<p class="muted">${h(t("env.intro"))}</p>${missingBlock}${section(t("env.list"), table([t("env.name"), t("env.value"), t("env.changed"), ""], rows, t("ui.empty")))}${create}${history}`);
}

function envFields(view: View, current: EnvVar | null): string {
  const { t } = view;
  return `<div class="row">
${field(t("env.name"), input("name", current?.name ?? "", { required: true, disabled: current !== null, pattern: "[A-Z][A-Z0-9_]{0,63}", placeholder: "API_URL" }), t("env.nameHint"))}
${field(t("env.value"), input("value", current?.value ?? "", { required: true }), t("env.valueHint"))}
</div>
${field(t("env.description"), textarea("description", current?.description ?? "", 2))}
${button(t("ui.save"))}`;
}

export async function envFormPage(ctx: Ctx, view: View, name: string): Promise<Response> {
  const { t } = view;
  const variable = (await ctx.env.list()).find((item) => item.name === name);
  if (!variable) return page(view, t("nav.env"), `<p class="flash error">${h(t("error.ENV_NOT_FOUND"))}</p>`, 404);
  const unreadable = variable.value === null ? `<p class="flash error">${h(t("env.unreadableHint"))}</p>` : "";
  return page(view, variable.name, `<p><a href="/admin/env">← ${h(t("nav.env"))}</a></p>${unreadable}${section(t("ui.edit"), form(`/admin/env/${variable.name}`, envFields(view, variable)))}`);
}

export async function createEnvAction(ctx: Ctx, request: Request, user: User): Promise<Response> {
  const data = await readForm(request);
  const problem = await ctx.env.create({ name: data.get("name").trim(), value: data.get("value").trim(), description: data.get("description").trim() }, user.email);
  return done("/admin/env", problem ? { error: problem } : { ok: "saved" });
}

export async function saveEnvAction(ctx: Ctx, request: Request, user: User, name: string): Promise<Response> {
  const data = await readForm(request);
  const problem = await ctx.env.update(name, { value: data.get("value").trim(), description: data.get("description").trim() }, user.email);
  if (!problem) return done("/admin/env", { ok: "saved" });
  return done(problem !== "ENV_NOT_FOUND" && ENV_NAME.test(name) ? `/admin/env/${name}` : "/admin/env", { error: problem });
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
