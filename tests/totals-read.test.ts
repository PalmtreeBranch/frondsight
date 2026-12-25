import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Site } from "../lib/core/sites.ts";
import { resolveRange } from "../lib/query/range.ts";
import { at, insert, makeSite, reset, sql, stop } from "./helpers.ts";

const { dropOldData } = await import("../lib/core/scheduler.ts"), { siteById, forgetSite } = await import("../lib/core/sites.ts");
const { makeAhead } = await import("../lib/history/totals.ts"), { breakdown, webOverview } = await import("../lib/query/web.ts"), { visitorsBy } = await import("../lib/query/returning.ts");
const { aheadTo, LONG, toldBy } = await import("../lib/history/read.ts"), { gapsOf, linesOf, missingText, turnPoints, undrawnPoints } = await import("../lib/history/words.ts"), { boardOf } = await import("../lib/query/board.ts"), { outcomes, ratedOf } = await import("../lib/query/outcomes.ts"), { periodOf } = await import("../lib/query/period.ts"), { reports } = await import("../lib/reports/registry.ts");
type Key = import("../lib/query/web.ts").BreakdownKey;

const NOW = at("2026-12-23T12:00:00Z"), ZONE = "Europe/Stockholm", MEMBER = { kind: "member" as const, accounts: true };
const LISTS: Key[] = ["channel", "referrer", "utm_campaign", "entry", "exit", "country", "device", "browser", "os", "page", "event"];
beforeEach(async () => { await reset(); });
afterAll(stop);

/** The same chance every time. */
const dice = (seed: number) => () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648; };
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let visit = 0;
/** One visit with its pages, and events as names: those that begin with "+" were told by a server about its account. */
async function came(when: string | Date, over: Record<string, unknown> = {}, pages = ["/"], events: string[] = [], minutes = 5) {
  const n = ++visit, begin = new Date(when), id = uuid(n), visitor = (over.visitor_id as string) ?? `v${n}`, end = new Date(begin.getTime() + minutes * 60_000);
  await insert("sessions", { site_id: "s1", id, visitor_id: visitor, started_at: begin, last_at: end, pageviews: pages.length, custom_events: events.filter(name => name[0] !== "+").length, entry_path: pages[0], exit_path: pages.at(-1), channel: "Direct", auto_channel: "Direct", country: "SE", device: "Desktop", browser: "Firefox", os: "Linux", ...over });
  for (const [i, path] of pages.entries()) await insert("events", { site_id: "s1", ts: new Date(begin.getTime() + (i * minutes * 60_000) / pages.length), name: "$pageview", source: "browser", path, session_id: id, visitor_id: visitor, user_id: over.user_id, account_id: over.account_id });
  for (const name of events) await insert("events", { site_id: "s1", ts: end, name: name.replace("+", ""), ...(name[0] === "+" ? { source: "server", account_id: over.account_id } : { source: "browser", session_id: id, visitor_id: visitor, user_id: over.user_id, account_id: over.account_id }) });
  return id;
}
/** Some days with visits of every kind: people who come twice, who sign in, several pages, over midnight, an account that is left out. */
async function world(first = "2026-10-20", days = 12, visits = 24) {
  const roll = dice(11), one = <T>(list: T[]) => list[Math.floor(roll() * list.length)];
  for (const [id, excluded] of [["acme", false], ["ours", true]] as const) { await insert("accounts", { site_id: "s1", id, excluded }); await insert("users", { site_id: "s1", id: `u-${id}`, account_id: id }); }
  for (let day = 0; day < days; day++) for (let i = 0; i < (day % 5 === 3 ? 6 : visits); i++) {
    const start = new Date(at(`${first}T00:00:00Z`).getTime() + day * 86_400_000 + roll() * 86_400_000), who = roll(), source = one([{ channel: "Direct", auto_channel: "Direct" }, { channel: "Organic Search", auto_channel: "Organic Search", referrer_host: "google.com" }, { channel: "Referral", auto_channel: "Referral", referrer_host: "news.example.com" }, { channel: "Email", auto_channel: "Email", utm_source: "news", utm_medium: "email", utm_campaign: one(["may", "june"]) }]);
    const account = who < 0.15 ? { account_id: "acme", user_id: "u-acme" } : who < 0.2 ? { account_id: "ours", user_id: "u-ours" } : {};
    await came(start, { visitor_id: `v${day}-${Math.floor(roll() * visits * 0.8)}`, ...source, ...account, country: one(["SE", "NO", null]), device: one(["Desktop", "Mobile"]), browser: one(["Firefox", "Safari"]), os: one(["Linux", "iOS"]) }, Array.from({ length: 1 + Math.floor(roll() * 3) }, () => one(["/", "/pricing", "/docs"])),
      [...(roll() < 0.3 ? ["clicked"] : []), ...(roll() < 0.1 ? ["paid"] : []), ...(account.account_id === "acme" && roll() < 0.7 ? [one(["+exported", "+clicked", "+paid"])] : [])], one([0, 5, 25]));
  }
}
const site = async () => { forgetSite("s1"); return (await siteById("s1"))!; };
/** From the first of September to today: more than `LONG` days. */
const long = async (over: Record<string, string> = {}) => periodOf(await site(), { from: "2026-09-01", to: "2026-12-23", versus: "none", ...over }, NOW), short = async () => periodOf(await site(), { from: "2026-10-01", to: "2026-12-23", versus: "none" }, NOW);
const far = async () => { while (await makeAhead("s1", NOW)); };
const lists = async () => { const s = await site(), period = await long(); return Object.fromEntries(await Promise.all(LISTS.map(async key => [key, (await breakdown(s, period, key, {}, 1_000, [], MEMBER)).map(({ value, visitors, extra, imported }) => ({ value, visitors, extra, imported }))] as const))); };
const go = async (now: string, months = 1) => { await sql("update frondsight.sites set retention_months = $1", [months]); await dropOldData(await site(), at(now)); };
const report = (name: string) => reports.find(one => one.name === name)!;

