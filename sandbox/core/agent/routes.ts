// The public agent's API.
//
//   GET  /api/agent/config   what the widget needs: enabled, Turnstile site key, texts
//   POST /api/agent/session  Turnstile answer → session token bound to the address
//   POST /api/agent          the question; the answer streams as server-sent events
//
// Order of the checks of a question, cheapest first: origin, enabled, block,
// size (413), session (401), requests per minute/hour (429), tokens (429).
// Every refusal is recorded in the analytics with its reason.
import type { Route } from "../app.ts";
import { type Ctx, requestReason } from "../context.ts";
import { readStored } from "../crypto.ts";
import { client, fail, isLocal, json } from "../http.ts";
import { matchLanguage, translate } from "../i18n.ts";
import { readFile } from "../manifest.ts";
import type { AgentSettings, ModelSettings, PublicMessage } from "../settings.ts";
import { blockFor, checkTurnstile, corsFor, issueSession, strike, turnstileSecret, turnstileSiteKey, validSession } from "./abuse.ts";
import { countRequest, reserveTokens, settleTokens } from "./limits.ts";
import { callModel, estimateTokens, type Message, ProviderError, type Turn } from "./providers.ts";
import { agentTools, runTool } from "./tools.ts";

const MAX_BODY_BYTES = 200_000;

/** A text for visitors: the backoffice's, else the translation file's. */
export function publicText(agent: AgentSettings, kind: PublicMessage, lang: string): string {
  const own = agent.messages[kind]?.[lang]?.trim();
  return own || translate(lang, `agent.public.${kind}`);
}

function langOf(request: Request, asked: unknown): string {
  return (typeof asked === "string" && matchLanguage(asked)) || matchLanguage(request.headers.get("Accept-Language")) || "pt-BR";
}

/** The system prompt: sandbox/agent/README.md, plus the language and the date. */
export function systemPrompt(ctx: Ctx, lang: string, now = new Date()): string {
  const base = readFile(ctx.manifest, "agent", "README.md") ?? "You answer questions about this site, using the files of the knowledge base.";
  return `${base.trim()}\n\nAnswer in the visitor's language (default ${lang}). Today is ${now.toISOString().slice(0, 10)}.\nUse list_files and read_file before answering questions about the content; do not invent facts the files do not hold.`;
}

interface Incoming {
  messages: { role: "user" | "assistant"; content: string }[];
  lang: string;
}

/** Reads and checks the question; a string is the refusal code (413 or 400). */
async function readQuestion(request: Request, ctx: Ctx): Promise<Incoming | { status: number; code: string }> {
  const abuse = await ctx.settings.get("abuse");
  const length = Number(request.headers.get("Content-Length") ?? "0");
  if (length > MAX_BODY_BYTES) return { status: 413, code: "TOO_LARGE" };
  let text: string;
  try {
    text = await request.text();
  } catch {
    return { status: 400, code: "BAD_REQUEST" };
  }
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return { status: 413, code: "TOO_LARGE" };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { status: 400, code: "BAD_JSON" };
  }
  const raw = (body as { messages?: unknown })?.messages;
  if (!Array.isArray(raw) || raw.length === 0) return { status: 400, code: "MESSAGES_REQUIRED" };
  if (raw.length > abuse.maxMessages) return { status: 413, code: "TOO_MANY_MESSAGES" };
  const messages: Incoming["messages"] = [];
  let total = 0;
  for (const item of raw) {
    const role = (item as { role?: unknown })?.role;
    const content = (item as { content?: unknown })?.content;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") return { status: 400, code: "BAD_MESSAGE" };
    total += content.length;
    messages.push({ role, content });
  }
  const last = messages[messages.length - 1]!;
  if (last.role !== "user" || !last.content.trim()) return { status: 400, code: "BAD_MESSAGE" };
  if (last.content.length > abuse.maxMessageChars) return { status: 413, code: "MESSAGE_TOO_LONG" };
  if (total > abuse.maxHistoryChars) return { status: 413, code: "HISTORY_TOO_LONG" };
  return { messages, lang: langOf(request, (body as { lang?: unknown }).lang) };
}

/** The last messages that fit the agent's history limits, starting with a question. */
export function trimHistory(messages: Incoming["messages"], maxMessages: number, maxChars: number): Message[] {
  const kept: Incoming["messages"] = [];
  let chars = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (kept.length >= maxMessages || (kept.length > 0 && chars + message.content.length > maxChars)) break;
    kept.unshift(message);
    chars += message.content.length;
  }
  while (kept.length > 1 && kept[0]!.role !== "user") kept.shift();
  return kept.map((message) => (message.role === "user" ? { role: "user", content: message.content } : { role: "assistant", content: message.content, calls: [] }));
}

interface Model {
  settings: ModelSettings;
  key: string;
  label: "primary" | "fallback";
}

