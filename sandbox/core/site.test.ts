import type { Tests } from "../../deps/testing.ts";
import { CONFIG_MIGRATIONS } from "./db.ts";
import { envNames, parseEnvSchema } from "./env-schema.ts";
import { EnvStore } from "./env.ts";
import en from "./i18n/en.json" with { type: "json" };
import es from "./i18n/es.json" with { type: "json" };
import ptBR from "./i18n/pt-BR.json" with { type: "json" };
import { matchRoute, routeOf, siteRoutes } from "./site.ts";
import { CHANCELA_SECRETS, type People, chancelaAnswer, kit, session, textVars } from "./testing/kit.ts";

const files = (map: Record<string, string>) => Object.fromEntries(Object.entries(map).map(([path, text]) => [`site/${path}`, text]));

export default function ({ test, assert }: Tests) {
  test("routes come from the files: index, .html dropped, [param], _private, assets", () => {
    assert.equal(routeOf("index.html")?.pattern, "/");
    assert.equal(routeOf("docs/index.html")?.pattern, "/docs");
    assert.equal(routeOf("docs/[slug].html")?.pattern, "/docs/:slug");
    assert.equal(routeOf("css/main.css")?.pattern, "/css/main.css");
    assert.equal(routeOf("_layouts/base.html"), null);
    assert.equal(routeOf("docs/_partials/x.html"), null);
    const routes = siteRoutes(["docs/[slug].html", "docs/engine.html", "index.html", "[page].html"]);
    assert.equal(matchRoute(routes, "/docs/engine")?.route.file, "docs/engine.html", "a fixed name wins over a parameter");
    assert.equal(matchRoute(routes, "/docs/update")?.params, { slug: "update" });
    assert.equal(matchRoute(routes, "/sobre")?.params, { page: "sobre" });
    assert.equal(matchRoute(routes, "/docs/a/b"), null);
  });

  test("the site answers: dynamic routes, redirects, 405, its own 404 and not_found()", async () => {
    const app = await kit({
      manifest: {
        files: {
          ...files({
            "_layouts/base.html": "<title>{% block title %}{% endblock %}</title>{% block body %}{% endblock %}",
            "index.html": '{% extends "_layouts/base.html" %}{% block title %}Início{% endblock %}{% block body %}<h1>Olá</h1>{% endblock %}',
            "docs/[slug].html": '{% set doc = read("docs/" ~ request.params.slug ~ ".md") %}{% if not doc %}{{ not_found() }}{% endif %}{{ doc | markdown }}',
            "404.html": "<p>Não achamos {{ request.path }}</p>",
            "sitemap.xml": "<urlset>{% for f in files('docs/*.md', 'agent') %}<url>{{ f.stem }}</url>{% endfor %}</urlset>",
          }),
          "agent/docs/inicio.md": "# Começar\n\nTexto <b>sem</b> HTML.",
        },
      },
    });
    const home = await app.fetch("/");
    assert.equal([home.status, await home.text()], [200, "<title>Início</title><h1>Olá</h1>"]);
    const doc = await (await app.fetch("/docs/inicio")).text();
    assert(doc.includes('<h1 id="comecar">') && doc.includes("Começar</h1>") && doc.includes("&#60;b&#62;sem&#60;/b&#62;"), doc);
    const missing = await app.fetch("/docs/nada");
    assert.equal([missing.status, await missing.text()], [404, "<p>Não achamos /docs/nada</p>"]);
    assert.equal((await app.fetch("/docs/inicio/")).headers.get("Location"), "https://site.example/docs/inicio");
    assert.equal((await app.fetch("/index.html")).headers.get("Location"), "https://site.example/");
    assert.equal((await app.fetch("/", { method: "POST" })).status, 405);
    const sitemap = await app.fetch("/sitemap.xml");
    assert.equal([sitemap.headers.get("Content-Type"), await sitemap.text()], ["application/xml; charset=utf-8", "<urlset><url>inicio</url></urlset>"]);
    assert.equal((await app.fetch("/admin/nothing")).status, 404, "reserved paths never reach the site");
  });

  test("environment variables: in pages, macros and fetch; escaped, empty when missing, and a new value is seen at once", async () => {
    const app = await kit({
      http: async (request) => Response.json({ url: request.url, key: request.headers.get("Authorization"), n: app.calls.length }),
      manifest: {
        env: textVars("PHONE", "COLOR", "API_URL", "API_KEY", "NOT_SET"),
        files: files({
          "_macros.html": "{% macro phone() %}<b>{{ env.PHONE }}</b>{% endmacro %}",
          "_partials/foot.html": "<i>{{ env.PHONE }}</i>",
          "index.html": '{% import "_macros.html" as m %}{{ env.PHONE }}{{ m.phone() }}{% include "_partials/foot.html" %}[{{ env.NOT_SET }}]{% if env.NOT_SET %}never{% endif %}',
          "main.css": "body{color:{{ env.COLOR }}}",
          "posts.html": '{% set r = fetch(env.API_URL ~ "/posts", headers={"Authorization": "Bearer " ~ env.API_KEY}) %}{{ r.json.n if r.ok else r.error }}|{{ r.json.key }}|{{ r.json.url }}',
        }),
      },
    });
    const text = async (path: string) => (await app.fetch(path)).text();
    const warn = console.warn;
    console.warn = () => {};
    assert.equal(await text("/posts"), "FETCH_BAD_URL||", "a page whose variables are not configured yet still answers");
    console.warn = warn;

    const values = { PHONE: "<11> 4000", COLOR: "#fff", API_URL: "https://api.example.com", API_KEY: "key-1" };
    for (const [name, value] of Object.entries(values)) assert.equal(await app.ctx.env.save(name, value, "test"), null);
    assert.equal(await text("/"), "&#60;11&#62; 4000<b>&#60;11&#62; 4000</b><i>&#60;11&#62; 4000</i>[]");
    assert.equal(await text("/main.css"), "body{color:#fff}");
    assert.equal(await text("/posts"), "1|Bearer key-1|https://api.example.com/posts");
    assert.equal(await text("/posts"), "1|Bearer key-1|https://api.example.com/posts", "from the cache");
    await app.ctx.env.save("API_KEY", "key-2", "test");
    assert.equal(await text("/posts"), "2|Bearer key-2|https://api.example.com/posts", "another key never gets the answer kept for the old one");

    assert.equal(await app.ctx.env.remove("PHONE", "test"), null);
    assert.equal(await text("/"), "<b></b><i></i>[]");
  });

  test("env.json decides the variables: only declared names, only accepted values, defaults, and what is left over is not used", async () => {
    const { schema, problems } = parseEnvSchema({
      URL: { type: "url" },
      MAX: { type: "number", default: "3" },
      THEME: { description: "colors", options: ["light", "dark"], default: "light" },
    });
    assert.equal(problems, []);
    const app = await kit({ manifest: { env: schema } });
    const { env } = app.ctx;
    assert.equal(await env.values(), { MAX: "3", THEME: "light" });
    assert.equal(await env.save("NOPE", "x", "test"), "ENV_NOT_DECLARED");
    assert.equal(await env.save("toString", "x", "test"), "ENV_NOT_DECLARED");
    assert.equal(await env.save("URL", "", "test"), "ENV_VALUE_REQUIRED");
    assert.equal(await env.save("URL", "x".repeat(8001), "test"), "ENV_VALUE_TOO_LONG");
    for (const [name, value] of [["URL", "api.example.com"], ["URL", "javascript:alert(1)"], ["MAX", "3a"], ["THEME", "blue"]] as const) assert.equal(await env.save(name, value, "test"), "ENV_VALUE_INVALID", value);
    assert.equal(await env.save("THEME", "dark", "test"), null);
    assert.equal(await env.save("THEME", "light", "test"), null);
    assert.equal(await env.save("THEME", "dark", "test"), null);
    assert.equal(await env.save("MAX", "-1.5", "test"), null);
    assert.equal(await env.values(), { MAX: "-1.5", THEME: "dark" });
    assert.equal((await env.history(10)).map((row) => `${row.name} ${row.action}`), ["MAX created", "THEME edited", "THEME edited", "THEME created"]);

    // The next version of the site drops MAX and the option that was saved.
    const next = new EnvStore(app.ctx.stores.config, app.ctx.secrets, { THEME: { description: "", type: "text", options: ["light", "red"], default: "light" } });
    assert.equal(await next.values(), { THEME: "light" });
    assert.equal((await next.list()).map(({ state, saved }) => [state, saved]), [["invalid", "dark"]]);
    assert.equal((await next.undeclared()).map((item) => item.name), ["MAX"]);
    assert.equal(await next.remove("MAX", "test"), null);
    assert.equal(await next.remove("MAX", "test"), "ENV_NOT_FOUND");
  });

  test("env.json: what is wrong is named, and the names a page uses are found", () => {
    const wrong = parseEnvSchema({
      api: {}, TEXT: "x", TYPO: { defualt: "x" }, TYPE: { type: "email" }, OPTIONS: { options: [] }, NUMBER: { type: "number", default: 3 }, CHOICE: { options: ["a"], default: "b" }, EMPTY: { default: "" }, GOOD: {},
    });
    assert.equal(wrong.problems.map((problem) => problem.split(":")[0]), ["api", "TEXT", "TYPO", "TYPE", "OPTIONS", "NUMBER", "CHOICE", "EMPTY"]);
    assert.equal(wrong.schema, { GOOD: { description: "", type: "text" } });
    assert.equal(parseEnvSchema([]).problems.length, 1);
    const source = 'env.TEXT {# {{ env.COMMENT }} #}{% raw %}{{ env.RAW }}{% endraw %}{{ env.A }}{% if env["B"] %}{{ "env.QUOTED" ~ env.C }}{% endif %}{{ site.env.OTHER }}{% for env in list %}{{ env.name }}{% endfor %}';
    assert.equal(envNames(source, "index.html"), ["A", "B", "C"]);
    assert.equal(envNames("{{ broken", "index.html"), []);
  });

  test("the update turns the template's secrets into variables, also inside the agent's APIs", async () => {
    const raw = Uint8Array.from({ length: 32 }, (_, i) => i);
    const iv = new Uint8Array(12);
    const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
    const url = (bytes: Uint8Array) => b64(bytes).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
    const aes = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, new TextEncoder().encode("old-value")));

    const { databases } = await kit();
    const update = CONFIG_MIGRATIONS.findIndex((sql) => sql.startsWith("CREATE TABLE env_vars"));
    const db = databases.open("config-before", CONFIG_MIGRATIONS.slice(0, update));
    for (const [name, value] of [["OLD", `v1.${url(iv)}.${url(sealed)}`], ["NEW", "v1.typed.value"]] as const) {
      await db.query("INSERT INTO template_secrets (name, value, last4, description, hosts, version, updated_by, updated_at) VALUES (?, ?, '', 'about', '[]', 3, 'ana@example.com', 7)", name, value);
    }
    await db.query("INSERT INTO secret_audit (ts, name, action, actor) VALUES (7, 'NEW', 'replaced', 'ana@example.com')");
    await db.query("UPDATE agent_apis SET headers = ?, fixed = ?", '{"A":"Bearer {secret:NEW}","B":"{secret:OLD}{secret:NOT_THERE}"}', '{"k":"plain {id}"}');

    for (const sql of CONFIG_MIGRATIONS.slice(update)) await db.query(sql);
    const [api] = await db.query<{ headers: string; fixed: string }>("SELECT headers, fixed FROM agent_apis");
    assert.equal(api, { headers: '{"A":"Bearer {{ env.NEW }}","B":"{{ env.OLD }}{{ env.NOT_THERE }}"}', fixed: '{"k":"plain {id}"}' });
    const store = (secrets: Record<string, string>) => new EnvStore(db, { get: (name) => secrets[name] ?? (() => { throw new Error("not set"); })() }, textVars("NEW", "OLD"));
    assert.equal(await store({ MASTER_KEY: b64(raw) }).values(), { NEW: "v1.typed.value", OLD: "old-value" });
    assert.equal((await store({}).history(10)).map((row) => `${row.name} ${row.action}`), ["NEW replaced"]);
    const error = console.error;
    console.error = () => {};
    assert.equal(await store({}).values(), { NEW: "v1.typed.value" }, "one encrypted by an older version opens only with its MASTER_KEY");
    console.error = error;
  });

  test("permissions by prop: readAll reads, writeAll changes, only admins delete values and change settings", async () => {
    const people: People = {
      "reader-session-token-000001": { email: "rita@example.com", props: { readAll: true } },
      "writer-session-token-000001": { email: "wil@example.com", props: { writeAll: true } },
      "boss-session-token-000001": { email: "ana@example.com", admin: true },
      "nobody-session-token-000001": { email: "zed@example.com", props: {} },
      "cht_reader-api-token-0000000001": { email: "rita@example.com", props: { readAll: true } },
    };
    const app = await kit({
      secrets: CHANCELA_SECRETS,
      http: async (request) => (await chancelaAnswer(people, request)) ?? new Response("no", { status: 404 }),
      manifest: { env: { K: { description: "the <key>", type: "text" }, THEME: { description: "", type: "text", options: ["light", "dark"] } } },
    });
    const as = (who: string, path: string, body?: Record<string, string>) => app.fetch(path, {
      method: body ? "POST" : "GET",
      headers: { Cookie: session(who), ...(body ? { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://site.example" } : {}) },
      body: body ? new URLSearchParams(body) : undefined,
    });
    assert.equal((await app.fetch("/admin")).status, 302, "signed out goes to the sign-in");
    assert.equal((await as("nobody-session-token-000001", "/admin")).status, 403);
    for (const path of ["/admin", "/admin/analytics", "/admin/agent", "/admin/cache", "/admin/env", "/admin/about", "/admin/analytics.csv"]) {
      assert.equal((await as("reader-session-token-000001", path)).status, 200, `reader ${path}`);
    }
    assert.equal((await as("reader-session-token-000001", "/admin/settings")).status, 403);
    assert.equal((await as("reader-session-token-000001", "/admin/cache/clear", { pattern: "" })).status, 403);
    assert.equal((await as("writer-session-token-000001", "/admin/cache/clear", { pattern: "" })).status, 303);
    assert.equal((await as("reader-session-token-000001", "/admin/env/K", { value: "v-1234" })).status, 403);
    assert.equal((await as("writer-session-token-000001", "/admin/env/K", { value: "v-1234" })).headers.get("Location"), "/admin/env?ok=saved");
    assert((await (await as("writer-session-token-000001", "/admin/env")).text()).includes("v-1234"), "who may change a value sees it");
    assert(!(await (await as("reader-session-token-000001", "/admin/env")).text()).includes("v-1234"), "a reader does not");
    assert.equal((await as("reader-session-token-000001", "/admin/env/K")).status, 403);
    assert((await (await as("writer-session-token-000001", "/admin/env/K")).text()).includes('value="v-1234"'));
    assert.equal((await as("writer-session-token-000001", "/admin/env/K", { value: "v-5678" })).headers.get("Location"), "/admin/env?ok=saved");
    assert.equal((await as("writer-session-token-000001", "/admin/env", { name: "NEW", value: "x" })).status, 404, "the backoffice cannot create a variable");
    assert.equal((await as("writer-session-token-000001", "/admin/env/NEW", { value: "x" })).headers.get("Location"), "/admin/env?error=ENV_NOT_DECLARED");
    assert.equal((await as("writer-session-token-000001", "/admin/env/NEW")).status, 404);
    assert.equal((await as("writer-session-token-000001", "/admin/env/THEME", { value: "blue" })).headers.get("Location"), "/admin/env/THEME?error=ENV_VALUE_INVALID");
    assert((await (await as("writer-session-token-000001", "/admin/env/THEME")).text()).includes('<option value="dark">'));
    assert.equal(await app.ctx.env.values(), { K: "v-5678" });
    assert.equal((await as("writer-session-token-000001", "/admin/env/K/delete", {})).status, 403);
    assert.equal((await as("writer-session-token-000001", "/admin/settings")).status, 403);
    assert.equal((await as("boss-session-token-000001", "/admin/env/K/delete", {})).headers.get("Location"), "/admin/env?ok=deleted");
    assert.equal((await as("boss-session-token-000001", "/admin/settings", { timeZone: "Europe/Lisbon", retentionDays: "30" })).status, 303);
    assert.equal((await app.ctx.settings.get("general")).retentionDays, 30);
    await app.ctx.stores.config.query("INSERT INTO env_vars (name, value, description, updated_by, updated_at) VALUES ('LEFT_OVER', 'v-9999', '', 'ana@example.com', 7)");
    const leftOver = await (await as("boss-session-token-000001", "/admin/env")).text();
    assert(leftOver.includes("LEFT_OVER") && !leftOver.includes("v-9999"), "a value outside env.json is listed, to be deleted");
    assert.equal((await as("boss-session-token-000001", "/admin/env/LEFT_OVER/delete", {})).headers.get("Location"), "/admin/env?ok=deleted");
    const audit = await (await as("writer-session-token-000001", "/admin/env")).text();
    assert(!audit.includes("Histórico"), "the audit log is for administrators");
    assert((await (await as("boss-session-token-000001", "/admin/env")).text()).includes("Histórico"));
    const api = await app.fetch("/admin/api/dashboard", { headers: { Authorization: "Bearer cht_reader-api-token-0000000001" } });
    assert.equal(api.status, 200);
    assert("today" in ((await api.json()) as object));
    const foreign = await app.fetch("/admin/cache/clear", { method: "POST", headers: { Cookie: session("boss-session-token-000001"), Origin: "https://evil.example" } });
    assert.equal(foreign.status, 403, "forms only from the site itself");
    const form = await as("boss-session-token-000001", "/admin/agent");
    assert.equal(form.headers.get("Referrer-Policy"), "same-origin", "with no-referrer, browsers send Origin: null and every form is refused");
  });

  test("i18n: the three languages have the same keys and the same placeholders", () => {
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort().join(",");
    const base = ptBR as Record<string, string>;
    for (const [name, dict] of [["en", en], ["es", es]] as const) {
      const other = dict as Record<string, string>;
      assert.equal(Object.keys(other).sort(), Object.keys(base).sort(), name);
      for (const key of Object.keys(base)) assert.equal(placeholders(other[key]!), placeholders(base[key]!), `${name} ${key}`);
    }
  });
}