describe("a long period of a large site", () => {
  it("is read from the days that were added up ahead, and says the same but for people who come on several days", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 24 }); await world();
    const before = await webOverview(await site(), await long()), comers = await visitorsBy(await site(), await long()), channels = await lists();
    expect(await aheadTo(await site(), await long())).toBeNull();
    await far();
    const s = await site(), period = await long(), after = await webOverview(s, period), told = await toldBy(s, period);
    expect(await aheadTo(s, period)).toBe("2026-12-19"); expect(await aheadTo(s, await short())).toBeNull();
    const { visitors: once, ...rest } = before.totals, { visitors: daily, ...same } = after.totals;
    expect(same).toEqual(rest); expect(daily).toBeGreaterThan(once); expect(same.imported).toBe(0);
    const by = await visitorsBy(s, period, {}, Promise.resolve(after)), { unknown: _, ...known } = comers.totals;
    expect(known.new + known.returning).toBeGreaterThan(0); expect(by.totals).toEqual({ ...known, unknown: daily - known.new - known.returning }); expect(by.pages).toEqual(comers.pages); expect(by.points.map(all => all.new + all.returning + all.unknown)).toEqual(after.series.map(({ visitors }) => visitors));
    // No visit is counted twice, and none is lost where the totals end.
    await came("2026-12-19T22:30:00Z"); await came("2026-12-19T23:30:00Z"); await far();
    expect((await webOverview(await site(), period)).totals.visits).toBe(before.totals.visits + 2);
    for (const [key, rows] of Object.entries(await lists())) if (key !== "page" && key !== "event") expect(new Set(rows.map(({ value }) => value)), key).toEqual(new Set([...channels[key].map(({ value }) => value), ...(key === "channel" ? ["Direct"] : key === "entry" || key === "exit" ? ["/"] : key === "referrer" || key === "utm_campaign" ? [] : ["(others)", "(none)"].filter(value => rows.some(row => row.value === value)))]));
    expect(told).toMatchObject({ counted: [], missing: [], ahead: [["2026-09-01", "2026-12-19"]] });
    expect(linesOf({ now: told, was: null, filters: {}, per: "month" }).map(({ text }) => text)).toEqual(["Visitors are counted by day, because this period is long. Somebody who came on three days counts three times."]);
    // Whoever came since has been seen, so a rate counts all of them.
    const cameOf = await outcomes(s, period, {}); expect(await ratedOf(s, period, {}, cameOf)).toMatchObject({ since: expect.any(Date) });
  });
  it("counts visits again from the day on which something changed, and older ones that were brought in later", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 24 }); await world(); await far();
    const visits = async () => (await webOverview(await site(), await long())).totals.visits, had = await visits();
    await came("2026-10-25T10:00:00Z"); expect(await aheadTo(await site(), await long())).toBe("2026-10-23"); expect(await visits()).toBe(had + 1);
    await far(); expect(await visits()).toBe(had + 1);
    // Before the first day that has totals. They are not whole any more, so they stay out until the days before are there as well.
    await came("2026-09-10T10:00:00Z"); expect(await aheadTo(await site(), await long())).toBeNull(); expect(await visits()).toBe(had + 2);
    await far(); expect(await aheadTo(await site(), await long())).toBe("2026-12-19"); expect(await visits()).toBe(had + 2);
  });
  it("asks the visits for what totals cannot say", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 24 }); await world();
    const both = { country: "SE", device: "Mobile" }, count = async () => (await webOverview(await site(), await long(), both)).totals, before = await count(), cities = await breakdown(await site(), await long(), "city");
    await far(); const s = await site(), period = await long();
    expect(await count()).toEqual(before); expect(await breakdown(s, period, "city")).toEqual(cities); expect(await aheadTo(s, period, { filters: { country: "SE" } })).toBe("2026-12-19");
    for (const asked of [{ filters: both }, { list: "city" as const }, { list: "host" as const }, { filters: { page: "/" } }]) expect(await aheadTo(s, period, asked)).toBeNull();
    expect((await toldBy(s, period, { filters: both })).missing).toEqual([]);
    expect(LONG).toBe(92);
  });
});

