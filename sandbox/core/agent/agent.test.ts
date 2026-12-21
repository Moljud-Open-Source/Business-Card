import type { Tests } from "../../../deps/testing.ts";
import { encrypt } from "../crypto.ts";
import type { Ctx } from "../context.ts";
import { addBlock, inCidr, issueSession, parseCidr, validSession } from "./abuse.ts";
import { buildUrl, callApi, privateHost, saveApi, validateApi } from "./apis.ts";
import { reserveTokens } from "./limits.ts";
import { converse, trimHistory } from "./routes.ts";
import { TEST_MASTER_KEY, kit } from "../testing/kit.ts";

const SECRETS = { MASTER_KEY: TEST_MASTER_KEY };
const ANTHROPIC = "https://anthropic.test";
const OPENAI = "https://openai.test/v1";

const anthropicText = (text: string) => Response.json({ content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 12, output_tokens: 4 } });

async function withModels(ctx: Ctx, options: { enabled?: boolean } = {}) {
  const agent = await ctx.settings.get("agent");
  agent.enabled = options.enabled ?? true;
  agent.primary = { provider: "openai", baseUrl: OPENAI, model: "primary-model", key: await encrypt(ctx.secrets, "sk-primary-secret-0001"), keyLast4: "0001", maxTokens: 100, timeoutMs: 5000 };
  agent.fallback = { provider: "anthropic", baseUrl: ANTHROPIC, model: "claude-opus-5-5", key: await encrypt(ctx.secrets, "sk-fallback-secret-0002"), keyLast4: "0002", maxTokens: 100, timeoutMs: 5000 };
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
      secrets: SECRETS,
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

  test("the history sent to the model is the last messages that fit, starting with a question", () => {
    const messages = [
      { role: "user" as const, content: "a".repeat(50) }, { role: "assistant" as const, content: "b".repeat(50) },
      { role: "user" as const, content: "c".repeat(50) }, { role: "assistant" as const, content: "d".repeat(50) }, { role: "user" as const, content: "e" },
    ];
    assert.equal(trimHistory(messages, 20, 120).map((message) => message.content[0]), ["c", "d", "e"]);
    assert.equal(trimHistory(messages, 2, 10_000).map((message) => message.content[0]), ["e"]);
  });

  test("anti-abuse: session token, address binding, expiry, rate limit, origins, blocks and sizes", async () => {
    let verified = 0;
    const app = await kit({
      secrets: SECRETS,
      http: async (request) => {
        if (request.url.startsWith("https://challenges.cloudflare.com/")) {
          verified++;
          const body = new URLSearchParams(await request.text());
          return Response.json({ success: body.get("response") === "good-answer" });
        }
        return anthropicText("Resposta");
      },
    });
    await withModels(app.ctx);
    const agent = await app.ctx.settings.get("agent");
    agent.primary = agent.fallback;
    await app.ctx.settings.set("agent", agent, "test");
    const abuse = await app.ctx.settings.get("abuse");
    abuse.turnstileSecret = await encrypt(app.ctx.secrets, "turnstile-secret");
    abuse.perMinute = 4;
    abuse.origins = ["https://partner.example"];
    await app.ctx.settings.set("abuse", abuse, "test");

    const ask = (token: string | null, ip = "203.0.113.7", extra: RequestInit & { origin?: string } = {}) => app.fetch("/api/agent", {
      method: "POST", ip, ...extra,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(extra.headers as Record<string, string> | undefined) },
      body: extra.body ?? JSON.stringify({ messages: [{ role: "user", content: "Oi" }] }),
    });
    assert.equal((await ask(null)).status, 401, "no session token");
    const refused = await app.fetch("/api/agent/session", { method: "POST", body: JSON.stringify({ turnstile: "bad" }) });
    assert.equal(refused.status, 401);
    const session = await app.fetch("/api/agent/session", { method: "POST", body: JSON.stringify({ turnstile: "good-answer" }) });
    assert.equal(session.status, 200);
    const { token } = (await session.json()) as { token: string };
    assert.equal(verified, 2);

    assert.equal((await ask(token, "198.51.100.99")).status, 401, "a token from another address");
    assert(!(await validSession(app.ctx, token, "203.0.113.7", Date.now() + 31 * 60_000)), "an expired token");
    const answer = await ask(token);
    assert.equal(answer.status, 200);
    assert.equal(answer.headers.get("Content-Type"), "text/event-stream; charset=utf-8");
    assert((await answer.text()).includes('event: text\ndata: {"text":"Resposta"}'));
    assert.equal((await ask(token)).status, 200);
    const limited = await ask(token);
    assert.equal(limited.status, 429, "the fifth request of the minute (session included)");
    assert(Number(limited.headers.get("Retry-After")) > 0);

    const other = await issueSession(app.ctx, "198.51.100.5", 30);
    const foreign = await ask(other.token, "198.51.100.5", { headers: { Origin: "https://evil.example" } });
    assert.equal(foreign.status, 403);
    assert.equal(foreign.headers.get("Access-Control-Allow-Origin"), null);
    const partner = await app.fetch("/api/agent", { method: "OPTIONS", ip: "198.51.100.5", headers: { Origin: "https://partner.example" } });
    assert.equal(partner.headers.get("Access-Control-Allow-Origin"), "https://partner.example");
    const tooLong = await ask(other.token, "198.51.100.5", { body: JSON.stringify({ messages: [{ role: "user", content: "x".repeat(5000) }] }) });
    assert.equal(tooLong.status, 413);
    await addBlock(app.ctx, "198.51.100.0/24", "test", null, "test");
    assert.equal((await ask(other.token, "198.51.100.5")).status, 403, "a blocked range");
  });

  test("addresses and ranges, IPv4 and IPv6", () => {
    assert(inCidr("203.0.113.9", "203.0.113.0/24"));
    assert(!inCidr("203.0.114.9", "203.0.113.0/24"));
    assert(inCidr("2001:db8::1", "2001:db8::/32"));
    assert(!inCidr("2001:db9::1", "2001:db8::/32"));
    assert(inCidr("::ffff:203.0.113.9", "::ffff:203.0.113.0/120"));
    assert(inCidr("203.0.113.9", "203.0.113.9"));
    for (const bad of ["203.0.113.0/33", "300.1.1.1", "2001:db8::/129", "abc", "1.2.3.4/x", ""]) assert.equal(parseCidr(bad), null, bad);
  });

  test("agent APIs: only registered and active, safe paths, no private hosts, GET unless writing is allowed, answers cut", async () => {
    const calls: string[] = [];
    const { ctx } = await kit({
      secrets: SECRETS,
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

  test("agent APIs send secrets only to their hosts and never show them", async () => {
    const { ctx } = await kit({ secrets: SECRETS, http: async (request) => new Response(`echo ${request.headers.get("x-key")}`) });
    const { createSecret } = await import("../template-secrets.ts");
    await createSecret(ctx, { name: "WEATHER_KEY", value: "wk-very-secret-9999", description: "", hosts: "api.weather.test" }, "test");
    await saveApi(ctx, api({ headers: '{"X-Key": "{secret:WEATHER_KEY}"}' }), "test", true);
    await saveApi(ctx, api({ name: "other", baseUrl: "https://other.test/", headers: '{"X-Key": "{secret:WEATHER_KEY}"}', paths: "[]" }), "test", true);
    const ok = await callApi(ctx, { name: "weather", path: "/cities/rio" }, new Map(), false);
    assert.equal(ok.body, "echo [secret]");
    const refused = await callApi(ctx, { name: "other" }, new Map(), false);
    assert.equal(refused.error, "the api is not configured (secret WEATHER_KEY may not go to other.test)");
  });
}
