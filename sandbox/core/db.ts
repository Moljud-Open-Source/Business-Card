// The databases of the product and their migrations. Migrations are
// append-only (Redoma refuses an edited one), so an update of the template only
// ever adds statements at the end of a list, and a site's data survives it.
//
//   config         settings of the backoffice, cache rules, the environment variables,
//                  the APIs the agent may call
//   cache          responses of `fetch` in templates and of the agent's APIs
//   stats          analytics aggregates: per hour and route, per day and dimension
//   views-YYYY-MM-DD   raw views of one day (in the backoffice's time zone)
//   agent-usage    tokens per day and address; API call counts
import type { Database, Databases } from "../../deps/databases.ts";

/** Rewrites every "{secret:NAME}" of a column of agent_apis as "{{ env.NAME }}": each step moves one from `rest` to `done`. */
const secretsToEnv = (column: string) => {
  const from = "substr(rest, instr(rest, '{secret:') + 8)";
  return `UPDATE agent_apis SET ${column} = (
    WITH RECURSIVE step (done, rest) AS (
      SELECT '', ${column}
      UNION ALL
      SELECT done || substr(rest, 1, instr(rest, '{secret:') - 1) || '{{ env.' || substr(${from}, 1, instr(${from}, '}') - 1) || ' }}', substr(${from}, instr(${from}, '}') + 1)
        FROM step WHERE instr(rest, '{secret:') > 0)
    SELECT done || rest FROM step WHERE instr(rest, '{secret:') = 0)
  WHERE instr(${column}, '{secret:') > 0`;
};

export const CONFIG_MIGRATIONS = [
  "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT '')",
  "CREATE TABLE cache_rules (id INTEGER PRIMARY KEY, pattern TEXT NOT NULL UNIQUE, ttl INTEGER NOT NULL, created_at INTEGER NOT NULL)",
  `CREATE TABLE template_secrets (
    name TEXT PRIMARY KEY, value TEXT NOT NULL, last4 TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    hosts TEXT NOT NULL, version INTEGER NOT NULL, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL)`,
  "CREATE TABLE secret_audit (id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, name TEXT NOT NULL, action TEXT NOT NULL, actor TEXT NOT NULL)",
  `CREATE TABLE agent_apis (
    name TEXT PRIMARY KEY, description TEXT NOT NULL, method TEXT NOT NULL DEFAULT 'GET', base_url TEXT NOT NULL,
    paths TEXT NOT NULL DEFAULT '[]', params TEXT NOT NULL DEFAULT '[]', fixed TEXT NOT NULL DEFAULT '{}', headers TEXT NOT NULL DEFAULT '{}',
    timeout_ms INTEGER NOT NULL DEFAULT 10000, max_bytes INTEGER NOT NULL DEFAULT 51200, max_calls INTEGER NOT NULL DEFAULT 3,
    cache_ttl INTEGER NOT NULL DEFAULT 300, active INTEGER NOT NULL DEFAULT 1, allow_write INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT '')`,
  // The example of the product's own site: the agent answers "what is the latest version?".
  `INSERT INTO agent_apis (name, description, method, base_url, paths, params, fixed, headers, timeout_ms, max_bytes, max_calls, cache_ttl, active, allow_write, updated_at, updated_by)
    VALUES ('latest_version', 'The latest published version of Business-Card (GitHub releases): tag, date and notes. Use it when someone asks which version is current or what changed recently.',
    'GET', 'https://api.github.com/repos/Moljud-Open-Source/Business-Card/releases/latest', '[]', '[]', '{}',
    '{"Accept":"application/vnd.github+json","User-Agent":"business-card-agent"}', 10000, 20000, 1, 3600, 1, 0, 0, 'template')`,
  "CREATE TABLE blocks (id INTEGER PRIMARY KEY, cidr TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', expires_at INTEGER, created_by TEXT NOT NULL, created_at INTEGER NOT NULL)",
  "CREATE TABLE settings_audit (id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, key TEXT NOT NULL, actor TEXT NOT NULL)",
  // The agent's protection page (Turnstile, request limits, blocks) was removed: its data, a secret included, goes too.
  "DROP TABLE blocks",
  "DELETE FROM settings WHERE key IN ('abuse', 'session_key')",
  // The template's secrets became environment variables: same names and values, no list of hosts.
  "CREATE TABLE env_vars (name TEXT PRIMARY KEY, value TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL)",
  "INSERT INTO env_vars (name, value, description, updated_by, updated_at) SELECT name, value, description, updated_by, updated_at FROM template_secrets",
  "DROP TABLE template_secrets",
  "ALTER TABLE secret_audit RENAME TO env_audit",
  secretsToEnv("headers"),
  secretsToEnv("fixed"),
];