async function models(ctx: Ctx, agent: AgentSettings): Promise<Model[]> {
  const out: Model[] = [];
  for (const [label, settings] of [["primary", agent.primary], ["fallback", agent.fallback]] as const) {
    if (!settings || !settings.model || !settings.baseUrl) continue;
    let key = "";
    if (settings.key) {
      try {
        key = await readStored(ctx.secrets, settings.key);
      } catch {
        console.error(`agent: the ${label} model's key was saved encrypted by an older version and does not open without its MASTER_KEY; type it again in /admin/agent`);
        continue;
      }
    }
    out.push({ settings, key, label });
  }
  return out;
}

type Send = (event: string, data: unknown) => Promise<void>;

/**
 * The agent's loop: model → tools → model..., at most maxIterations tool rounds.
 * Tokens are reserved before each call and settled after it. On a provider
 * failure the fallback model takes over for the rest of the question.
 */
export async function converse(ctx: Ctx, agent: AgentSettings, ip: string, lang: string, history: Message[], send: Send, local: boolean): Promise<void> {
  const available = await models(ctx, agent);
  if (available.length === 0) {
    await send("error", { code: "NOT_CONFIGURED", message: publicText(agent, "disabled", lang) });
    return;
  }
  const { specs } = await agentTools(ctx);
  const system = systemPrompt(ctx, lang);
  const messages = [...history];
  const toolContext = { ctx, maxReadChars: agent.maxReadChars, apiCounts: new Map<string, number>(), local };
  let modelIndex = 0;

  for (let round = 0; round <= agent.maxIterations; round++) {
    const tools = round < agent.maxIterations ? specs : [];
    let turn: Turn | null = null;
    while (!turn) {
      const model = available[modelIndex];
      if (!model) {
        await send("error", { code: "UNAVAILABLE", message: translate(lang, "agent.public.unavailable") });
        return;
      }
      const estimate = estimateTokens(system + JSON.stringify(messages) + JSON.stringify(tools)) + model.settings.maxTokens;
      const reservation = await reserveTokens(ctx, ip, estimate);
      if (!("tokens" in reservation)) {
        await send("error", { code: reservation.limit === "ip" ? "IP_LIMIT" : "DAILY_LIMIT", message: publicText(agent, "limit", lang), retryAfter: reservation.retryAfter });
        return;
      }
      try {
        turn = await callModel(ctx.http, model.settings, model.key, system, messages, tools);
        await settleTokens(ctx, reservation, turn.usage.input + turn.usage.output);
        if (turn.stop === "refusal" && available[modelIndex + 1]) {
          console.warn(`agent: the ${model.label} model refused; trying the next one`);
          turn = null;
          modelIndex++;
        }
      } catch (error) {
        await settleTokens(ctx, reservation, 0);
        if (!(error instanceof ProviderError)) throw error;
        console.warn(`agent: the ${model.label} model failed (${error.message.slice(0, 200)}); ${available[modelIndex + 1] ? "using the fallback" : "no fallback left"}`);
        modelIndex++;
        if (modelIndex > 0 && available[modelIndex]) await send("status", { fallback: true });
      }
    }

    if (turn.text) await send("text", { text: turn.text });
    if (turn.stop === "refusal") {
      await send("done", { stop: "refusal" });
      return;
    }
    if (turn.calls.length === 0 || tools.length === 0) {
      await send("done", { stop: turn.stop });
      return;
    }
    messages.push({ role: "assistant", content: turn.text, calls: turn.calls, raw: turn.raw });
    for (const call of turn.calls) {
      await send("tool", { name: call.name });
      const result = await runTool(toolContext, call);
      messages.push({ role: "tool", callId: call.id, name: call.name, content: result.content, isError: result.isError });
    }
  }
  await send("done", { stop: "iterations" });
}

