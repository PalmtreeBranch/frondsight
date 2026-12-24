import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { crowd, NOW } from "./crowd.ts";
import { at, from, insert, makeSite, reset, sql, stop } from "./helpers.ts";
import type { Site } from "../lib/core/sites.ts";
import { recordLeads } from "../lib/ingest/leads.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";
import { valueLabel } from "../lib/labels.ts";
import { narrow, rowAlone, rowFilters, type Links } from "../lib/narrow.ts";
import { nextPost } from "../lib/next-post.ts";
import type { Model } from "../lib/query/attribution-math.ts";
import { SOURCE_BY, sourceReport, UNKNOWN, type Followed, type SourceBy } from "../lib/query/attribution.ts";
import type { Filters } from "../lib/query/filters.ts";
import { newcomers, newIn, newRows, type New, type NewQuestion } from "../lib/query/newcomers.ts";
import { listRows, outcomes } from "../lib/query/outcomes.ts";
import { resolveRange, slotsOf } from "../lib/query/range.ts";
import { visitorsBy } from "../lib/query/returning.ts";
import { webOverview } from "../lib/query/web.ts";
import { linkText, readLink, writeLink } from "../lib/query/whole-link.ts";

beforeEach(reset);
afterAll(stop);
const ZONE = "Europe/Stockholm", range = resolveRange({ range: "30d" }, ZONE, NOW), DAY = 86_400_000, SPLITS = Object.keys(SOURCE_BY) as SourceBy[];
const FIGURES = ["visitors", "leads", "signups", "customers", "recurring", "payments", "revenue"] as const;
const round = (row: Partial<Record<(typeof FIGURES)[number], number>> | undefined) => Object.fromEntries(FIGURES.map(figure => [figure, Math.round((row?.[figure] ?? 0) * 1_000) / 1_000 + 0]));
const NEXT = { utm_medium: null, utm_campaign: null, utm_content: null, utm_term: null };
/** Two links that fit the same visits, one that fits none, and one for every visit of the newsletter. */
async function saved(): Promise<Links["saved"]> {
  const links = [{ utm_source: "newsletter", utm_medium: "email" }, { utm_source: "newsletter", utm_medium: "email", utm_campaign: "spring" }, { utm_source: "linkedin", utm_medium: "cpc", utm_campaign: "spring", utm_content: "blue" }, { utm_source: "nobody" }];
  return Promise.all(links.map(async (tags, i) => ({ ...NEXT, ...tags, id: String((await insert("links", { site_id: "s1", name: `Link ${i}`, url: "https://x.se/", ...tags })).id) })));
}
const changed = (filters: Filters, step: Record<string, string | null>) => Object.fromEntries(Object.entries({ ...filters, ...step }).filter(([, value]) => value !== null)) as Filters;

