// Cache, template secrets, general settings and the "about" page.
import type { User } from "../auth.ts";
import { apiSecrets, listApis } from "../agent/apis.ts";
import { cacheRules, cacheSize, clearCache, validPattern } from "../cache.ts";
import type { Ctx } from "../context.ts";
import { MASTER_KEY, MasterKeyMissing, hasMasterKey } from "../crypto.ts";
import { readForm } from "../http.ts";
import { rawDays } from "../analytics.ts";
import { SECRET_NAME, auditLog, createSecret, deleteSecret, hostAllowed, listSecrets, redact, replaceSecret, resolveSecrets } from "../template-secrets.ts";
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

// ---------------------------------------------------------------- secrets

/** Secrets used (by literal secret("X") in site/ or by an API) that are not configured. */
export async function missingSecrets(ctx: Ctx): Promise<{ name: string; usedBy: string[] }[]> {
  const configured = new Set((await listSecrets(ctx)).map((secret) => secret.name));
  const used = new Map<string, string[]>();
  for (const name of ctx.manifest.secrets) used.set(name, ["site/"]);
  for (const api of await listApis(ctx)) for (const name of apiSecrets(api)) used.set(name, [...(used.get(name) ?? []), `api:${api.name}`]);
  return [...used].filter(([name]) => !configured.has(name)).map(([name, usedBy]) => ({ name, usedBy })).sort((a, b) => a.name.localeCompare(b.name));
}

export async function secretsPage(ctx: Ctx, view: View): Promise<Response> {
  const { t, lang, user } = view;
  const { timeZone } = await ctx.settings.get("general");
  const [secrets, missing] = await Promise.all([listSecrets(ctx), missingSecrets(ctx)]);
  const canWrite = user.can.write;
  const rows = secrets.map((secret) => [
    `<span class="mono">${h(secret.name)}</span>${secret.description ? `<br><span class="muted">${h(secret.description)}</span>` : ""}`,
    `<span class="mono">••••${h(secret.last4)}</span>`,
    `<span class="mono">${h(secret.hosts.join(", "))}</span>`,
    `v${secret.version}<br><span class="muted">${h(formatDateTime(lang, timeZone, secret.updatedAt))} · ${h(secret.updatedBy)}</span>`,
    `<div class="actions">${canWrite ? `<a class="btn ghost sm" href="/admin/secrets/${h(secret.name)}">${h(t("ui.edit"))}</a>` : ""}${user.can.admin ? form(`/admin/secrets/${secret.name}/delete`, button(t("ui.delete"), "danger"), { confirm: t("secrets.confirmDelete", { name: secret.name }) }) : ""}</div>`,
  ]);
  const missingBlock = missing.length
    ? section(t("secrets.missing"), `<p class="muted">${h(t("secrets.missingHint"))}</p>${table([t("secrets.name"), t("secrets.usedBy")], missing.map((item) => [`<span class="mono">${h(item.name)}</span>`, h(item.usedBy.join(", "))]), "")}`)
    : "";
  const create = canWrite ? section(t("secrets.add"), form("/admin/secrets", secretFields(view, null))) : "";
  const audit = user.can.admin
    ? section(t("secrets.audit"), table([t("secrets.when"), t("secrets.name"), t("secrets.action"), t("secrets.who")], (await auditLog(ctx, 100)).map((row) => [h(formatDateTime(lang, timeZone, row.ts)), `<span class="mono">${h(row.name)}</span>`, h(t(`secrets.actions.${row.action}`)), h(row.actor)]), t("ui.empty")))
    : "";
  const warning = hasMasterKey(ctx.secrets) ? "" : `<p class="flash error" role="alert">${h(t("about.masterKeyMissing"))}</p>`;
  return page(view, t("nav.secrets"), `${warning}<p class="muted">${h(t("secrets.intro"))}</p>${missingBlock}${section(t("secrets.list"), table([t("secrets.name"), t("secrets.value"), t("secrets.hosts"), t("secrets.version"), ""], rows, t("ui.empty")))}${create}${audit}`);
}

function secretFields(view: View, current: { name: string; description: string; hosts: string[]; last4: string } | null): string {
  const { t } = view;
  return `<div class="row">
${field(t("secrets.name"), input("name", current?.name ?? "", { required: true, disabled: current !== null, pattern: "[A-Z][A-Z0-9_]{0,63}", placeholder: "WEATHER_API_KEY" }), t("secrets.nameHint"))}
${field(t("secrets.value"), input("value", "", { type: "password", required: current === null, placeholder: current ? `••••${current.last4}` : "" }), current ? t("secrets.valueKept") : t("secrets.valueHint"))}
</div>
${field(t("secrets.hosts"), input("hosts", current?.hosts.join(", ") ?? "", { required: true, placeholder: "api.example.com" }), t("secrets.hostsHint"))}
${field(t("secrets.description"), textarea("description", current?.description ?? "", 2))}
${button(t("ui.save"))}`;
}

