// The built-in filters. Each one receives the value, the positional and the
// named arguments. A filter that returns markup returns a SafeString.
import { markdown } from "./markdown.ts";
import { type Filter, getAttr, stringify, toList, truthy } from "./render.ts";
import { RenderFailure, SafeString, escapeHtml } from "./values.ts";

/** The time zone of `date` unless the call names another one. */
export const SITE_TIME_ZONE = "America/Sao_Paulo";

const text = (value: unknown) => stringify(value);
const arg = (args: unknown[], kwargs: Record<string, unknown>, index: number, name: string, fallback?: unknown) =>
  index < args.length ? args[index] : Object.hasOwn(kwargs, name) ? kwargs[name] : fallback;

function compare(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return text(a).localeCompare(text(b), "pt-BR", { numeric: true, sensitivity: "base" });
}

/** A date from a Date, an ISO text, milliseconds or the word "now". */
export function toDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (value === "now") return new Date();
  if (typeof value === "number") return new Date(value);
  if (value instanceof SafeString) value = value.value;
  if (typeof value === "string" && value.trim() !== "") {
    const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value.trim()) ? `${value.trim()}T12:00:00Z` : value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

const MONTHS: Record<string, string[]> = {
  "pt-BR": ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"],
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
  es: ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"],
};
const DAYS: Record<string, string[]> = {
  "pt-BR": ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"],
  en: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
  es: ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"],
};

/** strftime with %Y %y %m %d %e %H %M %S %B %b %A %a %Z %%, in a time zone. */
export function formatDate(date: Date, format: string, timeZone = SITE_TIME_ZONE, lang = "pt-BR"): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short", hourCycle: "h23" })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  const month = Number(parts.month) - 1;
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday!);
  const months = MONTHS[lang] ?? MONTHS["pt-BR"]!;
  const days = DAYS[lang] ?? DAYS["pt-BR"]!;
  return format.replace(/%([YymdeHMSBbAaZ%])/g, (_, code: string) => {
    switch (code) {
      case "Y": return parts.year!;
      case "y": return parts.year!.slice(-2);
      case "m": return parts.month!;
      case "d": return parts.day!;
      case "e": return String(Number(parts.day));
      case "H": return parts.hour!;
      case "M": return parts.minute!;
      case "S": return parts.second!;
      case "B": return months[month]!;
      case "b": return months[month]!.slice(0, 3);
      case "A": return days[weekday]!;
      case "a": return days[weekday]!.slice(0, 3);
      case "Z": return timeZone;
      default: return "%";
    }
  });
}

export function toJson(value: unknown, indent?: number): string {
  return JSON.stringify(value instanceof SafeString ? value.value : value, (_, item) => (item instanceof SafeString ? item.value : item), indent) ?? "null";
}