describe("a whole link", () => {
  it("is written the same by the database and by us, whatever stands in it", async () => {
    const site = await makeSite(), odd = ['say "hi"', "back\\slash", "tab\there", "Åre & Ski", "漢字 🍀", "a, b", "null", "[1]", "\u2028", "x".repeat(300)];
    for (const [i, tag] of odd.entries()) await recordBrowserHit(site, { n: "$pageview", u: "https://x.se/start", us: "news", uc: tag, vid: `visitor${i}xxxxxxxxxxxx` } as any, from(), new Date(+NOW - (i + 1) * 3_600_000));
    const rows = await sql<{ entry_path: string; utm_source: string; utm_campaign: string }>("select entry_path, utm_source, utm_campaign from frondsight.sessions"), wanted = rows.map(row => writeLink([row.entry_path, row.utm_source, null, row.utm_campaign, null, null])).sort();
    const report = await sourceReport(site, range, { by: "whole_link" }); expect(report.rows.map(row => row.value).sort()).toEqual(wanted); expect(report.rows.map(row => row.visitors)).toEqual(odd.map(() => 1));
    for (const { value } of report.rows) expect(readLink(value)).toMatchObject({ entry: "/start", utm_source: "news", utm_medium: null, utm_term: null });
  });
  it("counts what the page counts once it is narrowed to that link, under every way to give credit", async () => {
    const site = await crowd(21);
    // A visit that kept neither its first page nor a tag says no link at all.
    await sql("update frondsight.sessions set entry_path = null where utm_source is null and extract(minute from started_at)::int % 7 = 0");
    for (const model of ["first", "linear"] as Model[]) for (const filters of [{}, { "country.not": "SE" }] as Filters[]) {
      const report = await sourceReport(site, range, { by: "whole_link", model, filters }), links: Links = { saved: [], whole: report.rows.flatMap(row => readLink(row.value) ?? []) };
      expect(links.whole!.length).toBeGreaterThan(5); expect(report.rows.some(row => row.value === "(none)")).toBe(true);
      for (const row of report.rows) {
        const step = rowFilters("whole_link", row.value, links);
        if (step) expect([model, row.value, round((await sourceReport(site, range, { model, filters: changed(filters, step) })).totals)]).toEqual([model, row.value, round(row)]);
      }
      const both = await outcomes(site, range, { by: ["whole_link", "country"], model, filters }), listed = await listRows(site, range, "whole_link", { limit: 1_000, brought: both.by.get("whole_link"), filters });
      for (const row of report.rows) { const own = listed.find(({ value }) => value === row.value); expect([row.value, round({ ...own?.brought, visitors: own?.visitors })]).toEqual([row.value, round(row)]); }
    }
  });
  it("says what it lacks only where another link has it", () => {
    const link = (entry: string | null, utm_source: string | null = null, utm_campaign: string | null = null) => ({ entry, utm_source, utm_medium: null, utm_campaign, utm_content: null, utm_term: null }), all = [link("/"), link("/", "x"), link("/", "x", "spring"), link("/pricing", "y"), link(null, "y")];
    const step = (n: number) => narrow("whole_link", writeLink(Object.values({ ...all[n], utm_source: all[n].utm_source, utm_medium: null, utm_campaign: all[n].utm_campaign, utm_content: null, utm_term: null })), {}, { saved: [], whole: all });
    expect(step(0)).toEqual({ entry: "/", utm_source: "(none)", utm_campaign: "(none)", by: "country" }); expect(step(1)).toEqual({ entry: "/", utm_source: "x", utm_campaign: "(none)", by: "country" });
    expect(step(2)).toEqual({ entry: "/", utm_source: "x", utm_campaign: "spring", by: "country" }); expect(step(3)).toEqual({ entry: "/pricing", utm_source: "y", by: "country" }); expect(step(4)).toEqual({ entry: "(none)", utm_source: "y", by: "country" });
    expect(linkText(all[2])).toBe("/?utm_source=x&utm_campaign=spring"); expect(linkText(all[4])).toBe("?utm_source=y"); expect(valueLabel("whole_link", "(none)")).toBe("Unknown page");
    for (const wrong of ["", "x", "{}", "[]", "[1,2,3,4,5,6]", '["/"]', "null"]) expect(readLink(wrong)).toBeNull();
  });
});

