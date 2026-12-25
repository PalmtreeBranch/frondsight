import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { at, insert, makeSite, reset, sql, stop } from "./helpers.ts";
import { came, NOW, site, world, ZONE } from "./totals-days.ts";

const { dropOldData } = await import("../lib/core/scheduler.ts"), { applyRules, saveRules } = await import("../lib/core/rules.ts"), { renameCampaign } = await import("../lib/spend.ts");
const { makeAhead } = await import("../lib/history/totals.ts"), { breakdown, webOverview } = await import("../lib/query/web.ts"), { periodOf } = await import("../lib/query/period.ts"), { fitWithout } = await import("../lib/query/nothing.ts");
const { toldBy } = await import("../lib/history/read.ts"), { forPrograms, linesOf } = await import("../lib/history/words.ts"), { sharedOverview, sharedList } = await import("../lib/share/overview.ts"), { shareView } = await import("../lib/share/view.ts");
type Key = import("../lib/query/web.ts").BreakdownKey;
type Rule = Parameters<typeof saveRules>[1][number];

beforeEach(async () => { await reset(); });
afterAll(stop);

/** The visits of every day before the last two weeks go, and their totals stay. */
const go = async () => { await sql("update frondsight.sites set retention_months = 1"); await dropOldData(await site(), NOW); };
const far = async () => { while (await makeAhead("s1", NOW)); };
const long = async (over: Record<string, string> = {}) => periodOf(await site(), { from: "2026-09-01", to: "2026-12-23", versus: "none", ...over }, NOW), october = async () => periodOf(await site(), { from: "2026-10-01", to: "2026-10-31", versus: "none" }, NOW);
const list = async (key: Key, range = long(), filters = {}) => Object.fromEntries((await breakdown(await site(), await range, key, filters, 1_000)).map(({ value, visitors }) => [value, visitors]));
const rules = async (...all: Rule[]) => { await saveRules("s1", all); await applyRules("s1"); };

describe("old totals after somebody changes their mind", () => {
  const partner: Rule = { field: "landing_path", op: "starts", value: "/partners", channel: "Partner" }, news: Rule = { field: "utm_source", op: "is", value: "news", channel: "Newsletter" };
  const some = async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 24 });
    for (const day of ["2026-10-05", "2026-12-15"]) { await came(`${day}T10:00:00Z`, {}, ["/partners/acme", "/"]); await came(`${day}T11:00:00Z`); await came(`${day}T12:00:00Z`, { utm_source: "news", channel: "Email", auto_channel: "Email" }); }
  };
  it("keep the channel that the first page gave them, for as long as there is such a rule", async () => {
    await some(); await rules(partner); await go(); expect(await sql("select id from frondsight.sessions")).toHaveLength(3);
    const both = { Direct: 2, Email: 2, Partner: 2 }; expect(await list("channel")).toEqual(both);
    await rules(partner, news); expect(await list("channel")).toEqual({ Direct: 2, Newsletter: 2, Partner: 2 });
    await rules(news, partner); expect(await list("channel")).toEqual({ Direct: 2, Newsletter: 2, Partner: 2 });
    await rules({ ...partner, channel: "Friends" }); expect(await list("channel")).toEqual({ Direct: 2, Email: 2, Friends: 2 });
    await rules(); expect(await list("channel")).toEqual({ Direct: 4, Email: 2 });
  });
  it("say the same as the visits when the totals were only made ahead", async () => {
    await some(); await far(); await rules(partner, news);
    expect(await list("channel")).toEqual({ Direct: 2, Newsletter: 2, Partner: 2 });
    await far(); expect(await list("channel")).toEqual({ Direct: 2, Newsletter: 2, Partner: 2 });
  });
  it("call a campaign what it is called now, when the links had only its number", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 24 }); const ad = { utm_source: "google", utm_campaign: "21837465910", campaign_id: "21837465910", auto_campaign: true, channel: "Paid Search", auto_channel: "Paid Search" };
    for (const day of ["2026-10-05", "2026-12-01", "2026-12-15"]) { await came(`${day}T10:00:00Z`, ad); await came(`${day}T11:00:00Z`, { utm_source: "news", utm_campaign: "may" }); }
    await go(); await far(); expect(await list("utm_campaign")).toEqual({ "21837465910": 3, may: 3 });
    await rules({ field: "utm_campaign", op: "is", value: "winter", channel: "Winter" });
    await renameCampaign("s1", "21837465910", "winter"); await applyRules("s1");
    expect(await list("utm_campaign")).toEqual({ winter: 3, may: 3 }); expect(await list("channel")).toEqual({ Winter: 3, Direct: 3 });
  });
});

