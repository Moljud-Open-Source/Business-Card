// The stable, typed interface of sandbox/custom.ts: the only place a site
// changes code. Everything in core/ is replaced by `npm run update`; custom.ts
// is never touched, and this interface only grows.
import type { Databases } from "../../deps/databases.ts";
import type { Http } from "../../deps/http.ts";
import type { Secrets } from "../../deps/secrets.ts";
import type { Handler } from "../../deps/server.ts";

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "*";

export interface CustomTools {
  /** Register a route. It wins over the site's files, never over the core's reserved routes. */
  route(method: Method, path: string, handler: Handler): void;
  databases: Databases;
  http: Http;
  secrets: Secrets;
}

export interface Customization {
  /** Extra routes: an API of the site, a webhook, a redirect. */
  routes?: (tools: CustomTools) => void;
  /** Extra filters of the engine: `{{ price | brl }}`. Receive the value and the arguments. */
  filters?: Record<string, (value: unknown, ...args: unknown[]) => unknown>;
  /** Extra global values and functions of the engine. A function receives the positional arguments; named ones come last, as one object. */
  globals?: Record<string, unknown>;
  /** Runs before every page is rendered: add or change the variables the template sees. */
  beforeRender?: (request: Request, vars: Record<string, unknown>) => void | Promise<void>;
}

/** Gives custom.ts its types: `export default defineCustom({ ... })`. */
export function defineCustom(customization: Customization): Customization {
  return customization;
}