export async function secretFormPage(ctx: Ctx, view: View, name: string): Promise<Response> {
  const { t } = view;
  const secret = (await listSecrets(ctx)).find((item) => item.name === name);
  if (!secret) return page(view, t("nav.secrets"), `<p class="flash error">${h(t("error.SECRET_NOT_FOUND"))}</p>`, 404);
  return page(view, secret.name, `<p><a href="/admin/secrets">← ${h(t("nav.secrets"))}</a></p>${section(t("secrets.replace"), `<p class="muted">${h(t("secrets.replaceHint"))}</p>${form(`/admin/secrets/${secret.name}`, secretFields(view, secret))}`)}${section(t("secrets.test"), `<p class="muted">${h(t("secrets.testHint", { hosts: secret.hosts.join(", ") }))}</p>${form(`/admin/secrets/${secret.name}/test`, `${field(t("secrets.testUrl"), input("url", `https://${secret.hosts[0]!.replace(/^\*\./, "")}/`, { type: "url", required: true }))}<div class="row">${field(t("secrets.testHeader"), input("header", "Authorization"))}${field(t("secrets.testPrefix"), input("prefix", "Bearer "))}</div>${button(t("secrets.testRun"), "ghost")}`)}`)}`);
}

async function guardMasterKey<T>(work: () => Promise<T>): Promise<T | "MASTER_KEY_MISSING"> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof MasterKeyMissing) return "MASTER_KEY_MISSING";
    throw error;
  }
}

export async function createSecretAction(ctx: Ctx, request: Request, user: User): Promise<Response> {
  const data = await readForm(request);
  const problem = await guardMasterKey(() => createSecret(ctx, { name: data.get("name").trim(), value: data.get("value"), description: data.get("description").trim(), hosts: data.get("hosts") }, user.email));
  return done("/admin/secrets", problem ? { error: problem } : { ok: "saved" });
}

export async function replaceSecretAction(ctx: Ctx, request: Request, user: User, name: string): Promise<Response> {
  const data = await readForm(request);
  const problem = await guardMasterKey(() => replaceSecret(ctx, name, { value: data.get("value"), description: data.get("description").trim(), hosts: data.get("hosts") }, user.email));
  return done(problem ? `/admin/secrets/${name}` : "/admin/secrets", problem ? { error: problem } : { ok: "saved" });
}

export async function deleteSecretAction(ctx: Ctx, user: User, name: string): Promise<Response> {
  const problem = await deleteSecret(ctx, name, user.email);
  return done("/admin/secrets", problem ? { error: problem } : { ok: "deleted" });
}

/**
 * The test of a secret: a GET to an address of one of its hosts, with the
 * value in a header, showing only the status. The value is never shown.
 */
export async function testSecretAction(ctx: Ctx, view: View, request: Request, name: string): Promise<Response> {
  const { t } = view;
  if (!SECRET_NAME.test(name)) return done("/admin/secrets", { error: "SECRET_NOT_FOUND" });
  if (!hasMasterKey(ctx.secrets)) return done("/admin/secrets", { error: "MASTER_KEY_MISSING" });
  const secret = (await listSecrets(ctx)).find((item) => item.name === name);
  if (!secret) return done("/admin/secrets", { error: "SECRET_NOT_FOUND" });
  const data = await readForm(request);
  const back = `<p><a href="/admin/secrets/${h(name)}">← ${h(name)}</a></p>`;
  const resolved = (await resolveSecrets(ctx, [name])).get(name);
  if (!resolved) return page(view, t("secrets.test"), `${back}<p class="flash error">${h(t("error.SECRET_UNREADABLE"))}</p>`);
  let url: URL;
  try {
    url = new URL(data.get("url").trim());
  } catch {
    return page(view, t("secrets.test"), `${back}<p class="flash error">${h(t("error.URL_INVALID"))}</p>`);
  }
  if (url.protocol !== "https:" || !hostAllowed(url.hostname, resolved.hosts)) {
    return page(view, t("secrets.test"), `${back}<p class="flash error">${h(t("secrets.testHostRefused", { host: url.hostname }))}</p>`);
  }
  const header = /^[A-Za-z0-9-]{1,64}$/.test(data.get("header")) ? data.get("header") : "Authorization";
  const prefix = data.get("prefix").slice(0, 40);
  let result: string;
  try {
    const response = await ctx.http.fetch(url.href, { headers: { [header]: `${prefix}${resolved.value}` }, signal: AbortSignal.timeout(10_000), redirect: "manual" });
    await response.body?.cancel().catch(() => {});
    result = `<p class="flash ${response.ok ? "ok" : "error"}">${h(t("secrets.testStatus", { status: response.status }))}</p>`;
  } catch (error) {
    result = `<p class="flash error">${h(t("secrets.testFailed", { reason: redact(error instanceof Error ? error.message : "error", [resolved.value]).slice(0, 200) }))}</p>`;
  }
  return page(view, t("secrets.test"), `${back}${result}`);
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
  const masterKey = hasMasterKey(ctx.secrets)
    ? `<p class="flash ok">${h(t("about.masterKeyOk"))}</p>`
    : `<p class="flash error">${h(t("about.masterKeyMissing"))}</p><ol><li>${h(t("about.step1"))}</li><li>${h(t("about.step2", { name: MASTER_KEY }))}</li><li>${h(t("about.step3"))}</li></ol><pre>openssl rand -base64 32</pre>`;
  return page(view, t("nav.about"), `${section(t("about.version"), `<p>${h(t("about.versionText", { version: ctx.version }))}</p><p class="muted">${h(t("about.updateHint"))}</p>`)}${section(t("about.masterKey"), masterKey)}${section(t("about.permissions"), `<ul><li>${h(t("about.permRead"))}</li><li>${h(t("about.permWrite"))}</li><li>${h(t("about.permAdmin"))}</li></ul>`)}`);
}
