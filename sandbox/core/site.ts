// The public site: one route per file of sandbox/site/, each rendered by the
// template engine on every request.
//
//   index.html            → /
//   funcionalidades.html  → /funcionalidades
//   docs/index.html       → /docs
//   docs/[slug].html      → /docs/:slug      (request.params.slug)
//   css/main.css          → /css/main.css
//   sitemap.xml           → /sitemap.xml
//
// Files and folders whose name starts with "_" (_layouts, _partials) are not
// routes. 404.html, when present, answers what matches nothing.
import type { Ctx } from "./context.ts";
import { sitePage } from "./http.ts";
import { LABEL_DATA } from "./label.ts";
import { listFiles, readFile } from "./manifest.ts";
import { type RenderState, fetchFunction, newRenderState } from "./fetcher.ts";
import { redact } from "./template-secrets.ts";
import { Environment, FILTERS, type Filter, RenderFailure, SecretValue, TemplateError, TemplateFunction, headings, stringify } from "./template/index.ts";

export interface SiteRoute {
  /** The pattern recorded by the analytics: "/docs/:slug". */
  pattern: string;
  /** The template, relative to site/: "docs/[slug].html". */
  file: string;
  segments: { value: string; param: boolean }[];
}

const CONTENT_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  svg: "image/svg+xml; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  webmanifest: "application/manifest+json; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  ics: "text/calendar; charset=utf-8",
};

export function contentTypeOf(file: string): string {
  return CONTENT_TYPES[file.split(".").pop()?.toLowerCase() ?? ""] ?? "text/plain; charset=utf-8";
}

/** The route of a file of site/, or null for files that are not routes. */
export function routeOf(file: string): SiteRoute | null {
  const parts = file.split("/");
  if (parts.some((part) => part.startsWith("_") || part.startsWith("."))) return null;
  if (file === "404.html" || file === "500.html") return null;
  const last = parts.pop()!;
  const isHtml = /\.html?$/i.test(last);
  if (isHtml) {
    const base = last.replace(/\.html?$/i, "");
    if (base !== "index") parts.push(base);
  } else parts.push(last);
  const segments = parts.map((part) => {
    const param = /^\[([A-Za-z_][A-Za-z0-9_]*)\]$/.exec(part);
    return param ? { value: param[1]!, param: true } : { value: part, param: false };
  });
  const pattern = `/${segments.map((segment) => (segment.param ? `:${segment.value}` : segment.value)).join("/")}`;
  return { pattern, file, segments };
}

/** Every route of the site, the most specific first: more fixed segments win over parameters. */
export function siteRoutes(files: string[]): SiteRoute[] {
  const routes = files.map(routeOf).filter((route): route is SiteRoute => route !== null);
  const score = (route: SiteRoute) => route.segments.map((segment) => (segment.param ? "1" : "0")).join("");
  return routes.sort((a, b) => a.segments.length - b.segments.length || score(a).localeCompare(score(b)) || a.file.localeCompare(b.file));
}

export function matchRoute(routes: SiteRoute[], path: string): { route: SiteRoute; params: Record<string, string> } | null {
  let parts: string[];
  try {
    parts = path.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
  } catch {
    return null;
  }
  for (const route of routes) {
    if (route.segments.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < parts.length; i++) {
      const segment = route.segments[i]!;
      if (segment.param) {
        if (parts[i] === "" || parts[i]!.includes("/")) ok = false;
        else params[segment.value] = parts[i]!;
      } else if (segment.value !== parts[i]) ok = false;
      if (!ok) break;
    }
    if (ok) return { route, params };
  }
  return null;
}

const HIDDEN_HEADERS = new Set(["cookie", "authorization", "proxy-authorization", "x-redoma-control", "x-redoma-scope", "cf-access-jwt-assertion"]);

/** What templates see of the request. No cookies and no credentials. */
export function requestVars(request: Request, params: Record<string, string>): Record<string, unknown> {
  const url = new URL(request.url);
  const query: Record<string, string> = {};
  for (const [key, value] of url.searchParams) query[key] = value;
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    if (!HIDDEN_HEADERS.has(key.toLowerCase())) headers[key.toLowerCase()] = value;
  });
  return { path: url.pathname, url: url.href, method: request.method, params, query, headers, origin: url.origin };
}

function customFilter(fn: (value: unknown, ...args: unknown[]) => unknown): Filter {
  return (value, args, kwargs) => fn(value, ...args, ...(Object.keys(kwargs).length > 0 ? [kwargs] : []));
}

function customGlobal(name: string, value: unknown): unknown {
  if (typeof value !== "function") return value;
  return new TemplateFunction(name, (args, kwargs) => (value as (...args: unknown[]) => unknown)(...args, ...(Object.keys(kwargs).length > 0 ? [kwargs] : [])));
}

