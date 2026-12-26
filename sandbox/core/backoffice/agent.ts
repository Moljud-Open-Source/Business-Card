// The agent's pages: models and limits, and the APIs it may call.
import type { User } from "../auth.ts";
import { apiCallStats, usageToday } from "../agent/limits.ts";
import { type AgentApi, apiSecrets, callApi, deleteApi, getApi, listApis, saveApi, validateApi } from "../agent/apis.ts";
import { callModel, ProviderError } from "../agent/providers.ts";
import { agentTools } from "../agent/tools.ts";
import type { Ctx } from "../context.ts";
import { last4, readStored } from "../crypto.ts";
import { isLocal, readForm } from "../http.ts";
import { LANGUAGES, translate } from "../i18n.ts";
import type { ModelSettings, PublicMessage } from "../settings.ts";
import { listSecrets } from "../template-secrets.ts";
import { type View, button, checkbox, done, errorText, field, form, formatDateTime, formatDuration, formatNumber, h, input, page, section, select, table, textarea } from "./ui.ts";

const MESSAGE_KINDS: PublicMessage[] = ["disabled", "limit"];

/** The number typed, or `fallback` when it is empty (Number("") is 0), not whole or out of range. */
function int(text: string, fallback: number, min: number, max: number): number {
  const value = text ? Number(text) : NaN;
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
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
${canWrite ? `<div class="actions">${button(t("ui.save"))}<button class="btn ghost" type="submit" formaction="/admin/agent/models/test" data-test="${h(t("agent.testing"))}" data-test-error="${h(t("agent.testLost"))}">${h(t("agent.test"))}</button>${model ? button(t("agent.removeModel"), "danger", "remove", "1") : ""}</div>
<p class="muted">${h(t("agent.testHint"))}</p><div data-test-output aria-live="polite"></div>` : ""}`;
  return section(t(which === "primary" ? "agent.primary" : "agent.fallback"), form("/admin/agent/models", body));
}

/** When and by whom the agent's settings were last changed. */
async function lastChange(ctx: Ctx, { t, lang }: View): Promise<string> {
  const changed = await ctx.settings.changed("agent");
  const { timeZone } = await ctx.settings.get("general");
  return changed ? `<p class="muted">${h(t("ui.lastChange", { when: formatDateTime(lang, timeZone, changed.at), who: changed.by }))}</p>` : "";
}

export async function agentPage(ctx: Ctx, view: View): Promise<Response> {
  const { t, lang, user } = view;
  const agent = await ctx.settings.get("agent");
  const usage = await usageToday(ctx);
  const canWrite = user.can.write;
  const usageRows = usage.top.map((row) => [`<span class="mono">${h(row.ip)}</span>`, `<span class="num">${h(formatNumber(lang, row.tokens))}</span>`]);
  const noModel = !agent.primary && !agent.fallback ? `<p class="muted">${h(t("agent.noModel"))} <a href="/admin/agent/models">${h(t("agent.tab.models"))}</a></p>` : "";
  const body = `<div class="grid">
<div class="card kpi"><div class="label">${h(t("agent.status"))}</div><div class="value">${h(agent.enabled ? t("ui.on") : t("ui.off"))}</div></div>
<div class="card kpi"><div class="label">${h(t("agent.tokensToday"))}</div><div class="value">${h(formatNumber(lang, usage.total))}</div><span class="delta">${h(agent.dailyTokens > 0 ? t("agent.ofLimit", { limit: formatNumber(lang, agent.dailyTokens) }) : t("agent.noLimit"))}</span></div>
</div>
${section(t("agent.status"), form("/admin/agent", `${checkbox("enabled", agent.enabled, t("agent.enabled"), !canWrite)}${canWrite ? button(t("ui.save")) : ""}`) + noModel + (await lastChange(ctx, view)))}
${section(t("agent.topIps"), table([t("analytics.ip"), t("agent.tokens")], usageRows, t("ui.empty")))}
${section(t("agent.widget"), `<p>${h(t("agent.widgetHint"))}</p><pre id="widget-snippet">&lt;script src="/_core/widget.js" defer&gt;&lt;/script&gt;</pre>`)}`;
  return page(view, t("nav.agent"), body);
}

export async function saveAgent(ctx: Ctx, request: Request, user: User): Promise<Response> {
  const data = await readForm(request);
  const agent = await ctx.settings.get("agent");
  agent.enabled = data.get("enabled") === "1";
  await ctx.settings.set("agent", agent, user.email);
  return done("/admin/agent", { ok: "saved" });
}

export async function limitsPage(ctx: Ctx, view: View): Promise<Response> {
  const { t, user } = view;
  const agent = await ctx.settings.get("agent");
  const off = !user.can.write;
  return page(view, t("agent.tab.limits"), form("/admin/agent/limits", `
${section(t("agent.limitsTokens"), `<div class="row">
${field(t("agent.dailyTokens"), input("dailyTokens", agent.dailyTokens, { type: "number", min: 0, disabled: off }), t("agent.zeroNoLimit"))}
${field(t("agent.ipDailyTokens"), input("ipDailyTokens", agent.ipDailyTokens, { type: "number", min: 0, disabled: off }), t("agent.zeroNoLimit"))}
</div>`)}
${section(t("agent.limitsQuestion"), `<div class="row">
${field(t("agent.maxIterations"), input("maxIterations", agent.maxIterations, { type: "number", min: 0, max: 20, disabled: off }))}
${field(t("agent.maxReadChars"), input("maxReadChars", agent.maxReadChars, { type: "number", min: 500, max: 200000, disabled: off }))}
</div><div class="row">
${field(t("agent.historyMessages"), input("historyMessages", agent.historyMessages, { type: "number", min: 1, max: 100, disabled: off }))}
${field(t("agent.historyChars"), input("historyChars", agent.historyChars, { type: "number", min: 500, max: 200000, disabled: off }))}
</div>`)}
${off ? "" : button(t("ui.save"))}`));
}

export async function saveLimits(ctx: Ctx, request: Request, user: User): Promise<Response> {
  const data = await readForm(request);
  const agent = await ctx.settings.get("agent");
  agent.dailyTokens = int(data.get("dailyTokens"), agent.dailyTokens, 0, 1e12);
  agent.ipDailyTokens = int(data.get("ipDailyTokens"), agent.ipDailyTokens, 0, 1e12);
  agent.maxIterations = int(data.get("maxIterations"), agent.maxIterations, 0, 20);
  agent.historyMessages = int(data.get("historyMessages"), agent.historyMessages, 1, 100);
  agent.historyChars = int(data.get("historyChars"), agent.historyChars, 500, 200_000);
  agent.maxReadChars = int(data.get("maxReadChars"), agent.maxReadChars, 500, 200_000);
  await ctx.settings.set("agent", agent, user.email);
  return done("/admin/agent/limits", { ok: "saved" });
}

export async function messagesPage(ctx: Ctx, view: View): Promise<Response> {
  const { t, user } = view;
  const agent = await ctx.settings.get("agent");
  const off = !user.can.write;
  const groups = MESSAGE_KINDS.map((kind) => section(t(`agent.messages.${kind}`), LANGUAGES.map((code) =>
    field(translate(code, "language.name"), input(`msg_${kind}_${code}`, agent.messages[kind]?.[code] ?? "", { disabled: off, placeholder: translate(code, `agent.public.${kind}`) }))).join(""))).join("\n");
  return page(view, t("agent.messagesTitle"), `<p class="muted">${h(t("agent.messagesHint"))}</p>${form("/admin/agent/messages", `${groups}${off ? "" : button(t("ui.save"))}`)}`);
}

export async function saveMessages(ctx: Ctx, request: Request, user: User): Promise<Response> {
  const data = await readForm(request);
  const agent = await ctx.settings.get("agent");
  for (const kind of MESSAGE_KINDS) {
    agent.messages[kind] = {};
    for (const code of LANGUAGES) {
      const text = data.get(`msg_${kind}_${code}`).slice(0, 500);
      if (text) agent.messages[kind][code] = text;
    }
  }
  await ctx.settings.set("agent", agent, user.email);
  return done("/admin/agent/messages", { ok: "saved" });
}

export async function modelsPage(ctx: Ctx, view: View): Promise<Response> {
  const agent = await ctx.settings.get("agent");
  const canWrite = view.user.can.write;
  return page(view, view.t("agent.tab.models"), `<p class="muted">${h(view.t("agent.modelsIntro"))}</p>
${modelForm(view, "primary", agent.primary, canWrite)}
${modelForm(view, "fallback", agent.fallback, canWrite)}`);
}

/** The model as typed in the form (a blank key keeps the saved one), or an error code. */
function readModel(data: Awaited<ReturnType<typeof readForm>>, previous: ModelSettings | null, local: boolean): ModelSettings | string {
  let baseUrl: URL;
  try {
    baseUrl = new URL(data.get("baseUrl"));
  } catch {
    return "URL_INVALID";
  }
  if (baseUrl.protocol !== "https:" && !(baseUrl.protocol === "http:" && local)) return "URL_INVALID";
  const model = data.get("model");
  if (!/^[\w.:/@-]{1,200}$/.test(model)) return "MODEL_INVALID";
  const key = data.get("key");
  return {
    provider: data.get("provider") === "openai" ? "openai" : "anthropic",
    baseUrl: baseUrl.href.replace(/\/+$/, ""),
    model,
    key: key || (previous?.key ?? ""),
    keyLast4: key ? last4(key) : (previous?.keyLast4 ?? ""),
    maxTokens: int(data.get("maxTokens"), previous?.maxTokens ?? 1024, 64, 64_000),
    timeoutMs: int(data.get("timeoutMs"), previous?.timeoutMs ?? 60_000, 1000, 300_000),
  };
}

export async function saveModel(ctx: Ctx, request: Request, user: User): Promise<Response> {
  const data = await readForm(request);
  const which = data.get("which") === "fallback" ? "fallback" : "primary";
  const agent = await ctx.settings.get("agent");
  if (data.get("remove") === "1") {
    agent[which] = null;
    await ctx.settings.set("agent", agent, user.email);
    return done("/admin/agent/models", { ok: "removed" });
  }
  const next = readModel(data, agent[which], isLocal(request));
  if (typeof next === "string") return done("/admin/agent/models", { error: next });
  agent[which] = next;
  await ctx.settings.set("agent", agent, user.email);
  return done("/admin/agent/models", { ok: "saved" });
}

/**
 * One small real question to the model as typed, saving nothing. It carries the
 * agent's tools, so a model that does not accept tools fails here and not with
 * a visitor. admin.js shows the result beside the form; without it, it is a page.
 */
export async function testModelAction(ctx: Ctx, view: View, request: Request): Promise<Response> {
  const { t, lang } = view;
  const data = await readForm(request);
  const agent = await ctx.settings.get("agent");
  const show = (ok: boolean, text: string, detail = "") =>
    page(view, t("agent.test"), `<p><a href="/admin/agent/models">← ${h(t("agent.tab.models"))}</a></p><div data-test-result><p class="flash ${ok ? "ok" : "error"}">${h(text)}</p>${detail ? `<pre>${h(detail)}</pre>` : ""}</div>`);
  const model = readModel(data, agent[data.get("which") === "fallback" ? "fallback" : "primary"], isLocal(request));
  if (typeof model === "string") return show(false, errorText(t, model));
  let key: string;
  try {
    key = await readStored(ctx.secrets, model.key);
  } catch {
    return show(false, t("agent.testKeyUnreadable"));
  }
  const { specs } = await agentTools(ctx);
  const started = Date.now();
  try {
    const turn = await callModel(ctx.http, model, key, "This is a connection test. Answer with one short greeting and call no tool.", [{ role: "user", content: t("agent.testQuestion") }], specs);
    const answered = t("agent.testOk", { time: formatDuration(lang, Date.now() - started), tokens: formatNumber(lang, turn.usage.input + turn.usage.output) });
    return show(true, answered, turn.text.slice(0, 2000));
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    const reason = error.status === 401 || error.status === 403 ? "agent.testKeyRefused" : error.status === 404 ? "agent.testNotFound" : "agent.testFailed";
    // Some providers repeat the key in the error.
    return show(false, t(reason), key ? error.message.replaceAll(key, "[secret]") : error.message);
  }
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
