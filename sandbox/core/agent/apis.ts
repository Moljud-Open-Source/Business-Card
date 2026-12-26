// The APIs the agent may call (tool call_api), registered in /admin/apis.
//
// The model never writes an address: it names a registered API, optionally one
// of its allowed paths and some of its allowed query parameters. The address is
// built here, from the registry. By default an API is GET only. The address, the
// headers and the fixed parameters may use the variables of /admin/env, as
// {{ env.NAME }}: they are filled in here and the model never sees them.
// Private and local addresses are refused (except on a local server), redirects
// only stay on the same host, answers are cut at max_bytes and cached.
import type { Ctx } from "../context.ts";
import { cacheKey, readCache, writeCache } from "../cache.ts";
import { parseJson } from "../db.ts";
import { countApiCall } from "./limits.ts";

export const API_NAME = /^[a-z][a-z0-9_]{0,39}$/;
const PLACEHOLDER = /\{\{\s*env\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
const MAX_REDIRECTS = 3;

export interface ApiParam {
  name: string;
  description: string;
  required?: boolean;
}

export interface AgentApi {
  name: string;
  description: string;
  method: string;
  /** May hold {{ env.NAME }}, also as its whole beginning: "{{ env.API_URL }}/v1". */
  baseUrl: string;
  /** Paths the model may append to the address, with {placeholders}: "/items/{id}". Empty: only the address. */
  paths: string[];
  params: ApiParam[];
  fixed: Record<string, string>;
  headers: Record<string, string>;
  timeoutMs: number;
  maxBytes: number;
  /** Calls per question. */
  maxCalls: number;
  cacheTtl: number;
  active: boolean;
  allowWrite: boolean;
  updatedAt: number;
  updatedBy: string;
}

type Row = Record<string, unknown>;

function fromRow(row: Row): AgentApi {
  return {
    name: String(row.name),
    description: String(row.description),
    method: String(row.method),
    baseUrl: String(row.base_url),
    paths: parseJson<string[]>(String(row.paths), []),
    params: parseJson<ApiParam[]>(String(row.params), []),
    fixed: parseJson<Record<string, string>>(String(row.fixed), {}),
    headers: parseJson<Record<string, string>>(String(row.headers), {}),
    timeoutMs: Number(row.timeout_ms),
    maxBytes: Number(row.max_bytes),
    maxCalls: Number(row.max_calls),
    cacheTtl: Number(row.cache_ttl),
    active: Number(row.active) === 1,
    allowWrite: Number(row.allow_write) === 1,
    updatedAt: Number(row.updated_at),
    updatedBy: String(row.updated_by),
  };
}

export async function listApis(ctx: Ctx, activeOnly = false): Promise<AgentApi[]> {
  const rows = await ctx.stores.config.query<Row>(`SELECT * FROM agent_apis ${activeOnly ? "WHERE active = 1" : ""} ORDER BY name`);
  return rows.map(fromRow);
}

export async function getApi(ctx: Ctx, name: string): Promise<AgentApi | null> {
  const [row] = await ctx.stores.config.query<Row>("SELECT * FROM agent_apis WHERE name = ?", name);
  return row ? fromRow(row) : null;
}

export type ApiProblem = "API_NAME_INVALID" | "API_DESCRIPTION_REQUIRED" | "API_URL_INVALID" | "API_METHOD_INVALID" | "API_JSON_INVALID" | "API_LIMITS_INVALID" | "API_EXISTS" | "API_NOT_FOUND";

/** Checks what the backoffice form sent; answers the API or the problem. */
export function validateApi(input: {
  name: string; description: string; method: string; baseUrl: string; paths: string; params: string; fixed: string; headers: string;
  timeoutMs: number; maxBytes: number; maxCalls: number; cacheTtl: number; active: boolean; allowWrite: boolean;
}): AgentApi | ApiProblem {
  if (!API_NAME.test(input.name)) return "API_NAME_INVALID";
  if (!input.description.trim()) return "API_DESCRIPTION_REQUIRED";
  const address = input.baseUrl.trim();
  // The variables' values may change later, so an address that uses them is checked with stand-ins here and for real in each call.
  const sample = address.replace(PLACEHOLDER, (_, _name, at: number) => (at === 0 ? "https://env.example" : "env"));
  const url = sample.includes("{{") ? null : webAddress(sample);
  if (!url) return "API_URL_INVALID";
  const method = input.method.toUpperCase();
  if (!/^(GET|POST|PUT|PATCH|DELETE)$/.test(method)) return "API_METHOD_INVALID";
  if (method !== "GET" && !input.allowWrite) return "API_METHOD_INVALID";
  const paths = parseJson<unknown>(input.paths || "[]", null);
  const params = parseJson<unknown>(input.params || "[]", null);
  const fixed = parseJson<unknown>(input.fixed || "{}", null);
  const headers = parseJson<unknown>(input.headers || "{}", null);
  if (!Array.isArray(paths) || !paths.every((path) => typeof path === "string" && path.startsWith("/") && !path.includes(".."))) return "API_JSON_INVALID";
  if (!Array.isArray(params) || !params.every((param) => param && typeof param === "object" && typeof (param as ApiParam).name === "string" && /^[A-Za-z0-9_.\-[\]]{1,64}$/.test((param as ApiParam).name))) return "API_JSON_INVALID";
  if (!isStringMap(fixed) || !isStringMap(headers)) return "API_JSON_INVALID";
  for (const name of Object.keys(headers)) if (!/^[A-Za-z0-9-]{1,64}$/.test(name)) return "API_JSON_INVALID";
  const within = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;
  if (!within(input.timeoutMs, 500, 30_000) || !within(input.maxBytes, 100, 1_000_000) || !within(input.maxCalls, 1, 20) || !within(input.cacheTtl, 0, 86_400 * 7)) return "API_LIMITS_INVALID";
  return {
    name: input.name,
    description: input.description.trim().slice(0, 1000),
    method,
    baseUrl: sample === address ? url.href.replace(/\/$/, url.pathname === "/" ? "/" : "") : address,
    paths: paths as string[],
    params: (params as ApiParam[]).map((param) => ({ name: param.name, description: String(param.description ?? "").slice(0, 300), required: param.required === true })),
    fixed: fixed as Record<string, string>,
    headers: headers as Record<string, string>,
    timeoutMs: input.timeoutMs,
    maxBytes: input.maxBytes,
    maxCalls: input.maxCalls,
    cacheTtl: input.cacheTtl,
    active: input.active,
    allowWrite: input.allowWrite,
    updatedAt: 0,
    updatedBy: "",
  };
}

/** The address when it is http(s), with no user, password or fragment. */
function webAddress(text: string): URL | null {
  try {
    const url = new URL(text);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password && !url.hash ? url : null;
  } catch {
    return null;
  }
}

function isStringMap(value: unknown): value is Record<string, string> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && Object.values(value).every((item) => typeof item === "string");
}

export async function saveApi(ctx: Ctx, api: AgentApi, actor: string, creating: boolean): Promise<ApiProblem | null> {
  const values = [api.description, api.method, api.baseUrl, JSON.stringify(api.paths), JSON.stringify(api.params), JSON.stringify(api.fixed), JSON.stringify(api.headers),
    api.timeoutMs, api.maxBytes, api.maxCalls, api.cacheTtl, api.active ? 1 : 0, api.allowWrite ? 1 : 0, Date.now(), actor];
  if (creating) {
    const rows = await ctx.stores.config.query(
      `INSERT INTO agent_apis (description, method, base_url, paths, params, fixed, headers, timeout_ms, max_bytes, max_calls, cache_ttl, active, allow_write, updated_at, updated_by, name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (name) DO NOTHING RETURNING name`, ...values, api.name);
    return rows.length ? null : "API_EXISTS";
  }
  const rows = await ctx.stores.config.query(
    `UPDATE agent_apis SET description = ?, method = ?, base_url = ?, paths = ?, params = ?, fixed = ?, headers = ?, timeout_ms = ?, max_bytes = ?, max_calls = ?,
       cache_ttl = ?, active = ?, allow_write = ?, updated_at = ?, updated_by = ? WHERE name = ? RETURNING name`, ...values, api.name);
  return rows.length ? null : "API_NOT_FOUND";
}

export async function deleteApi(ctx: Ctx, name: string): Promise<boolean> {
  return (await ctx.stores.config.query("DELETE FROM agent_apis WHERE name = ? RETURNING name", name)).length > 0;
}

/** The variables an API uses ({{ env.NAME }} in its address, headers and fixed parameters). */
export function apiEnv(api: AgentApi): string[] {
  const names = new Set<string>();
  for (const value of [api.baseUrl, ...Object.values(api.headers), ...Object.values(api.fixed)]) for (const match of value.matchAll(PLACEHOLDER)) names.add(match[1]!);
  return [...names];
}

/** Whether the host is a literal private, local or reserved address (the Worker cannot resolve names). */
export function privateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host === "metadata.google.internal") return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (host.includes(":")) {
    return host === "::" || host === "::1" || /^f[cd]/.test(host) || /^fe[89ab]/.test(host) || host.startsWith("::ffff:");
  }
  return false;
}

