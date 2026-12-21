// Who is using the backoffice. Nothing is stored here: the browser holds a
// token Chancela issued for this app (a cookie), a script holds a personal API
// token made in Chancela (`Authorization: Bearer cht_…`), and either way
// Chancela is asked on every request (as in the task-manager). There is no
// sign-in screen: whoever is not identified is sent to Chancela.
import { notice } from "./backoffice/ui.ts";
import { ChancelaError, type Can, type Identity, PROPS, type Refusal, chancelaUrl, configProblems, resolveApiToken, resolveSession } from "./chancela.ts";
import { type Ctx, requestUser } from "./context.ts";
import { safeEqual, randomToken } from "./crypto.ts";
import { cookie, escape, fail, ownOrigin, redirect, sameOrigin } from "./http.ts";
import { pickLanguage, translator } from "./i18n.ts";

export type User = { email: string; admin: boolean; can: Can; api: boolean };
export type Need = "read" | "write" | "admin";

/** The cookie Chancela's sign-in gives this app. Its name and attributes come from Chancela. */
export const SESSION_COOKIE = "chancela_app_session";
const STATE_COOKIE = "bc_login";
const NEXT_COOKIE = "bc_next";
const TOKEN = /^[A-Za-z0-9_-]{20,100}$/;
const API_TOKEN = /^cht_[A-Za-z0-9_-]{20,100}$/;

export function sessionToken(request: Request): string | null {
  const token = cookie(request, SESSION_COOKIE);
  return token && TOKEN.test(token) ? token : null;
}

function secureFlag(request: Request, ctx: Ctx): string {
  return ownOrigin(request, ctx.secrets).startsWith("https:") ? "; Secure" : "";
}

export function clearCookie(name: string, request: Request, ctx: Ctx): string {
  return `${name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secureFlag(request, ctx)}`;
}

/** The API token of an `Authorization: Bearer` header: null without one, "" when it is malformed. */
function bearer(request: Request): string | null {
  const header = request.headers.get("Authorization") ?? "";
  if (!/^Bearer /i.test(header)) return null;
  const token = header.slice(7).trim();
  return API_TOKEN.test(token) ? token : "";
}

/** Only a path of the backoffice: never an address elsewhere. */
function safeNext(path: string | null): string {
  return path && /^\/admin(\/[A-Za-z0-9/_.:@-]*)?(\?[^\s]*)?$/.test(path) && !path.includes("//") ? path : "/admin";
}

/** What the person who installs this must do in Chancela and in Cloudflare. Names settings, never their values. */
export function setupGuide(ctx: Ctx, request: Request, refusal: Refusal | null): Response {
  const lang = pickLanguage(request);
  const t = translator(lang);
  const origin = ownOrigin(request, ctx.secrets);
  const missing = configProblems(ctx);
  const why = missing.length > 0
    ? `<p class="note">${escape(t("setup.missing"))} ${missing.map((name) => `<code>${escape(name)}</code>`).join(", ")}.</p>`
    : refusal ? `<p class="note"><b>${escape(t("setup.reason"))}</b> ${escape(t(`setup.refusal.${refusal}`, { origin }))}</p>` : "";
  return notice(lang, t("setup.title"), `${why}
<p class="note">${escape(t("setup.intro"))}</p>
<ol class="steps">
<li>${escape(t("setup.step1", { origin }))}</li>
<li>${escape(t("setup.step2"))}
  <ul>
  <li><code>CHANCELA_URL</code>: ${escape(t("setup.chancelaUrl"))}</li>
  <li><code>CHANCELA_API_KEY</code>: ${escape(t("setup.chancelaKey"))}</li>
  <li><code>PUBLIC_ORIGIN</code>: ${escape(t("setup.publicOrigin"))}</li>
  <li><code>MASTER_KEY</code>: ${escape(t("setup.masterKey"))}</li>
  </ul></li>
<li>${escape(t("setup.step3", { read: PROPS.read, write: PROPS.write }))}</li>
</ol>
<p><a class="btn primary" href="/admin">${escape(t("ui.tryAgain"))}</a></p>`, 503);
}

