// The values of the site's environment variables, filled in at /admin/env and
// kept out of the repository. They take the place of `env.NAME` in the
// templates of site/ ({{ env.NAME }}) and of `{{ env.NAME }}` in the address,
// headers and fixed parameters of the agent's APIs.
//
// Which variables exist is decided by sandbox/env.json (env-schema.ts): a value
// is saved only for a name declared there and only if the declaration accepts
// it. A saved value whose name or type left the file stays in the database,
// but nothing uses it.
//
// They are ordinary values: a template may print them, and whoever may edit
// them sees them. They are not the Worker's secrets: CHANCELA_API_KEY is not
// in `env`.
//
// Every page needs them, so each running copy of the app keeps them in memory
// for a few seconds, like the settings.
import type { Database } from "../../deps/databases.ts";
import type { Secrets } from "../../deps/secrets.ts";
import { readStored } from "./crypto.ts";
import { type EnvDeclaration, type EnvSchema, MAX_ENV_VALUE, accepts } from "./env-schema.ts";

const MEMORY_MS = 10_000;

export interface EnvVar extends EnvDeclaration {
  name: string;
  /** What the site uses: the saved value, else the default, else null. */
  value: string | null;
  /**
   * Where `value` comes from. "unreadable": saved encrypted by an older version
   * and its MASTER_KEY is gone. "invalid": env.json no longer accepts what was
   * saved. In both, the default is used.
   */
  state: "saved" | "default" | "missing" | "unreadable" | "invalid";
  /** What was saved, also when it is not accepted anymore. */
  saved: string | null;
  updatedBy: string;
  /** 0: no value was saved. */
  updatedAt: number;
}

/** A value saved for a name that env.json does not have. */
export interface UndeclaredValue {
  name: string;
  description: string;
  updatedBy: string;
  updatedAt: number;
}

export type EnvProblem = "ENV_NOT_DECLARED" | "ENV_VALUE_REQUIRED" | "ENV_VALUE_TOO_LONG" | "ENV_VALUE_INVALID" | "ENV_NOT_FOUND";

type Row = { name: string; value: string; description: string; updated_by: string; updated_at: number };

export class EnvStore {
  #db: Database;
  #secrets: Secrets;
  #schema: EnvSchema;
  #memory: { values: Record<string, string>; at: number } | null = null;
  constructor(db: Database, secrets: Secrets, schema: EnvSchema) {
    this.#db = db;
    this.#secrets = secrets;
    this.#schema = schema;
  }

  /** Whether env.json has this name. */
  declared(name: string): boolean {
    return Object.hasOwn(this.#schema, name);
  }

  #rows(): Promise<Row[]> {
    return this.#db.query<Row>("SELECT name, value, description, updated_by, updated_at FROM env_vars ORDER BY name");
  }

  /** The variables of env.json, in the file's order, each with its value. */
  async list(): Promise<EnvVar[]> {
    const rows = new Map((await this.#rows()).map((row) => [row.name, row]));
    return Promise.all(Object.entries(this.#schema).map(async ([name, declaration]) => {
      const row = rows.get(name);
      const fallback = declaration.default ?? null;
      if (!row) return { ...declaration, name, value: fallback, state: fallback === null ? "missing" : "default", saved: null, updatedBy: "", updatedAt: 0 } as const;
      const saved = await readStored(this.#secrets, row.value).catch(() => null);
      if (saved === null) console.error(`the variable ${name} was saved encrypted by an older version and does not open without its MASTER_KEY; type its value again in /admin/env`);
      const state = saved === null ? "unreadable" : accepts(declaration, saved) ? "saved" : "invalid";
      return { ...declaration, name, value: state === "saved" ? saved : fallback, state, saved, updatedBy: row.updated_by, updatedAt: row.updated_at } as const;
    }));
  }

  /** Values saved for names env.json does not have (removed from it, or from before the file existed). */
  async undeclared(): Promise<UndeclaredValue[]> {
    return (await this.#rows())
      .filter((row) => !this.declared(row.name))
      .map((row) => ({ name: row.name, description: row.description, updatedBy: row.updated_by, updatedAt: row.updated_at }));
  }

  /** Every variable with a value, by name: what `env` is in a template. */
  async values(): Promise<Record<string, string>> {
    if (!this.#memory || Date.now() - this.#memory.at >= MEMORY_MS) {
      const values: Record<string, string> = {};
      for (const { name, value } of await this.list()) if (value !== null) values[name] = value;
      this.#memory = { values, at: Date.now() };
    }
    return { ...this.#memory.values };
  }

  /** Fills in the value of a declared variable. */
  async save(name: string, value: string, actor: string): Promise<EnvProblem | null> {
    if (!this.declared(name)) return "ENV_NOT_DECLARED";
    if (value === "") return "ENV_VALUE_REQUIRED";
    if (value.length > MAX_ENV_VALUE) return "ENV_VALUE_TOO_LONG";
    if (!accepts(this.#schema[name]!, value)) return "ENV_VALUE_INVALID";
    const now = Date.now();
    await this.#db.batch([
      ["INSERT INTO env_audit (ts, name, action, actor) SELECT ?, ?, CASE WHEN EXISTS (SELECT 1 FROM env_vars WHERE name = ?) THEN 'edited' ELSE 'created' END, ?", now, name, name, actor],
      ["INSERT INTO env_vars (name, value, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
        name, value, actor, now],
    ]);
    this.#memory = null;
    return null;
  }

  /** Deletes the saved value, also of a name env.json does not have. */
  async remove(name: string, actor: string): Promise<EnvProblem | null> {
    const [deleted] = await this.#db.batch([
      ["DELETE FROM env_vars WHERE name = ? RETURNING name", name],
      ["INSERT INTO env_audit (ts, name, action, actor) SELECT ?, ?, 'deleted', ? WHERE changes() = 1", Date.now(), name, actor],
    ]);
    this.#memory = null;
    return deleted!.length === 0 ? "ENV_NOT_FOUND" : null;
  }

  /** Who filled in, changed and deleted values, newest first. Never a value. */
  async history(limit: number): Promise<{ ts: number; name: string; action: string; actor: string }[]> {
    return this.#db.query("SELECT ts, name, action, actor FROM env_audit ORDER BY id DESC LIMIT ?", limit);
  }
}