describe("the accounts behind a number", () => {
  it("add up to it in every row of every split", async () => {
    const site = await crowd(22), links = await saved();
    for (const model of ["first", "position"] as Model[]) for (const by of SPLITS) {
      const report = await sourceReport(site, range, { by, model }), every: Links = { saved: links, whole: report.rows.flatMap(row => readLink(row.value) ?? []) };
      for (const row of report.rows) {
        const step = rowAlone(by, row.value, every) && rowFilters(by, row.value, every), count = async (what: New) => { const { people, sum } = await newcomers(site, range, { what, model, seen: null, row: step ? null : { by, value: row.value } }, step ? changed({}, step) : {}); expect(people.every(({ part }) => part > 0 && part <= 1 + 1e-9)).toBe(true); expect(new Set(people.map(one => one.account ?? `user ${one.user}`)).size).toBe(people.length); return sum; };
        expect([model, by, row.value, await count("signed_up"), await count("paid")]).toEqual([model, by, row.value, expect.closeTo(row.signups, 6), expect.closeTo(row.customers, 6)]);
      }
    }
  });
  it("are told apart by how much is known of them, and that adds up too", async () => {
    const site = await crowd(23), { known, totals } = await sourceReport(site, range, { known: true }), sum = (counts: Record<string, number>) => Object.values(counts).reduce((all, one) => all + one, 0);
    expect([sum(known!.signups), sum(known!.customers)]).toEqual([totals.signups, totals.customers]);
    for (const [what, counts] of [["signed_up", known!.signups], ["paid", known!.customers]] as const) for (const [seen, number] of Object.entries(counts)) expect([what, seen, (await newcomers(site, range, { what, model: "first", seen: [seen as "visit"], row: null })).people.length]).toEqual([what, seen, number]);
    // Whoever is left by a filter about visits has one. Nobody asks for it when it is not shown.
    expect((await sourceReport(site, range, { known: true, filters: { country: "SE" } })).known).toBeNull(); expect((await sourceReport(site, range)).known).toBeNull();
    expect((await sourceReport(site, range, { known: true, filters: { reached: "paid" } })).known).not.toBeNull();
  });
  it("are known by hand", async () => {
    const site = await makeSite(), when = (days: number) => new Date(+NOW - days * DAY), signUp = (accountId: string, days: number, extra: Record<string, unknown> = {}) => recordIdentify(site, { accountId, accountCreatedAt: when(days).toISOString(), ...extra } as any, NOW);
    const visit = (vid: string, days: number, extra: Record<string, unknown> = {}) => recordBrowserHit(site, { n: "$pageview", u: "https://x.se/", vid: `${vid}xxxxxxxxxxxxxxxx`, ...extra } as any, from(), when(days));
    await visit("google", 9, { r: "https://www.google.com" }); await visit("google", 9, { aid: "seen", uid: "u1" }); await signUp("seen", 9);
    await visit("direct", 8); await visit("direct", 8, { aid: "direct", uid: "u2" }); await signUp("direct", 8);
    await signUp("told", 7, { attribution: { utm_source: "podcast", utm_medium: "audio" } }); await signUp("never", 6);
    await recordServerEvents(site, [{ event: "paid", accountId: "never", revenue: 90, timestamp: when(2).toISOString() }, { event: "paid", accountId: "seen", revenue: 10, timestamp: when(1).toISOString() }, { event: "paid", userId: "no-account", revenue: 5, timestamp: when(3).toISOString() }], NOW);
    const report = await sourceReport(site, range, { by: "country", known: true });
    expect(report.known).toEqual({ signups: { visit: 1, direct: 1, told: 1, never: 1 }, customers: { visit: 1, direct: 0, told: 0, never: 2 } });
    // The country of somebody whose signup names a podcast is as little known as that of somebody who was never seen, so the row is not called "No known visit" there.
    expect(report.rows.find(row => row.value === UNKNOWN)).toMatchObject({ signups: 2, customers: 2, payments: 2 }); expect(["country", "city", "host", "device", "page", "event"].map(by => valueLabel(by, UNKNOWN))).toEqual(Array(6).fill("No visit to go by")); expect(["channel", "utm_term", "entry", "whole_link", "link", "kind"].map(by => valueLabel(by, UNKNOWN))).toEqual(Array(6).fill("No known visit")); expect(valueLabel("prop:plan", UNKNOWN)).toBe("No known account");
    expect((await sourceReport(site, range, { by: "channel" })).rows.find(row => row.value === UNKNOWN)).toMatchObject({ signups: 1, customers: 2 });
    const { people } = await newcomers(site, range, { what: "paid", model: "first", seen: ["never"], row: null }), rows = await newRows(site, people);
    expect(rows.map(({ account, user, part, revenue, known }) => [account, user, part, revenue, known?.id ?? null])).toEqual([["never", null, 1, 90, "never"], [null, "no-account", 1, 5, null]]);
  });
  it("are asked for in an address, and nonsense there asks for nothing", () => {
    const read = (query: Record<string, string | string[]>) => newIn(query), all: NewQuestion = { what: "paid", model: "first", seen: null, row: null };
    expect(read({ new: "paid" })).toEqual(all); expect(read({ new: "signed_up", credit: "linear", seen: "told,never", by: "country", row: UNKNOWN })).toEqual({ what: "signed_up", model: "linear", seen: ["told", "never"], row: { by: "country", value: UNKNOWN } });
    for (const query of [{}, { new: "" }, { new: "constructor" }, { new: ["paid", "signed_up"] }] as Record<string, string | string[]>[]) expect(read(query)).toBeNull();
    for (const query of [{ credit: "toString" }, { seen: "x" }, { seen: "visit,direct,told,never" }, { by: "__proto__", row: "x" }, { by: "country" }, { row: "SE" }, { by: ["country"], row: "SE" }] as Record<string, string | string[]>[]) expect([query, read({ new: "paid", ...query })]).toEqual([query, all]);
  });
});

