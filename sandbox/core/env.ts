// The site's environment variables, edited in /admin/env: values kept out of
// the repository that take the place of `env.NAME` in the templates of site/
// ({{ env.NAME }}) and of `{{ env.NAME }}` in the address, headers and fixed
// parameters of the agent's APIs.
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

export const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const MAX_VALUE = 8000;
const MEMORY_MS = 10_000;

export interface EnvVar {
  name: string;
  /** null: saved encrypted by an older version and its MASTER_KEY is gone. */
  value: string | null;
  description: string;
  updatedBy: string;
  updatedAt: number;
}

export type EnvProblem = "ENV_NAME_INVALID" | "ENV_VALUE_REQUIRED" | "ENV_VALUE_TOO_LONG" | "ENV_EXISTS" | "ENV_NOT_FOUND";

type Row = { name: string; value: string; description: string; updated_by: string; updated_at: number };

function valueProblem(value: string): EnvProblem | null {
  if (value === "") return "ENV_VALUE_REQUIRED";
  return value.length > MAX_VALUE ? "ENV_VALUE_TOO_LONG" : null;
}

export class EnvStore {
  #db: Database;
  #secrets: Secrets;
  #memory: { values: Record<string, string>; at: number } | null = null;
  constructor(db: Database, secrets: Secrets) {
    this.#db = db;
    this.#secrets = secrets;
  }

  async list(): Promise<EnvVar[]> {
    const rows = await this.#db.query<Row>("SELECT name, value, description, updated_by, updated_at FROM env_vars ORDER BY name");
    return Promise.all(rows.map(async (row) => {
      const value = await readStored(this.#secrets, row.value).catch(() => null);
      if (value === null) console.error(`the variable ${row.name} was saved encrypted by an older version and does not open without its MASTER_KEY; type its value again in /admin/env`);
      return { name: row.name, value, description: row.description, updatedBy: row.updated_by, updatedAt: row.updated_at };
    }));
  }

  /** Every variable by name: what `env` is in a template. */
  async values(): Promise<Record<string, string>> {
    if (!this.#memory || Date.now() - this.#memory.at >= MEMORY_MS) {
      const values: Record<string, string> = {};
      for (const { name, value } of await this.list()) if (value !== null) values[name] = value;
      this.#memory = { values, at: Date.now() };
    }
    return { ...this.#memory.values };
  }

  async create(input: { name: string; value: string; description: string }, actor: string): Promise<EnvProblem | null> {
    if (!ENV_NAME.test(input.name)) return "ENV_NAME_INVALID";
    const problem = valueProblem(input.value);
    if (problem) return problem;
    const now = Date.now();
    return this.#change("ENV_EXISTS", input.name, "created", actor, now, [
      "INSERT INTO env_vars (name, value, description, updated_by, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (name) DO NOTHING RETURNING name",
      input.name, input.value, input.description.slice(0, 500), actor, now,
    ]);
  }

  async update(name: string, input: { value: string; description: string }, actor: string): Promise<EnvProblem | null> {
    const problem = valueProblem(input.value);
    if (problem) return problem;
    const now = Date.now();
    return this.#change("ENV_NOT_FOUND", name, "edited", actor, now, [
      "UPDATE env_vars SET value = ?, description = ?, updated_by = ?, updated_at = ? WHERE name = ? RETURNING name",
      input.value, input.description.slice(0, 500), actor, now, name,
    ]);
  }

  async remove(name: string, actor: string): Promise<EnvProblem | null> {
    return this.#change("ENV_NOT_FOUND", name, "deleted", actor, Date.now(), ["DELETE FROM env_vars WHERE name = ? RETURNING name", name]);
  }

  /** Who created, changed and deleted variables, newest first. Never a value. */
  async history(limit: number): Promise<{ ts: number; name: string; action: string; actor: string }[]> {
    return this.#db.query("SELECT ts, name, action, actor FROM env_audit ORDER BY id DESC LIMIT ?", limit);
  }

  /** Runs one change and its line of history; `nothing` is the problem when it changed no row. */
  async #change(nothing: EnvProblem, name: string, action: string, actor: string, now: number, statement: Parameters<Database["batch"]>[0][number]): Promise<EnvProblem | null> {
    const [changed] = await this.#db.batch([
      statement,
      ["INSERT INTO env_audit (ts, name, action, actor) SELECT ?, ?, ?, ? WHERE changes() = 1", now, name, action, actor],
    ]);
    this.#memory = null;
    return changed!.length === 0 ? nothing : null;
  }
}
