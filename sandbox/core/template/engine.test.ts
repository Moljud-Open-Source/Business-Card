import type { Tests } from "../../../deps/testing.ts";
import { Environment, FILTERS, SecretValue, TemplateError, TemplateFunction, headings, markdown } from "./index.ts";

// The engine is plain code: these tests call it directly, without the app.

function env(files: Record<string, string> = {}, globals: Record<string, unknown> = {}) {
  return new Environment({ load: (path) => files[path] ?? null, filters: FILTERS, globals });
}

export default function ({ test, assert }: Tests) {
  const render = (source: string, vars: Record<string, unknown> = {}, files: Record<string, string> = {}, name = "page.html") =>
    env(files).renderString(source, vars, name);

  async function fails(source: string, pattern: RegExp, vars: Record<string, unknown> = {}, files: Record<string, string> = {}, name = "page.html") {
    try {
      await render(source, vars, files, name);
    } catch (error) {
      assert(error instanceof TemplateError, `a TemplateError, got ${String(error)}`);
      assert(pattern.test((error as Error).message), `"${(error as Error).message}" matches ${pattern}`);
      return error as TemplateError;
    }
    throw new Error(`expected ${JSON.stringify(source)} to fail`);
  }

  test("engine: text, output and autoescape in .html", async () => {
    assert.equal(await render("Olá, {{ name }}!", { name: "Ana" }), "Olá, Ana!");
    assert.equal(await render("{{ x }}", { x: "<b>&'\"" }), "&#60;b&#62;&#38;&#39;&#34;");
    assert.equal(await render("{{ x | safe }}", { x: "<b>" }), "<b>");
    assert.equal(await render("{{ missing }}|{{ none }}|{{ 1 + 2 }}|{{ true }}"), "||3|true");
  });

  test("engine: .css, .js and .json are not HTML-escaped", async () => {
    assert.equal(await render("a::before{content:'{{ x }}'}", { x: "<>" }, {}, "main.css"), "a::before{content:'<>'}");
    assert.equal(await render("{{ x | json }}", { x: { a: "<" } }, {}, "data.json"), '{"a":"<"}');
  });

  test("engine: expressions, precedence and literals", async () => {
    assert.equal(await render("{{ 2 + 3 * 4 }} {{ (2 + 3) * 4 }} {{ 7 // 2 }} {{ 7 % 3 }} {{ -2 + 5 }} {{ 7 / 2 }}"), "14 20 3 1 3 3.5");
    assert.equal(await render("{{ 'a' ~ 1 ~ none }}"), "a1");
    assert.equal(await render("{{ [1, 2][1] }} {{ {'a': {'b': 5}}.a.b }} {{ d['k'] }} {{ xs[-1] }}", { d: { k: "v" }, xs: [1, 2, 3] }), "2 5 v 3");
    assert.equal(await render("{{ 'yes' if x > 1 else 'no' }} {{ 'a' if false }}", { x: 2 }), "yes ");
    assert.equal(await render("{{ 1 in [1, 2] }} {{ 'b' in 'abc' }} {{ 'k' in d }} {{ 3 not in [1] }}", { d: { k: 1 } }), "true true true true");
    assert.equal(await render("{{ not x and y or z }}", { x: false, y: 0, z: "z" }), "z");
    assert.equal(await render("{{ x is defined }} {{ y is not defined }} {{ 3 is odd }} {{ n is none }}", { x: 1, n: null }), "true true true true");
    assert.equal(await render("{{ 'a' == 'a' }} {{ 1 != 2 }} {{ 2 <= 2 }} {{ 'b' > 'a' }}"), "true true true true");
  });

  test("engine: methods of strings and dicts; no prototype access", async () => {
    assert.equal(await render("{{ 'a-b'.split('-') | join(',') }} {{ ' x '.strip() }} {{ 'abc'.startswith('a') }}"), "a,b x true");
    assert.equal(await render("{% for k, v in d.items() %}{{ k }}={{ v }};{% endfor %}", { d: { a: 1, b: 2 } }), "a=1;b=2;");
    assert.equal(await render("{{ d.constructor }}{{ d.__proto__ }}{{ ''.constructor }}{{ xs.map }}", { d: {}, xs: [] }), "");
  });

  test("engine: if / elif / else", async () => {
    const source = "{% if n > 10 %}big{% elif n > 5 %}mid{% else %}small{% endif %}";
    assert.equal(await render(source, { n: 11 }), "big");
    assert.equal(await render(source, { n: 6 }), "mid");
    assert.equal(await render(source, { n: 1 }), "small");
    assert.equal(await render("{% if [] %}a{% endif %}{% if {} %}b{% endif %}{% if 'x' %}c{% endif %}"), "c");
  });

  test("engine: for with loop, else, unpacking and dicts", async () => {
    assert.equal(
      await render("{% for x in xs %}{{ loop.index }}:{{ x }}{% if loop.first %}(f){% endif %}{% if loop.last %}(l){% endif %} {% endfor %}", { xs: ["a", "b", "c"] }),
      "1:a(f) 2:b 3:c(l) ",
    );
    assert.equal(await render("{% for x in xs %}{{ x }}{% else %}empty{% endfor %}", { xs: [] }), "empty");
    assert.equal(await render("{% for a, b in [[1, 2], [3, 4]] %}{{ a + b }},{% endfor %}"), "3,7,");
    assert.equal(await render("{% for k in d %}{{ k }}{% endfor %}", { d: { x: 1, y: 2 } }), "xy");
    assert.equal(await render("{% for x in xs %}{{ loop.index0 }}/{{ loop.length }} {% endfor %}", { xs: [1, 2] }), "0/2 1/2 ");
  });

  test("engine: set, block set and scope of loops", async () => {
    assert.equal(await render("{% set items = [{'n': 'a'}, {'n': 'b'}] %}{% for i in items %}{{ i.n }}{% endfor %}"), "ab");
    assert.equal(await render("{% set a, b = [1, 2] %}{{ a }}{{ b }}"), "12");
    assert.equal(await render("{% set html %}<b>{{ x }}</b>{% endset %}{{ html }}", { x: "<i>" }), "<b>&#60;i&#62;</b>");
    assert.equal(await render("{% set x = 1 %}{% for i in [1] %}{% set x = 2 %}{% endfor %}{{ x }}"), "1");
  });

  test("engine: include, extends, blocks and super()", async () => {
    const files = {
      "_layouts/base.html": "<title>{% block title %}Site{% endblock %}</title><main>{% block main %}{% endblock %}</main>{% include '_partials/foot.html' %}",
      "_partials/foot.html": "<footer>{{ year }}</footer>",
      "_layouts/docs.html": "{% extends '_layouts/base.html' %}{% block main %}<nav></nav>{% block content %}{% endblock %}{% endblock %}",
    };
    assert.equal(
      await render("{% extends '_layouts/base.html' %}{% block title %}Home · {{ super() }}{% endblock %}{% block main %}hi{% endblock %}ignored", { year: 2026 }, files),
      "<title>Home · Site</title><main>hi</main><footer>2026</footer>",
    );
    assert.equal(await render("{% extends '_layouts/docs.html' %}{% block content %}doc{% endblock %}", { year: 1 }, files), "<title>Site</title><main><nav></nav>doc</main><footer>1</footer>");
    await fails("{% include '_partials/none.html' %}", /not found/);
    await fails("{% include '../secret.txt' %}", /not a valid template path/);
  });

  test("engine: include and extends nest only so deep", async () => {
    await fails("{% include 'loop.html' %}", /nest more than/, {}, { "loop.html": "{% include 'loop.html' %}" });
  });

  test("engine: macros and import", async () => {
    const files = { "_partials/ui.html": "{% macro card(title, body='') %}<div class=\"card\"><h3>{{ title }}</h3>{{ body }}</div>{% endmacro %}{% set version = '1' %}" };
    assert.equal(await render("{% import '_partials/ui.html' as ui %}{{ ui.card('A<', body='b') }}{{ ui.version }}", {}, files), '<div class="card"><h3>A&#60;</h3>b</div>1');
    assert.equal(await render("{% from '_partials/ui.html' import card as c %}{{ c(title='T') }}", {}, files), '<div class="card"><h3>T</h3></div>');
    assert.equal(await render("{% macro hi(n) %}Hi {{ n }}{% endmacro %}{{ hi('x') }}"), "Hi x");
    await fails("{% macro m(a) %}{% endmacro %}{{ m(1, 2) }}", /at most 1/);
  });

  test("engine: comments, whitespace control and raw", async () => {
    assert.equal(await render("a {# hidden #}b"), "a b");
    assert.equal(await render("<ul>\n  {%- for x in [1, 2] %}\n  <li>{{ x }}</li>\n  {%- endfor %}\n</ul>"), "<ul>\n  <li>1</li>\n  <li>2</li>\n</ul>");
    assert.equal(await render("a   {{- 'b' -}}   c"), "abc");
    assert.equal(await render("{% raw %}{{ not parsed }}{% endraw %}"), "{{ not parsed }}");
  });

  test("engine: every filter", async () => {
    const cases: [string, string, Record<string, unknown>?][] = [
      ["{{ '<a>' | escape }}", "&#60;a&#62;"],
      ["{{ 'a' | upper }}{{ 'B' | lower }}", "Ab"],
      ["{{ 'olá mundo' | title }}", "Olá Mundo"],
      ["{{ '  x ' | trim }}", "x"],
      ["{{ missing | default('d') }} {{ '' | default('e', true) }}", "d e"],
      ["{{ [1, 2] | length }} {{ 'abc' | length }} {{ {'a': 1} | length }}", "2 3 1"],
      ["{{ ['a', 'b'] | join(', ') }}", "a, b"],
      ["{{ [3, 1] | first }}{{ [3, 1] | last }}", "31"],
      ["{{ [3, 1, 2] | sort | join }}{{ [3, 1, 2] | sort(reverse=true) | join }}", "123321"],
      ["{{ xs | sort(attribute='n') | map(attribute='n') | join }}", "ab", { xs: [{ n: "b" }, { n: "a" }] }],
      ["{{ [1, 2, 3] | reverse | join }}{{ 'ab' | reverse }}", "321ba"],
      ["{{ [1, 2, 3, 4] | slice(1, 3) | join }} {{ 'abcdef' | slice(2) }}", "23 cdef"],
      ["{{ '2026-01-15T03:30:00Z' | date('%d/%m/%Y %H:%M') }}", "15/01/2026 00:30"],
      ["{{ '2026-03-05' | date('%e de %B de %Y') }}", "5 de março de 2026"],
      ["{{ {'a': '<'} | json }}", "{&#34;a&#34;:&#34;&#60;&#34;}"],
      ["{{ {'a': '</script>'} | tojson }}", '{"a":"\\u003c/script\\u003e"}'],
      ["{{ 'a b&c' | urlencode }} {{ {'q': 'x y'} | urlencode }}", "a%20b%26c q=x%20y"],
      ["{{ 'the quick brown fox' | truncate(13) }}", "the quick..."],
      ["{{ 'a-b-c' | replace('-', '+') }}", "a+b+c"],
      ["{{ '# Title' | markdown }}", '<h1 id="title"><a class="anchor" href="#title" aria-hidden="true">#</a>Title</h1>'],
    ];
    for (const [source, expected, vars] of cases) assert.equal(await render(source, vars ?? {}), expected, source);
  });

  test("engine: unknown filters, tags and syntax errors name the file and line", async () => {
    const unknown = await fails("line1\nline2 {{ x | nope }}", /page\.html:2: Unknown filter "nope"/);
    assert.equal(unknown.line, 2);
    await fails("{% if x %}never closed", /Missing \{% endif %\}/);
    await fails("\n\n{% frobnicate %}", /page\.html:3: Unknown tag/);
    await fails("{{ 1 + }}", /ends too early/);
    await fails("{{ 'open }}", /never closed/);
    const inner = await fails("{% include '_partials/bad.html' %}", /_partials\/bad\.html:2:/, {}, { "_partials/bad.html": "ok\n{{ 1 / 0 }}" });
    assert.equal(inner.file, "_partials/bad.html");
  });

  test("engine: functions get named arguments and the render state", async () => {
    const calls: unknown[] = [];
    const environment = env({}, { f: new TemplateFunction("f", (args, kwargs, ctx) => calls.push([args, kwargs, ctx.state]) && "ok") });
    assert.equal(await environment.renderString("{{ f(1, b=2) }}", {}, "x.html", "state"), "ok");
    assert.equal(calls, [[[1], { b: 2 }, "state"]]);
  });

  test("engine: secret() is opaque everywhere but ~ and functions that accept it", async () => {
    let seen: unknown = null;
    const environment = env({}, {
      secret: new TemplateFunction("secret", (args) => new SecretValue([{ secret: String(args[0]) }])),
      fetch: new TemplateFunction("fetch", (_args, kwargs) => {
        seen = kwargs.headers;
        return { ok: true };
      }, true),
      other: new TemplateFunction("other", () => "x"),
    });
    const bad = async (source: string) => {
      try {
        await environment.renderString(source);
      } catch (error) {
        assert((error as TemplateError).code === "SECRET_MISUSE", `${source}: ${(error as Error).message}`);
        return;
      }
      throw new Error(`${source} should fail`);
    };
    await bad("{{ secret('K') }}");
    await bad("{{ 'Bearer ' ~ secret('K') }}");
    await bad("{{ secret('K') | upper }}");
    await bad("{{ secret('K') | json }}");
    await bad("{% if secret('K') == 'x' %}{% endif %}");
    await bad("{% if secret('K') %}{% endif %}");
    await bad("{% set k = secret('K') %}");
    await bad("{% set h = {'a': 'b' ~ secret('K')} %}");
    await bad("{{ other(secret('K')) }}");
    await bad("{{ secret('K') + 'x' }}");
    assert.equal(await environment.renderString("{% set r = fetch('https://x', headers={'Authorization': 'Bearer ' ~ secret('K')}) %}{{ r.ok }}"), "true");
    assert(seen !== null && (seen as Record<string, unknown>).Authorization instanceof SecretValue);
    assert.equal(((seen as Record<string, SecretValue>).Authorization).parts, [{ text: "Bearer " }, { secret: "K" }]);
  });

  test("markdown: blocks, inline, tables, no raw HTML, anchors", () => {
    const html = markdown([
      "# Começar agora",
      "",
      "Texto com **negrito**, *itálico*, `código` e [link](/docs/x).",
      "",
      "- um",
      "- dois",
      "",
      "1. primeiro",
      "2. segundo",
      "",
      "> citação",
      "",
      "```js",
      "const a = '<b>';",
      "```",
      "",
      "| A | B |",
      "|---|:-:|",
      "| 1 | 2 |",
      "",
      "<script>alert(1)</script>",
      "",
      "[x](javascript:alert(1))",
      "",
      "# Começar agora",
    ].join("\n"));
    assert(html.includes('<h1 id="comecar-agora">'), html);
    assert(html.includes('<h1 id="comecar-agora-1">'), "duplicate headings get distinct ids");
    assert(html.includes("<strong>negrito</strong>") && html.includes("<em>itálico</em>") && html.includes("<code>código</code>"));
    assert(html.includes('<a href="/docs/x">link</a>'));
    assert(html.includes("<ul>\n<li>um</li>\n<li>dois</li>\n</ul>"), html);
    assert(html.includes("<ol>\n<li>primeiro</li>"));
    assert(html.includes("<blockquote>\n<p>citação</p>\n</blockquote>"));
    assert(html.includes('<pre><code class="language-js">const a = &#39;&#60;b&#62;&#39;;\n</code></pre>'));
    assert(html.includes('<th>A</th><th style="text-align:center">B</th>'));
    assert(!html.includes("<script>"), "raw HTML is escaped");
    assert(!html.includes("javascript:"), "unsafe links lose their address");
    assert.equal(headings("# A\n```\n# not\n```\n## B c").map((h) => `${h.level}${h.id}`), ["1a", "2b-c"]);
  });
}