describe("days that have only totals", () => {
  const old = async () => { await makeSite("s1", { timezone: ZONE, retention_months: 24 }); await world(); await came("2026-12-01T10:00:00Z", { country: "SE", device: "Mobile" }); await go("2026-12-23T12:00:00Z"); return site(); };
  it("say which days are missing when a filter needs two of them at once, and never draw a zero there", async () => {
    const s = await old(), period = await long({ per: "week" }), filters = { country: "SE", device: "Mobile" }, web = await webOverview(s, period, filters), told = await toldBy(s, period, { filters });
    expect(web.totals.visits).toBe(1); expect(told).toMatchObject({ counted: [], ahead: [], missing: [["2026-10-20", "2026-11-22"]] });
    expect(missingText(told, filters)).toBe("Visitors of 20 October 2026 to 22 November 2026 are not in these numbers. Those days are kept only as totals by day, and those cannot be split by country and device at once.");
    const { points } = boardOf(period, web, null, null, { unknown: undrawnPoints(period, s, told, null) }), blank = points.filter(({ values }) => !("visitors" in values)).map(({ day }) => day);
    expect(blank).toEqual(["2026-10-26", "2026-11-02", "2026-11-09", "2026-11-16"]);
    const plain = await toldBy(s, period); expect(plain.missing).toEqual([]); expect(turnPoints(period, s, plain).map(({ text }) => text)).toEqual(["Only totals by day before this"]);
    expect(gapsOf(plain, ["country", "city", "host"], {})).toEqual({ city: expect.stringContaining("20 October 2026 to 22 November 2026"), host: expect.any(String) });
    expect(Object.keys(gapsOf(await toldBy(s, period, { filters: { country: "SE" } }), ["country", "device"], { country: "SE" }))).toEqual(["device"]);
  });
  it("have visitors but no hours", async () => {
    const s = await old(), one = await periodOf(s, { from: "2026-10-21", to: "2026-10-21" }, NOW), hours = await periodOf(s, { from: "2026-10-21", to: "2026-10-22", per: "hour" }, NOW);
    expect(one).toMatchObject({ bucket: "day", usual: "day" }); expect(hours.bucket).toBe("hour");
    const { totals, series } = await webOverview(s, hours), told = await toldBy(s, hours);
    expect(totals.visits).toBeGreaterThan(20); expect(series.every(({ visits }) => visits === 0)).toBe(true); expect(undrawnPoints(hours, s, told, null).now.every(Boolean)).toBe(true);
    expect(linesOf({ now: told, was: null, filters: {}, per: "hour" }).at(-1)).toMatchObject({ byDay: true });
    expect((await visitorsBy(s, hours)).totals.unknown).toBeGreaterThan(0);
  });
  it("tell a program, and stay out when it names another time zone", async () => {
    await old();
    const ask = async (args: object) => await report("get_overview").run(await site(), { from: "2026-10-01", to: "2026-12-22", ...args }) as any;
    const all = await ask({}); expect(all).toMatchObject({ totals: [{ source: "own", from: "2026-10-20", to: "2026-11-22" }] }); expect(all.daysLeftOut).toBeUndefined();
    const there = await ask({ timezone: "America/New_York" }); expect(there).toMatchObject({ daysLeftOut: [{ from: "2026-10-20", to: "2026-11-22" }], since: "2026-11-23" }); expect(there.totals).toBeUndefined(); expect(there.web.visits).toBe(1);
    expect(await ask({ filters: { country: "SE", device: "Mobile" } })).toMatchObject({ daysLeftOut: [{ from: "2026-10-20", to: "2026-11-22" }], since: "2026-11-23" });
    expect(await report("get_breakdown").run(await site(), { from: "2026-10-01", to: "2026-12-22", by: "city" })).toMatchObject({ daysLeftOut: [{ from: "2026-10-20", to: "2026-11-22" }], since: "2026-11-23" });
    expect(JSON.stringify(await report("get_data_status").run(await site(), {}))).toContain("Visits since 23 November 2026, totals by day since 20 October 2026.");
  });
});
