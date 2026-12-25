import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { at, insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { signedIn } from "./signed-in.ts";
import { came, NOW, site, world, ZONE } from "./totals-days.ts";

const { dropOldData } = await import("../lib/core/scheduler.ts"), { applyRules, saveRules } = await import("../lib/core/rules.ts"), { renameCampaign } = await import("../lib/spend.ts");
const { dropTotals, makeAhead } = await import("../lib/history/totals.ts"), { breakdown, webOverview } = await import("../lib/query/web.ts"), { periodOf } = await import("../lib/query/period.ts"), { fitWithout } = await import("../lib/query/nothing.ts");
const { toldBy } = await import("../lib/history/read.ts"), { forPrograms, linesOf, undrawnPoints } = await import("../lib/history/words.ts"), { sharedOverview, sharedList } = await import("../lib/share/overview.ts"), { shareView } = await import("../lib/share/view.ts"), { reportByName } = await import("../lib/reports/registry.ts"), { boardOf } = await import("../lib/query/board.ts"), { step } = await import("../lib/query/ask.ts");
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
  it("draws no line and writes no zero where all of a day are unknown", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 24 }); await days("2026-10-05", 4, 9, { country: "SE" }); await days("2026-10-12", 1, 12, { country: "SE" }); await days("2026-12-01", 1, 9, { country: "NO" }); await go();
    const board = async (from: string, to: string, filters: Record<string, string>) => { const s = await site(), period = await periodOf(s, { from, to, versus: "none", per: "day" }, NOW), told = await toldBy(s, period, { filters }); return boardOf(period, await webOverview(s, period, filters), null, null, { unknown: undrawnPoints(period, s, told, null) }); };
    const some = await board("2026-10-05", "2026-10-13", { country: "SE" }); expect(some.points.map(({ values }) => values.visitors)).toEqual([undefined, undefined, undefined, undefined, 0, 0, 0, 12, 0]); expect(some.totals.visitors).toBe(12);
    expect((await board("2026-10-05", "2026-10-09", { country: "FR" })).totals.visitors).toBeUndefined(); expect((await board("2026-10-05", "2026-10-09", { channel: "Email" })).totals.visitors).toBe(0);
    expect((await board("2026-10-05", "2026-10-09", { country: "SE", device: "Mobile" })).totals.visitors).toBeUndefined(); expect((await board("2026-10-05", "2026-10-09", {})).totals.visitors).toBe(36);
    // Those who are still there are counted one by one, however few they are.
    expect((await board("2026-12-01", "2026-12-02", { country: "NO" })).totals.visitors).toBe(9); expect((await board("2026-12-01", "2026-12-02", { country: "SE" })).totals.visitors).toBe(0);
  });
  it("shows a shared page of days that have only totals, unless too few fit on every one of them", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 24 }); await days("2026-10-05", 2, 12, { country: "SE" }); await days("2026-10-07", 9, 1, { country: "NO" }); await days("2026-10-05", 2, 4, { country: "NO" }); await go();
    const shows = ["web", "filter"], it = { site: await site(), id: "a", shows, view: shareView(shows), viewer: shareView(shows) } as any, cards = [{ tabs: [{ key: "country" }] }] as any, ask = async (country: string) => sharedOverview({ ...it, id: country }, await october(), cards, { country });
    expect(await ask("SE")).toMatchObject({ any: true, board: { totals: { visitors: 24 } } }); expect((await ask("SE") as any).few).toBeUndefined(); expect(await sharedList(it, await october(), "country", { country: "SE" }, 10)).toMatchObject([{ value: "SE", visitors: 24 }, {}, {}]);
    expect(await ask("NO")).toEqual({ any: true, few: true }); expect(await sharedList(it, await october(), "country", { country: "NO" }, 10)).toEqual([]);
  });
});

