import type { Tests } from "../../../deps/testing.ts";
import type { Ctx } from "../context.ts";
import { buildUrl, callApi, privateHost, saveApi, validateApi } from "./apis.ts";
import { reserveTokens } from "./limits.ts";
import { converse, trimHistory } from "./routes.ts";
import { CHANCELA_SECRETS, type People, chancelaAnswer, kit, session } from "../testing/kit.ts";

const ANTHROPIC = "https://anthropic.test";
const OPENAI = "https://openai.test/v1";

const anthropicText = (text: string) => Response.json({ content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 12, output_tokens: 4 } });

async function withModels(ctx: Ctx, options: { enabled?: boolean } = {}) {
  const agent = await ctx.settings.get("agent");
  agent.enabled = options.enabled ?? true;
  agent.primary = { provider: "openai", baseUrl: OPENAI, model: "primary-model", key: "sk-primary-secret-0001", keyLast4: "0001", maxTokens: 100, timeoutMs: 5000 };
  agent.fallback = { provider: "anthropic", baseUrl: ANTHROPIC, model: "claude-opus-5-5", key: "sk-fallback-secret-0002", keyLast4: "0002", maxTokens: 100, timeoutMs: 5000 };
  await ctx.settings.set("agent", agent, "test");
}

function api(overrides: Record<string, unknown> = {}) {
  const made = validateApi({
    name: "weather", description: "The weather", method: "GET", baseUrl: "https://api.weather.test/v1",
    paths: '["/cities/{city}"]', params: '[{"name": "units", "description": "metric or imperial"}]', fixed: "{}", headers: "{}",
    timeoutMs: 5000, maxBytes: 100, maxCalls: 2, cacheTtl: 0, active: true, allowWrite: false, ...overrides,
  } as Parameters<typeof validateApi>[0]);
  if (typeof made === "string") throw new Error(made);
  return made;
}