describe("the lines of a few rows", () => {
  const every: Followed[] = [...FIGURES, "goals"];
  it("add up to their rows, for every number, every split and every step of the chart", async () => {
    const site = await crowd(5);
    for (const [i, by] of SPLITS.entries()) for (const model of ["first", "linear"] as Model[]) {
      const asked = [{ range: "30d" }, { range: "12m", per: "week" }, { range: "12m" }, { range: "7d", per: "hour" }][i % 4], period = resolveRange(asked, ZONE, NOW), options = { by, model, goal: "demo", filters: (i % 3 ? {} : { "device.not": "mobile" }) as Filters }, { rows } = await sourceReport(site, period, options), values = rows.slice(0, 5).map(row => row.value).reverse(), slots = slotsOf(period, ZONE).map(slot => slot.at);
      for (const of of every) {
        const { lines, rows: again } = await sourceReport(site, period, { ...options, lines: { of, values } });
        expect(again).toEqual(rows); expect(lines).toMatchObject({ of, values }); expect(lines!.points.map(point => point.at)).toEqual(slots);
        for (const [k, value] of values.entries()) { const sum = lines!.points.reduce((all, point) => all + point.values[k], 0), row = rows.find(one => one.value === value)![of]; if (of === "visitors") expect(sum).toBeGreaterThanOrEqual(row); else expect([by, model, of, value, sum]).toEqual([by, model, of, value, expect.closeTo(row, 6)]); }
      }
    }
  });
  it("hold at each point what the report says of that day alone", async () => {
    const site = await crowd(8), values = ["Organic search", "Email", "Direct", UNKNOWN], slots = slotsOf(range, ZONE), seen = new Set<string>();
    for (const of of ["visitors", "leads", "signups", "customers", "payments", "revenue", "goals"] as Followed[]) {
      const { lines } = await sourceReport(site, range, { goal: "demo", lines: { of, values } });
      for (const i of slots.keys()) {
        if (!lines!.points[i].values.some(Boolean) && i % 5) continue;
        const { rows } = await sourceReport(site, { ...range, from: new Date(Math.max(slots[i].start, +range.from)), to: new Date(Math.min(slots[i + 1]?.start ?? Infinity, +range.to)) }, { goal: "demo" });
        expect([of, slots[i].at, ...lines!.points[i].values]).toEqual([of, slots[i].at, ...values.map(value => rows.find(row => row.value === value)?.[of] ?? 0)]); if (lines!.points[i].values.some(Boolean)) seen.add(of);
      }
    }
    expect(seen.size).toBe(7);
  });
  it("are empty for a row that is not there, and nobody pays for lines that nobody asked for", async () => {
    const site = await crowd(3, 8);
    expect((await sourceReport(site, range, {})).lines).toBeNull(); expect((await sourceReport(site, range, { lines: { of: "visitors", values: [] } })).lines).toBeNull();
    for (const of of ["visitors", "revenue"] as Followed[]) expect((await sourceReport(site, range, { lines: { of, values: ["no'body", "\\"] } })).lines!.points.every(point => point.values.join() === "0,0")).toBe(true);
  });
});

it("offers a link for the next post where somebody writes post after post", () => {
  for (const [by, value, place] of [["service", "X", "x"], ["referrer", "t.co", "x"], ["utm_source", "twitter", "x"], ["service", "LinkedIn", "linkedin"], ["referrer", "www.reddit.com", "reddit"]] as const) expect([value, nextPost(by, value)?.place]).toEqual([value, place]);
  for (const [by, value] of [["channel", "Organic social"], ["service", "Google"], ["service", "(none)"], ["service", UNKNOWN], ["utm_campaign", "x"], ["service", "constructor"]] as const) expect([value, nextPost(by, value)]).toEqual([value, null]);
});