/** The address of a call, built from the registry; or the reason the model's input is refused. */
export function buildUrl(api: AgentApi, input: { path?: unknown; params?: unknown }): URL | string {
  const url = new URL(api.baseUrl);
  if (input.path !== undefined && input.path !== null && input.path !== "") {
    if (typeof input.path !== "string") return "path must be a string";
    const path = input.path;
    const allowed = api.paths.some((template) => pathMatches(template, path));
    if (!allowed) return `path not allowed; allowed: ${api.paths.join(", ") || "(none)"}`;
    url.pathname = url.pathname.replace(/\/$/, "") + path;
  }
  const params = input.params ?? {};
  if (typeof params !== "object" || Array.isArray(params) || params === null) return "params must be an object";
  const known = new Map(api.params.map((param) => [param.name, param]));
  for (const [name, value] of Object.entries(params as Record<string, unknown>)) {
    if (!known.has(name)) return `unknown parameter ${name}; allowed: ${[...known.keys()].join(", ") || "(none)"}`;
    if (value === null || value === undefined) continue;
    if (typeof value === "object") return `parameter ${name} must be a string or a number`;
    url.searchParams.set(name, String(value).slice(0, 500));
  }
  for (const param of api.params) if (param.required && !url.searchParams.has(param.name)) return `parameter ${param.name} is required`;
  return url;
}

