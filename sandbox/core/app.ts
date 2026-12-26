// The product: registers the backoffice, the agent's API, the core's files,
// the routes of custom.ts and, last, the site. Every route goes through
// `tracked`, so every request that reaches the Worker becomes one view.
import type { Deps } from "../../deps/index.ts";
import type { Handler } from "../../deps/server.ts";
import { agentRoutes } from "./agent/routes.ts";
import { housekeeping, viewOf, record } from "./analytics.ts";
import { authRoutes } from "./auth.ts";
import { backofficeRoutes } from "./backoffice/index.ts";
import { pruneCache } from "./cache.ts";
import { type Ctx, requestReason, requestRoute, requestUser } from "./context.ts";
import { openStores } from "./db.ts";
import { EnvStore } from "./env.ts";
import type { Customization, Method } from "./extend.ts";
import { fail } from "./http.ts";
import { MANIFEST, type Manifest, listFiles } from "./manifest.ts";
import { pruneUsage } from "./agent/limits.ts";
import { SettingsStore } from "./settings.ts";
import { answerSite, siteEnvironment, siteRoutes } from "./site.ts";
import { TemplateError } from "./template/index.ts";
import { VERSION } from "./version.gen.ts";
import { coreFiles } from "./widget/files.ts";

export type Route = (method: Method, path: string, handler: Handler) => void;

/** `manifest` is for tests: the site to serve instead of site.gen.json. */
export function createApp(deps: Deps, custom: Customization, manifest: Manifest = MANIFEST): Ctx {
  const stores = openStores(deps.databases);
  const ctx: Ctx = {
    secrets: deps.secrets,
    http: deps.http,
    databases: deps.databases,
    stores,
    settings: new SettingsStore(stores.config),
    env: new EnvStore(stores.config, deps.secrets, manifest.env),
    manifest,
    custom,
    version: VERSION,
  };

  /** Registers a route whose every answer is recorded in the analytics. */
  const route: Route = (method, path, handler) => deps.server.route(method, path, tracked(ctx, path, handler));

  authRoutes(route, ctx);
  backofficeRoutes(route, ctx);
  agentRoutes(route, ctx);
  coreFiles(route);

  // The site's own routes win over its files, never over the core's reserved paths.
  custom.routes?.({ route, databases: deps.databases, http: deps.http, secrets: deps.secrets });

  route("*", "/admin/*", () => fail(404, "NOT_FOUND"));
  route("*", "/api/*", () => fail(404, "NOT_FOUND"));
  route("*", "/_core/*", () => new Response("Not found\n", { status: 404 }));
  route("*", "/label/*", () => new Response("Not found\n", { status: 404 }));

  const env = siteEnvironment(ctx);
  const routes = siteRoutes(listFiles(manifest, "site"));
  route("*", "/*", async (request) => {
    try {
      const { response, pattern } = await answerSite(ctx, env, routes, request);
      requestRoute.set(request, pattern);
      return response;
    } catch (error) {
      if (error instanceof TemplateError) {
        // The message (file and line) is shown in dev and tests; in production the answer is a plain 500.
        console.error(`site: ${error.message}`);
        throw new Error(error.message);
      }
      throw error;
    }
  });

  // Hourly, so a missed run is made up: distinct visitors of past days, retention, old cache and counters.
  deps.cron.schedule("7 * * * *", async (time) => {
    await housekeeping(ctx, time.getTime());
    await pruneCache(ctx, time.getTime());
    await pruneUsage(ctx, time.getTime());
  });
  return ctx;
}

function tracked(ctx: Ctx, pattern: string, handler: Handler): Handler {
  return async (request, params) => {
    const started = Date.now();
    let response: Response;
    let failure: unknown = null;
    try {
      response = await handler(request, params);
    } catch (error) {
      failure = error;
      response = new Response(null, { status: 500 });
    }
    const route = requestRoute.get(request) ?? pattern;
    const reason = requestReason.get(request) ?? (failure ? "exception" : "");
    await record(ctx, viewOf(request, response, route, started, requestUser.get(request) ?? null, reason), new URL(request.url).hostname);
    if (failure) throw failure;
    return response;
  };
}