describe("whatever strangers send", () => {
  const ODD = ["(others)", "(none)", "__proto__", "constructor", "/%", "/\\", "\u{1F9A9}".repeat(300), "'; drop table x; --", "/" + "a".repeat(2_000), "$pageview", " "];
  it("stands in totals exactly as it stood in the visits", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 24 });
    for (const [i, name] of ODD.entries()) for (let n = 0; n <= i; n++) await came(`2026-10-05T10:${String(i).padStart(2, "0")}:00Z`, { referrer_host: name.slice(0, 200), utm_campaign: name, country: i % 2 ? "SE" : null, browser: name.slice(0, 50) }, [name, "/"], name === "$pageview" ? [] : [name]);
    const all = async () => { const out: Record<string, unknown> = {}; for (const key of ["referrer", "utm_campaign", "page", "entry", "event", "browser", "country"] as Key[]) out[key] = (await breakdown(await site(), await october(), key, {}, 1_000)).map(({ value, visitors, extra }) => [value, visitors, extra]).sort(); return out; };
    const before = await all(), filters = await Promise.all(ODD.slice(1).map(async name => (await webOverview(await site(), await october(), { entry: name })).totals.visitors));
    await go(); expect(await sql("select id from frondsight.sessions")).toEqual([]); expect(await all()).toEqual(before);
    expect(await Promise.all(ODD.slice(1).map(async name => (await webOverview(await site(), await october(), { entry: name })).totals.visitors))).toEqual(filters);
  });
});

describe("the days themselves", () => {
  /** A count of its own: every visit is a day on the clocks of the site. */
  const slow = (rows: Date[], zone: string) => { const out: Record<string, number> = {}; for (const at of rows) { const day = new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(at); out[day] = (out[day] ?? 0) + 1; } return out; };
  const shown = async (from: string, to: string) => { const s = await site(), period = { ...(await periodOf(s, { from, to, versus: "none", per: "day" }, NOW)) }, { series, totals } = await webOverview(s, period); return { days: Object.fromEntries(series.filter(({ visits }) => visits).map(({ at, visits }) => [at.slice(0, 10), visits])), visits: totals.visits }; };
  for (const [zone, from, to] of [["Europe/Stockholm", "2026-10-20", "2026-10-30"], ["America/New_York", "2026-10-28", "2026-11-05"], ["Asia/Kathmandu", "2026-10-20", "2026-10-30"], ["Pacific/Kiritimati", "2026-10-20", "2026-10-30"], ["America/Santiago", "2026-09-01", "2026-09-10"]]) it(`are those of the clocks in ${zone}, also when they change`, async () => {
    await makeSite("s1", { timezone: zone, retention_months: 24 }); const rows: Date[] = [];
    for (let at = new Date(`${from}T00:20:00Z`).getTime() + 86_400_000; at < new Date(`${to}T00:00:00Z`).getTime() - 86_400_000; at += 47 * 60_000) { rows.push(new Date(at)); await came(new Date(at)); }
    const wanted = slow(rows, zone); expect((await shown(from, to)).days).toEqual(wanted);
    await go(); expect(await sql("select id from frondsight.sessions")).toEqual([]); expect(await shown(from, to)).toEqual({ days: wanted, visits: rows.length });
  });
  it("say that they are missing, and never zero, after the site got another time zone", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 24 }); await world("2026-10-05", 4); await go(); const was = (await shown("2026-10-01", "2026-10-31")).visits; expect(was).toBeGreaterThan(0);
    await sql("update frondsight.sites set timezone = 'Asia/Tokyo'"); const now = await shown("2026-10-01", "2026-10-31"); expect(now.visits).toBe(was);
  });
});

