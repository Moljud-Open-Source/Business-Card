// Every text for people, in the backoffice and in the agent's messages, comes
// from core/i18n/<language>.json. Keys are in English (`analytics.filters.ip`).
// The list of languages is the files in that folder: `npm run site:build`
// writes it to core/i18n/languages.gen.ts. To add a language, add a file.
import { LANGUAGE_FILES } from "./i18n/languages.gen.ts";
import { cookie } from "./http.ts";

export const DEFAULT_LANGUAGE = "pt-BR";
export const LANGUAGE_COOKIE = "bc_lang";

const DICTIONARIES: Record<string, Record<string, string>> = LANGUAGE_FILES;

/** The languages there are files for, the default first. */
export const LANGUAGES: string[] = [DEFAULT_LANGUAGE, ...Object.keys(DICTIONARIES).filter((lang) => lang !== DEFAULT_LANGUAGE).sort()];

export type Params = Record<string, string | number>;

/** The text of `key` in `lang` with `{name}` placeholders filled. Falls back to pt-BR, then to the key itself. */
export function translate(lang: string, key: string, params: Params = {}): string {
  const text = DICTIONARIES[lang]?.[key] ?? DICTIONARIES[DEFAULT_LANGUAGE]?.[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (Object.hasOwn(params, name) ? String(params[name]) : whole));
}

export function hasKey(lang: string, key: string): boolean {
  return Object.hasOwn(DICTIONARIES[lang] ?? {}, key);
}

/** The best language of ours for an Accept-Language header (or a single tag), or null. */
export function matchLanguage(header: string | null | undefined): string | null {
  if (!header) return null;
  const wanted = header
    .split(",")
    .map((part) => {
      const [tag, ...options] = part.trim().split(";");
      const q = options.map((option) => /^q=([\d.]+)$/.exec(option.trim())?.[1]).find(Boolean);
      return { tag: (tag ?? "").trim().toLowerCase(), q: q === undefined ? 1 : Number(q) };
    })
    .filter((entry) => entry.tag !== "" && entry.q > 0)
    .sort((a, b) => b.q - a.q);
  for (const { tag } of wanted) {
    const exact = LANGUAGES.find((lang) => lang.toLowerCase() === tag);
    if (exact) return exact;
    const base = tag.split("-")[0];
    const partial = LANGUAGES.find((lang) => lang.toLowerCase().split("-")[0] === base);
    if (partial) return partial;
  }
  return null;
}

/** The backoffice language: the cookie chosen in the selector, else Accept-Language, else pt-BR. */
export function pickLanguage(request: Request): string {
  const chosen = cookie(request, LANGUAGE_COOKIE);
  if (chosen && LANGUAGES.includes(decodeURIComponent(chosen))) return decodeURIComponent(chosen);
  return matchLanguage(request.headers.get("Accept-Language")) ?? DEFAULT_LANGUAGE;
}

/** A translator bound to one language. */
export type T = (key: string, params?: Params) => string;
export function translator(lang: string): T {
  return (key, params) => translate(lang, key, params);
}
