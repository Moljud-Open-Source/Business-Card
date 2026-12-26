// Small helpers shared by every route: answers, cookies, origins, client data.
import type { Secrets } from "../../deps/secrets.ts";

export type Fields = Record<string, string>;

const SECURITY_HEADERS: Record<string, string> = {
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Content-Type-Options": "nosniff",
  "Strict-Transport-Security": "max-age=31536000",
};

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers } });
}

export function empty(status = 204): Response {
  return new Response(null, { status, headers: { "Cache-Control": "no-store" } });
}

/** The error format of every API route: a code in English, which the screens translate. */
export function fail(status: number, code: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): Response {
  return json({ error: { code, ...extra } }, status, headers);
}

/** A page of the backoffice: never cached, never indexed, never framed, no inline script. */
export function adminPage(html: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(html, {
    status,
    headers: {
      ...SECURITY_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      // Not "no-referrer": with it browsers send `Origin: null` in forms, and sameOrigin() refuses every save.
      "Referrer-Policy": "same-origin",
      "X-Robots-Tag": "noindex",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      ...headers,
    },
  });
}

export function sitePage(body: string, contentType: string, status = 200): Response {
  return new Response(body, { status, headers: { ...SECURITY_HEADERS, "Content-Type": contentType, "Cache-Control": "no-cache" } });
}

export function redirect(location: string, cookies: string[] = [], status = 302): Response {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  for (const line of cookies) headers.append("Set-Cookie", line);
  return new Response(null, { status, headers });
}

/** Text that did not come from this code, made safe to put inside a page. */
export function escape(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** Both values come from the requester: treat them as untrusted text. */
export function client(request: Request): { ip: string; userAgent: string } {
  return {
    ip: (request.headers.get("CF-Connecting-IP") ?? request.headers.get("X-Real-IP") ?? "").trim().slice(0, 64),
    userAgent: (request.headers.get("User-Agent") ?? "").slice(0, 512),
  };
}

/**
 * Optional setting: the address people open this site at, such as `https://www.example.com`,
 * for an installation reached through a domain that only forwards to the Worker.
 */
export const PUBLIC_ORIGIN = "PUBLIC_ORIGIN";

/** The public address when it is set and valid; undefined when it is not set; null when it is set to something else than a site. */
export function publicOrigin(secrets: Secrets): string | null | undefined {
  let text: string;
  try {
    text = secrets.get(PUBLIC_ORIGIN).trim();
  } catch {
    return undefined;
  }
  if (text === "") return undefined;
  try {
    const url = new URL(text);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    const allowed = url.protocol === "https:" || (url.protocol === "http:" && local);
    return allowed && (text === url.origin || text === `${url.origin}/`) ? url.origin : null;
  } catch {
    return null;
  }
}

/** This app's own address for a request: the public one when it is set, otherwise the one the request arrived at. */
export function ownOrigin(request: Request, secrets: Secrets): string {
  return publicOrigin(secrets) ?? new URL(request.url).origin;
}

/** False for a browser request sent by another site. Requests without `Origin` are not from a page. */
export function sameOrigin(request: Request, secrets: Secrets): boolean {
  const origin = request.headers.get("Origin");
  return origin === null || origin === ownOrigin(request, secrets);
}

/** Running on this machine (`npm run dev`, tests): relaxes the checks meant for the published site. */
export function isLocal(request: Request): boolean {
  const host = new URL(request.url).hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost");
}

export async function readJson(request: Request, limit = 200_000): Promise<Record<string, unknown> | null> {
  const text = await request.text().catch(() => "");
  if (text.length > limit) return null;
  if (text.trim() === "") return {};
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A submitted form (urlencoded or multipart) as plain fields; repeated names keep the last value, and `all` keeps every one. */
export async function readForm(request: Request): Promise<{ get(name: string): string; all(name: string): string[]; has(name: string): boolean }> {
  let form: FormData | URLSearchParams;
  const type = request.headers.get("Content-Type") ?? "";
  try {
    form = type.includes("multipart/form-data") ? await request.formData() : new URLSearchParams(await request.text());
  } catch {
    form = new URLSearchParams();
  }
  const values = (name: string) => form.getAll(name).filter((value): value is string => typeof value === "string");
  return {
    get: (name) => (values(name).at(-1) ?? "").trim(),
    all: (name) => values(name).map((value) => value.trim()),
    has: (name) => form.has(name),
  };
}

export function cookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return null;
}

export function iso(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}
