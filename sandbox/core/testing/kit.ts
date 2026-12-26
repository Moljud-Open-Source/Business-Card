// Test helpers (imported only by *.test.ts): the whole app on stand-ins, with
// Node's own SQLite in memory, a router with Redoma's rules and the clock in
// the test's hands. Redoma's `app.fetch` tests the real runtime; this kit is
// for what needs time travel or direct access to the databases.
import type { Database, Databases, SqlParam } from "../../../deps/databases.ts";
import type { Deps } from "../../../deps/index.ts";
import type { Handler } from "../../../deps/server.ts";
import { createApp } from "../app.ts";
import type { Ctx } from "../context.ts";
import { type Customization, defineCustom } from "../extend.ts";
import type { EnvSchema } from "../env-schema.ts";
import type { Manifest } from "../manifest.ts";

type Statement = { all(...params: unknown[]): unknown[] };
type Sqlite = { exec(sql: string): void; prepare(sql: string): Statement; close(): void };

let DatabaseSync: (new (path: string) => Sqlite) | null = null;

/** Node's SQLite, loaded by a name the sandbox's types do not know. */
export async function loadSqlite(): Promise<void> {
  if (!DatabaseSync) DatabaseSync = ((await import(["node", "sqlite"].join(":"))) as { DatabaseSync: new (path: string) => Sqlite }).DatabaseSync;
}

/** Databases in memory, as Redoma's: append-only migrations, atomic batches, destroy. */
export function memoryDatabases(): Databases & { ids(): string[] } {
  if (!DatabaseSync) throw new Error("call loadSqlite() first");
  const open = new Map<string, { sqlite: Sqlite; db: Database }>();
  const run = (sqlite: Sqlite, sql: string, params: SqlParam[]) =>
    sqlite.prepare(sql).all(...params.map((value) => (typeof value === "boolean" ? Number(value) : value))).map((row) => ({ ...(row as object) })) as Record<string, never>[];
  return {
    ids: () => [...open.keys()].sort(),
    open(id, migrations) {
      const found = open.get(id);
      if (found) return found.db;
      const sqlite = new DatabaseSync!(":memory:");
      for (const sql of migrations) sqlite.exec(sql);
      const db: Database = {
        query: async (sql: string, ...params: SqlParam[]) => run(sqlite, sql, params) as never,
        batch: async (statements) => {
          sqlite.exec("BEGIN");
          try {
            const out = statements.map(([sql, ...params]) => run(sqlite, sql, params));
            sqlite.exec("COMMIT");
            return out;
          } catch (error) {
            sqlite.exec("ROLLBACK");
            throw error;
          }
        },
        destroy: async () => {
          sqlite.close();
          open.delete(id);
        },
      };
      open.set(id, { sqlite, db });
      return db;
    },
  };
}

export interface Kit {
  ctx: Ctx;
  databases: ReturnType<typeof memoryDatabases>;
  /** Calls the app as Redoma's router would. `ip` becomes CF-Connecting-IP. */
  fetch(path: string, init?: RequestInit & { ip?: string; origin?: string }): Promise<Response>;
  runCron(time: Date): Promise<void>;
  /** The outbound calls the app made, as "METHOD url". */
  calls: string[];
}

export interface KitOptions {
  secrets?: Record<string, string>;
  http?: (request: Request) => Response | Promise<Response>;
  manifest?: Partial<Manifest>;
  custom?: Customization;
}