describe("new and returning visitors", () => {
  /** `who` is an address for somebody who never agreed, and a name for somebody who did. */
  const visit = (site: Site, who: string, time: string, extra: Record<string, unknown> = {}) => recordBrowserHit(site, { n: "$pageview", u: "https://x.se/", ...(who.includes(".") ? {} : { vid: who.padEnd(24, "x") }), ...extra } as any, from(who.includes(".") ? who : "1.2.3.4"), at(time));
  it("add up to the visitors of the period and of every point, under every filter", async () => {
    const site = await crowd(24);
    // Two of three never agreed, so they are somebody else every day.
    await sql("update frondsight.sessions set visitor_id = 'd' || substr(visitor_id, 2) || extract(doy from started_at) where substr(visitor_id, 9, 2)::int % 3 > 0");
    for (const filters of [{}, { country: "SE" }, { channel: ["Direct", "Email"] }, { reached: "paid" }] as Filters[]) for (const asked of [{ range: "30d" }, { range: "30d", per: "week" }, { from: "2026-12-10T08:30Z", to: "2026-12-11T09:30Z" }]) {
      const range = resolveRange(asked, ZONE, NOW), { totals, points } = await visitorsBy(site, range, filters), web = await webOverview(site, range, filters), sum = ({ new: fresh, returning, unknown }: typeof totals) => fresh + returning + unknown;
      expect([asked, filters, sum(totals)]).toEqual([asked, filters, web.totals.visitors]); if ("range" in asked && !Object.keys(filters).length) expect(Object.values(totals).every(number => number > 0)).toBe(true); expect(web.series.map(point => [point.at, sum(points.get(point.at) ?? { new: 0, returning: 0, unknown: 0 })])).toEqual(web.series.map(point => [point.at, point.visitors])); expect([...points.keys()].every(at => web.series.some(point => point.at === at))).toBe(true);
    }
  });
  it("are told by who signed in and who agreed", async () => {
    const site = await makeSite(), days = resolveRange({ from: "2026-12-07", to: "2026-12-09" }, ZONE, NOW);
    // Ann agreed, came first long ago and again on two days. Bo agreed and is new on the 7th. Cy never agreed and signs in on the 8th, as he did in November. Whoever did neither is not known.
    await visit(site, "ann", "2026-10-01T10:00Z"); await visit(site, "ann", "2026-12-07T10:00Z"); await visit(site, "ann", "2026-12-08T10:00Z");
    await visit(site, "bo", "2026-12-07T11:00Z"); await visit(site, "bo", "2026-12-07T15:00Z"); await visit(site, "bo", "2026-12-09T11:00Z");
    await visit(site, "2.2.2.1", "2026-11-02T10:00Z", { aid: "a", uid: "cy" }); await visit(site, "2.2.2.2", "2026-12-08T09:00Z"); await visit(site, "2.2.2.2", "2026-12-08T12:00Z", { aid: "a", uid: "cy" });
    await visit(site, "3.3.3.3", "2026-12-08T10:00Z"); await visit(site, "4.4.4.4", "2026-12-09T10:00Z", { aid: "b", uid: "dee" });
    const { totals, points } = await visitorsBy(site, days);
    expect(totals).toEqual({ new: 2, returning: 2, unknown: 1 });
    expect(Object.fromEntries(points)).toEqual({ "2026-12-07T00:00": { new: 1, returning: 1, unknown: 0 }, "2026-12-08T00:00": { new: 0, returning: 2, unknown: 1 }, "2026-12-09T00:00": { new: 1, returning: 1, unknown: 0 } });
  });
  it("are not called returning because the clock goes back", async () => {
    const site = await makeSite(), night = resolveRange({ from: "2026-10-25", to: "2026-10-25", per: "hour" }, ZONE, NOW);
    // Two o'clock comes twice that night: at midnight and at one, by universal time.
    await visit(site, "ann", "2026-10-25T00:10Z"); await visit(site, "bo", "2026-10-25T01:10Z"); await visit(site, "bo", "2026-10-25T02:10Z");
    expect(Object.fromEntries((await visitorsBy(site, night)).points)).toEqual({ "2026-10-25T02:00": { new: 2, returning: 0, unknown: 0 }, "2026-10-25T03:00": { new: 0, returning: 1, unknown: 0 } });
  });
});
