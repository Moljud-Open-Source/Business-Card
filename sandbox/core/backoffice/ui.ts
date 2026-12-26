// The building blocks of the backoffice's pages: server-rendered HTML, every
// text from the translation files, no inline script (the CSP forbids it).
import type { User } from "../auth.ts";
import { adminPage, escape } from "../http.ts";
import { LANGUAGES, type T, translate, translator } from "../i18n.ts";
import { LABEL } from "../label.ts";

export interface View {
  lang: string;
  t: T;
  user: User;
  /** The path of the request, for the menu and the language selector. */
  path: string;
  url: URL;
}

export function viewOf(lang: string, user: User, request: Request): View {
  const url = new URL(request.url);
  return { lang, t: translator(lang), user, path: url.pathname, url };
}

const MENU: { href: string; key: string; need: "read" | "write" | "admin" }[] = [
  { href: "/admin", key: "nav.dashboard", need: "read" },
  { href: "/admin/analytics", key: "nav.analytics", need: "read" },
  { href: "/admin/agent", key: "nav.agent", need: "read" },
  { href: "/admin/cache", key: "nav.cache", need: "read" },
  { href: "/admin/secrets", key: "nav.secrets", need: "read" },
  { href: "/admin/settings", key: "nav.settings", need: "admin" },
  { href: "/admin/about", key: "nav.about", need: "read" },
];

/** Everything about the agent is one item of the menu, with its pages as tabs. */
const AGENT_TABS: { href: string; key: string }[] = [
  { href: "/admin/agent", key: "agent.tab.overview" },
  { href: "/admin/agent/models", key: "agent.tab.models" },
  { href: "/admin/agent/limits", key: "agent.tab.limits" },
  { href: "/admin/agent/messages", key: "agent.tab.messages" },
  { href: "/admin/agent/apis", key: "agent.tab.apis" },
];

function agentTabs(view: View): string {
  if (view.path !== "/admin/agent" && !view.path.startsWith("/admin/agent/")) return "";
  // "/admin/agent/apis/weather" is under APIs; the test of a model, under Models.
  const current = AGENT_TABS.findLast((tab) => view.path === tab.href || view.path.startsWith(`${tab.href}/`));
  return `<nav class="tabs" aria-label="${escape(view.t("nav.agent"))}">${AGENT_TABS.map((tab) => `<a href="${tab.href}"${tab === current ? ' aria-current="page"' : ""}>${escape(view.t(tab.key))}</a>`).join("")}</nav>\n`;
}

function head(title: string, lang: string): string {
  return `<!DOCTYPE html>
<html lang="${escape(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${escape(title)} · ${escape(LABEL.name)}</title>
<link rel="icon" href="${escape(LABEL.favicon)}">
<link rel="stylesheet" href="/label/theme.css">
<link rel="stylesheet" href="/_core/admin.css">
<script type="module" src="/_core/admin.js"></script>
</head>`;
}

function brand(): string {
  return `<a class="brand" href="/admin"><img class="logo light" src="${escape(LABEL.logo)}" alt="${escape(LABEL.name)}"><img class="logo dark" src="${escape(LABEL.logoDark)}" alt=""><span class="prod">${escape(LABEL.product)}</span></a>`;
}

export function languageSelector(lang: string, back: string): string {
  const t = translator(lang);
  return `<form class="lang" method="post" action="/admin/lang">
<input type="hidden" name="back" value="${escape(back)}">
<label><span class="sr">${escape(t("ui.language"))}</span><select name="lang" data-autosubmit>${LANGUAGES.map((code) => `<option value="${escape(code)}"${code === lang ? " selected" : ""}>${escape(translate(code, "language.name"))}</option>`).join("")}</select></label>
<noscript><button class="btn sm" type="submit">${escape(t("ui.change"))}</button></noscript>
</form>`;
}

/** A whole page of the backoffice, with the menu. `body` is trusted markup. */
export function page(view: View, title: string, body: string, status = 200): Response {
  const { t, user } = view;
  const flash = flashOf(view);
  const menu = MENU.filter((item) => user.can[item.need]).map((item) => {
    const active = item.href === "/admin" ? view.path === "/admin" : view.path === item.href || (view.path.startsWith(`${item.href}/`) && !MENU.some((other) => other.href !== item.href && other.href.startsWith(item.href) && view.path.startsWith(other.href)));
    return `<a href="${item.href}"${active ? ' aria-current="page"' : ""}>${escape(t(item.key))}</a>`;
  }).join("");
  return adminPage(`${head(title, view.lang)}
<body>
<header class="top">
  ${brand()}
  <div class="top-right">
    ${languageSelector(view.lang, view.path + view.url.search)}
    <span class="who" title="${escape(t(`role.${user.can.admin ? "admin" : user.can.write ? "write" : "read"}`))}">${escape(user.email)}</span>
    <form method="post" action="/admin/logout"><button class="btn ghost sm" type="submit">${escape(t("ui.signOut"))}</button></form>
  </div>
</header>
<nav class="menu" aria-label="${escape(t("ui.menu"))}">${menu}</nav>
<main class="content">
${agentTabs(view)}<h1>${escape(title)}</h1>
${flash}
${body}
</main>
</body>
</html>`, status);
}

/** A centered card with the logo: sign-in problems, "no access", "signed out". `html` is trusted markup. */
export function notice(lang: string, title: string, html: string, status = 200, back = "/admin"): Response {
  return adminPage(`${head(title, lang)}
<body class="center">
<main class="sheet">
  <div class="sheet-top">${brand()}${languageSelector(lang, back)}</div>
  <h1>${escape(title)}</h1>
  ${html}
</main>
</body>
</html>`, status);
}

