// `fetch(url, method?, headers?, body?, query?)` for templates.
//
// It returns `{ status, ok, json, text }`, through the cache configured in the
// backoffice. Keys and addresses come from the variables of /admin/env:
// headers={"Authorization": "Bearer " ~ env.API_KEY}.
import { cacheKey, readCache, ttlFor, writeCache } from "./cache.ts";
import type { Ctx } from "./context.ts";
import { RenderFailure, SafeString, TemplateFunction, stringify } from "./template/index.ts";

/** Below the 50 outbound calls a request may make on Cloudflare: room for the rest of the request. */
export const MAX_FETCHES = 40;
const TIMEOUT_MS = 10_000;
const MAX_TEXT = 2 * 1024 * 1024;

/** What one render shares between its calls. Lives only while one request is answered. */
export interface RenderState {
  ctx: Ctx;
  fetches: number;
}

export function newRenderState(ctx: Ctx): RenderState {
  return { ctx, fetches: 0 };
}

export interface FetchResult {
  status: number;
  ok: boolean;
  json: unknown;
  text: string;
  error?: string;
  stale?: boolean;
  cached?: boolean;
}

/** The value without the engine's markers of safe markup, ready for JSON. */
function plain(value: unknown, depth = 0): unknown {
  if (value instanceof SafeString) return value.value;
  if (depth < 20 && Array.isArray(value)) return value.map((item) => plain(item, depth + 1));
  if (depth < 20 && value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item, depth + 1)]));
  return value;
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

  const address = stringify(argument(args, kwargs, 0, "url"));
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    // Not an error of the page: an address that starts with a variable is not valid until the variable is configured.
    console.warn(`fetch(): ${JSON.stringify(address.split("?")[0])} is not an address, so the call was not made. Does it use a variable that is not in /admin/env?`);
    return { status: 0, ok: false, json: null, text: "", error: "FETCH_BAD_URL" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new RenderFailure("fetch() only calls http:// and https:// addresses.", "FETCH_BAD_URL");
  const method = stringify(argument(args, kwargs, 1, "method") ?? "GET").toUpperCase() || "GET";
  if (!/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method)) throw new RenderFailure(`fetch(): unknown method ${method}.`, "FETCH_BAD_METHOD");
  const headersArg = argument(args, kwargs, 2, "headers") ?? {};
  const bodyArg = argument(args, kwargs, 3, "body");
  const queryArg = argument(args, kwargs, 4, "query") ?? {};
  if (headersArg === null || typeof headersArg !== "object" || Array.isArray(headersArg)) throw new RenderFailure("fetch(): headers must be a dict.", "FETCH_BAD_ARGS");
  if (queryArg === null || typeof queryArg !== "object" || Array.isArray(queryArg)) throw new RenderFailure("fetch(): query must be a dict.", "FETCH_BAD_ARGS");

  for (const [key, value] of Object.entries(queryArg)) {
    if (value !== undefined && value !== null) url.searchParams.set(key, stringify(value));
  }
  const headers = new Headers();
  for (const [key, value] of Object.entries(headersArg)) {
    if (value === undefined || value === null) continue;
    try {
      headers.set(key, stringify(value));
    } catch {
      // Without the value, which may be a key: this message goes to the logs.
      throw new RenderFailure(`fetch(): the header ${JSON.stringify(key)} has characters that cannot be sent.`, "FETCH_BAD_ARGS");
    }
  }
  let body: string | undefined;
  if (bodyArg !== undefined && bodyArg !== null && method !== "GET" && method !== "HEAD") {
    const sent = plain(bodyArg);
    if (typeof sent === "string") body = sent;
    else {
      body = JSON.stringify(sent);
      if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    }
  }

  const key = await cacheKey(method, url.href, headers, body ?? "");
  const ttl = await ttlFor(ctx, url.href);
  const cached = ttl > 0 ? await readCache(ctx, key) : null;
  if (cached && cached.expiresAt > Date.now()) return result(cached.status, cached.body, cached.contentType, { cached: true });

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
    console.warn(`fetch(${url.origin}${url.pathname}) failed: ${error instanceof Error ? error.message : String(error)}`);
    return { status: 0, ok: false, json: null, text: "", error: "FETCH_FAILED" };
  }
  if (response.status >= 500 && cached) return result(cached.status, cached.body, cached.contentType, { cached: true, stale: true });
  const text = (await response.text().catch(() => "")).slice(0, MAX_TEXT);
  const contentType = response.headers.get("Content-Type") ?? "";
  if (response.status < 500) await writeCache(ctx, key, url.href, { status: response.status, contentType, body: text }, ttl);
  return result(response.status, text, contentType);
}

export function fetchFunction(): TemplateFunction {
  return new TemplateFunction("fetch", (args, kwargs, call) => templateFetch(call.state as RenderState, args, kwargs));
}