/** The engine with the site's files, the built-in filters and functions, and the ones of custom.ts. */
export function siteEnvironment(ctx: Ctx): Environment {
  const filters: Record<string, Filter> = { ...FILTERS };
  for (const [name, fn] of Object.entries(ctx.custom.filters ?? {})) filters[name] = customFilter(fn);
  const globals: Record<string, unknown> = {
    label: LABEL_DATA,
    version: ctx.version,
    files: new TemplateFunction("files", (args, kwargs) => {
      const glob = stringify(args[0] ?? kwargs.glob ?? "**");
      const folder = stringify(args[1] ?? kwargs.folder ?? "site") === "agent" ? "agent" : "site";
      return listFiles(ctx.manifest, folder, glob).map((path) => {
        const name = path.split("/").pop()!;
        return { path, name, stem: name.replace(/\.[^.]+$/, ""), folder };
      });
    }),
    read: new TemplateFunction("read", (args, kwargs) => {
      const path = stringify(args[0] ?? kwargs.path);
      const folder = stringify(args[1] ?? kwargs.folder ?? "agent") === "template" ? "template" : "agent";
      return readFile(ctx.manifest, folder, path);
    }),
    headings: new TemplateFunction("headings", (args) => headings(stringify(args[0]))),
    fetch: fetchFunction(),
    secret: new TemplateFunction("secret", (args) => {
      const name = stringify(args[0]);
      if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(name)) throw new RenderFailure(`secret(${JSON.stringify(name)}): names use capital letters, digits and "_".`);
      return new SecretValue([{ secret: name }]);
    }),
    now: new TemplateFunction("now", () => new Date().toISOString()),
    not_found: notFoundFunction,
  };
  for (const [name, value] of Object.entries(ctx.custom.globals ?? {})) globals[name] = customGlobal(name, value);
  return new Environment({ load: (path) => readFile(ctx.manifest, "site", path), filters, globals, maxDepth: 10 });
}

export interface Rendered {
  body: string;
  contentType: string;
}

/** Renders a site file. Throws TemplateError; values of secrets never reach the output or the message. */
export async function renderFile(ctx: Ctx, env: Environment, file: string, request: Request, params: Record<string, string>): Promise<Rendered> {
  const vars: Record<string, unknown> = { request: requestVars(request, params) };
  if (ctx.custom.beforeRender) await ctx.custom.beforeRender(request, vars);
  const state: RenderState = newRenderState(ctx);
  try {
    const body = await env.render(file, vars, state);
    for (const value of state.opened) {
      if (value.length >= 4 && body.includes(value)) throw new TemplateError("A secret's value reached the page. It was not sent.", file, 0, "SECRET_MISUSE");
    }
    return { body, contentType: contentTypeOf(file) };
  } catch (error) {
    if (error instanceof TemplateError) {
      const clean = new TemplateError(redact(error.message.replace(/^[^:]+:\d+: /, ""), state.opened), error.file, error.line, error.code);
      throw clean;
    }
    throw new Error(redact(error instanceof Error ? error.message : String(error), state.opened));
  }
}

export type SiteAnswer = { response: Response; pattern: string };

/** The answer to a request that no other route took. */
export async function answerSite(ctx: Ctx, env: Environment, routes: SiteRoute[], request: Request): Promise<SiteAnswer> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path.length > 1 && path.endsWith("/")) {
    return { response: Response.redirect(new URL(path.replace(/\/+$/, "") + url.search, url).href, 301), pattern: "(redirect)" };
  }
  if (/\.html?$/i.test(path)) {
    const clean = path.replace(/\.html?$/i, "").replace(/\/index$/, "") || "/";
    if (matchRoute(routes, clean)) return { response: Response.redirect(new URL(clean + url.search, url).href, 301), pattern: "(redirect)" };
  }
  const found = matchRoute(routes, path);
  if (found && request.method !== "GET" && request.method !== "HEAD") {
    return { response: new Response("Method not allowed\n", { status: 405, headers: { Allow: "GET, HEAD" } }), pattern: found.route.pattern };
  }
  if (!found) return { response: await notFound(ctx, env, request), pattern: "(not found)" };
  try {
    const page = await renderFile(ctx, env, found.route.file, request, found.params);
    return { response: sitePage(request.method === "HEAD" ? "" : page.body, page.contentType), pattern: found.route.pattern };
  } catch (error) {
    if (error instanceof TemplateError && error.code === "NOT_FOUND") return { response: await notFound(ctx, env, request), pattern: found.route.pattern };
    throw error;
  }
}

export async function notFound(ctx: Ctx, env: Environment, request: Request): Promise<Response> {
  if (env.exists("404.html")) {
    try {
      const page = await renderFile(ctx, env, "404.html", request, {});
      return sitePage(page.body, page.contentType, 404);
    } catch (error) {
      console.error("site/404.html failed:", error instanceof Error ? error.message : error);
    }
  }
  return new Response("Not found\n", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

/** A template that decides it has no page (`{{ not_found() }}`, e.g. a doc that does not exist). */
export const notFoundFunction = new TemplateFunction("not_found", () => {
  throw new RenderFailure("not found", "NOT_FOUND");
});
