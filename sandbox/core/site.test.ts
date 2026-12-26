import type { Tests } from "../../deps/testing.ts";
import en from "./i18n/en.json" with { type: "json" };
import es from "./i18n/es.json" with { type: "json" };
import ptBR from "./i18n/pt-BR.json" with { type: "json" };
import { matchRoute, routeOf, siteRoutes } from "./site.ts";
import { createSecret, replaceSecret, resolveSecrets } from "./template-secrets.ts";
import { CHANCELA_SECRETS, type People, chancelaAnswer, kit, session } from "./testing/kit.ts";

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

  test("secrets: printing fails, other hosts are refused, values never leak, a new value drops the cache", async () => {
    let calls = 0;
    const logged: string[] = [];
    const app = await kit({
      http: async (request) => {
        calls++;
        return Response.json({ key: request.headers.get("Authorization"), n: calls });
      },
      manifest: {
        files: files({
          "print.html": '{{ secret("API_KEY") }}',
          "concat.html": '{{ "x" ~ secret("API_KEY") }}',
          "url.html": '{{ fetch("https://api.example.com/?k=" ~ secret("API_KEY")).status }}',
          "ok.html": '{% set r = fetch("https://api.example.com/data", headers={"Authorization": "Bearer " ~ secret("API_KEY")}) %}{{ r.json.n }}|{{ r.json.key }}',
          "other.html": '{% set r = fetch("https://evil.example.com/", headers={"X": secret("API_KEY")}) %}{{ r.error }}',
          "missing.html": '{% set r = fetch("https://api.example.com/", headers={"X": secret("NOT_SET")}) %}{{ r.error }}',
        }),
      },
    });
    await createSecret(app.ctx, { name: "API_KEY", value: "sk-live-abcdef-1234", description: "", hosts: "api.example.com" }, "test");
    const original = console.error;
    console.error = (...args: unknown[]) => void logged.push(args.join(" "));
    try {
      for (const page of ["/print", "/concat", "/url"]) {
        const response = await app.fetch(page);
        const text = await response.text();
        assert.equal(response.status, 500, page);
        assert(!text.includes("sk-live"), `${page}: ${text}`);
      }
      assert.equal(await (await app.fetch("/ok")).text(), "1|Bearer [secret]", "the echoed key is redacted");
      assert.equal(await (await app.fetch("/ok")).text(), "1|Bearer [secret]", "the second render comes from the cache");
      assert.equal(await (await app.fetch("/other")).text(), "SECRET_HOST_NOT_ALLOWED");
      assert.equal(await (await app.fetch("/missing")).text(), "SECRET_NOT_CONFIGURED");
      assert.equal(calls, 1, "neither refused call left");
      await app.ctx.settings.set("cache", { defaultTtl: 300 }, "test");
      await replaceSecret(app.ctx, "API_KEY", { value: "sk-live-new-5678", description: "", hosts: "api.example.com" }, "test");
      assert.equal(await (await app.fetch("/ok")).text(), "2|Bearer [secret]", "a new value is a new version: the cache no longer matches");
    } finally {
      console.error = original;
    }
    assert(!logged.join("\n").includes("sk-live"), "no value in the logs");
    const html = await (await app.fetch("/admin/secrets")).text();
    assert(!html.includes("sk-live"));
  });

  test("secrets are saved as typed; one encrypted by an older version opens only with its MASTER_KEY", async () => {
    const raw = Uint8Array.from({ length: 32 }, (_, i) => i);
    const iv = new Uint8Array(12);
    const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
    const url = (bytes: Uint8Array) => b64(bytes).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
    const aes = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, new TextEncoder().encode("old-value")));
    const original = console.error;
    console.error = () => {};
    try {
      for (const secrets of [{ MASTER_KEY: b64(raw) }, {}] as Record<string, string>[]) {
        const { ctx } = await kit({ secrets });
        for (const name of ["OLD", "NEW"]) await createSecret(ctx, { name, value: "v1.typed.value", description: "", hosts: "a.example" }, "test");
        const [row] = await ctx.stores.config.query<{ value: string }>("SELECT value FROM template_secrets WHERE name = 'NEW'");
        assert.equal(row!.value, "v1.typed.value");
        await ctx.stores.config.query("UPDATE template_secrets SET value = ? WHERE name = 'OLD'", `v1.${url(iv)}.${url(sealed)}`);
        const found = await resolveSecrets(ctx, ["OLD", "NEW"]);
        assert.equal(found.get("NEW")?.value, "v1.typed.value");
        assert.equal(found.get("OLD")?.value ?? null, secrets.MASTER_KEY ? "old-value" : null);
      }
    } finally {
      console.error = original;
    }
  });

  test("permissions by prop: readAll reads, writeAll changes, only admins delete secrets and change settings", async () => {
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
    });
    const as = (who: string, path: string, body?: Record<string, string>) => app.fetch(path, {
      method: body ? "POST" : "GET",
      headers: { Cookie: session(who), ...(body ? { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://site.example" } : {}) },
      body: body ? new URLSearchParams(body) : undefined,
    });
    assert.equal((await app.fetch("/admin")).status, 302, "signed out goes to the sign-in");
    assert.equal((await as("nobody-session-token-000001", "/admin")).status, 403);
    for (const path of ["/admin", "/admin/analytics", "/admin/agent", "/admin/cache", "/admin/secrets", "/admin/about", "/admin/analytics.csv"]) {
      assert.equal((await as("reader-session-token-000001", path)).status, 200, `reader ${path}`);
    }
    assert.equal((await as("reader-session-token-000001", "/admin/settings")).status, 403);
    assert.equal((await as("reader-session-token-000001", "/admin/cache/clear", { pattern: "" })).status, 403);
    assert.equal((await as("writer-session-token-000001", "/admin/cache/clear", { pattern: "" })).status, 303);
    assert.equal((await as("reader-session-token-000001", "/admin/secrets", { name: "K", value: "v-1234", hosts: "a.example", description: "" })).status, 403);
    assert.equal((await as("writer-session-token-000001", "/admin/secrets", { name: "K", value: "v-1234", hosts: "a.example", description: "" })).headers.get("Location"), "/admin/secrets?ok=saved");
    assert.equal((await as("writer-session-token-000001", "/admin/secrets/K/delete", {})).status, 403);
    assert.equal((await as("writer-session-token-000001", "/admin/settings")).status, 403);
    assert.equal((await as("boss-session-token-000001", "/admin/secrets/K/delete", {})).headers.get("Location"), "/admin/secrets?ok=deleted");
    assert.equal((await as("boss-session-token-000001", "/admin/settings", { timeZone: "Europe/Lisbon", retentionDays: "30" })).status, 303);
    assert.equal((await app.ctx.settings.get("general")).retentionDays, 30);
    const audit = await (await as("writer-session-token-000001", "/admin/secrets")).text();
    assert(!audit.includes("Histórico"), "the audit log is for administrators");
    assert((await (await as("boss-session-token-000001", "/admin/secrets")).text()).includes("Histórico"));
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
