// The backoffice's routes and who may use each. The permission table:
//   read  (readAll):  dashboard, analytics, CSV export, every page in read-only form
//   write (writeAll): agent settings, agent APIs, cache, create/replace secrets
//   admin:            delete secrets, the secrets' audit log, settings (retention, time zone)
import type { Route } from "../app.ts";
import { type Need, type User, guard } from "../auth.ts";
import type { Ctx } from "../context.ts";
import { fail, readForm, sameOrigin } from "../http.ts";
import { LANGUAGES, LANGUAGE_COOKIE, pickLanguage } from "../i18n.ts";
import { agentPage, apiFormPage, apisPage, deleteApiAction, limitsPage, messagesPage, modelsPage, saveAgent, saveApiAction, saveLimits, saveMessages, saveModel, testApiAction, testModelAction } from "./agent.ts";
import { aboutPage, addCacheRule, cachePage, clearCacheAction, createSecretAction, deleteCacheRule, deleteSecretAction, replaceSecretAction, saveCacheSettings, saveSettings, secretFormPage, secretsPage, settingsPage, testSecretAction } from "./data.ts";
import { analyticsPage, dashboardJson, dashboardPage, viewsCsv, viewsJson } from "./dashboard.ts";
import { type View, viewOf } from "./ui.ts";

type Page = (request: Request, view: View, user: User, params: Record<string, string>) => Response | Promise<Response>;

export function backofficeRoutes(route: Route, ctx: Ctx): void {
  const at = (method: "GET" | "POST", path: string, need: Need, handler: Page) =>
    route(method, path, guard(ctx, need, (request, user, params) => handler(request, viewOf(pickLanguage(request), user, request), user, params)));

  // The language of the backoffice: a cookie, for everyone (also on the sign-in pages).
  route("POST", "/admin/lang", async (request) => {
    if (!sameOrigin(request, ctx.secrets)) return fail(403, "FORBIDDEN_ORIGIN");
    const data = await readForm(request);
    const lang = LANGUAGES.includes(data.get("lang")) ? data.get("lang") : LANGUAGES[0]!;
    const back = data.get("back");
    const location = back.startsWith("/admin") && !back.startsWith("//") ? back : "/admin";
    const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
    return new Response(null, {
      status: 303,
      headers: { Location: location, "Set-Cookie": `${LANGUAGE_COOKIE}=${encodeURIComponent(lang)}; Path=/admin; Max-Age=31536000; SameSite=Lax; HttpOnly${secure}`, "Cache-Control": "no-store" },
    });
  });

  at("GET", "/admin", "read", (_request, view) => dashboardPage(ctx, view));
  at("GET", "/admin/analytics", "read", (request, view) => analyticsPage(ctx, view, request));
  at("GET", "/admin/analytics.csv", "read", (request) => viewsCsv(ctx, request));
  at("GET", "/admin/api/dashboard", "read", () => dashboardJson(ctx));
  at("GET", "/admin/api/views", "read", (request) => viewsJson(ctx, request));
  at("GET", "/admin/api/views.csv", "read", (request) => viewsCsv(ctx, request));

  at("GET", "/admin/agent", "read", (_request, view) => agentPage(ctx, view));
  at("POST", "/admin/agent", "write", (request, _view, user) => saveAgent(ctx, request, user));
  at("GET", "/admin/agent/models", "read", (_request, view) => modelsPage(ctx, view));
  at("POST", "/admin/agent/models", "write", (request, _view, user) => saveModel(ctx, request, user));
  at("POST", "/admin/agent/models/test", "write", (request, view) => testModelAction(ctx, view, request));
  at("GET", "/admin/agent/limits", "read", (_request, view) => limitsPage(ctx, view));
  at("POST", "/admin/agent/limits", "write", (request, _view, user) => saveLimits(ctx, request, user));
  at("GET", "/admin/agent/messages", "read", (_request, view) => messagesPage(ctx, view));
  at("POST", "/admin/agent/messages", "write", (request, _view, user) => saveMessages(ctx, request, user));
  at("GET", "/admin/agent/apis", "read", (_request, view) => apisPage(ctx, view));
  at("GET", "/admin/agent/apis/new", "write", (_request, view) => apiFormPage(ctx, view, null));
  at("POST", "/admin/agent/apis", "write", (request, _view, user) => saveApiAction(ctx, request, user, null));
  at("GET", "/admin/agent/apis/:name", "read", (_request, view, _user, params) => apiFormPage(ctx, view, params.name!));
  at("POST", "/admin/agent/apis/:name", "write", (request, _view, user, params) => saveApiAction(ctx, request, user, params.name!));
  at("POST", "/admin/agent/apis/:name/delete", "write", (_request, _view, _user, params) => deleteApiAction(ctx, params.name!));
  at("POST", "/admin/agent/apis/:name/test", "write", (request, view, _user, params) => testApiAction(ctx, view, request, params.name!));

  at("GET", "/admin/cache", "read", (_request, view) => cachePage(ctx, view));
  at("POST", "/admin/cache/settings", "write", (request, _view, user) => saveCacheSettings(ctx, request, user));
  at("POST", "/admin/cache/rules", "write", (request) => addCacheRule(ctx, request));
  at("POST", "/admin/cache/rules/delete", "write", (request) => deleteCacheRule(ctx, request));
  at("POST", "/admin/cache/clear", "write", (request) => clearCacheAction(ctx, request));

  at("GET", "/admin/secrets", "read", (_request, view) => secretsPage(ctx, view));
  at("POST", "/admin/secrets", "write", (request, _view, user) => createSecretAction(ctx, request, user));
  at("GET", "/admin/secrets/:name", "write", (_request, view, _user, params) => secretFormPage(ctx, view, params.name!));
  at("POST", "/admin/secrets/:name", "write", (request, _view, user, params) => replaceSecretAction(ctx, request, user, params.name!));
  at("POST", "/admin/secrets/:name/test", "write", (request, view, _user, params) => testSecretAction(ctx, view, request, params.name!));
  at("POST", "/admin/secrets/:name/delete", "admin", (_request, _view, user, params) => deleteSecretAction(ctx, user, params.name!));

  at("GET", "/admin/settings", "admin", (_request, view) => settingsPage(ctx, view));
  at("POST", "/admin/settings", "admin", (request, _view, user) => saveSettings(ctx, request, user));
  at("GET", "/admin/about", "read", (_request, view) => aboutPage(ctx, view));
}
