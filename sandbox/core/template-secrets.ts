// The template's secrets: API keys the templates (and the agent's APIs) send to
// other services, configured in /admin/secrets so that they never sit in the
// repository. Each value is encrypted with MASTER_KEY and never shown again;
// each one may only be sent to its own list of hosts.
//
// These are not the Worker's secrets: `secret("CHANCELA_API_KEY")` or
// `secret("MASTER_KEY")` in a template finds nothing.
import type { Ctx } from "./context.ts";
import { decrypt, encrypt, last4 } from "./crypto.ts";
import { parseJson } from "./db.ts";

export const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

export interface SecretInfo {
  name: string;
  last4: string;
  description: string;
  hosts: string[];
  version: number;
  updatedBy: string;
  updatedAt: number;
}

/** A decrypted secret, kept only while one request is answered. */
export interface Resolved {
  name: string;
  value: string;
  hosts: string[];
  version: number;
}

/** "api.example.com" or "*.example.com": lowercase host names, no scheme, port or path. */
export function parseHosts(text: string): string[] | null {
  const hosts = text.split(/[\s,]+/).map((host) => host.trim().toLowerCase()).filter(Boolean);
  if (hosts.length === 0 || hosts.length > 20) return null;
  for (const host of hosts) {
    if (!/^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(host)) return null;
    if (host === "*" || /^\*\.[^.]+$/.test(host)) return null; // "*.com" would allow too much
  }
  return [...new Set(hosts)];
}

/** Whether `host` is on the list: exactly, or under a "*." entry. */
export function hostAllowed(host: string, patterns: string[]): boolean {
  const name = host.toLowerCase().replace(/\.$/, "");
  return patterns.some((pattern) => (pattern.startsWith("*.") ? name.endsWith(pattern.slice(1)) && name.length > pattern.length - 1 : name === pattern));
}

type Row = { name: string; value: string; last4: string; description: string; hosts: string; version: number; updated_by: string; updated_at: number };

function info(row: Row): SecretInfo {
  return { name: row.name, last4: row.last4, description: row.description, hosts: parseJson<string[]>(row.hosts, []), version: row.version, updatedBy: row.updated_by, updatedAt: row.updated_at };
}

export async function listSecrets(ctx: Ctx): Promise<SecretInfo[]> {
  const rows = await ctx.stores.config.query<Row>("SELECT * FROM template_secrets ORDER BY name");
  return rows.map(info);
}

export type SecretProblem = "SECRET_NAME_INVALID" | "SECRET_VALUE_REQUIRED" | "SECRET_HOSTS_INVALID" | "SECRET_EXISTS" | "SECRET_NOT_FOUND" | "SECRET_TOO_LONG";

export async function createSecret(ctx: Ctx, input: { name: string; value: string; description: string; hosts: string }, actor: string): Promise<SecretProblem | null> {
  if (!SECRET_NAME.test(input.name)) return "SECRET_NAME_INVALID";
  if (input.value === "") return "SECRET_VALUE_REQUIRED";
  if (input.value.length > 8000) return "SECRET_TOO_LONG";
  const hosts = parseHosts(input.hosts);
  if (!hosts) return "SECRET_HOSTS_INVALID";
  const now = Date.now();
  const sealed = await encrypt(ctx.secrets, input.value);
  const [inserted] = await ctx.stores.config.batch([
    ["INSERT INTO template_secrets (name, value, last4, description, hosts, version, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?) ON CONFLICT (name) DO NOTHING RETURNING name",
      input.name, sealed, last4(input.value), input.description.slice(0, 500), JSON.stringify(hosts), actor, now],
    ["INSERT INTO secret_audit (ts, name, action, actor) SELECT ?, ?, 'created', ? WHERE changes() = 1", now, input.name, actor],
  ]);
  return inserted!.length === 0 ? "SECRET_EXISTS" : null;
}

