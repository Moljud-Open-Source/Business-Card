// The settings changed in the backoffice, one JSON document per key in the
// `config` database. Read often (every view needs the time zone), so each
// running copy of the app keeps them in memory for a few seconds; a change made
// here is seen at once, one made by another copy within that time.
import type { Database } from "../../deps/databases.ts";
import { parseJson } from "./db.ts";

export interface GeneralSettings {
  /** IANA time zone of the backoffice; the "day" of the analytics and of the agent's limits. */
  timeZone: string;
  /** Days the raw views are kept; older days are deleted, their aggregates stay. */
  retentionDays: number;
}

export interface CacheSettings {
  /** Seconds a response of `fetch` is kept when no rule matches its address. 0: not kept. */
  defaultTtl: number;
}

export type Provider = "openai" | "anthropic";

export interface ModelSettings {
  provider: Provider;
  baseUrl: string;
  model: string;
  /** Encrypted with MASTER_KEY ("" when not set). Never shown again. */
  key: string;
  keyLast4: string;
  maxTokens: number;
  timeoutMs: number;
}

export type PublicMessage = "limit" | "disabled" | "challenge";

export interface AgentSettings {
  enabled: boolean;
  primary: ModelSettings | null;
  fallback: ModelSettings | null;
  /** Tokens a day for everyone together; 0: no limit. */
  dailyTokens: number;
  /** Tokens a day per address; 0: no limit. */
  ipDailyTokens: number;
  /** Tool rounds per question. */
  maxIterations: number;
  /** How much of the conversation is sent to the model: the last N messages, at most M characters. */
  historyMessages: number;
  historyChars: number;
  /** Characters read_file returns at most. */
  maxReadChars: number;
  /** Texts shown to visitors, per language. An empty text uses the translation file's. */
  messages: Record<PublicMessage, Record<string, string>>;
}

export interface AbuseSettings {
  enabled: boolean;
  turnstileSiteKey: string;
  /** Encrypted with MASTER_KEY. */
  turnstileSecret: string;
  turnstileSecretLast4: string;
  sessionMinutes: number;
  perMinute: number;
  perHour: number;
  /** Origins allowed to call /api/agent from a browser, besides the site itself. */
  origins: string[];
  maxMessageChars: number;
  maxHistoryChars: number;
  maxMessages: number;
  autoBlock: { enabled: boolean; strikes: number; windowMinutes: number; hours: number };
}

export interface SettingsMap {
  general: GeneralSettings;
  cache: CacheSettings;
  agent: AgentSettings;
  abuse: AbuseSettings;
}

export const DEFAULTS: SettingsMap = {
  general: { timeZone: "America/Sao_Paulo", retentionDays: 90 },
  cache: { defaultTtl: 300 },
  agent: {
    enabled: false,
    primary: null,
    fallback: null,
    dailyTokens: 1_000_000,
    ipDailyTokens: 5_000,
    maxIterations: 5,
    historyMessages: 20,
    historyChars: 12_000,
    maxReadChars: 20_000,
    messages: { limit: {}, disabled: {}, challenge: {} },
  },
  abuse: {
    enabled: true,
    turnstileSiteKey: "",
    turnstileSecret: "",
    turnstileSecretLast4: "",
    sessionMinutes: 30,
    perMinute: 10,
    perHour: 100,
    origins: [],
    maxMessageChars: 4_000,
    maxHistoryChars: 24_000,
    maxMessages: 40,
    autoBlock: { enabled: false, strikes: 5, windowMinutes: 10, hours: 24 },
  },
};

const MEMORY_MS = 10_000;

export class SettingsStore {
  #db: Database;
  #memory = new Map<string, { value: unknown; at: number }>();
  constructor(db: Database) {
    this.#db = db;
  }

  async get<K extends keyof SettingsMap>(key: K): Promise<SettingsMap[K]> {
    const kept = this.#memory.get(key);
    if (kept && Date.now() - kept.at < MEMORY_MS) return structuredClone(kept.value) as SettingsMap[K];
    const [row] = await this.#db.query<{ value: string }>("SELECT value FROM settings WHERE key = ?", key);
    const stored = parseJson<Partial<SettingsMap[K]>>(row?.value, {});
    const value = merge(DEFAULTS[key], stored) as SettingsMap[K];
    this.#memory.set(key, { value, at: Date.now() });
    return structuredClone(value);
  }

  async set<K extends keyof SettingsMap>(key: K, value: SettingsMap[K], actor: string): Promise<void> {
    const now = Date.now();
    await this.#db.batch([
      ["INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by", key, JSON.stringify(value), now, actor],
      ["INSERT INTO settings_audit (ts, key, actor) VALUES (?, ?, ?)", now, key, actor],
    ]);
    this.#memory.set(key, { value: structuredClone(value), at: now });
  }

  /** When and by whom a key was last changed. */
  async changed(key: keyof SettingsMap): Promise<{ at: number; by: string } | null> {
    const [row] = await this.#db.query<{ updated_at: number; updated_by: string }>("SELECT updated_at, updated_by FROM settings WHERE key = ?", key);
    return row ? { at: row.updated_at, by: row.updated_by } : null;
  }

  forget(): void {
    this.#memory.clear();
  }
}

/** Defaults with the stored values on top, key by key, so a setting added by an update gets its default. */
function merge(defaults: unknown, stored: unknown): unknown {
  if (stored === undefined) return structuredClone(defaults);
  if (defaults === null || typeof defaults !== "object" || Array.isArray(defaults)) return stored;
  if (stored === null || typeof stored !== "object" || Array.isArray(stored)) return structuredClone(defaults);
  const out: Record<string, unknown> = {};
  const keys = new Set([...Object.keys(defaults), ...Object.keys(stored)]);
  for (const key of keys) out[key] = merge((defaults as Record<string, unknown>)[key], (stored as Record<string, unknown>)[key]);
  return out;
}

/** Whether `zone` is a time zone this runtime knows. */
export function validTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone.trim() !== "";
  } catch {
    return false;
  }
}

/** "YYYY-MM-DD" of `ms` in `timeZone`. */
export function dayOf(ms: number, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms)).map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Milliseconds between `ms` and the next midnight in `timeZone`. */
export function untilMidnight(ms: number, timeZone: string): number {
  const today = dayOf(ms, timeZone);
  let low = ms;
  let high = ms + 26 * 3_600_000;
  // Binary search for the first millisecond of the next day (works across DST changes).
  while (high - low > 1000) {
    const middle = Math.floor((low + high) / 2);
    if (dayOf(middle, timeZone) === today) low = middle;
    else high = middle;
  }
  return Math.floor(high / 60_000) * 60_000 - ms;
}

/** The first millisecond of `day` in `timeZone`. */
export function startOfDay(day: string, timeZone: string): number {
  const guess = Date.parse(`${day}T00:00:00Z`);
  let low = guess - 15 * 3_600_000;
  let high = guess + 15 * 3_600_000;
  while (high - low > 1000) {
    const middle = Math.floor((low + high) / 2);
    if (dayOf(middle, timeZone) < day) low = middle;
    else high = middle;
  }
  return Math.floor(high / 60_000) * 60_000;
}

/** The day before / after "YYYY-MM-DD". */
export function addDays(day: string, delta: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}