export const FILTERS: Record<string, Filter> = {
  escape: (value) => (value instanceof SafeString ? value : new SafeString(escapeHtml(text(value)))),
  e: (value) => (value instanceof SafeString ? value : new SafeString(escapeHtml(text(value)))),
  safe: (value) => new SafeString(text(value)),
  string: (value) => text(value),
  upper: (value) => text(value).toUpperCase(),
  lower: (value) => text(value).toLowerCase(),
  capitalize: (value) => {
    const value_ = text(value);
    return value_.charAt(0).toUpperCase() + value_.slice(1).toLowerCase();
  },
  title: (value) => text(value).toLowerCase().replace(/(^|[\s\-(["'])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase()),
  trim: (value) => text(value).trim(),
  default: (value, args, kwargs) => {
    const fallback = arg(args, kwargs, 0, "default_value", "");
    const boolean = truthy(arg(args, kwargs, 1, "boolean", false));
    return value === undefined || (boolean && !truthy(value)) ? fallback : value;
  },
  d: (value, args, kwargs, ctx) => FILTERS.default!(value, args, kwargs, ctx),
  length: (value) => (value === undefined || value === null ? 0 : typeof value === "object" && !Array.isArray(value) && !(value instanceof SafeString) ? Object.keys(value).length : toList(value).length),
  count: (value, args, kwargs, ctx) => FILTERS.length!(value, args, kwargs, ctx),
  join: (value, args, kwargs) => {
    const separator = text(arg(args, kwargs, 0, "d", ""));
    const attribute = arg(args, kwargs, 1, "attribute");
    const items = toList(value).map((item) => (attribute === undefined ? item : getAttr(item, text(attribute))));
    // Joining markup keeps it markup; anything else is escaped when printed.
    if (items.every((item) => item instanceof SafeString)) return new SafeString(items.map(text).join(separator));
    return items.map(text).join(separator);
  },
  first: (value) => toList(value)[0],
  last: (value) => toList(value).at(-1),
  sort: (value, args, kwargs) => {
    const reverse = truthy(arg(args, kwargs, 0, "reverse", false));
    const attribute = arg(args, kwargs, 2, "attribute");
    const key = (item: unknown) => (attribute === undefined ? item : String(attribute).split(".").reduce<unknown>((current, part) => getAttr(current, part), item));
    const sorted = [...toList(value)].sort((a, b) => compare(key(a), key(b)));
    return reverse ? sorted.reverse() : sorted;
  },
  reverse: (value) => (typeof value === "string" ? [...value].reverse().join("") : [...toList(value)].reverse()),
  slice: (value, args, kwargs) => {
    const start = Number(arg(args, kwargs, 0, "start", 0));
    const end = arg(args, kwargs, 1, "end");
    if (typeof value === "string") return value.slice(start, end === undefined || end === null ? undefined : Number(end));
    return toList(value).slice(start, end === undefined || end === null ? undefined : Number(end));
  },
  date: (value, args, kwargs) => {
    const date = toDate(value);
    if (!date) return "";
    return formatDate(date, text(arg(args, kwargs, 0, "format", "%d/%m/%Y")), text(arg(args, kwargs, 2, "tz", SITE_TIME_ZONE)), text(arg(args, kwargs, 1, "lang", "pt-BR")));
  },
  json: (value, args, kwargs) => {
    const indent = arg(args, kwargs, 0, "indent");
    return toJson(value, indent === undefined ? undefined : Number(indent));
  },
  // Safe inside <script> and HTML attributes: <, >, & and ' become \u escapes.
  tojson: (value, args, kwargs) => {
    const indent = arg(args, kwargs, 0, "indent");
    return new SafeString(
      toJson(value, indent === undefined ? undefined : Number(indent)).replace(/[<>&']/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`),
    );
  },
  urlencode: (value) => {
    if (value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof SafeString)) {
      return Object.entries(value).map(([key, item]) => `${encodeURIComponent(key)}=${encodeURIComponent(text(item))}`).join("&");
    }
    return encodeURIComponent(text(value));
  },
  truncate: (value, args, kwargs) => {
    const length = Number(arg(args, kwargs, 0, "length", 255));
    const killwords = truthy(arg(args, kwargs, 1, "killwords", false));
    const end = text(arg(args, kwargs, 2, "end", "..."));
    const source = text(value);
    if (source.length <= length) return source;
    let cut = source.slice(0, Math.max(0, length - end.length));
    if (!killwords && cut.includes(" ")) cut = cut.slice(0, cut.lastIndexOf(" "));
    return cut.trimEnd() + end;
  },
  replace: (value, args, kwargs) => {
    const from = text(arg(args, kwargs, 0, "old", ""));
    const to = text(arg(args, kwargs, 1, "new", ""));
    if (from === "") return text(value);
    return text(value).split(from).join(to);
  },
  markdown: (value) => new SafeString(markdown(text(value))),
  int: (value, args, kwargs) => {
    const parsed = Number.parseInt(text(value), 10);
    return Number.isNaN(parsed) ? Number(arg(args, kwargs, 0, "default", 0)) : parsed;
  },
  float: (value, args, kwargs) => {
    const parsed = Number.parseFloat(text(value));
    return Number.isNaN(parsed) ? Number(arg(args, kwargs, 0, "default", 0)) : parsed;
  },
  abs: (value) => Math.abs(Number(value)),
  round: (value, args, kwargs) => {
    const precision = Number(arg(args, kwargs, 0, "precision", 0));
    const factor = 10 ** precision;
    return Math.round(Number(value) * factor) / factor;
  },
  list: (value) => [...toList(value)],
  sum: (value, args, kwargs) => {
    const attribute = arg(args, kwargs, 0, "attribute");
    return toList(value).reduce<number>((total, item) => total + Number(attribute === undefined ? item : getAttr(item, text(attribute))) || 0, 0);
  },
  min: (value) => [...toList(value)].sort(compare)[0],
  max: (value) => [...toList(value)].sort(compare).at(-1),
  unique: (value) => {
    const seen = new Set<string>();
    return toList(value).filter((item) => {
      const key = text(item);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  },
  map: (value, args, kwargs) => {
    const attribute = arg(args, kwargs, 0, "attribute");
    if (attribute === undefined) throw new RenderFailure('map needs an attribute: xs|map(attribute="name").');
    return toList(value).map((item) => getAttr(item, text(attribute)));
  },
  selectattr: (value, args, kwargs) => {
    const attribute = text(arg(args, kwargs, 0, "attribute", ""));
    const expected = arg(args, kwargs, 1, "value");
    return toList(value).filter((item) => (expected === undefined ? truthy(getAttr(item, attribute)) : text(getAttr(item, attribute)) === text(expected)));
  },
  striptags: (value) => text(value).replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim(),
  wordcount: (value) => text(value).split(/\s+/).filter(Boolean).length,
  indent: (value, args, kwargs) => {
    const width = Number(arg(args, kwargs, 0, "width", 4));
    return text(value).split("\n").map((line, index) => (index === 0 ? line : " ".repeat(width) + line)).join("\n");
  },
};
