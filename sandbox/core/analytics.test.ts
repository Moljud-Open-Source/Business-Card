import { reserveTokens } from "./agent/limits.ts";
import type { Tests } from "../../deps/testing.ts";
import { type View, decodeCursor, encodeCursor, housekeeping, queryViews, record } from "./analytics.ts";
import { defineCustom } from "./extend.ts";
import { dayOf } from "./settings.ts";
import { kit } from "./testing/kit.ts";

const DAY = 86_400_000;
// Noon in São Paulo (UTC-3) on 2030-03-10, 11 and 12.
const T1 = Date.parse("2030-03-10T15:00:00Z");

function view(ts: number, path: string, extra: Partial<View> = {}): View {
  return {
    ts, route: path, path, ip: "203.0.113.1", method: "GET", status: 200, kind: "site", userAgent: "Mozilla/5.0",
    isBot: false, userEmail: null, referer: "", country: "BR", durationMs: 3, reason: "", ...extra,
  };
}

export default function ({ test, assert }: Tests) {
  test("raw views are paged by cursor across the daily databases, newest first, none repeated or lost", async () => {
    const { ctx } = await kit();
    let n = 0;
    for (let day = 0; day < 3; day++) for (let i = 0; i < 5; i++) await record(ctx, view(T1 + day * DAY + i * 1000, `/p${n++}`), "site.example");
    const filter = { from: T1 - DAY, to: T1 + 4 * DAY };
    const seen: string[] = [];
    let cursor = null;
    let pages = 0;
    do {
      const page = await queryViews(ctx, filter, cursor, 4);
      assert(page.rows.length <= 4);
      seen.push(...page.rows.map((row) => row.path));
      cursor = page.next ? decodeCursor(encodeCursor(page.next)) : null;
      pages++;
    } while (cursor && pages < 10);
    assert.equal(seen, Array.from({ length: 15 }, (_, i) => `/p${14 - i}`));
    assert.equal(pages, 4);
    const filtered = await queryViews(ctx, { ...filter, path: "/p7" }, null, 10);
    assert.equal(filtered.rows.map((row) => row.day), ["2030-03-11"]);
  });

  test("retention: past days get their distinct visitors saved, then days past the retention are destroyed", async () => {
    const { ctx, databases } = await kit();
    await ctx.settings.set("general", { timeZone: "America/Sao_Paulo", retentionDays: 2 }, "test");
    for (let day = 0; day < 4; day++) {
      await record(ctx, view(T1 + day * DAY, "/", { ip: "198.51.100.1" }), "site.example");
      await record(ctx, view(T1 + day * DAY + 1, "/", { ip: `198.51.100.${day + 2}` }), "site.example");
    }
    const now = T1 + 3 * DAY;
    const result = await housekeeping(ctx, now);
    assert.equal(result.counted, ["2030-03-10", "2030-03-11", "2030-03-12"]);
    assert.equal(result.destroyed, ["2030-03-10", "2030-03-11"]);
    assert(!databases.ids().includes("views-2030-03-10"), "the raw day is gone");
    assert(databases.ids().includes("views-2030-03-12"));
    const uniques = await ctx.stores.stats.query("SELECT day, visitors FROM uniques WHERE route = '' ORDER BY day");
    assert.equal(uniques, [{ day: "2030-03-10", visitors: 2 }, { day: "2030-03-11", visitors: 2 }, { day: "2030-03-12", visitors: 2 }]);
    const [{ views }] = await ctx.stores.stats.query<{ views: number }>("SELECT SUM(views) AS views FROM hourly");
    assert.equal(views, 8, "the aggregates stay");
    assert.equal((await housekeeping(ctx, now)).counted, [], "a second run has nothing to do");
  });

  test("every request is a view: 404, 500, 429, /api, /admin and robots, with status, kind and is_bot", async () => {
    const app = await kit({
      custom: defineCustom({ routes: ({ route }) => route("GET", "/boom", () => { throw new Error("boom"); }) }),
    });
    await app.ctx.settings.set("agent", { ...(await app.ctx.settings.get("agent")), enabled: true, ipDailyTokens: 1 }, "test");
    await reserveTokens(app.ctx, "203.0.113.7", 1);
    await app.fetch("/nothing-here");
    await app.fetch("/boom");
    await app.fetch("/api/nothing");
    await app.fetch("/admin");
    await app.fetch("/nothing-here", { headers: { "User-Agent": "Googlebot/2.1 (+http://www.google.com/bot.html)" } });
    await app.fetch("/api/agent", { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: "oi" }] }) });
    const today = dayOf(Date.now(), "America/Sao_Paulo");
    const rows = await app.ctx.stores.views(today).query<Record<string, unknown>>("SELECT path, status, kind, is_bot, reason FROM views ORDER BY id");
    assert.equal(rows, [
      { path: "/nothing-here", status: 404, kind: "site", is_bot: 0, reason: "" },
      { path: "/boom", status: 500, kind: "site", is_bot: 0, reason: "exception" },
      { path: "/api/nothing", status: 404, kind: "api", is_bot: 0, reason: "" },
      { path: "/admin", status: 503, kind: "admin", is_bot: 0, reason: "" },
      { path: "/nothing-here", status: 404, kind: "site", is_bot: 1, reason: "" },
      { path: "/api/agent", status: 429, kind: "api", is_bot: 0, reason: "token_limit" },
    ]);
    const [{ views }] = await app.ctx.stores.stats.query<{ views: number }>("SELECT SUM(views) AS views FROM hourly");
    assert.equal(views, 6);
  });
}
