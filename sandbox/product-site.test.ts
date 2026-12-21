// The product's own site (site/ and agent/): every page renders, docs come from agent/docs,
// and the changelog falls back to CHANGELOG.md when GitHub does not answer.
// These tests are about this repository's own site: `npm run site:blank` deletes
// this file, and you can delete it too once you replace the site with yours.
import type { Tests } from "../deps/testing.ts";
import { MANIFEST } from "./core/manifest.ts";
import { kit } from "./core/testing/kit.ts";

export default ({ test, assert }: Tests) => {
  if (!Object.hasOwn(MANIFEST.files, "site/funcionalidades.html")) return; // not the product site anymore
  const docs = Object.keys(MANIFEST.files).filter((path) => /^agent\/docs\/[^/]+\.md$/.test(path)).map((path) => path.slice("agent/docs/".length, -3));

  test("every page of the product site renders", async () => {
    const { fetch } = await kit({ manifest: MANIFEST, http: () => new Response("down", { status: 503 }) });
    for (const path of ["/", "/funcionalidades", "/docs", "/docs/engine", "/changelog", "/sitemap.xml", "/robots.txt", ...docs.map((d) => `/docs/${d}`)]) {
      const response = await fetch(path);
      const body = await response.text();
      assert.equal(response.status, 200, `${path}: ${body.slice(0, 200)}`);
      if (path.endsWith(".xml") || path.endsWith(".txt")) continue;
      assert(body.includes("/_core/widget.js"), `${path} has the agent's widget`);
    }
    assert(docs.length >= 10, "agent/docs has the documentation");
  });

  test("docs: index lists every doc, unknown slug is the site's 404", async () => {
    const { fetch } = await kit({ manifest: MANIFEST });
    const index = await (await fetch("/docs")).text();
    for (const d of docs) assert(index.includes(`href="/docs/${d}"`), `index links ${d}`);
    const missing = await fetch("/docs/nao-existe");
    assert.equal(missing.status, 404);
    assert((await missing.text()).includes("Esta página não existe"));
    const sitemap = await (await fetch("/sitemap.xml")).text();
    for (const d of docs) assert(sitemap.includes(`/docs/${d}</loc>`), `sitemap has ${d}`);
  });

  test("docs/engine runs its live examples", async () => {
    const { fetch } = await kit({ manifest: MANIFEST });
    const body = await (await fetch("/docs/engine")).text();
    assert(body.includes("1, 2, 3"), "sort | join ran");
    assert(body.includes("{{ [3, 1, 2] | sort | join(&#34;, &#34;) }}") || body.includes("{{ [3, 1, 2] | sort | join("), "the code is shown raw");
    assert(body.includes("&#60;b&#62;isto") || body.includes("&lt;b&gt;isto"), "escaped by default");
  });

  test("changelog: GitHub releases, or CHANGELOG.md when GitHub fails", async () => {
    const releases = [{ tag_name: "v9.9.9", name: "Versão de teste", body: "- **novidade**", published_at: "2026-01-02T00:00:00Z", html_url: "https://github.com/x", draft: false, prerelease: false }];
    const up = await kit({ manifest: MANIFEST, http: (request) => (new URL(request.url).hostname === "api.github.com" ? Response.json(releases) : new Response("", { status: 404 })) });
    const ok = await (await up.fetch("/changelog")).text();
    assert(ok.includes("Versão de teste") && ok.includes("<strong>novidade</strong>"));
    const down = await kit({ manifest: MANIFEST, http: () => new Response("down", { status: 503 }) });
    const fallback = await (await down.fetch("/changelog")).text();
    assert(fallback.includes("0.1.0"), "falls back to CHANGELOG.md");
  });
};
