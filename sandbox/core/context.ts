// What every part of the core receives: the capabilities of Redoma, the
// databases, the settings and the site's files.
import type { Databases } from "../../deps/databases.ts";
import type { Http } from "../../deps/http.ts";
import type { Secrets } from "../../deps/secrets.ts";
import type { Stores } from "./db.ts";
import type { EnvStore } from "./env.ts";
import type { Customization } from "./extend.ts";
import type { Manifest } from "./manifest.ts";
import type { SettingsStore } from "./settings.ts";

export interface Ctx {
  secrets: Secrets;
  http: Http;
  databases: Databases;
  stores: Stores;
  settings: SettingsStore;
  /** The variables of sandbox/env.json, with the values of /admin/env. */
  env: EnvStore;
  manifest: Manifest;
  custom: Customization;
  /** The template version installed (core/VERSION). */
  version: string;
}

// What a route tells the analytics about the request it answered.
/** Who made it, when the backoffice resolved it (the e-mail). */
export const requestUser = new WeakMap<Request, string>();
/** The route pattern, when the route knows better than its registered path ("/docs/:slug"). */
export const requestRoute = new WeakMap<Request, string>();
/** Why it was refused: "token_limit", "disabled"... Shown in the analytics' filters. */
export const requestReason = new WeakMap<Request, string>();