export const CACHE_MIGRATIONS = [
  `CREATE TABLE entries (key TEXT PRIMARY KEY, url TEXT NOT NULL, secrets TEXT NOT NULL DEFAULT '', status INTEGER NOT NULL,
    content_type TEXT NOT NULL DEFAULT '', body TEXT NOT NULL, stored_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
  "CREATE INDEX entries_url ON entries (url)",
  "CREATE INDEX entries_expires ON entries (expires_at)",
  // The key now covers the headers, so a changed variable needs no tag to drop its answers.
  "ALTER TABLE entries DROP COLUMN secrets",
];

export const STATS_MIGRATIONS = [
  "CREATE TABLE hourly (hour INTEGER NOT NULL, route TEXT NOT NULL, kind TEXT NOT NULL, views INTEGER NOT NULL, PRIMARY KEY (hour, route, kind))",
  "CREATE INDEX hourly_hour ON hourly (hour)",
  "CREATE TABLE daily (day TEXT NOT NULL, dim TEXT NOT NULL, value TEXT NOT NULL, views INTEGER NOT NULL, PRIMARY KEY (day, dim, value))",
  "CREATE TABLE uniques (day TEXT NOT NULL, route TEXT NOT NULL, visitors INTEGER NOT NULL, PRIMARY KEY (day, route))",
  "CREATE TABLE days (day TEXT PRIMARY KEY, first_ts INTEGER NOT NULL, uniques_done INTEGER NOT NULL DEFAULT 0, destroyed INTEGER NOT NULL DEFAULT 0)",
  "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
];

export const VIEWS_MIGRATIONS = [
  `CREATE TABLE views (
    id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, route TEXT NOT NULL, path TEXT NOT NULL, ip TEXT NOT NULL, method TEXT NOT NULL,
    status INTEGER NOT NULL, kind TEXT NOT NULL, user_agent TEXT NOT NULL, is_bot INTEGER NOT NULL, user_email TEXT,
    referer TEXT NOT NULL, country TEXT NOT NULL, duration_ms INTEGER NOT NULL, reason TEXT NOT NULL DEFAULT '')`,
  "CREATE INDEX views_ip_ts ON views (ip, ts)",
  "CREATE INDEX views_route_ts ON views (route, ts)",
  "CREATE INDEX views_ts ON views (ts)",
];

export const USAGE_MIGRATIONS = [
  "CREATE TABLE tokens (day TEXT NOT NULL, key TEXT NOT NULL, tokens INTEGER NOT NULL, PRIMARY KEY (day, key))",
  "CREATE TABLE hits (bucket TEXT NOT NULL, ip TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (bucket, ip))",
  "CREATE TABLE strikes (id INTEGER PRIMARY KEY, ip TEXT NOT NULL, ts INTEGER NOT NULL)",
  "CREATE INDEX strikes_ip_ts ON strikes (ip, ts)",
  "CREATE TABLE api_calls (day TEXT NOT NULL, name TEXT NOT NULL, calls INTEGER NOT NULL, failures INTEGER NOT NULL, PRIMARY KEY (day, name))",
  "DROP TABLE hits",
  "DROP TABLE strikes",
];

export interface Stores {
  config: Database;
  cache: Database;
  stats: Database;
  usage: Database;
  views(day: string): Database;
}

export function openStores(databases: Databases): Stores {
  return {
    config: databases.open("config", CONFIG_MIGRATIONS),
    cache: databases.open("cache", CACHE_MIGRATIONS),
    stats: databases.open("stats", STATS_MIGRATIONS),
    usage: databases.open("agent-usage", USAGE_MIGRATIONS),
    views: (day) => databases.open(`views-${day}`, VIEWS_MIGRATIONS),
  };
}

/** A JSON value read from the database, or `fallback` when it is not valid JSON. */
export function parseJson<T>(text: unknown, fallback: T): T {
  if (typeof text !== "string") return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}