export default function ({ test, assert }: Tests) {
  test("token limits hold under concurrent calls: per address and for everyone", async () => {
    const { ctx } = await kit();
    await ctx.settings.set("agent", { ...(await ctx.settings.get("agent")), ipDailyTokens: 1000, dailyTokens: 3000 }, "test");
    const one = await Promise.all(Array.from({ length: 30 }, () => reserveTokens(ctx, "198.51.100.1", 100)));
    assert.equal(one.filter((result) => "tokens" in result).length, 10);
    assert.equal(one.find((result) => !("tokens" in result)), { limit: "ip", retryAfter: (one.find((result) => !("tokens" in result)) as { retryAfter: number }).retryAfter });
    const many = await Promise.all(Array.from({ length: 60 }, (_, i) => reserveTokens(ctx, `198.51.100.${10 + (i % 6)}`, 100)));
    assert.equal(many.filter((result) => "tokens" in result).length, 20, "the global limit leaves 2000 after the first address");
    const [{ tokens }] = await ctx.stores.usage.query<{ tokens: number }>("SELECT tokens FROM tokens WHERE key = '*'");
    assert.equal(tokens, 3000);
  });

  test("the fallback model answers when the primary fails, and keys never reach the visitor", async () => {
    const seen: string[] = [];
    const { ctx } = await kit({
      http: async (request) => {
        seen.push(`${request.url} ${request.headers.get("authorization") ?? request.headers.get("x-api-key")}`);
        if (request.url.startsWith(OPENAI)) return new Response("overloaded", { status: 503 });
        return anthropicText("Olá! Posso ajudar.");
      },
    });
    await withModels(ctx);
    const events: [string, unknown][] = [];
    await converse(ctx, await ctx.settings.get("agent"), "203.0.113.1", "pt-BR", [{ role: "user", content: "Oi" }], async (event, data) => void events.push([event, data]), false);
    assert.equal(events.map(([event]) => event), ["status", "text", "done"]);
    assert.equal(events[1], ["text", { text: "Olá! Posso ajudar." }]);
    assert.equal(seen, [`${OPENAI}/chat/completions Bearer sk-primary-secret-0001`, `${ANTHROPIC}/v1/messages sk-fallback-secret-0002`]);
    assert(!JSON.stringify(events).includes("sk-"), "no key in the events");
    const [{ tokens }] = await ctx.stores.usage.query<{ tokens: number }>("SELECT tokens FROM tokens WHERE key = '*'");
    assert.equal(tokens, 16, "the failed call gave its reservation back; the answer was settled to its real usage");
  });

  test("testing a model uses the values typed, saves nothing, never shows the key and needs writeAll", async () => {
    const people: People = {
      "writer-session-token-0001": { email: "writer@example.com", props: { readAll: true, writeAll: true } },
      "reader-session-token-0001": { email: "reader@example.com", props: { readAll: true } },
    };
    const keys: (string | null)[] = [];
    let tools = 0;
    const app = await kit({
      secrets: CHANCELA_SECRETS,
      http: async (request) => {
        const chancela = await chancelaAnswer(people, request);
        if (chancela) return chancela;
        const key = request.headers.get("x-api-key");
        keys.push(key);
        tools = ((await request.json()) as { tools: unknown[] }).tools.length;
        return key === "sk-bad-key-0009" ? new Response(`invalid key ${key}`, { status: 401 }) : anthropicText("Olá <b>editor</b>");
      },
    });
    await withModels(app.ctx);
    const before = await app.ctx.settings.get("agent");
    const run = (who: string, key: string, baseUrl = ANTHROPIC) => app.fetch("/admin/agent/models/test", {
      method: "POST",
      headers: { Cookie: session(who), "Content-Type": "application/x-www-form-urlencoded", Origin: "https://site.example" },
      body: new URLSearchParams({ which: "fallback", provider: "anthropic", baseUrl, model: "typed-model", key }).toString(),
    });
    const good = await (await run("writer-session-token-0001", "sk-typed-key-0003")).text();
    assert(good.includes('data-test-result><p class="flash ok"') && good.includes("editor") && !good.includes("<b>editor"), "the answer, escaped");
    assert(tools > 0, "the agent's tools go along");
    assert((await (await run("writer-session-token-0001", "")).text()).includes("flash ok"), "a blank key uses the saved one");
    const bad = await (await run("writer-session-token-0001", "sk-bad-key-0009")).text();
    assert(bad.includes('data-test-result><p class="flash error"') && bad.includes("status 401") && !bad.includes("sk-bad-key-0009"));
    assert((await (await run("writer-session-token-0001", "x", "http://plain.test")).text()).includes("flash error"));
    assert.equal((await run("reader-session-token-0001", "x")).status, 403);
    assert.equal(keys, ["sk-typed-key-0003", "sk-fallback-secret-0002", "sk-bad-key-0009"]);
    assert.equal(await app.ctx.settings.get("agent"), before, "nothing was saved");

    // The agent's area: one menu item, a tab per page, and each form changes only its own fields.
    for (const tab of ["", "/models", "/limits", "/messages", "/apis"]) {
      const response = await app.fetch(`/admin/agent${tab}`, { headers: { Cookie: session("reader-session-token-0001") } });
      const html = await response.text();
      assert.equal(response.status, 200, tab);
      assert(html.includes(`<nav class="tabs"`) && html.includes(`<a href="/admin/agent${tab}" aria-current="page">`), `the tab of /admin/agent${tab}`);
    }
    const save = (path: string, body: Record<string, string>) => app.fetch(path, {
      method: "POST", headers: { Cookie: session("writer-session-token-0001"), "Content-Type": "application/x-www-form-urlencoded", Origin: "https://site.example" }, body: new URLSearchParams(body).toString(),
    });
    assert.equal((await save("/admin/agent/limits", { dailyTokens: "77", ipDailyTokens: "" })).headers.get("Location"), "/admin/agent/limits?ok=saved");
    assert.equal((await save("/admin/agent/messages", { msg_limit_en: "Later" })).status, 303);
    assert.equal(await app.ctx.settings.get("agent"), { ...before, dailyTokens: 77, messages: { limit: { en: "Later" }, disabled: {} } });
    assert.equal((await save("/admin/agent", {})).status, 303);
    assert.equal(await app.ctx.settings.get("agent"), { ...before, enabled: false, dailyTokens: 77, messages: { limit: { en: "Later" }, disabled: {} } });
  });

  test("the history sent to the model is the last messages that fit, starting with a question", () => {
    const messages = [
      { role: "user" as const, content: "a".repeat(50) }, { role: "assistant" as const, content: "b".repeat(50) },
      { role: "user" as const, content: "c".repeat(50) }, { role: "assistant" as const, content: "d".repeat(50) }, { role: "user" as const, content: "e" },
    ];
    assert.equal(trimHistory(messages, 20, 120).map((message) => message.content[0]), ["c", "d", "e"]);
    assert.equal(trimHistory(messages, 2, 10_000).map((message) => message.content[0]), ["e"]);
  });

  test("a question is answered with no session; refused when the agent is off, unreadable, too large or over the limit", async () => {
    const app = await kit({ http: async () => anthropicText("Resposta") });
    await withModels(app.ctx);
    const agent = await app.ctx.settings.get("agent");
    agent.primary = agent.fallback;
    await app.ctx.settings.set("agent", agent, "test");
    const ask = (content: unknown = "Oi") => app.fetch("/api/agent", { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content }] }) });
    const answer = await ask();
    assert.equal([answer.status, answer.headers.get("Content-Type")], [200, "text/event-stream; charset=utf-8"]);
    assert((await answer.text()).includes('event: text\ndata: {"text":"Resposta"}'));
    assert.equal((await ask(1)).status, 400);
    assert.equal((await ask("x".repeat(200_001))).status, 413);
    await app.ctx.settings.set("agent", { ...agent, ipDailyTokens: 1 }, "test");
    const limited = await ask();
    assert.equal(limited.status, 429);
    assert(Number(limited.headers.get("Retry-After")) > 0);
    await app.ctx.settings.set("agent", { ...agent, enabled: false }, "test");
    assert.equal((await ask()).status, 503);
  });

  test("agent APIs: only registered and active, safe paths, no private hosts, GET unless writing is allowed, answers cut", async () => {
    const calls: string[] = [];
    const { ctx } = await kit({
      http: async (request) => {
        calls.push(request.url);
        const url = new URL(request.url);
        if (url.pathname.endsWith("/away")) return new Response(null, { status: 302, headers: { Location: "https://elsewhere.test/steal" } });
        if (url.pathname.endsWith("/moved")) return new Response(null, { status: 301, headers: { Location: "/v1/cities/rio" } });
        return new Response("x".repeat(500), { headers: { "Content-Type": "text/plain" } });
      },
    });
    await saveApi(ctx, api(), "test", true);
    await saveApi(ctx, { ...api({ name: "off" }), active: false }, "test", true);
    await saveApi(ctx, api({ name: "internal", baseUrl: "http://10.0.0.5/api" }), "test", true);
    const counts = new Map<string, number>();
    const call = (input: Record<string, unknown>) => callApi(ctx, input, counts, false);

    assert.equal((await call({ name: "nope" })).ok, false);
    assert.equal((await call({ name: "off" })).error, 'unknown api "off"');
    for (const path of ["/cities/../admin", "/cities/a/b", "https://evil.test/", "/cities/x?y=1", "/cities/%2e%2e", "/other"]) {
      assert.equal(typeof buildUrl(api(), { path }), "string", path);
    }
    assert.equal(typeof buildUrl(api(), { params: { token: "x" } }), "string", "unknown parameter");
    assert.equal(String(buildUrl(api(), { path: "/cities/sao-paulo", params: { units: "metric" } })), "https://api.weather.test/v1/cities/sao-paulo?units=metric");

    const cut = await call({ name: "weather", path: "/cities/rio" });
    assert.equal([cut.ok, cut.truncated, cut.body?.length], [true, true, 100]);
    assert.equal((await call({ name: "weather", path: "/cities/away" })).ok, false, "max calls per question");
    counts.clear();
    const away = await call({ name: "weather", path: "/cities/away" });
    assert.equal(away.error, "the api redirected to another host; not followed");
    assert(!calls.some((url) => url.includes("elsewhere.test")));
    const moved = await call({ name: "weather", path: "/cities/moved" });
    assert.equal(moved.ok, true, "a redirect on the same host is followed");
    assert.equal((await call({ name: "internal" })).error, "the address of this api is private");
    assert(privateHost("127.0.0.1") && privateHost("localhost") && privateHost("[::1]") && privateHost("192.168.0.1") && privateHost("169.254.169.254"));
    assert(!privateHost("api.weather.test") && !privateHost("8.8.8.8"));
    assert.equal(validateApi({ ...api(), method: "POST", baseUrl: "https://a.test", paths: "[]", params: "[]", fixed: "{}", headers: "{}" } as never), "API_METHOD_INVALID");
    assert.equal(typeof validateApi({ ...api(), method: "POST", allowWrite: true, baseUrl: "https://a.test", paths: "[]", params: "[]", fixed: "{}", headers: "{}" } as never), "object");
  });

  test("agent APIs: variables fill the address, headers and fixed parameters; keys never come back", async () => {
    const seen: string[] = [];
    const { ctx } = await kit({
      http: async (request) => {
        seen.push(`${request.url} ${request.headers.get("x-key")}`);
        return new Response(`echo ${request.headers.get("x-key")} ${request.url}`);
      },
    });
    const call = (name: string, path?: string) => callApi(ctx, { name, path }, new Map(), false);
    await saveApi(ctx, api({ baseUrl: "{{ env.API_URL }}/v1", headers: '{"X-Key": "{{env.WEATHER_KEY}}"}', fixed: '{"city": "{{ env.CITY }}"}', maxBytes: 1000, cacheTtl: 60 }), "test", true);
    assert.equal((await call("weather", "/cities/rio")).error, "the api is not configured (missing variable: API_URL, WEATHER_KEY, CITY)");
    const set = (name: string, value: string) => ctx.env.create({ name, value, description: "" }, "test");
    await set("API_URL", "https://api.weather.test");
    await set("WEATHER_KEY", "wk-very-secret-9999");
    await set("CITY", "rio");
    assert.equal((await call("weather", "/cities/rio")).body, "echo [hidden] https://api.weather.test/v1/cities/rio?city=rio", "ordinary values stay in the answer");
    assert.equal(seen, ["https://api.weather.test/v1/cities/rio?city=rio wk-very-secret-9999"]);
    assert.equal((await call("weather", "/cities/rio")).cached, true);
    await ctx.env.update("WEATHER_KEY", { value: "wk-another-secret-1", description: "" }, "test");
    assert.equal((await call("weather", "/cities/rio")).cached, undefined, "a new key does not get the old key's answer");

    // What a variable holds is checked in the call: private addresses and values that are no address are refused.
    await ctx.env.update("API_URL", { value: "http://169.254.169.254", description: "" }, "test");
    assert.equal((await call("weather", "/cities/rio")).error, "the address of this api is private");
    await ctx.env.update("API_URL", { value: "api.weather.test", description: "" }, "test");
    assert.equal((await call("weather", "/cities/rio")).error, "the api is not configured (its address is not valid)");
    await ctx.env.update("WEATHER_KEY", { value: "chave-🔑", description: "" }, "test");
    await ctx.env.update("API_URL", { value: "https://api.weather.test", description: "" }, "test");
    assert.equal((await call("weather", "/cities/rio")).error, "the api is not configured (the header X-Key has characters that cannot be sent)");
    const address = (baseUrl: string) => {
      try {
        return api({ baseUrl }).baseUrl;
      } catch (error) {
        return (error as Error).message;
      }
    };
    assert.equal([address("https://a.test/{{ env.X }}/b"), address("https://a.test/{{ nope }}"), address("{{ env.X }}@x")], ["https://a.test/{{ env.X }}/b", "API_URL_INVALID", "API_URL_INVALID"]);
  });
}
