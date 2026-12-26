// The public agent's API.
//
//   GET  /api/agent/config   what the widget needs: enabled, texts
//   POST /api/agent          the question; the answer streams as server-sent events
//
// A question is refused when the agent is off (503), when it is not readable
// (400, or 413 past MAX_BODY_BYTES) and when a daily token limit is over (429).
// Every refusal is recorded in the analytics with its reason.
import type { Route } from "../app.ts";
import { type Ctx, requestReason } from "../context.ts";
import { readStored } from "../crypto.ts";
import { client, fail, isLocal, json } from "../http.ts";
import { matchLanguage, translate } from "../i18n.ts";
import { readFile } from "../manifest.ts";
import type { AgentSettings, ModelSettings, PublicMessage } from "../settings.ts";
import { reserveTokens, settleTokens } from "./limits.ts";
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
async function readQuestion(request: Request): Promise<Incoming | { status: number; code: string }> {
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
  const messages: Incoming["messages"] = [];
  for (const item of raw) {
    const role = (item as { role?: unknown })?.role;
    const content = (item as { content?: unknown })?.content;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") return { status: 400, code: "BAD_MESSAGE" };
    messages.push({ role, content });
  }
  const last = messages[messages.length - 1]!;
  if (last.role !== "user" || !last.content.trim()) return { status: 400, code: "BAD_MESSAGE" };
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
        console.error(`agent: the ${label} model's key was saved encrypted by an older version and does not open without its MASTER_KEY; type it again in /admin/agent/models`);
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
  const refuse = (request: Request, status: number, code: string, reason: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) => {
    requestReason.set(request, reason);
    return fail(status, code, extra, headers);
  };

  route("GET", "/api/agent/config", async (request) => {
    const agent = await ctx.settings.get("agent");
    const lang = langOf(request, new URL(request.url).searchParams.get("lang"));
    return json({
      enabled: agent.enabled && (agent.primary !== null || agent.fallback !== null),
      lang,
      texts: {
        title: translate(lang, "agent.widget.title"),
        placeholder: translate(lang, "agent.widget.placeholder"),
        send: translate(lang, "agent.widget.send"),
        open: translate(lang, "agent.widget.open"),
        close: translate(lang, "agent.widget.close"),
        thinking: translate(lang, "agent.widget.thinking"),
        error: translate(lang, "agent.widget.error"),
        disabled: publicText(agent, "disabled", lang),
        limit: publicText(agent, "limit", lang),
      },
    });
  });

  route("POST", "/api/agent", async (request) => {
    const agent = await ctx.settings.get("agent");
    const { ip } = client(request);
    if (!agent.enabled) return refuse(request, 503, "AGENT_DISABLED", "disabled", { message: publicText(agent, "disabled", langOf(request, null)) });

    const question = await readQuestion(request);
    if ("code" in question) return refuse(request, question.status, question.code, question.status === 413 ? "too_large" : "bad_request");
    // A first check of the daily limits, so a visitor over them gets a plain 429 instead of a stream.
    const probe = await reserveTokens(ctx, ip, 1);
    if (!("tokens" in probe)) {
      return refuse(request, 429, probe.limit === "ip" ? "IP_LIMIT" : "DAILY_LIMIT", "token_limit",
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
      headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Accel-Buffering": "no" },
    });
  });

}