/** Replaces the value (when given), the description and the hosts. A new value is a new version: the cache of the calls that used it is dropped. */
export async function replaceSecret(ctx: Ctx, name: string, input: { value: string; description: string; hosts: string }, actor: string): Promise<SecretProblem | null> {
  const hosts = parseHosts(input.hosts);
  if (!hosts) return "SECRET_HOSTS_INVALID";
  if (input.value.length > 8000) return "SECRET_TOO_LONG";
  const now = Date.now();
  const valueChange = input.value !== "";
  const sealed = valueChange ? await encrypt(ctx.secrets, input.value) : null;
  const [updated] = await ctx.stores.config.batch([
    [valueChange
      ? "UPDATE template_secrets SET value = ?, last4 = ?, description = ?, hosts = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE name = ? RETURNING name"
      : "UPDATE template_secrets SET description = ?, hosts = ?, updated_by = ?, updated_at = ? WHERE name = ? RETURNING name",
      ...(valueChange ? [sealed!, last4(input.value)] : []), input.description.slice(0, 500), JSON.stringify(hosts), actor, now, name],
    ["INSERT INTO secret_audit (ts, name, action, actor) SELECT ?, ?, ?, ? WHERE changes() = 1", now, name, valueChange ? "replaced" : "edited", actor],
  ]);
  if (updated!.length === 0) return "SECRET_NOT_FOUND";
  // The hosts may have shrunk, or the value changed: what was cached with it goes.
  await forgetCached(ctx, name);
  return null;
}

export async function deleteSecret(ctx: Ctx, name: string, actor: string): Promise<SecretProblem | null> {
  const now = Date.now();
  const [deleted] = await ctx.stores.config.batch([
    ["DELETE FROM template_secrets WHERE name = ? RETURNING name", name],
    ["INSERT INTO secret_audit (ts, name, action, actor) SELECT ?, ?, 'deleted', ? WHERE changes() = 1", now, name, actor],
  ]);
  if (deleted!.length === 0) return "SECRET_NOT_FOUND";
  await forgetCached(ctx, name);
  return null;
}

async function forgetCached(ctx: Ctx, name: string): Promise<void> {
  await ctx.stores.cache.query("DELETE FROM entries WHERE instr(secrets, ?) > 0", `|${name}@`);
}

export async function auditLog(ctx: Ctx, limit = 200): Promise<{ ts: number; name: string; action: string; actor: string }[]> {
  return ctx.stores.config.query("SELECT ts, name, action, actor FROM secret_audit ORDER BY id DESC LIMIT ?", limit);
}

/** Decrypts the named secrets; a name that is not configured maps to null. */
export async function resolveSecrets(ctx: Ctx, names: string[]): Promise<Map<string, Resolved | null>> {
  const found = new Map<string, Resolved | null>();
  const wanted = [...new Set(names)].filter((name) => SECRET_NAME.test(name));
  for (const name of names) if (!SECRET_NAME.test(name)) found.set(name, null);
  if (wanted.length === 0) return found;
  const rows = await ctx.stores.config.query<Row>(`SELECT * FROM template_secrets WHERE name IN (${wanted.map(() => "?").join(",")})`, ...wanted);
  for (const name of wanted) found.set(name, null);
  for (const row of rows) {
    try {
      found.set(row.name, { name: row.name, value: await decrypt(ctx.secrets, row.value), hosts: parseJson<string[]>(row.hosts, []), version: row.version });
    } catch (error) {
      console.error(`template secret ${row.name} could not be decrypted (was MASTER_KEY changed?):`, error instanceof Error ? error.message : "error");
    }
  }
  return found;
}

/** Replaces every occurrence of the values in `text` with "[secret]". Short values (under 4 characters) are left: they would match everywhere. */
export function redact(text: string, values: Iterable<string>): string {
  let out = text;
  for (const value of values) {
    if (value.length < 4) continue;
    out = out.split(value).join("[secret]");
    const encoded = encodeURIComponent(value);
    if (encoded !== value) out = out.split(encoded).join("[secret]");
  }
  return out;
}
