// The agent's pages: models and limits, anti-abuse and blocks, and the APIs it may call.
import type { User } from "../auth.ts";
import { apiCallStats, usageToday } from "../agent/limits.ts";
import { addBlock, listBlocks, parseCidr, removeBlock, validOrigin } from "../agent/abuse.ts";
import { type AgentApi, apiSecrets, callApi, deleteApi, getApi, listApis, saveApi, validateApi } from "../agent/apis.ts";
import type { Ctx } from "../context.ts";
import { MasterKeyMissing, encrypt, hasMasterKey, last4 } from "../crypto.ts";
import { isLocal, readForm } from "../http.ts";
import { LANGUAGES, translate } from "../i18n.ts";
import type { ModelSettings, PublicMessage } from "../settings.ts";
import { listSecrets } from "../template-secrets.ts";
import { type View, button, checkbox, done, field, form, formatDateTime, formatNumber, h, input, page, section, select, table, textarea } from "./ui.ts";

const MESSAGE_KINDS: PublicMessage[] = ["disabled", "limit", "challenge"];

function int(text: string, fallback: number, min: number, max: number): number {
  const value = Number(text);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

function masterKeyWarning(ctx: Ctx, view: View): string {
  return hasMasterKey(ctx.secrets) ? "" : `<p class="flash error" role="alert">${h(view.t("about.masterKeyMissing"))}</p>`;
}

function modelForm(view: View, which: "primary" | "fallback", model: ModelSettings | null, canWrite: boolean): string {
  const { t } = view;
  const m = model ?? { provider: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-opus-5-5", key: "", keyLast4: "", maxTokens: 1024, timeoutMs: 60_000 };
  const body = `<input type="hidden" name="which" value="${which}">
<div class="row">
${field(t("agent.provider"), select("provider", m.provider, [["anthropic", "Anthropic"], ["openai", t("agent.openaiCompatible")]], !canWrite))}
${field(t("agent.baseUrl"), input("baseUrl", m.baseUrl, { type: "url", disabled: !canWrite }), t("agent.baseUrlHint"))}
${field(t("agent.model"), input("model", m.model, { disabled: !canWrite }))}
</div><div class="row">
${field(t("agent.key"), input("key", "", { type: "password", disabled: !canWrite, placeholder: m.keyLast4 ? `••••${m.keyLast4}` : "" }), m.keyLast4 ? t("agent.keyKept") : t("agent.keyHint"))}
${field(t("agent.maxTokens"), input("maxTokens", m.maxTokens, { type: "number", min: 64, max: 64000, disabled: !canWrite }))}
${field(t("agent.timeout"), input("timeoutMs", m.timeoutMs, { type: "number", min: 1000, max: 300000, disabled: !canWrite }))}
</div>
${canWrite ? `<div class="actions">${button(t("ui.save"))}${model ? button(t("agent.removeModel"), "danger", "remove", "1") : ""}</div>` : ""}`;
  return section(t(which === "primary" ? "agent.primary" : "agent.fallback"), form("/admin/agent/model", body));
}

export async function agentPage(ctx: Ctx, view: View): Promise<Response> {
  const { t, lang, user } = view;
  const agent = await ctx.settings.get("agent");
  const { timeZone } = await ctx.settings.get("general");
  const usage = await usageToday(ctx);
  const canWrite = user.can.write;
  const messages = MESSAGE_KINDS.map((kind) => LANGUAGES.map((code) =>
    field(`${t(`agent.messages.${kind}`)} (${code})`, input(`msg_${kind}_${code}`, agent.messages[kind]?.[code] ?? "", { disabled: !canWrite, placeholder: translate(code, `agent.public.${kind}`) }))).join("")).join("");
  const general = form("/admin/agent", `
${checkbox("enabled", agent.enabled, t("agent.enabled"), !canWrite)}
<div class="row">
${field(t("agent.dailyTokens"), input("dailyTokens", agent.dailyTokens, { type: "number", min: 0, disabled: !canWrite }), t("agent.zeroNoLimit"))}
${field(t("agent.ipDailyTokens"), input("ipDailyTokens", agent.ipDailyTokens, { type: "number", min: 0, disabled: !canWrite }), t("agent.zeroNoLimit"))}
${field(t("agent.maxIterations"), input("maxIterations", agent.maxIterations, { type: "number", min: 0, max: 20, disabled: !canWrite }))}
</div><div class="row">
${field(t("agent.historyMessages"), input("historyMessages", agent.historyMessages, { type: "number", min: 1, max: 100, disabled: !canWrite }))}
${field(t("agent.historyChars"), input("historyChars", agent.historyChars, { type: "number", min: 500, max: 200000, disabled: !canWrite }))}
${field(t("agent.maxReadChars"), input("maxReadChars", agent.maxReadChars, { type: "number", min: 500, max: 200000, disabled: !canWrite }))}
</div>
<h3>${h(t("agent.messagesTitle"))}</h3><p class="muted">${h(t("agent.messagesHint"))}</p>
${messages}
${canWrite ? button(t("ui.save")) : ""}`);
  const usageRows = usage.top.map((row) => [`<span class="mono">${h(row.ip)}</span>`, `<span class="num">${h(formatNumber(lang, row.tokens))}</span>`]);
  const changed = await ctx.settings.changed("agent");
  const body = `${masterKeyWarning(ctx, view)}
<div class="grid">
<div class="card kpi"><div class="label">${h(t("agent.tokensToday"))}</div><div class="value">${h(formatNumber(lang, usage.total))}</div><span class="delta">${h(agent.dailyTokens > 0 ? t("agent.ofLimit", { limit: formatNumber(lang, agent.dailyTokens) }) : t("agent.noLimit"))}</span></div>
<div class="card kpi"><div class="label">${h(t("agent.status"))}</div><div class="value">${h(agent.enabled ? t("ui.on") : t("ui.off"))}</div></div>
</div>
${section(t("agent.general"), general + (changed ? `<p class="muted">${h(t("ui.lastChange", { when: formatDateTime(lang, timeZone, changed.at), who: changed.by }))}</p>` : ""))}
${modelForm(view, "primary", agent.primary, canWrite)}
${modelForm(view, "fallback", agent.fallback, canWrite)}
${section(t("agent.topIps"), table([t("analytics.ip"), t("agent.tokens")], usageRows, t("ui.empty")))}
${section(t("agent.widget"), `<p>${h(t("agent.widgetHint"))}</p><pre id="widget-snippet">&lt;script src="/_core/widget.js" defer&gt;&lt;/script&gt;</pre>`)}`;
  return page(view, t("nav.agent"), body);
}

export async function saveAgent(ctx: Ctx, request: Request, user: User): Promise<Response> {
  const data = await readForm(request);
  const agent = await ctx.settings.get("agent");
  agent.enabled = data.get("enabled") === "1";
  agent.dailyTokens = int(data.get("dailyTokens"), agent.dailyTokens, 0, 1e12);
  agent.ipDailyTokens = int(data.get("ipDailyTokens"), agent.ipDailyTokens, 0, 1e12);
  agent.maxIterations = int(data.get("maxIterations"), agent.maxIterations, 0, 20);
  agent.historyMessages = int(data.get("historyMessages"), agent.historyMessages, 1, 100);
  agent.historyChars = int(data.get("historyChars"), agent.historyChars, 500, 200_000);
  agent.maxReadChars = int(data.get("maxReadChars"), agent.maxReadChars, 500, 200_000);
  for (const kind of MESSAGE_KINDS) {
    agent.messages[kind] = {};
    for (const code of LANGUAGES) {
      const text = data.get(`msg_${kind}_${code}`).trim().slice(0, 500);
      if (text) agent.messages[kind][code] = text;
    }
  }
  await ctx.settings.set("agent", agent, user.email);
  return done("/admin/agent", { ok: "saved" });
}

export async function saveModel(ctx: Ctx, request: Request, user: User): Promise<Response> {
  const data = await readForm(request);
  const which = data.get("which") === "fallback" ? "fallback" : "primary";
  const agent = await ctx.settings.get("agent");
  if (data.get("remove") === "1") {
    agent[which] = null;
    await ctx.settings.set("agent", agent, user.email);
    return done("/admin/agent", { ok: "removed" });
  }
  const provider = data.get("provider") === "openai" ? "openai" : "anthropic";
  let baseUrl: URL;
  try {
    baseUrl = new URL(data.get("baseUrl").trim());
  } catch {
    return done("/admin/agent", { error: "URL_INVALID" });
  }
  if (baseUrl.protocol !== "https:" && !(baseUrl.protocol === "http:" && isLocal(request))) return done("/admin/agent", { error: "URL_INVALID" });
  const model = data.get("model").trim();
  if (!/^[\w.:/@-]{1,200}$/.test(model)) return done("/admin/agent", { error: "MODEL_INVALID" });
  const previous = agent[which];
  const next: ModelSettings = {
    provider,
    baseUrl: baseUrl.href.replace(/\/+$/, ""),
    model,
    key: previous?.key ?? "",
    keyLast4: previous?.keyLast4 ?? "",
    maxTokens: int(data.get("maxTokens"), previous?.maxTokens ?? 1024, 64, 64_000),
    timeoutMs: int(data.get("timeoutMs"), previous?.timeoutMs ?? 60_000, 1000, 300_000),
  };
  const key = data.get("key").trim();
  if (key) {
    try {
      next.key = await encrypt(ctx.secrets, key);
      next.keyLast4 = last4(key);
    } catch (error) {
      if (error instanceof MasterKeyMissing) return done("/admin/agent", { error: "MASTER_KEY_MISSING" });
      throw error;
    }
  }
  agent[which] = next;
  await ctx.settings.set("agent", agent, user.email);
  return done("/admin/agent", { ok: "saved" });
}

// ---------------------------------------------------------------- abuse

export async function abusePage(ctx: Ctx, view: View): Promise<Response> {
  const { t, lang, user } = view;
  const abuse = await ctx.settings.get("abuse");
  const { timeZone } = await ctx.settings.get("general");
  const canWrite = user.can.write;
  const settings = form("/admin/agent/abuse", `
${checkbox("enabled", abuse.enabled, t("abuse.enabled"), !canWrite)}
<div class="row">
${field(t("abuse.siteKey"), input("turnstileSiteKey", abuse.turnstileSiteKey, { disabled: !canWrite }))}
${field(t("abuse.secret"), input("turnstileSecret", "", { type: "password", disabled: !canWrite, placeholder: abuse.turnstileSecretLast4 ? `••••${abuse.turnstileSecretLast4}` : "" }), abuse.turnstileSecretLast4 ? t("agent.keyKept") : t("abuse.secretHint"))}
${field(t("abuse.sessionMinutes"), input("sessionMinutes", abuse.sessionMinutes, { type: "number", min: 1, max: 1440, disabled: !canWrite }))}
</div><div class="row">
${field(t("abuse.perMinute"), input("perMinute", abuse.perMinute, { type: "number", min: 0, max: 10000, disabled: !canWrite }), t("agent.zeroNoLimit"))}
${field(t("abuse.perHour"), input("perHour", abuse.perHour, { type: "number", min: 0, max: 100000, disabled: !canWrite }), t("agent.zeroNoLimit"))}
</div><div class="row">
${field(t("abuse.maxMessageChars"), input("maxMessageChars", abuse.maxMessageChars, { type: "number", min: 50, max: 100000, disabled: !canWrite }))}
${field(t("abuse.maxHistoryChars"), input("maxHistoryChars", abuse.maxHistoryChars, { type: "number", min: 100, max: 190000, disabled: !canWrite }))}
${field(t("abuse.maxMessages"), input("maxMessages", abuse.maxMessages, { type: "number", min: 1, max: 500, disabled: !canWrite }))}
</div>
${field(t("abuse.origins"), textarea("origins", abuse.origins.join("\n"), 3, !canWrite), t("abuse.originsHint"))}
<h3>${h(t("abuse.autoBlock"))}</h3>
${checkbox("autoEnabled", abuse.autoBlock.enabled, t("abuse.autoEnabled"), !canWrite)}
<div class="row">
${field(t("abuse.strikes"), input("autoStrikes", abuse.autoBlock.strikes, { type: "number", min: 1, max: 1000, disabled: !canWrite }))}
${field(t("abuse.window"), input("autoWindow", abuse.autoBlock.windowMinutes, { type: "number", min: 1, max: 1440, disabled: !canWrite }))}
${field(t("abuse.hours"), input("autoHours", abuse.autoBlock.hours, { type: "number", min: 1, max: 8760, disabled: !canWrite }))}
</div>
${canWrite ? button(t("ui.save")) : ""}`);
  const blocks = await listBlocks(ctx);
  const rows = blocks.map((block) => [
    `<span class="mono">${h(block.cidr)}</span>`,
    h(block.reason === "auto" ? t("abuse.auto") : block.reason),
    h(block.expires_at ? formatDateTime(lang, timeZone, block.expires_at) : t("abuse.never")),
    h(block.created_by),
    canWrite ? form("/admin/agent/blocks/delete", `<input type="hidden" name="id" value="${block.id}">${button(t("ui.remove"), "ghost")}`) : "",
  ]);
  const addForm = canWrite ? form("/admin/agent/blocks", `<div class="row">
${field(t("abuse.cidr"), input("cidr", "", { required: true, placeholder: "203.0.113.0/24" }))}
${field(t("abuse.reason"), input("reason", ""))}
${field(t("abuse.hoursBlank"), input("hours", "", { type: "number", min: 1 }))}
</div>${button(t("abuse.block"))}`) : "";
  return page(view, t("nav.abuse"), `${masterKeyWarning(ctx, view)}${section(t("abuse.settings"), settings)}${section(t("abuse.blocks"), table([t("abuse.cidr"), t("abuse.reason"), t("abuse.expires"), t("abuse.by"), ""], rows, t("ui.empty")) + addForm)}`);
}

export async function saveAbuse(ctx: Ctx, request: Request, user: User): Promise<Response> {
  const data = await readForm(request);
  const abuse = await ctx.settings.get("abuse");
  abuse.enabled = data.get("enabled") === "1";
  abuse.turnstileSiteKey = data.get("turnstileSiteKey").trim().slice(0, 200);
  abuse.sessionMinutes = int(data.get("sessionMinutes"), abuse.sessionMinutes, 1, 1440);
  abuse.perMinute = int(data.get("perMinute"), abuse.perMinute, 0, 10_000);
  abuse.perHour = int(data.get("perHour"), abuse.perHour, 0, 100_000);
  abuse.maxMessageChars = int(data.get("maxMessageChars"), abuse.maxMessageChars, 50, 100_000);
  abuse.maxHistoryChars = int(data.get("maxHistoryChars"), abuse.maxHistoryChars, 100, 190_000);
  abuse.maxMessages = int(data.get("maxMessages"), abuse.maxMessages, 1, 500);
  const origins = data.get("origins").split(/\s+/).map((origin) => origin.trim().replace(/\/$/, "")).filter(Boolean);
  if (!origins.every(validOrigin)) return done("/admin/agent/abuse", { error: "ORIGIN_INVALID" });
  abuse.origins = [...new Set(origins)].slice(0, 50);
  abuse.autoBlock = {
    enabled: data.get("autoEnabled") === "1",
    strikes: int(data.get("autoStrikes"), abuse.autoBlock.strikes, 1, 1000),
    windowMinutes: int(data.get("autoWindow"), abuse.autoBlock.windowMinutes, 1, 1440),
    hours: int(data.get("autoHours"), abuse.autoBlock.hours, 1, 8760),
  };
  const secret = data.get("turnstileSecret").trim();
  if (secret) {
    try {
      abuse.turnstileSecret = await encrypt(ctx.secrets, secret);
      abuse.turnstileSecretLast4 = last4(secret);
    } catch (error) {
      if (error instanceof MasterKeyMissing) return done("/admin/agent/abuse", { error: "MASTER_KEY_MISSING" });
      throw error;
    }
  }
  await ctx.settings.set("abuse", abuse, user.email);
  return done("/admin/agent/abuse", { ok: "saved" });
}

export async function addBlockAction(ctx: Ctx, request: Request, user: User): Promise<Response> {
  const data = await readForm(request);
  const cidr = data.get("cidr").trim();
  if (!parseCidr(cidr)) return done("/admin/agent/abuse", { error: "CIDR_INVALID" });
  const hours = data.get("hours") ? int(data.get("hours"), 0, 1, 87_600) : null;
  await addBlock(ctx, cidr, data.get("reason").trim(), hours || null, user.email);
  return done("/admin/agent/abuse", { ok: "blocked" });
}

export async function removeBlockAction(ctx: Ctx, request: Request): Promise<Response> {
  const data = await readForm(request);
  const removed = await removeBlock(ctx, Number(data.get("id")));
  return done("/admin/agent/abuse", removed ? { ok: "removed" } : { error: "NOT_FOUND" });
}

// ---------------------------------------------------------------- APIs

export async function apisPage(ctx: Ctx, view: View): Promise<Response> {
  const { t, lang, user } = view;
  const [apis, stats, secrets] = await Promise.all([listApis(ctx), apiCallStats(ctx), listSecrets(ctx)]);
  const configured = new Set(secrets.map((secret) => secret.name));
  const totals = new Map<string, { calls: number; failures: number }>();
  for (const row of stats) {
    const total = totals.get(row.name) ?? { calls: 0, failures: 0 };
    total.calls += row.calls;
    total.failures += row.failures;
    totals.set(row.name, total);
  }
  const rows = apis.map((api) => {
    const missing = apiSecrets(api).filter((name) => !configured.has(name));
    const total = totals.get(api.name);
    return [
      `<a href="/admin/agent/apis/${h(api.name)}"><span class="mono">${h(api.name)}</span></a>${api.active ? "" : ` <span class="tag">${h(t("apis.inactive"))}</span>`}${missing.length ? ` <span class="tag mid">${h(t("apis.missingSecrets", { names: missing.join(", ") }))}</span>` : ""}`,
      `${h(api.method)} <span class="mono">${h(api.baseUrl)}</span>`,
      h(api.description.slice(0, 140)),
      `<span class="num">${h(total ? t("apis.callsShort", { calls: formatNumber(lang, total.calls), failures: formatNumber(lang, total.failures) }) : "0")}</span>`,
    ];
  });
  const add = user.can.write ? `<p><a class="btn primary" href="/admin/agent/apis/new">${h(t("apis.add"))}</a></p>` : "";
  return page(view, t("nav.apis"), `<p class="muted">${h(t("apis.intro"))}</p>${add}${section(t("apis.list"), table([t("apis.name"), t("apis.address"), t("apis.description"), t("apis.calls7d")], rows, t("ui.empty")))}`);
}

export async function apiFormPage(ctx: Ctx, view: View, name: string | null): Promise<Response> {
  const { t, user } = view;
  const api = name ? await getApi(ctx, name) : null;
  if (name && !api) return page(view, t("nav.apis"), `<p class="flash error">${h(t("error.API_NOT_FOUND"))}</p>`, 404);
  const a: AgentApi = api ?? { name: "", description: "", method: "GET", baseUrl: "https://", paths: [], params: [], fixed: {}, headers: {}, timeoutMs: 10_000, maxBytes: 51_200, maxCalls: 3, cacheTtl: 300, active: true, allowWrite: false, updatedAt: 0, updatedBy: "" };
  const off = !user.can.write;
  const action = api ? `/admin/agent/apis/${a.name}` : "/admin/agent/apis";
  const body = form(action, `
<div class="row">
${field(t("apis.name"), input("name", a.name, { required: true, disabled: off || api !== null, pattern: "[a-z][a-z0-9_]{0,39}" }), t("apis.nameHint"))}
${field(t("apis.method"), select("method", a.method, [["GET", "GET"], ["POST", "POST"], ["PUT", "PUT"], ["PATCH", "PATCH"], ["DELETE", "DELETE"]], off))}
</div>
${field(t("apis.address"), input("baseUrl", a.baseUrl, { type: "url", required: true, disabled: off }))}
${field(t("apis.description"), textarea("description", a.description, 3, off), t("apis.descriptionHint"))}
${field(t("apis.paths"), textarea("paths", JSON.stringify(a.paths, null, 2), 3, off), t("apis.pathsHint"))}
${field(t("apis.params"), textarea("params", JSON.stringify(a.params, null, 2), 4, off), t("apis.paramsHint"))}
${field(t("apis.fixed"), textarea("fixed", JSON.stringify(a.fixed, null, 2), 3, off), t("apis.secretsHint"))}
${field(t("apis.headers"), textarea("headers", JSON.stringify(a.headers, null, 2), 3, off), t("apis.secretsHint"))}
<div class="row">
${field(t("apis.timeout"), input("timeoutMs", a.timeoutMs, { type: "number", min: 500, max: 30000, disabled: off }))}
${field(t("apis.maxBytes"), input("maxBytes", a.maxBytes, { type: "number", min: 100, max: 1000000, disabled: off }))}
${field(t("apis.maxCalls"), input("maxCalls", a.maxCalls, { type: "number", min: 1, max: 20, disabled: off }))}
${field(t("apis.cacheTtl"), input("cacheTtl", a.cacheTtl, { type: "number", min: 0, max: 604800, disabled: off }))}
</div>
${checkbox("active", a.active, t("apis.active"), off)}
${checkbox("allowWrite", a.allowWrite, t("apis.allowWrite"), off)}
${off ? "" : button(t("ui.save"))}`);
  const extra = api && !off ? `${section(t("apis.test"), form(`/admin/agent/apis/${a.name}/test`, `<div class="row">${field(t("apis.testPath"), input("path", ""))}${field(t("apis.testParams"), input("params", "{}"))}</div>${button(t("apis.testRun"), "ghost")}`))}
${form(`/admin/agent/apis/${a.name}/delete`, button(t("ui.delete"), "danger"), { confirm: t("apis.confirmDelete", { name: a.name }) })}` : "";
  return page(view, api ? a.name : t("apis.add"), `<p><a href="/admin/agent/apis">← ${h(t("nav.apis"))}</a></p>${section(t("apis.settings"), body)}${extra}`);
}

export async function saveApiAction(ctx: Ctx, request: Request, user: User, name: string | null): Promise<Response> {
  const data = await readForm(request);
  const api = validateApi({
    name: name ?? data.get("name").trim(),
    description: data.get("description"),
    method: data.get("method") || "GET",
    baseUrl: data.get("baseUrl"),
    paths: data.get("paths"),
    params: data.get("params"),
    fixed: data.get("fixed"),
    headers: data.get("headers"),
    timeoutMs: Number(data.get("timeoutMs")),
    maxBytes: Number(data.get("maxBytes")),
    maxCalls: Number(data.get("maxCalls")),
    cacheTtl: Number(data.get("cacheTtl")),
    active: data.get("active") === "1",
    allowWrite: data.get("allowWrite") === "1",
  });
  const back = name ? `/admin/agent/apis/${name}` : "/admin/agent/apis/new";
  if (typeof api === "string") return done(back, { error: api });
  const problem = await saveApi(ctx, api, user.email, name === null);
  if (problem) return done(back, { error: problem });
  return done(`/admin/agent/apis/${api.name}`, { ok: "saved" });
}

export async function deleteApiAction(ctx: Ctx, name: string): Promise<Response> {
  return (await deleteApi(ctx, name)) ? done("/admin/agent/apis", { ok: "deleted" }) : done("/admin/agent/apis", { error: "API_NOT_FOUND" });
}

export async function testApiAction(ctx: Ctx, view: View, request: Request, name: string): Promise<Response> {
  const { t } = view;
  const data = await readForm(request);
  let params: unknown = {};
  try {
    params = JSON.parse(data.get("params") || "{}");
  } catch {
    return done(`/admin/agent/apis/${name}`, { error: "API_JSON_INVALID" });
  }
  const result = await callApi(ctx, { name, path: data.get("path") || undefined, params }, new Map(), isLocal(request));
  const head = result.error ? `<p class="flash error">${h(result.error)}</p>` : `<p class="flash ok">${h(t("apis.testStatus", { status: String(result.status ?? "") }))}${result.cached ? ` · ${h(t("apis.cached"))}` : ""}${result.truncated ? ` · ${h(t("apis.truncated"))}` : ""}</p>`;
  return page(view, t("apis.test"), `<p><a href="/admin/agent/apis/${h(name)}">← ${h(name)}</a></p>${head}${result.body !== undefined ? `<pre>${h(result.body.slice(0, 20_000))}</pre>` : ""}`);
}