describe("a period that three counted", () => {
  it("has every day once, in the figures, the chart, the lists, the comparison and what a program reads", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 24 }); await world("2026-10-05", 14, 14); for (let day = 1; day <= 20; day++) await came(`2026-12-${String(day).padStart(2, "0")}T12:00:00Z`, { country: "FI" });
    const inside = async (from: string, to: string) => (await webOverview(await site(), await periodOf(await site(), { from, to, versus: "none" }, NOW))).totals, october = await inside("2026-10-01", "2026-10-31"); await go();
    const { id } = await insert("imports", { site_id: "s1", source: "plausible", first_day: "2026-08-01", last_day: "2026-10-04", days: "{[2026-08-01,2026-10-05)}", ready: true, rows: 130 });
    await sql("insert into frondsight.imported (import_id, site_id, day, kind, value, rest, visitors, visits, pageviews, bounces, seconds) select $1, 's1', day, kind, value, false, 10, 12, 30, 6, 600 from generate_series(date '2026-08-01', date '2026-10-04', '1 day') day, (values ('all', null), ('country', 'SE')) x (kind, value)", [id]);
    const s = await site(), year = await periodOf(s, { from: "2026-08-01", to: "2026-12-22", per: "month" }, NOW), { totals, series } = await webOverview(s, year), december = await inside("2026-12-01", "2026-12-22");
    expect(december.visits).toBe(20); expect(totals).toMatchObject({ visits: 65 * 12 + october.visits + 20, pageviews: 65 * 30 + october.pageviews + 20, visitors: 650 + (await inside("2026-10-05", "2026-10-31")).visitors + 20 }); expect(totals.imported).toBe(totals.visitors - 20);
    expect(series.map(({ at, visits }) => [at.slice(0, 7), visits])).toEqual([["2026-08", 372], ["2026-09", 360], ["2026-10", 48 + october.visits], ["2026-11", 0], ["2026-12", 20]]);
    const countries = await breakdown(s, year, "country", {}, 50); expect(countries.reduce((sum, { visitors }) => sum + visitors, 0)).toBeGreaterThanOrEqual(totals.visitors); expect(countries.find(({ value }) => value === "FI")).toMatchObject({ visitors: 20 });
    expect((await toldBy(s, year)).counted).toEqual([{ source: "plausible", days: [["2026-08-01", "2026-10-04"]] }, { source: "own", days: [["2026-10-05", "2026-11-22"]] }]);
    const later = await periodOf(s, { from: "2026-10-05", to: "2026-12-08", versus: "previous" }, NOW), held = await webOverview(s, later); expect(held.previous.visits).toBe(65 * 12);
    const said = await reportByName("get_overview")!.run(s, { from: "2026-08-01", to: "2026-12-22" }) as any; expect(said.web).toMatchObject({ visitors: totals.visitors, visits: totals.visits, imported: totals.imported }); expect(said.totals).toHaveLength(2);
    expect(said.series.reduce((sum: number, { visits }: { visits: number }) => sum + visits, 0)).toBe(totals.visits);
  });
});

it("has a quarter of an hour for a day that cannot be cut, and not the minute of a question", async () => {
  const limit = async (slow?: boolean) => (await step("s1", db => db.query("show statement_timeout"), { slow })).rows[0].statement_timeout; expect([await limit(), await limit(true)]).toEqual(["55s", "15min"]);
});

it("lets no visit of a day that is gone wait for whoever makes totals", async () => {
  await makeSite("s1", { timezone: ZONE, retention_months: 24 }); await world("2026-10-01", 3); await go();
  const { tx } = await import("../lib/core/db.ts"), change = (when: string) => tx(async db => { await db.query("set local lock_timeout = '300ms'"); await db.query("insert into frondsight.sessions (site_id, id, visitor_id, started_at, last_at, pageviews) values ('s1', gen_random_uuid(), 'late', $1, $1, 1)", [at(when)]); }).then(() => "done", error => error.code);
  await tx(async db => { await db.query("select 1 from frondsight.imports where site_id = 's1' and source = 'own' for update"); expect([await change("2026-10-02T12:00:00Z"), await change("2026-12-10T12:00:00Z")]).toEqual(["done", "55P03"]); });
});