export function agentRoutes(route: Route, ctx: Ctx): void {
  const refuse = async (request: Request, status: number, code: string, reason: string, cors: Record<string, string>, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) => {
    requestReason.set(request, reason);
    return fail(status, code, extra, { ...cors, ...headers });
  };

  const preflight = async (request: Request) => {
    const abuse = await ctx.settings.get("abuse");
    const cors = corsFor(request, ctx, abuse);
    if (!cors.allowed) return refuse(request, 403, "ORIGIN_NOT_ALLOWED", "origin", {});
    return new Response(null, { status: 204, headers: cors.headers });
  };
  route("OPTIONS", "/api/agent", preflight);
  route("OPTIONS", "/api/agent/*", preflight);

  route("GET", "/api/agent/config", async (request) => {
    const [agent, abuse] = await Promise.all([ctx.settings.get("agent"), ctx.settings.get("abuse")]);
    const cors = corsFor(request, ctx, abuse);
    if (!cors.allowed) return refuse(request, 403, "ORIGIN_NOT_ALLOWED", "origin", {});
    const lang = langOf(request, new URL(request.url).searchParams.get("lang"));
    const enabled = agent.enabled && (agent.primary !== null || agent.fallback !== null);
    return json({
      enabled,
      lang,
      challenge: abuse.enabled,
      siteKey: abuse.enabled ? turnstileSiteKey(abuse, isLocal(request)) : null,
      maxMessageChars: abuse.maxMessageChars,
      texts: {
        title: translate(lang, "agent.widget.title"),
        placeholder: translate(lang, "agent.widget.placeholder"),
        send: translate(lang, "agent.widget.send"),
        open: translate(lang, "agent.widget.open"),
        close: translate(lang, "agent.widget.close"),
        thinking: translate(lang, "agent.widget.thinking"),
        error: translate(lang, "agent.widget.error"),
        disabled: publicText(agent, "disabled", lang),
        challenge: publicText(agent, "challenge", lang),
        limit: publicText(agent, "limit", lang),
      },
    }, 200, cors.headers);
  });

  route("POST", "/api/agent/session", async (request) => {
    const abuse = await ctx.settings.get("abuse");
    const cors = corsFor(request, ctx, abuse);
    if (!cors.allowed) return refuse(request, 403, "ORIGIN_NOT_ALLOWED", "origin", {});
    const { ip } = client(request);
    if (await blockFor(ctx, ip)) return refuse(request, 403, "BLOCKED", "blocked", cors.headers);
    const local = isLocal(request);
    if (abuse.enabled) {
      const limited = await countRequest(ctx, ip, abuse.perMinute, abuse.perHour);
      if (limited !== null) {
        await strike(ctx, abuse, ip);
        return refuse(request, 429, "RATE_LIMITED", "rate_limit", cors.headers, { retryAfter: limited }, { "Retry-After": String(limited) });
      }
      let secret: string | null;
      try {
        secret = await turnstileSecret(ctx, abuse, local);
      } catch {
        secret = null;
      }
      if (!secret) return refuse(request, 503, "TURNSTILE_NOT_CONFIGURED", "turnstile", cors.headers);
      let answer = "";
      try {
        const body = (await request.json()) as { turnstile?: unknown };
        answer = typeof body?.turnstile === "string" ? body.turnstile : "";
      } catch {
        answer = "";
      }
      if (!(await checkTurnstile(ctx, secret, answer, ip))) {
        await strike(ctx, abuse, ip);
        return refuse(request, 401, "CHALLENGE_FAILED", "turnstile", cors.headers);
      }
    }
    const session = await issueSession(ctx, ip, abuse.sessionMinutes);
    return json(session, 200, cors.headers);
  });

  route("POST", "/api/agent", async (request) => {
    const [agent, abuse] = await Promise.all([ctx.settings.get("agent"), ctx.settings.get("abuse")]);
    const cors = corsFor(request, ctx, abuse);
    if (!cors.allowed) return refuse(request, 403, "ORIGIN_NOT_ALLOWED", "origin", {});
    const { ip } = client(request);
    const lang = langOf(request, null);
    if (!agent.enabled) return refuse(request, 503, "AGENT_DISABLED", "disabled", cors.headers, { message: publicText(agent, "disabled", lang) });
    if (await blockFor(ctx, ip)) return refuse(request, 403, "BLOCKED", "blocked", cors.headers);

    const question = await readQuestion(request, ctx);
    if ("code" in question) {
      if (question.status === 413) await strike(ctx, abuse, ip);
      return refuse(request, question.status, question.code, question.status === 413 ? "too_large" : "bad_request", cors.headers);
    }
    if (abuse.enabled) {
      const header = request.headers.get("Authorization") ?? "";
      const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
      if (!(await validSession(ctx, token, ip))) {
        await strike(ctx, abuse, ip);
        return refuse(request, 401, "SESSION_REQUIRED", "session", cors.headers, { message: publicText(agent, "challenge", question.lang) });
      }
      const limited = await countRequest(ctx, ip, abuse.perMinute, abuse.perHour);
      if (limited !== null) {
        await strike(ctx, abuse, ip);
        return refuse(request, 429, "RATE_LIMITED", "rate_limit", cors.headers, { retryAfter: limited, message: publicText(agent, "limit", question.lang) }, { "Retry-After": String(limited) });
      }
    }
    // A first check of the daily limits, so a visitor over them gets a plain 429 instead of a stream.
    const probe = await reserveTokens(ctx, ip, 1);
    if (!("tokens" in probe)) {
      return refuse(request, 429, probe.limit === "ip" ? "IP_LIMIT" : "DAILY_LIMIT", "token_limit", cors.headers,
        { retryAfter: probe.retryAfter, message: publicText(agent, "limit", question.lang) }, { "Retry-After": String(probe.retryAfter) });
    }
    await settleTokens(ctx, probe, 0);

    const history = trimHistory(question.messages, agent.historyMessages, agent.historyChars);
    const encoder = new TextEncoder();
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    const send: Send = async (event, data) => {
      await writer.write(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)).catch(() => {});
    };
    const local = isLocal(request);
    const work = (async () => {
      try {
        await send("start", { lang: question.lang });
        await converse(ctx, agent, ip, question.lang, history, send, local);
      } catch (error) {
        console.error("agent:", error instanceof Error ? error.message : error);
        await send("error", { code: "INTERNAL", message: translate(question.lang, "agent.public.unavailable") });
      } finally {
        await writer.close().catch(() => {});
      }
    })();
    void work;
    return new Response(readable, {
      status: 200,
      headers: { ...cors.headers, "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Accel-Buffering": "no" },
    });
  });

}
