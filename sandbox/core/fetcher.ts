// `fetch(url, method?, headers?, body?, query?)` for templates.
//
// It returns `{ status, ok, json, text }`, through the cache configured in the
// backoffice. Opaque secrets (`secret("NAME")`) are opened only here, only in
// headers, query and body, and only for a host on that secret's list. A secret
// that is not configured does not stop the page: the call is not made and the
// answer is `{ ok: false, error: "SECRET_NOT_CONFIGURED", secret: "NAME" }`.
import { cacheKey, readCache, ttlFor, writeCache } from "./cache.ts";
import type { Ctx } from "./context.ts";
import { type Resolved, hostAllowed, redact, resolveSecrets } from "./template-secrets.ts";
import { RenderFailure, SafeString, SecretValue, TemplateFunction, holdsSecret, stringify } from "./template/index.ts";

/** Below the 50 outbound calls a request may make on Cloudflare: room for the rest of the request. */
export const MAX_FETCHES = 40;
const TIMEOUT_MS = 10_000;
const MAX_TEXT = 2 * 1024 * 1024;

/** What one render shares between its calls. Lives only while one request is answered. */
export interface RenderState {
  ctx: Ctx;
  fetches: number;
  /** Secrets decrypted in this request (null: not configured). */
  secrets: Map<string, Resolved | null>;
  /** Values opened in this request, to keep them out of the output, errors and logs. */
  opened: Set<string>;
}

export function newRenderState(ctx: Ctx): RenderState {
  return { ctx, fetches: 0, secrets: new Map(), opened: new Set() };
}

export interface FetchResult {
  status: number;
  ok: boolean;
  json: unknown;
  text: string;
  error?: string;
  secret?: string;
  stale?: boolean;
  cached?: boolean;
}

function secretNames(value: unknown, out = new Set<string>(), depth = 0): Set<string> {
  if (value instanceof SecretValue) for (const name of value.names()) out.add(name);
  else if (depth < 20 && value !== null && typeof value === "object" && !(value instanceof SafeString)) {
    for (const item of Array.isArray(value) ? value : Object.values(value)) secretNames(item, out, depth + 1);
  }
  return out;
}

/** Turns opaque values into text, now that every secret in them is resolved and allowed. */
function open(value: unknown, state: RenderState, depth = 0): unknown {
  if (value instanceof SecretValue) {
    return value.parts.map((part) => {
      if ("text" in part) return part.text;
      const resolved = state.secrets.get(part.secret)!;
      state.opened.add(resolved.value);
      return resolved.value;
    }).join("");
  }
  if (value instanceof SafeString) return value.value;
  if (depth < 20 && Array.isArray(value)) return value.map((item) => open(item, state, depth + 1));
  if (depth < 20 && value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, open(item, state, depth + 1)]));
  return value;
}

async function resolveInto(state: RenderState, names: string[]): Promise<void> {
  const missing = names.filter((name) => !state.secrets.has(name));
  if (missing.length === 0) return;
  for (const [name, resolved] of await resolveSecrets(state.ctx, missing)) state.secrets.set(name, resolved);
}

function argument(args: unknown[], kwargs: Record<string, unknown>, index: number, name: string): unknown {
  return index < args.length ? args[index] : kwargs[name];
}