/** "/items/{id}" matches "/items/42", a placeholder being one path segment of safe characters. */
function pathMatches(template: string, path: string): boolean {
  if (path.length > 300 || /[?#\\]|%2f|%5c|%2e|\.\./i.test(path)) return false;
  const pattern = template.split(/(\{[a-zA-Z_][a-zA-Z0-9_]*\})/).map((part) => (/^\{.*\}$/.test(part) ? "[A-Za-z0-9._~%-]+" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("");
  return new RegExp(`^${pattern}$`).test(path);
}

/**
 * Takes out of an answer the values that look like keys (12 or more characters,
 * no spaces): an API may echo them, and the agent is public. An address or the
 * API's own host is left, because its answers are full of them.
 */
function hideKeys(text: string, values: string[], host: string): string {
  let out = text;
  for (const value of values) {
    if (!/^\S{12,}$/.test(value) || /^https?:/i.test(value) || host.includes(value.toLowerCase())) continue;
    out = out.split(value).join("[hidden]").split(encodeURIComponent(value)).join("[hidden]");
  }
  return out;
}

export interface CallResult {
  ok: boolean;
  status?: number;
  body?: string;
  truncated?: boolean;
  cached?: boolean;
  error?: string;
}

/**
 * One call_api of the agent. `counts` holds the calls of this question per API.
 * Never throws: every problem becomes an error the model can read.
 */
export async function callApi(ctx: Ctx, input: Record<string, unknown>, counts: Map<string, number>, local: boolean): Promise<CallResult> {
  const name = typeof input.name === "string" ? input.name : "";
  const api = API_NAME.test(name) ? await getApi(ctx, name) : null;
  if (!api || !api.active) return { ok: false, error: `unknown api ${JSON.stringify(name)}` };
  const used = (counts.get(api.name) ?? 0) + 1;
  if (used > api.maxCalls) return { ok: false, error: `the api ${api.name} may be called at most ${api.maxCalls} time(s) per question` };
  counts.set(api.name, used);

  const env = await ctx.env.values();
  const names = apiEnv(api);
  const missing = names.filter((variable) => !Object.hasOwn(env, variable));
  if (missing.length > 0) return { ok: false, error: `the api is not configured (missing variable: ${missing.join(", ")})` };
  const fill = (text: string) => text.replace(PLACEHOLDER, (_, variable: string) => env[variable]!);
  const baseUrl = fill(api.baseUrl);
  if (!webAddress(baseUrl)) return { ok: false, error: "the api is not configured (its address is not valid)" };

  const built = buildUrl({ ...api, baseUrl }, input);
  if (typeof built === "string") return { ok: false, error: built };
  const url = built;
  if (!local && privateHost(url.hostname)) {
    await countApiCall(ctx, api.name, true);
    return { ok: false, error: "the address of this api is private" };
  }

  let body: string | undefined;
  if (api.method !== "GET") {
    if (!api.allowWrite) return { ok: false, error: "this api is read only" };
    if (input.body !== undefined) body = typeof input.body === "string" ? input.body.slice(0, 20_000) : JSON.stringify(input.body).slice(0, 20_000);
  }

  for (const [key, value] of Object.entries(api.fixed)) url.searchParams.set(key, fill(value));
  const headers = new Headers();
  for (const [key, value] of Object.entries(api.headers)) {
    try {
      headers.set(key, fill(value));
    } catch {
      return { ok: false, error: `the api is not configured (the header ${key} has characters that cannot be sent)` };
    }
  }
  if (body !== undefined && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");

  const key = await cacheKey(api.method, `api:${api.name}|${url.href}`, headers, body ?? "");
  if (api.cacheTtl > 0) {
    const cached = await readCache(ctx, key);
    if (cached && cached.expiresAt > Date.now()) {
      await countApiCall(ctx, api.name, false);
      return { ok: cached.status < 400, status: cached.status, body: cached.body, cached: true };
    }
  }

  const shown = (text: string) => hideKeys(text, names.map((variable) => env[variable]!), url.host);
  try {
    let target = url;
    let response: Response | null = null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      response = await ctx.http.fetch(target.href, { method: api.method, headers, body, redirect: "manual", signal: AbortSignal.timeout(api.timeoutMs) });
      if (response.status < 300 || response.status >= 400 || !response.headers.get("Location")) break;
      const next = new URL(response.headers.get("Location")!, target);
      // Redirects stay on the API's own host and scheme: its keys never follow elsewhere.
      if (next.host !== url.host || next.protocol !== url.protocol) {
        await countApiCall(ctx, api.name, true);
        return { ok: false, status: response.status, error: "the api redirected to another host; not followed" };
      }
      if (hop === MAX_REDIRECTS) {
        await countApiCall(ctx, api.name, true);
        return { ok: false, error: "too many redirects" };
      }
      target = next;
    }
    const { text, truncated } = await readLimited(response!, api.maxBytes);
    const clean = shown(text);
    const failed = response!.status >= 400;
    await countApiCall(ctx, api.name, failed);
    if (!failed && api.cacheTtl > 0) await writeCache(ctx, key, `api:${api.name}`, { status: response!.status, contentType: response!.headers.get("Content-Type") ?? "", body: clean }, api.cacheTtl);
    return { ok: !failed, status: response!.status, body: clean, truncated };
  } catch (error) {
    await countApiCall(ctx, api.name, true);
    const message = error instanceof Error ? (error.name === "TimeoutError" ? "timeout" : error.message) : "error";
    return { ok: false, error: `the call failed: ${shown(message).slice(0, 200)}` };
  }
}

/** Reads at most `limit` bytes of the body, stopping the download there. */
async function readLimited(response: Response, limit: number): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) return { text: "", truncated: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.length > limit) {
      chunks.push(value.subarray(0, limit - size));
      size = limit;
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
    size += value.length;
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.length;
  }
  return { text: new TextDecoder().decode(all), truncated };
}