describe("a question that nothing fits", () => {
  it("counts the days that have only totals", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 24 }); await world("2026-10-05", 6); await go();
    const s = await site(), period = await october(), all = (await webOverview(s, period)).totals.visitors, swedes = (await webOverview(s, period, { country: "SE" })).totals.visitors;
    expect(all).toBeGreaterThan(swedes); expect(await fitWithout(s, period, { country: "FR" }, "visitors", { sums: true })).toEqual({ all: 0, without: { name: "country", count: all }, some: true });
    const phones = (await webOverview(s, period, { device: "Mobile" })).totals.visitors; expect(await fitWithout(s, period, { country: "FR", device: "Mobile" }, "visitors", { sums: true })).toEqual({ all: 0, without: { name: "country", count: phones }, some: true });
    // A page of single visits would be as empty without the filter, and still nobody may say that nobody came.
    expect(await fitWithout(s, period, { country: "FR" }, "visitors")).toEqual({ all: 0, without: null, some: true });
  });
});

describe("a filter that totals cannot follow everywhere", () => {
  const days = async (first: string, n: number, visits: number, over: Record<string, unknown> = {}) => { for (let day = 0; day < n; day++) for (let i = 0; i < visits; i++) await came(new Date(at(`${first}T08:00:00Z`).getTime() + day * 86_400_000 + i * 60_000), over); };
  const said = async (filters: Record<string, string>) => { const told = await toldBy(await site(), await october(), { filters }); return { lines: linesOf({ now: told, was: null, filters, per: "day" }).map(({ text }) => text).slice(1), ...forPrograms(told) }; };
  it("says of how many visitors nobody knows the country, because their day was a quiet one", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 24 }); await days("2026-10-05", 4, 9, { country: "SE" }); await days("2026-10-12", 1, 12, { country: "SE" }); await days("2026-10-13", 1, 12, { country: "NO" }); await go();
    expect((await webOverview(await site(), await october(), { country: "SE" })).totals.visitors).toBe(12); expect(await list("country", october())).toEqual({ "(others)": 36, SE: 12, NO: 12 });
    // Those 36, and not the Norwegians, whose day has a row for everybody.
    expect(await said({ country: "SE" })).toMatchObject({ notPlaced: 48 - 12 + 12 - 12, lines: ["The totals do not know the country of 36 visitors, so these numbers can be off by that many. It is not kept for days with fewer than ten visitors, and what is small has no row of its own."] });
    expect((await said({ "country.not": "SE" })).notPlaced).toBe(36); expect((await said({ channel: "Direct" })).notPlaced).toBeUndefined(); expect((await said({})).notPlaced).toBeUndefined();
    expect((await said({ country: "SE", channel: "Direct" })).notPlaced).toBeUndefined();
  });
  it("shows a shared page of days that have only totals, unless too few fit on every one of them", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 24 }); await days("2026-10-05", 2, 12, { country: "SE" }); await days("2026-10-07", 9, 1, { country: "NO" }); await days("2026-10-05", 2, 4, { country: "NO" }); await go();
    const shows = ["web", "filter"], it = { site: await site(), id: "a", shows, view: shareView(shows), viewer: shareView(shows) } as any, cards = [{ tabs: [{ key: "country" }] }] as any, ask = async (country: string) => sharedOverview({ ...it, id: country }, await october(), cards, { country });
    expect(await ask("SE")).toMatchObject({ any: true, board: { totals: { visitors: 24 } } }); expect((await ask("SE") as any).few).toBeUndefined(); expect(await sharedList(it, await october(), "country", { country: "SE" }, 10)).toMatchObject([{ value: "SE", visitors: 24 }, {}, {}]);
    expect(await ask("NO")).toEqual({ any: true, few: true }); expect(await sharedList(it, await october(), "country", { country: "NO" }, 10)).toEqual([]);
  });
});