function unavailable(request: Request): Response {
  const lang = pickLanguage(request);
  const t = translator(lang);
  return notice(lang, t("signin.unavailableTitle"), `<p class="note">${escape(t("signin.unavailable"))}</p><p><a class="btn primary" href="/admin">${escape(t("ui.tryAgain"))}</a></p>`, 503);
}

function noAccess(ctx: Ctx, request: Request, who: Identity): Response {
  const lang = pickLanguage(request);
  const t = translator(lang);
  const chancela = chancelaUrl(ctx);
  return notice(lang, t("signin.noAccessTitle"), `<p class="note">${escape(t("signin.noAccess", { email: who.email }))}</p>
<p class="note">${escape(t("signin.noAccessHow", { read: PROPS.read, write: PROPS.write }))}</p>
<p><a class="btn primary" href="/admin">${escape(t("ui.tryAgain"))}</a>${chancela ? ` <a class="btn" href="${escape(chancela)}/me">${escape(t("signin.openChancela"))}</a>` : ""}</p>`, 403);
}

function forbidden(request: Request, need: Need): Response {
  const lang = pickLanguage(request);
  const t = translator(lang);
  return notice(lang, t("signin.forbiddenTitle"), `<p class="note">${escape(t(`signin.forbidden.${need}`, { write: PROPS.write }))}</p><p><a class="btn primary" href="/admin">${escape(t("ui.backToStart"))}</a></p>`, 403);
}

/** Pages answer with HTML and redirects; /admin/api/* and token requests answer JSON codes. */
function wantsJson(request: Request): boolean {
  return new URL(request.url).pathname.startsWith("/admin/api/") || request.headers.has("Authorization");
}

const allowed = (can: Can, need: Need) => (need === "admin" ? can.admin : need === "write" ? can.write : can.read);

type Guarded = (request: Request, user: User, params: Record<string, string>) => Response | Promise<Response>;

/**
 * Wraps a backoffice route so it runs only for someone Chancela vouches for,
 * with access here and with what `need` asks. A request with
 * `Authorization: Bearer` is judged by that token alone.
 */
export function guard(ctx: Ctx, need: Need, handler: Guarded) {
  return async (request: Request, params: Record<string, string>): Promise<Response> => {
    const json = wantsJson(request);
    if (request.method !== "GET" && request.method !== "HEAD" && !sameOrigin(request, ctx.secrets)) return fail(403, "FORBIDDEN_ORIGIN");
    if (configProblems(ctx).length > 0) return json ? fail(503, "CHANCELA_NOT_CONFIGURED") : setupGuide(ctx, request, null);
    const apiToken = bearer(request);
    let who: Identity | null = null;
    try {
      if (apiToken !== null) who = apiToken ? await resolveApiToken(ctx, apiToken) : null;
      else {
        const token = sessionToken(request);
        who = token ? (await resolveSession(ctx, token)).who : null;
      }
    } catch (error) {
      if (!(error instanceof ChancelaError)) throw error;
      if (json) return fail(503, error.trouble === "UNAVAILABLE" ? "CHANCELA_UNAVAILABLE" : error.trouble === "REFUSED" ? "CHANCELA_REFUSED" : "CHANCELA_NOT_CONFIGURED");
      return error.trouble === "UNAVAILABLE" ? unavailable(request) : setupGuide(ctx, request, error.refusal);
    }
    if (!who) {
      if (apiToken !== null) return fail(401, "INVALID_TOKEN");
      if (json || request.method !== "GET") return fail(401, "NOT_SIGNED_IN");
      const url = new URL(request.url);
      return redirect(`/admin/login?next=${encodeURIComponent(url.pathname + url.search)}`);
    }
    requestUser.set(request, who.email);
    if (!who.can) return json ? fail(403, "NO_ACCESS") : noAccess(ctx, request, who);
    if (!allowed(who.can, need)) return json ? fail(403, "FORBIDDEN") : forbidden(request, need);
    return handler(request, { email: who.email, admin: who.admin, can: who.can, api: apiToken !== null }, params);
  };
}