export function result(status: number, text: string, contentType: string, extra: Partial<FetchResult> = {}): FetchResult {
  let json: unknown = null;
  if (/json/i.test(contentType) || /^\s*[[{]/.test(text)) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { status, ok: status >= 200 && status < 300, json, text, ...extra };
}

export async function templateFetch(state: RenderState, args: unknown[], kwargs: Record<string, unknown>): Promise<FetchResult> {
  const { ctx } = state;
  if (++state.fetches > MAX_FETCHES) throw new RenderFailure(`A page may call fetch() at most ${MAX_FETCHES} times.`, "FETCH_LIMIT");

  const rawUrl = argument(args, kwargs, 0, "url");
  if (holdsSecret(rawUrl)) throw new RenderFailure("secret() cannot go in the address of fetch(): put it in headers, query or body.", "SECRET_MISUSE");
  let url: URL;
  try {
    url = new URL(stringify(rawUrl));
  } catch {
    throw new RenderFailure(`fetch(): ${JSON.stringify(stringify(rawUrl))} is not an address.`, "FETCH_BAD_URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new RenderFailure("fetch() only calls http:// and https:// addresses.", "FETCH_BAD_URL");
  const method = stringify(argument(args, kwargs, 1, "method") ?? "GET").toUpperCase() || "GET";
  if (!/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method)) throw new RenderFailure(`fetch(): unknown method ${method}.`, "FETCH_BAD_METHOD");
  const headersArg = argument(args, kwargs, 2, "headers") ?? {};
  const bodyArg = argument(args, kwargs, 3, "body");
  const queryArg = argument(args, kwargs, 4, "query") ?? {};
  if (headersArg === null || typeof headersArg !== "object" || Array.isArray(headersArg)) throw new RenderFailure("fetch(): headers must be a dict.", "FETCH_BAD_ARGS");
  if (queryArg === null || typeof queryArg !== "object" || Array.isArray(queryArg)) throw new RenderFailure("fetch(): query must be a dict.", "FETCH_BAD_ARGS");

  // Secrets: every one must be configured and allow this host.
  const names = [...secretNames([headersArg, bodyArg, queryArg])];
  await resolveInto(state, names);
  for (const name of names) {
    const resolved = state.secrets.get(name);
    if (!resolved) {
      console.warn(`fetch(${url.origin}): the secret ${name} is not configured in /admin/secrets, so the call was not made.`);
      return { status: 0, ok: false, json: null, text: "", error: "SECRET_NOT_CONFIGURED", secret: name };
    }
    if (!hostAllowed(url.hostname, resolved.hosts)) {
      console.warn(`fetch(${url.origin}): the secret ${name} may not be sent to ${url.hostname} (not in its hosts), so the call was not made.`);
      return { status: 0, ok: false, json: null, text: "", error: "SECRET_HOST_NOT_ALLOWED", secret: name };
    }
  }

  for (const [key, value] of Object.entries(open(queryArg, state) as Record<string, unknown>)) {
    if (value !== undefined && value !== null) url.searchParams.set(key, stringify(value));
  }
  const headers = new Headers();
  for (const [key, value] of Object.entries(open(headersArg, state) as Record<string, unknown>)) {
    if (value !== undefined && value !== null) headers.set(key, stringify(value));
  }
  let body: string | undefined;
  if (bodyArg !== undefined && bodyArg !== null && method !== "GET" && method !== "HEAD") {
    const opened = open(bodyArg, state);
    if (typeof opened === "string") body = opened;
    else {
      body = JSON.stringify(opened);
      if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    }
  }

  const used = names.map((name) => state.secrets.get(name)!);
  const { key, tag } = await cacheKey(method, url.href, body ?? "", used);
  const ttl = await ttlFor(ctx, url.href);
  const cached = ttl > 0 ? await readCache(ctx, key) : null;
  if (cached && cached.expiresAt > Date.now()) return result(cached.status, cached.body, cached.contentType, { cached: true });

  const values = [...state.opened];
  let response: Response;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      response = await ctx.http.fetch(url.href, { method, headers, body, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    if (cached) return result(cached.status, cached.body, cached.contentType, { cached: true, stale: true });
    console.warn(`fetch(${url.origin}${url.pathname}) failed: ${redact(error instanceof Error ? error.message : String(error), values)}`);
    return { status: 0, ok: false, json: null, text: "", error: "FETCH_FAILED" };
  }
  if (response.status >= 500 && cached) return result(cached.status, cached.body, cached.contentType, { cached: true, stale: true });
  // An API may echo a header back: the values of secrets never reach the page.
  const text = redact((await response.text().catch(() => "")).slice(0, MAX_TEXT), values);
  const contentType = response.headers.get("Content-Type") ?? "";
  if (response.status < 500) await writeCache(ctx, key, url.href, tag, { status: response.status, contentType, body: text }, ttl);
  return result(response.status, text, contentType);
}

export function fetchFunction(): TemplateFunction {
  return new TemplateFunction("fetch", (args, kwargs, call) => templateFetch(call.state as RenderState, args, kwargs), true);
}
