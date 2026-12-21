// The two kinds of model the agent talks to, behind one internal format:
// OpenAI-compatible (`POST {base}/chat/completions`) and Anthropic
// (`POST {base}/v1/messages`). Plain fetch through deps.http: Redoma's sandbox
// has no runtime dependencies. Non-streaming calls; the route streams its own
// events (SSE) to the visitor in one format, whatever the provider.
import type { Http } from "../../../deps/http.ts";
import type { ModelSettings } from "../settings.ts";

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema of the arguments. */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export type Message =
  | { role: "user"; content: string }
  /** `raw` is the provider's own content, sent back unchanged (Anthropic's thinking blocks must be). */
  | { role: "assistant"; content: string; calls: ToolCall[]; raw?: unknown }
  | { role: "tool"; callId: string; name: string; content: string; isError: boolean };

export interface Turn {
  text: string;
  calls: ToolCall[];
  usage: { input: number; output: number };
  /** "end", "tools", "length", "refusal". */
  stop: string;
  raw?: unknown;
}

/** A failure that justifies the fallback model: network error, timeout, 5xx, 429, or an answer we cannot read. */
export class ProviderError extends Error {
  readonly status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.status = status;
  }
}

const trimSlash = (url: string) => url.replace(/\/+$/, "");

async function post(http: Http, url: string, headers: Record<string, string>, body: unknown, timeoutMs: number): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
  let response: Response;
  try {
    response = await http.fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: controller.signal });
  } catch (error) {
    throw new ProviderError(controller.signal.aborted ? "timeout" : `network: ${error instanceof Error ? error.message : "error"}`);
  } finally {
    clearTimeout(timer);
  }
  const text = await response.text().catch(() => "");
  if (!response.ok) throw new ProviderError(`status ${response.status}: ${text.slice(0, 300)}`, response.status);
  try {
    const data = JSON.parse(text) as unknown;
    if (typeof data !== "object" || data === null) throw new Error("not an object");
    return data as Record<string, unknown>;
  } catch {
    throw new ProviderError("answer is not JSON", response.status);
  }
}

function parseArgs(text: unknown): Record<string, unknown> {
  if (typeof text === "object" && text !== null && !Array.isArray(text)) return text as Record<string, unknown>;
  try {
    const value = JSON.parse(String(text ?? "{}")) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function openai(http: Http, model: ModelSettings, key: string, system: string, messages: Message[], tools: ToolSpec[]): Promise<Turn> {
  const wire: Record<string, unknown>[] = [{ role: "system", content: system }];
  for (const message of messages) {
    if (message.role === "user") wire.push({ role: "user", content: message.content });
    else if (message.role === "assistant") {
      wire.push({
        role: "assistant",
        content: message.content || null,
        ...(message.calls.length > 0 ? { tool_calls: message.calls.map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } })) } : {}),
      });
    } else wire.push({ role: "tool", tool_call_id: message.callId, content: message.content });
  }
  const data = await post(http, `${trimSlash(model.baseUrl)}/chat/completions`, { Authorization: `Bearer ${key}` }, {
    model: model.model,
    max_tokens: model.maxTokens,
    messages: wire,
    ...(tools.length > 0 ? { tools: tools.map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } })) } : {}),
  }, model.timeoutMs);
  const choice = (Array.isArray(data.choices) ? data.choices[0] : null) as { message?: { content?: unknown; tool_calls?: unknown[] }; finish_reason?: string } | null;
  if (!choice?.message) throw new ProviderError("answer without choices");
  const calls = (choice.message.tool_calls ?? []).map((raw) => {
    const call = raw as { id?: string; function?: { name?: string; arguments?: unknown } };
    return { id: String(call.id ?? crypto.randomUUID()), name: String(call.function?.name ?? ""), args: parseArgs(call.function?.arguments) };
  });
  const usage = (data.usage ?? {}) as { prompt_tokens?: number; completion_tokens?: number };
  const finish = choice.finish_reason ?? "stop";
  return {
    text: typeof choice.message.content === "string" ? choice.message.content : "",
    calls,
    usage: { input: Number(usage.prompt_tokens ?? 0), output: Number(usage.completion_tokens ?? 0) },
    stop: calls.length > 0 ? "tools" : finish === "length" ? "length" : finish === "content_filter" ? "refusal" : "end",
  };
}

async function anthropic(http: Http, model: ModelSettings, key: string, system: string, messages: Message[], tools: ToolSpec[]): Promise<Turn> {
  const wire: { role: "user" | "assistant"; content: unknown }[] = [];
  const push = (role: "user" | "assistant", block: unknown) => {
    const last = wire.at(-1);
    // Results of the tools of one turn go back together, in a single user message.
    if (last && last.role === role && Array.isArray(last.content) && role === "user") (last.content as unknown[]).push(block);
    else wire.push({ role, content: [block] });
  };
  for (const message of messages) {
    if (message.role === "user") push("user", { type: "text", text: message.content });
    else if (message.role === "assistant") {
      if (Array.isArray(message.raw)) wire.push({ role: "assistant", content: message.raw });
      else {
        const blocks: unknown[] = [];
        if (message.content) blocks.push({ type: "text", text: message.content });
        for (const call of message.calls) blocks.push({ type: "tool_use", id: call.id, name: call.name, input: call.args });
        wire.push({ role: "assistant", content: blocks.length > 0 ? blocks : [{ type: "text", text: "…" }] });
      }
    } else push("user", { type: "tool_result", tool_use_id: message.callId, content: message.content, ...(message.isError ? { is_error: true } : {}) });
  }
  const base = trimSlash(model.baseUrl || "https://api.anthropic.com");
  const data = await post(http, `${base}${base.endsWith("/v1") ? "" : "/v1"}/messages`, { "x-api-key": key, "anthropic-version": "2023-06-01" }, {
    model: model.model,
    max_tokens: model.maxTokens,
    system,
    messages: wire,
    ...(tools.length > 0 ? { tools: tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters })) } : {}),
  }, model.timeoutMs);
  if (!Array.isArray(data.content)) throw new ProviderError("answer without content");
  let text = "";
  const calls: ToolCall[] = [];
  for (const block of data.content as Record<string, unknown>[]) {
    if (block.type === "text" && typeof block.text === "string") text += block.text;
    else if (block.type === "tool_use") calls.push({ id: String(block.id), name: String(block.name), args: parseArgs(block.input) });
  }
  const usage = (data.usage ?? {}) as { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
  const stopReason = String(data.stop_reason ?? "end_turn");
  return {
    text,
    calls,
    usage: { input: Number(usage.input_tokens ?? 0) + Number(usage.cache_read_input_tokens ?? 0) + Number(usage.cache_creation_input_tokens ?? 0), output: Number(usage.output_tokens ?? 0) },
    stop: stopReason === "tool_use" ? "tools" : stopReason === "max_tokens" ? "length" : stopReason === "refusal" ? "refusal" : "end",
    raw: data.content,
  };
}

export function callModel(http: Http, model: ModelSettings, key: string, system: string, messages: Message[], tools: ToolSpec[]): Promise<Turn> {
  return model.provider === "anthropic" ? anthropic(http, model, key, system, messages, tools) : openai(http, model, key, system, messages, tools);
}

/** A rough count for reservations: about four characters a token. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