/** The message after a form: `?ok=<key>` or `?error=<CODE>`, translated. */
function flashOf(view: View): string {
  const ok = view.url.searchParams.get("ok");
  const error = view.url.searchParams.get("error");
  const count = view.url.searchParams.get("count") ?? "";
  if (ok && /^[a-zA-Z]+$/.test(ok)) return `<p class="flash ok" role="status">${escape(view.t(`flash.${ok}`, { count }))}</p>`;
  if (error && /^[A-Z0-9_]+$/.test(error)) return `<p class="flash error" role="alert">${escape(errorText(view.t, error))}</p>`;
  return "";
}

/** The text of an error code; unknown codes show as they are. */
export function errorText(t: T, code: string): string {
  const key = `error.${code}`;
  const text = t(key);
  return text === key ? code : text;
}

// ------------------------------------------------------------ small pieces

export const h = escape;

export function section(title: string, body: string, extra = ""): string {
  return `<section class="card"${extra}><h2>${escape(title)}</h2>${body}</section>`;
}

export function field(label: string, input: string, hint = ""): string {
  return `<label class="field"><span class="label">${escape(label)}</span>${input}${hint ? `<small class="hint">${escape(hint)}</small>` : ""}</label>`;
}

export function input(name: string, value: string | number, options: { type?: string; required?: boolean; min?: number; max?: number; placeholder?: string; disabled?: boolean; autocomplete?: string; pattern?: string; size?: number } = {}): string {
  const attrs = [
    `name="${escape(name)}"`,
    `type="${escape(options.type ?? "text")}"`,
    options.type === "password" ? 'value=""' : `value="${escape(value)}"`,
    options.required ? "required" : "",
    options.min !== undefined ? `min="${options.min}"` : "",
    options.max !== undefined ? `max="${options.max}"` : "",
    options.placeholder ? `placeholder="${escape(options.placeholder)}"` : "",
    options.disabled ? "disabled" : "",
    options.pattern ? `pattern="${escape(options.pattern)}"` : "",
    options.size ? `size="${options.size}"` : "",
    `autocomplete="${escape(options.autocomplete ?? "off")}"`,
  ].filter(Boolean);
  return `<input ${attrs.join(" ")}>`;
}

export function textarea(name: string, value: string, rows = 3, disabled = false): string {
  return `<textarea name="${escape(name)}" rows="${rows}"${disabled ? " disabled" : ""}>${escape(value)}</textarea>`;
}

export function select(name: string, value: string, choices: [value: string, label: string][], disabled = false): string {
  return `<select name="${escape(name)}"${disabled ? " disabled" : ""}>${choices.map(([choice, label]) => `<option value="${escape(choice)}"${choice === value ? " selected" : ""}>${escape(label)}</option>`).join("")}</select>`;
}

export function checkbox(name: string, checked: boolean, label: string, disabled = false): string {
  return `<label class="check"><input type="checkbox" name="${escape(name)}" value="1"${checked ? " checked" : ""}${disabled ? " disabled" : ""}> <span>${escape(label)}</span></label>`;
}

export function form(action: string, body: string, options: { confirm?: string; className?: string; method?: string } = {}): string {
  return `<form method="${options.method ?? "post"}" action="${escape(action)}"${options.className ? ` class="${escape(options.className)}"` : ""}${options.confirm ? ` data-confirm="${escape(options.confirm)}"` : ""}>${body}</form>`;
}

export function button(label: string, kind: "primary" | "ghost" | "danger" | "" = "primary", name?: string, value?: string): string {
  return `<button class="btn ${kind}" type="submit"${name ? ` name="${escape(name)}" value="${escape(value ?? "")}"` : ""}>${escape(label)}</button>`;
}

export function table(headers: string[], rows: string[][], empty: string, className = ""): string {
  if (rows.length === 0) return `<p class="muted">${escape(empty)}</p>`;
  return `<div class="table-wrap"><table${className ? ` class="${className}"` : ""}><thead><tr>${headers.map((header) => `<th>${escape(header)}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

export function formatNumber(lang: string, value: number): string {
  return new Intl.NumberFormat(lang).format(value);
}

export function formatDateTime(lang: string, timeZone: string, ms: number): string {
  return new Intl.DateTimeFormat(lang, { timeZone, dateStyle: "short", timeStyle: "medium" }).format(new Date(ms));
}

export function formatDay(lang: string, day: string): string {
  return new Intl.DateTimeFormat(lang, { timeZone: "UTC", day: "2-digit", month: "2-digit" }).format(new Date(`${day}T12:00:00Z`));
}

export function formatBytes(lang: string, bytes: number): string {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(value)} ${units[unit]}`;
}

export function formatDuration(lang: string, ms: number): string {
  if (ms < 1000) return `${new Intl.NumberFormat(lang).format(ms)} ms`;
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(ms / 1000)} s`;
}

/** Redirect after a form, with the message to show. */
export function done(path: string, result: { ok?: string; error?: string; count?: number }): Response {
  const url = new URL(path, "https://x");
  if (result.ok) url.searchParams.set("ok", result.ok);
  if (result.error) url.searchParams.set("error", result.error);
  if (result.count !== undefined) url.searchParams.set("count", String(result.count));
  return new Response(null, { status: 303, headers: { Location: url.pathname + url.search + url.hash, "Cache-Control": "no-store" } });
}