type Route = (method: "GET" | "POST", path: string, handler: (request: Request, params: Record<string, string>) => Response | Promise<Response>) => void;

/** The sign-in through Chancela, the sign-out and the language selector. */
export function authRoutes(route: Route, ctx: Ctx): void {
  // The whole sign-in. The browser arrives with this app's cookie, with a one-time code
  // from Chancela, or with nothing; Chancela says who it is or where to send it.
  route("GET", "/admin/login", async (request) => {
    const url = new URL(request.url);
    const origin = ownOrigin(request, ctx.secrets);
    const secure = secureFlag(request, ctx);
    if (configProblems(ctx).length > 0) return setupGuide(ctx, request, null);
    const next = safeNext(url.searchParams.get("next") ?? decodeURIComponent(cookie(request, NEXT_COOKIE) ?? ""));

    // A code is accepted only in the browser that asked for it: the value in the address
    // must match the cookie set before leaving, or someone could hand a victim a link that
    // signs them in to the attacker's account.
    const code = url.searchParams.get("chancela_code");
    const state = cookie(request, STATE_COOKIE);
    const ours = code !== null && state !== null && state.length >= 20 && safeEqual(state, url.searchParams.get("s") ?? "");
    let newState = "";
    try {
      if (ours) {
        const traded = await resolveSession(ctx, code, `${origin}/admin/login`);
        if (traded.who && traded.setCookie?.startsWith(`${SESSION_COOKIE}=`)) {
          return redirect(next, [traded.setCookie, clearCookie(STATE_COOKIE, request, ctx), clearCookie(NEXT_COOKIE, request, ctx)]);
        }
      }
      const token = ours ? null : sessionToken(request);
      const session = token ? await resolveSession(ctx, token, `${origin}/admin/login`) : null;
      if (session?.who) return redirect(next);
      newState = randomToken();
      const start = await resolveSession(ctx, null, `${origin}/admin/login?s=${newState}`);
      if (!start.next) return setupGuide(ctx, request, "NO_SITE");
      return redirect(start.next, [
        `${STATE_COOKIE}=${newState}; Path=/admin; Max-Age=600; HttpOnly; SameSite=Lax${secure}`,
        `${NEXT_COOKIE}=${encodeURIComponent(next)}; Path=/admin; Max-Age=600; HttpOnly; SameSite=Lax${secure}`,
      ]);
    } catch (error) {
      if (!(error instanceof ChancelaError)) throw error;
      return error.trouble === "UNAVAILABLE" ? unavailable(request) : setupGuide(ctx, request, error.refusal);
    }
  });

  // Signs out of this app only: the session at Chancela goes on (see the page after).
  route("POST", "/admin/logout", (request) => {
    if (!sameOrigin(request, ctx.secrets)) return fail(403, "FORBIDDEN_ORIGIN");
    return redirect("/admin/signed-out", [clearCookie(SESSION_COOKIE, request, ctx)], 303);
  });

  route("GET", "/admin/signed-out", (request) => {
    const lang = pickLanguage(request);
    const t = translator(lang);
    const chancela = chancelaUrl(ctx);
    return notice(lang, t("signin.signedOutTitle"), `<p class="note">${escape(t("signin.signedOut"))}</p>
<p><a class="btn primary" href="/admin">${escape(t("signin.signInAgain"))}</a>${chancela ? ` <a class="btn" href="${escape(chancela)}/me">${escape(t("signin.signOutChancela"))}</a>` : ""}</p>`, 200, "/admin/signed-out");
  });
}