export async function kit(options: KitOptions = {}): Promise<Kit> {
  await loadSqlite();
  const databases = memoryDatabases();
  const routes: { method: string; segments: string[]; wildcard: boolean; handler: Handler }[] = [];
  const crons: ((time: Date) => void | Promise<void>)[] = [];
  const calls: string[] = [];
  const secrets = options.secrets ?? {};
  const deps = {
    server: {
      route(method: string, path: string, handler: Handler) {
        const segments = path.split("/").filter(Boolean);
        const wildcard = segments.at(-1) === "*";
        if (wildcard) segments.pop();
        routes.push({ method, segments, wildcard, handler });
      },
    },
    http: {
      fetch: async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init);
        calls.push(`${request.method} ${request.url}`);
        if (!options.http) throw new Error(`no network in tests (${request.url})`);
        return options.http(request);
      },
    },
    databases,
    secrets: {
      get(name: string) {
        if (!Object.hasOwn(secrets, name)) throw new Error(`secret ${name} is not set`);
        return secrets[name]!;
      },
    },
    cron: { schedule: (_expression: string, handler: (time: Date) => void | Promise<void>) => void crons.push(handler) },
    alarms: {} as Deps["alarms"],
    files: {} as Deps["files"],
  } as unknown as Deps;
  const manifest: Manifest = { version: 1, files: {}, env: {}, ...options.manifest };
  const ctx = createApp(deps, options.custom ?? defineCustom({}), manifest);

  const fetch = async (path: string, init: RequestInit & { ip?: string; origin?: string } = {}) => {
    const url = new URL(path, init.origin ?? "https://site.example");
    const headers = new Headers(init.headers);
    headers.set("CF-Connecting-IP", init.ip ?? "203.0.113.7");
    if (!headers.has("User-Agent")) headers.set("User-Agent", "Mozilla/5.0 (test)");
    const request = new Request(url, { ...init, headers });
    const parts = url.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
    const methods = request.method === "HEAD" ? ["HEAD", "GET"] : [request.method];
    for (const wanted of methods) {
      for (const route of routes) {
        if (route.method !== "*" && route.method !== wanted) continue;
        if (parts.length < route.segments.length || (parts.length > route.segments.length && !route.wildcard)) continue;
        const params: Record<string, string> = {};
        let ok = true;
        route.segments.forEach((segment, index) => {
          if (segment.startsWith(":")) params[segment.slice(1)] = parts[index]!;
          else if (segment !== parts[index]) ok = false;
        });
        if (!ok) continue;
        try {
          return await route.handler(request, params);
        } catch (error) {
          return new Response(`error: ${error instanceof Error ? error.message : error}`, { status: 500 });
        }
      }
    }
    return new Response("not found", { status: 404 });
  };
  return { ctx, databases, fetch, calls, runCron: async (time) => { for (const job of crons) await job(time); } };
}

/** An env.json that declares these names as plain texts. */
export const textVars = (...names: string[]): EnvSchema => Object.fromEntries(names.map((name) => [name, { description: "", type: "text" }]));

// ---------------------------------------------------------------- Chancela stand-in

export const CHANCELA = "https://chancela.example";
export const CHANCELA_SECRETS = { CHANCELA_URL: CHANCELA, CHANCELA_API_KEY: "chk_madeupmadeupmadeupmadeupmadeupmadeupmade" };

/** People and their access, by session cookie. */
export interface People {
  [cookieToken: string]: { email: string; admin?: boolean; props?: Record<string, unknown> };
}

/** Answers this app's calls to Chancela for the people given. */
export async function chancelaAnswer(people: People, request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.origin !== CHANCELA) return null;
  const body = request.method === "GET" ? null : ((await request.json().catch(() => null)) as Record<string, unknown> | null);
  if (url.pathname === "/api/v1/schema") return Response.json({ ok: true, keys: 2, created: [], updated: [], unchanged: [], removed: [], dropped: 0 });
  if (url.pathname === "/api/v1/sessions/resolve" || url.pathname === "/api/v1/tokens/resolve") {
    const person = people[String(body?.token ?? "")];
    if (!person) return Response.json({ valid: false, next: `${CHANCELA}/login`, login_url: `${CHANCELA}/login` });
    return Response.json({ valid: true, email: person.email, expires_at: Date.now() + 3_600_000, admin: person.admin === true, root: false, props: person.props ?? {}, next: null });
  }
  return Response.json({ error: { code: "not_found" } }, { status: 404 });
}

/** The cookie of a browser where the person of `token` is signed in. */
export const session = (token: string) => `chancela_app_session=${token}`;