describe("visits that went and left nothing", () => {
  const over = async (from: string, to: string, filters: Record<string, string> = {}) => {
    const s = await site(), period = await periodOf(s, { from, to, per: "day" }, NOW), earlier = { from: period.previousFrom, to: period.previousTo }, [told, was] = await Promise.all([toldBy(s, period, { filters }), toldBy(s, earlier, { filters })]);
    const board = boardOf(period, await webOverview(s, period, filters), null, null, { unknown: undrawnPoints(period, s, told, was) });
    return { told, board, drawn: board.points.map(({ values }) => values.visitors), lines: linesOf({ now: told, was, filters, per: "day" }).map(({ text }) => text), programs: forPrograms(told) };
  };
  const start = async (over: Record<string, unknown> = {}) => { await makeSite("s1", { timezone: ZONE, retention_months: 24, ...over }); for (const day of ["2026-10-01", "2026-11-20", "2026-11-24", "2026-12-01"]) await came(`${day}T12:00:00Z`); };
  it("are missing, and not a time in which nobody came", async () => {
    await start({ keep_totals: false }); await go();
    const { drawn, board, lines, programs } = await over("2026-11-19", "2026-11-25"); expect(drawn).toEqual([undefined, undefined, undefined, undefined, 0, 1, 0]); expect(board.totals.visitors).toBe(1);
    expect(lines).toEqual(["Visits from before 23 November 2026 are deleted, and no totals of them were kept. These numbers are without them."]); expect(programs).toEqual({ daysLeftOut: [{ from: "2026-11-19", to: "2026-11-22" }], since: "2026-11-23" });
    const gone = await over("2026-10-01", "2026-10-07"); expect(gone.lines).toEqual(lines); expect(gone.board.totals.visitors).toBeUndefined(); expect(gone.drawn.every(n => n === undefined)).toBe(true);
    // The week before is the one that is not whole.
    const later = await over("2026-11-25", "2026-12-01"); expect(later.board.points.map(({ previous }) => previous.visitors)).toEqual([undefined, undefined, undefined, undefined, undefined, 0, 1].slice(0, 7)); expect(later.lines).toEqual(["The time before is not whole, so its visits are not compared: those from before 23 November 2026 are deleted, and no totals of them were kept."]);
    expect(later.board.totals.visitors).toBe(1); expect(later.board.previousTotals).toEqual({}); const told = await reportByName("get_overview")!.run(await site(), { from: "2026-11-25", to: "2026-12-01" }) as Record<string, unknown>; expect(told.webBefore).toBeUndefined(); expect(told.webBeforeLeftOut).toBe(later.lines[0]);
    expect(Object.keys((await reportByName("get_overview")!.run(await site(), { from: "2026-12-01", to: "2026-12-07" })) as object)).toContain("webBefore");
    expect((await over("2026-12-01", "2026-12-07")).lines).toEqual([]);
    const answer = await reportByName("get_overview")!.run(await site(), { from: "2026-10-01", to: "2026-10-07", filters: { country: "SE" } }) as Record<string, unknown>; expect(answer).toMatchObject({ daysLeftOut: [{ from: "2026-10-01", to: "2026-10-07" }], nothingFits: "Without filters there is nothing in what is kept of this period either." });
  });
  it("are held against nothing on the page", async () => {
    await start({ keep_totals: false }); await go(); const { default: Overview } = await import("../app/[site]/page.tsx"), jo = await signedIn(await makeMember());
    const page = async (query: Record<string, string>) => String(await jo.show(Overview, { site: "s1" }, query)).replaceAll("<!-- -->", "").replace(/<script[^]*?<\/script>/g, "");
    const cut = await page({ from: "2026-11-25", to: "2026-12-01" }); expect(cut).toContain("its visits are not compared"); expect(cut).toContain("No earlier data"); expect(cut).not.toMatch(/Period before/); const none = await page({ from: "2026-10-01", to: "2026-10-07" }); expect(none).toMatch(/Visits from before 23 November 2026 are deleted/); expect(none).not.toMatch(/>0<[^>]*>visitors/);
    const whole = await page({ from: "2026-12-01", to: "2026-12-07" }); expect(whole).not.toMatch(/deleted|not compared/);
  });
  it("are nothing to speak of while there were none", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 24, keep_totals: false }); await came("2026-12-01T12:00:00Z"); await go();
    const { drawn, lines, programs } = await over("2026-11-19", "2026-11-25"); expect([drawn, lines, programs]).toEqual([[0, 0, 0, 0, 0, 0, 0], [], {}]);
  });
  it("are those since the switch was turned off, and not the days whose totals were written before", async () => {
    await start(); await sql("update frondsight.sites set retention_months = 2"); await dropOldData(await site(), NOW); await sql("update frondsight.sites set keep_totals = false"); await go();
    const { told, drawn } = await over("2026-10-20", "2026-11-24"); expect(told.lost).toEqual([["2026-10-23", "2026-11-22"]]); expect(drawn.map(n => n ?? "gone").filter((n, i, all) => n !== all[i - 1])).toEqual([0, "gone", 0, 1]);
  });
  it("are told apart from days with totals, when totals were switched on later or deleted", async () => {
    await start({ keep_totals: false }); await sql("update frondsight.sites set retention_months = 2"); await dropOldData(await site(), NOW); await sql("update frondsight.sites set keep_totals = true"); await go();
    const both = await over("2026-10-20", "2026-11-21"); expect(both.told.lost).toEqual([["2026-10-20", "2026-10-22"]]); expect(both.drawn.slice(0, 5)).toEqual([undefined, undefined, undefined, 0, 0]); expect(both.lines).toContain("Other visits from before 23 October 2026 are deleted, and no totals of them were kept. These numbers are without them.");
    await dropTotals("s1"); const { told, board, drawn } = await over("2026-10-20", "2026-11-21"); expect(told.lost).toEqual([["2026-10-20", "2026-11-21"]]); expect(board.totals.visitors).toBeUndefined(); expect(drawn.every(n => n === undefined)).toBe(true);
  });
});
