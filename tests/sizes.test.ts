/** What filled a month of a plan, where it leads, and which size holds that: the counting, the words and the page. */
import { signedIn, type Browser } from "./signed-in.ts";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createElement, type ReactNode } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { at, from, hostedOn, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import WorkspacePage from "../app/workspace/[id]/page.tsx";
import { Providers } from "../components/app/providers.tsx";
import { CHORES } from "../lib/chores/list.ts";
import { runChores } from "../lib/chores/run.ts";
import { usage } from "../lib/chores/usage.ts";
import { siteById } from "../lib/core/sites.ts";
import { recordBrowserHit, recordServerEvents } from "../lib/ingest/record.ts";
import { countSite, daysOf, fillsOf, KINDS, sentIn, whole, type Counted, type Day, type Fills } from "../lib/usage/breakdown.ts";
import { written } from "../lib/usage/meter.ts";
import { about, advice, ahead, byTheEnd, loudest, monthly, mostly, perDay, weight } from "../lib/usage/pace.ts";

// The frame has menus of its own. Here only the page counts that stands in it.
vi.mock("@/components/arc-pro/screen-shell/screen-shell", () => ({ ScreenShell: ({ children }: { children: ReactNode }) => children, useScreenShell: () => ({ collapsed: false, compact: false, closeSidebar() {} }) }));

const NOW = at("2027-03-20T12:00:00Z"), MARCH = "2027-03", kept = globalThis as { __frondsightKept?: unknown };
let off = () => {};
beforeEach(async () => { await written(true); await reset(); delete kept.__frondsightKept; off = hostedOn(); });
afterEach(() => { off(); vi.useRealTimers(); });
afterAll(stop);

/** A workspace that has been here for a year, with these sites. */
async function open(sites = ["example.com"], extra: Record<string, unknown> = {}, plan: Record<string, unknown> = {}) {
  const workspace = await workspaceIn("active", { created_at: at("2026-03-20T00:00:00Z"), trial_ends_at: at("2026-04-03T00:00:00Z"), ...extra }, plan), ids: string[] = [];
  for (const [i, name] of sites.entries()) { ids.push(`${name.replace(/\W/g, "").slice(0, 12)}-${i}-${workspace.slice(0, 4)}`); await makeSite(ids[i], { workspace_id: workspace, name }); }
  return { workspace, ids };
}
/** Something that happened so often on a day, and what the plan has counted for it. */
async function bring(site: string, day: string, name: string, many: number, { source = "browser", revenue = null as number | null, lead = false, visits = 0, bytes = 200 } = {}) {
  const sessions = Array.from({ length: visits }, () => randomUUID());
  await sql(`insert into frondsight.events (site_id, ts, name, source, revenue, currency, dedupe_key, session_id) select $1, $2::timestamptz + n * interval '1 second', $3, $4, $5, case when $5::numeric is null then null else 'EUR' end,
    case when $6 then 'l:' || gen_random_uuid() else gen_random_uuid()::text end, ($7::uuid[])[1 + n % greatest(1, cardinality($7::uuid[]))] from generate_series(1, $8::int) n`, [site, `${day}T08:00:00Z`, name, source, revenue, lead, sessions, many]);
  await count(site, day, many, bytes);
}
/** As the meter does it: by workspace and day. */
const count = (site: string, day: string, many: number, bytes = 200) => sql(`insert into frondsight.usage as u (workspace_id, day, events, browser, bytes) select workspace_id, $2, $3, $3, $4 from frondsight.sites where id = $1
  on conflict (workspace_id, day) do update set events = u.events + excluded.events, browser = u.browser + excluded.browser, bytes = u.bytes + excluded.bytes`, [site, day, many, many * bytes]);
/** The small work in the background, once for each site, and what it remembers. */
async function countAll(ids: string[], now = NOW) {
  for (const id of ids) {
    const [known] = await sql<{ state: Counted }>("select state from frondsight.chores where id = 'usage' and site_id = $1", [id]), { days, more } = await countSite((await siteById(id))!, known?.state ?? {}, { now, forMs: 10_000 }); expect(more).toBe(false);
    await sql("insert into frondsight.chores (id, site_id, state) values ('usage', $1, $2) on conflict (id, coalesce(site_id, '')) do update set state = excluded.state", [id, JSON.stringify({ days })]);
  }
}
const rows = () => sql("select site_id, to_char(day, 'MM-DD') as day, kinds, names from frondsight.usage_sites order by 1, 2");
/** The parts, short enough to read: by site, by kind, and what is left over. */
const parts = ({ events, sites, kinds, rest }: Fills) => ({ events, sites: Object.fromEntries(sites.map(({ name, events }) => [name, events])), kinds: Object.fromEntries(kinds), rest });

describe("what an event was", () => {
  it("is one thing only, and money and leads come before the rest", async () => {
    const { workspace, ids: [site] } = await open();
    await bring(site, "2027-03-18", "$pageview", 10); await bring(site, "2027-03-18", "signup", 3); await bring(site, "2027-03-18", "order", 2, { source: "server", revenue: 49 }); await bring(site, "2027-03-18", "export", 4, { source: "server" });
    await bring(site, "2027-03-18", "invoice", 5, { source: "sync", revenue: 12 }); await bring(site, "2027-03-18", "login", 6, { source: "sync" }); await bring(site, "2027-03-18", "payment", 7, { source: "stripe", revenue: 5 }); await bring(site, "2027-03-18", "subscription_ended", 1, { source: "shopify" });
    await bring(site, "2027-03-18", "lead", 8, { source: "server", lead: true }); await bring(site, "2027-03-18", "lead", 1); await countAll([site]);
    expect(await rows()).toEqual([{ site_id: site, day: "03-18", kinds: { money: 15, leads: 8, views: 10, browser: 4, server: 4, sync: 6 }, names: { lead: 9, payment: 7, login: 6, invoice: 5, export: 4, signup: 3, order: 2, subscription_ended: 1 } }]);
    expect(parts(await fillsOf(workspace, MARCH, NOW))).toEqual({ events: 47, sites: { "example.com": 47 }, kinds: { money: 15, views: 10, leads: 8, sync: 6, browser: 4, server: 4 }, rest: 0 });
  });
  it("adds up to the number in the bar when everything has come in on its real way", async () => {
    const { workspace, ids: [id] } = await open(["example.com"], { created_at: new Date(Date.now() - 86_400_000 * 70) }), site = (await siteById(id))!, now = new Date();
    await sql("update frondsight.sites set hostnames = '{example.com}' where id = $1", [id]); const fresh = (await siteById(id, true))!;
    for (let i = 0; i < 5; i++) await recordBrowserHit(fresh, { n: i % 2 ? "cta" : "$pageview", u: `https://example.com/${i}`, k: randomUUID() }, from(`1.2.3.${i}`), now);
    await recordServerEvents(site, [{ event: "export", accountId: "acme" }, { event: "order", accountId: "acme", revenue: 49, currency: "EUR" }, { event: "lead", accountId: "acme", id: "7" }]); await written(true);
    const fills = await fillsOf(workspace, now.toISOString().slice(0, 7), now), [{ n }] = await sql("select count(*)::int as n from frondsight.events where site_id = $1", [id]);
    expect(n).toBe(8); expect(parts(fills)).toEqual({ events: 8, sites: { "example.com": 8 }, kinds: { views: 3, browser: 2, server: 1, money: 1, leads: 1 }, rest: 0 });
  });
});

describe("counting a day", () => {
  it("happens once it is over, and once more when something came late or was taken away", async () => {
    const { ids: [site] } = await open(); await bring(site, "2027-03-17", "$pageview", 5); await bring(site, "2027-03-19", "$pageview", 7); await bring(site, "2027-03-20", "$pageview", 9);
    await countAll([site]); expect((await rows()).map(({ day, kinds }) => [day, kinds.views])).toEqual([["03-17", 5], ["03-19", 7]]);
    // Nothing has changed, so nothing is counted, and what stands there is not touched.
    await sql("update frondsight.usage_sites set kinds = '{\"views\": 1}'"); await countAll([site]); expect((await rows()).map(({ kinds }) => kinds.views)).toEqual([1, 1]);
    await bring(site, "2027-03-17", "signup", 2); await countAll([site]); expect((await rows()).map(({ day, kinds }) => [day, kinds])).toEqual([["03-17", { views: 5, browser: 2 }], ["03-19", { views: 1 }]]);
    await sql("delete from frondsight.events where ts < '2027-03-18'"); await count(site, "2027-03-17", -7); await countAll([site]); expect((await rows()).map(({ day }) => day)).toEqual(["03-19"]);
  });
  it("reaches back to the first of the last month, and not to days from before the workspace was made", async () => {
    const { ids: [site] } = await open(["example.com"], { created_at: at("2027-02-10T15:00:00Z"), trial_ends_at: null }); for (const day of ["2027-02-09", "2027-02-10", "2027-03-01"]) await bring(site, day, "x", 1);
    await countAll([site]); expect((await rows()).map(({ day }) => day)).toEqual(["02-10", "03-01"]);
    const old = await open(["old.com"]); for (const day of ["2027-01-31", "2027-02-01"]) await bring(old.ids[0], day, "x", 1); await countAll(old.ids); expect((await rows()).filter(({ site_id }) => site_id === old.ids[0]).map(({ day }) => day)).toEqual(["02-01"]);
  });
  it("stops when its time is up, begins with the newest, and forgets nothing", async () => {
    const { ids: [id] } = await open(), site = (await siteById(id))!; for (const day of ["17", "18", "19"]) await bring(id, `2027-03-${day}`, "x", 3);
    const none = await countSite(site, { days: { "2027-03-18": 2 } }, { now: NOW, forMs: 0 }); expect(none).toMatchObject({ more: true, days: { "2027-03-17": 0, "2027-03-18": 2, "2027-03-19": 0 } }); expect(await rows()).toEqual([]);
    const over = new AbortController(); over.abort(); expect((await countSite(site, {}, { now: NOW, forMs: 9_000, signal: over.signal })).more).toBe(true); expect(await rows()).toEqual([]);
    const { days, more } = await countSite(site, none, { now: NOW, forMs: 9_000 }); expect(more).toBe(false); expect(days).toMatchObject({ "2027-03-17": 3, "2027-03-18": 3, "2027-03-19": 3 }); expect(await rows()).toHaveLength(3);
  });
  it("keeps the twenty names that came most, and takes any name for what it is", async () => {
    const { workspace, ids: [site] } = await open(); for (let i = 1; i <= 25; i++) await bring(site, "2027-03-19", `event_${i}`, i); for (const name of ["__proto__", "constructor", "<b>bold</b>"]) await bring(site, "2027-03-19", name, 40);
    await countAll([site]); const [{ names, kinds }] = await rows(); expect(Object.keys(names)).toHaveLength(20); expect(Object.entries(names)).toContainEqual(["__proto__", 40]); expect(names.event_9).toBe(9); expect(names.event_8).toBeUndefined(); expect(kinds).toEqual({ browser: 25 * 13 + 120 });
    expect((await fillsOf(workspace, MARCH, NOW)).names.slice(0, 4).map(({ name, events }) => [name, events])).toEqual([["<b>bold</b>", 40], ["__proto__", 40], ["constructor", 40], ["event_25", 25]]);
  });
  it("is small work for every site with events, one after the other, and for nobody on an install of one's own", async () => {
    vi.useRealTimers(); const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10), { ids: [busy, quiet] } = await open(["busy.com", "quiet.com"], { created_at: new Date(Date.now() - 86_400_000 * 90) }), other = await open(["other.com"], { created_at: new Date(Date.now() - 86_400_000 * 90) });
    expect(CHORES).toContain(usage); await bring(busy, day(1), "$pageview", 4); await sql("delete from frondsight.chores"); await runChores("quick", { chores: [usage], fresh: true }); await sql("update frondsight.chores set next_at = now()"); await runChores("quick", { chores: [usage] });
    expect((await sql("select site_id, state -> 'days' ->> $1 as events, error from frondsight.chores order by 1", [day(1)])).sort((a, b) => (a.site_id < b.site_id ? -1 : 1))).toEqual([busy, quiet].sort().map(site_id => ({ site_id, events: "4", error: null }))); expect((await rows()).map(({ site_id }) => site_id)).toEqual([busy]);
    expect(await sql("select 1 from frondsight.chores where site_id = $1", other.ids)).toEqual([]);
    off(); await sql("delete from frondsight.usage_sites"); expect(await usage.run((await siteById(busy))!, { state: {}, now: new Date(), signal: new AbortController().signal })).toBeUndefined(); expect(await rows()).toEqual([]); off = hostedOn();
  });
});

describe("a month in its parts", () => {
  it("has today in it, and yesterday also before the small work has come round to it", async () => {
    const { workspace, ids: [a, b] } = await open(["a.com", "b.com"]); await bring(a, "2027-03-18", "$pageview", 10); await countAll([a, b]);
    await bring(a, "2027-03-19", "$pageview", 20); await bring(b, "2027-03-19", "$pageview", 30); await bring(a, "2027-03-20", "$pageview", 40);
    expect(parts(await fillsOf(workspace, MARCH, NOW))).toEqual({ events: 100, sites: { "a.com": 70, "b.com": 30 }, kinds: { views: 100 }, rest: 0 });
    // One of the two has been counted by now, and nobody may count it twice.
    await countAll([a]); expect((await fillsOf(workspace, MARCH, NOW)).sites.map(({ events }) => events)).toEqual([70, 30]); delete kept.__frondsightKept; expect((await fillsOf(workspace, MARCH, NOW)).sites.map(({ events }) => events)).toEqual([70, 30]);
  });
  it("counts today anew every ten minutes at most, and says that something has just arrived", async () => {
    const { workspace, ids: [site] } = await open(); await bring(site, "2027-03-20", "$pageview", 5); expect((await fillsOf(workspace, MARCH, NOW)).rest).toBe(0);
    await bring(site, "2027-03-20", "$pageview", 5); expect(parts(await fillsOf(workspace, MARCH, NOW))).toEqual({ events: 10, sites: { "example.com": 5 }, kinds: { views: 5 }, rest: 5 });
    delete kept.__frondsightKept; expect((await fillsOf(workspace, MARCH, NOW)).rest).toBe(0);
  });
  it("says for which sites it is still counting, and only as long as that is so", async () => {
    const { workspace, ids: [a, b] } = await open(["a.com", "b.com"]), waiting = async (month = MARCH, now = NOW) => (await fillsOf(workspace, month, now)).waiting; await bring(a, "2027-03-10", "x", 5); await bring(b, "2027-02-10", "x", 5); await bring(b, "2027-03-20", "x", 5);
    expect([await waiting(), await waiting("2027-02")]).toEqual([[a, b], [a, b]]); await countAll([a]);
    expect([await waiting(), await waiting("2027-02")]).toEqual([[b], [b]]); await countAll([b]); expect([await waiting(), await waiting("2027-02")]).toEqual([[], []]);
    await bring(a, "2027-03-10", "x", 1); expect([await waiting(), await waiting("2027-02")]).toEqual([[a, b], []]);
  });
  it("keeps the month in which something happened apart from the one in which it is counted", async () => {
    const { workspace, ids: [site] } = await open(), early = at("2027-03-01T00:10:00Z"); await bring(site, "2027-02-27", "x", 1); await bring(site, "2027-02-28", "x", 2); await bring(site, "2027-03-01", "x", 4); await sql("update frondsight.events set ts = '2027-03-01T00:01:00Z' where ts >= '2027-03-01'");
    expect([(await fillsOf(workspace, "2027-02", early)).sites[0].events, (await fillsOf(workspace, MARCH, early)).sites[0].events]).toEqual([2, 4]);
    await sql("delete from frondsight.chores"); await countAll([site], early); delete kept.__frondsightKept; const last = await fillsOf(workspace, "2027-02", early); expect(parts(last)).toEqual({ events: 3, sites: { "example.com": 3 }, kinds: { browser: 3 }, rest: 0 }); expect((await fillsOf(workspace, MARCH, early)).events).toBe(4);
  });
  it("says what was deleted since, and shows nobody the sites of others", async () => {
    const { workspace, ids: [a, b] } = await open(["a.com", "b.com"]), other = await open(["other.com"]); await bring(a, "2027-03-18", "x", 60); await bring(b, "2027-03-18", "x", 40); await bring(other.ids[0], "2027-03-18", "x", 500); await countAll([a, b, ...other.ids]);
    await sql("update frondsight.sites set closed_at = now() where id = $1", [b]); expect(parts(await fillsOf(workspace, MARCH, NOW))).toEqual({ events: 100, sites: { "a.com": 60 }, kinds: { browser: 60 }, rest: 40 });
    await sql("delete from frondsight.sites where id = $1", [b]); expect(parts(await fillsOf(workspace, MARCH, NOW))).toMatchObject({ sites: { "a.com": 60 }, rest: 40 }); expect((await rows()).map(({ site_id }) => site_id).sort()).toEqual([a, ...other.ids].sort());
  });
  it("adds up for forty sites", async () => {
    const { workspace, ids } = await open(Array.from({ length: 40 }, (_, i) => `site-${i}.com`)); for (const [i, id] of ids.entries()) await bring(id, "2027-03-18", i % 2 ? "$pageview" : "x", i + 1);
    await countAll(ids); for (const [i, id] of ids.entries()) for (const day of ["19", "20"]) await bring(id, `2027-03-${day}`, i % 2 ? "$pageview" : "x", i + 1);
    await countAll(ids.slice(0, 20)); const fills = await fillsOf(workspace, MARCH, NOW); expect(fills.events).toBe(3 * 820); expect(fills.rest).toBe(0); expect(fills.sites).toHaveLength(40); expect(fills.sites[0]).toMatchObject({ name: "site-39.com", events: 120 });
  });
});

describe("where it leads", () => {
  const days = (first: string, ...events: number[]): Day[] => events.map((events, i) => ({ day: new Date(at(`${first}T00:00:00Z`).getTime() + i * 86_400_000).toISOString().slice(0, 10), events }));
  it("goes by the last seven days that are over, without the one on which it began", () => {
    expect(perDay(days("2027-03-01", 0, 0, 5, 100, 200, 300, 7), "2027-03-07")).toBe(200); expect(perDay(days("2027-03-01", 0, 0, 5, 100, 200, 7), "2027-03-06")).toBeNull(); expect(perDay(days("2027-03-01", 0, 0), "2027-03-02")).toBeNull(); expect(perDay([], "2027-03-02")).toBeNull();
    expect(perDay(days("2027-03-01", 9_999, 9_999, 1, 2, 3, 4, 5, 6, 7, 50), "2027-03-10")).toBe(4);
  });
  it("says nothing before the fourth day of a month, also when it knows the month before", () => {
    const full = days("2027-02-01", ...Array(32).fill(100)); expect(ahead(full.slice(0, 31), "2027-03-03")).toBeNull(); expect(ahead(full, "2027-03-04")).toMatchObject({ events: 3_100, days: expect.objectContaining({ length: 27 }) });
  });
  it("climbs day by day to the last one, from what is there already on a day with a rush", () => {
    const calm = ahead(days("2027-03-20", ...Array(8).fill(10)), "2027-03-27")!; expect(calm.events).toBe(70 + 10 + 40); expect(calm.days).toEqual([{ day: "2027-03-28", events: 90 }, { day: "2027-03-29", events: 100 }, { day: "2027-03-30", events: 110 }, { day: "2027-03-31", events: 120 }]);
    expect(ahead(days("2027-03-20", ...Array(7).fill(10), 500), "2027-03-27")!.events).toBe(70 + 500 + 40); expect(ahead(days("2027-03-20", ...Array(12).fill(10)), "2027-03-31")).toEqual({ events: 120, days: [] });
  });
  it("is written with two digits, and never below what it is", () => { expect([0, 7, 99, 100, 101, 95_400, 95_000, 642_312, 1_000_000, 9_990_000].map(about)).toEqual(["0", "7", "99", "100", "110", "96,000", "95,000", "650,000", "1,000,000", "10,000,000"]); });
  it("names the size that holds it, with its price, and says so when nobody can buy that yet", () => {
    const now = { limit: 500_000 }, say = (events: number, times?: number) => byTheEnd(now, events, "2027-03-20", times);
    expect(say(480_000)).toBe("At this pace about 480,000 by 31 March."); expect(say(640_000)).toBe("At this pace about 640,000 by 31 March. The plan with 1,000,000 events costs €19 a month, without VAT."); expect(byTheEnd({ limit: null }, 9e9, "2027-02-10")).toBe("At this pace about 9,000,000,000 by 28 February.");
    expect(say(3_000_000)).toBe("At this pace about 3,000,000 by 31 March. 5,000,000 events a month cost €59 a month, without VAT. We have to try that size first, so write to support@example.com."); expect(say(30_000_000)).toBe("At this pace about 30,000,000 by 31 March. We have no price for that yet, so write to support@example.com.");
    // Few events with a lot in them need a larger plan as well.
    expect(say(300_000, 3)).toBe("At this pace about 300,000 by 31 March. The plan with 1,000,000 events costs €19 a month, without VAT."); expect(weight({ events: 100, bytes: 600_000 })).toBe(3); expect(weight({ events: 100, bytes: 6 })).toBe(1); expect(weight({ events: 0, bytes: 0 })).toBe(1);
  });
  it("tells whoever tries it what a month would be", () => {
    const rate = (events: number, times?: number) => monthly(days("2027-03-01", ...Array(8).fill(events)), "2027-03-08", times);
    expect(rate(3_150)).toBe("At this pace you have about 95,000 events a month. The plan with 100,000 events holds that, and costs €5 a month, without VAT."); expect(rate(1_000_000)).toBe("At this pace you have about 30,000,000 events a month. We have no price for that yet, so write to support@example.com."); expect(rate(0)).toBe(""); expect(monthly([], "2027-03-08")).toBe("");
    expect(rate(50_000)).toContain("2,000,000 events a month cost €29 a month"); expect(rate(3_150, 2)).toContain("The plan with 500,000 events holds that");
  });
});

describe("what to do about it", () => {
  /** A month from what each site sent: its name, page views, and events by name. */
  const month = (sites: [name: string, views: number, names?: Record<string, number>, kind?: keyof typeof KINDS][], rest = 0): Fills => {
    const filled = sites.map(([name, views, names = {}, kind = "browser"], i) => { const events = Object.values(names).reduce((all, n) => all + n, 0); return { id: `s${i}`, name, events: views + events, kinds: ([["views", views], [kind, events]] as Fills["kinds"]).filter(([, n]) => n).sort((a, b) => b[1] - a[1]), names: Object.entries(names).sort((a, b) => b[1] - a[1]) }; }).sort((a, b) => b.events - a.events);
    return { month: MARCH, waiting: [], events: filled.reduce((all, { events }) => all + events, 0) + rest, bytes: 0, sites: filled, kinds: [], names: filled.flatMap(site => site.names.map(([name, events]) => ({ site, name, events }))).sort((a, b) => b.events - a.events), rest };
  };
  it("is said about one event that makes up more than two fifths", () => {
    expect(loudest(month([["a.com", 59, { scroll_50: 41 }]]))).toMatchObject({ name: "scroll_50", events: 41 }); expect(loudest(month([["a.com", 60, { scroll_50: 40 }]]))).toBeUndefined(); expect(loudest(month([["a.com", 100]]))).toBeUndefined();
    expect(advice("scroll_50", .61, { sent: 5_000, visits: 500 })).toBe('"scroll_50" makes up 61% of your events. Sent once in a visit, it would be about a tenth of that.');
    expect([[1_000, 500], [1_000, 400], [1_000, 20], [1_000, 501], [99, 1], [0, 0], [105, 10]].map(([sent, visits]) => advice("x", .5, { sent, visits }).split(". ")[1] ?? "")).toEqual(["Sent once in a visit, it would be about half of that.", "Sent once in a visit, it would be about a third of that.", "Sent once in a visit, it would be less than a tenth of that.", "", "", "", "Sent once in a visit, it would be less than a tenth of that."]);
  });
  it("knows from one day how often an event was sent in a visit", async () => {
    const { ids: [site] } = await open(); await bring(site, "2027-03-19", "scroll_50", 300, { visits: 30 }); await bring(site, "2027-03-18", "scroll_50", 50, { visits: 5 }); await bring(site, "2027-03-19", "other", 9, { visits: 9 }); expect(await sentIn(site, "scroll_50", "2027-03-19")).toEqual({ sent: 300, visits: 30 });
  });
  it("names in a mail what came most: of several sites the largest and what came most there", () => {
    expect(mostly(month([["example.com", 200, { scroll_50: 580 }], ["b.com", 220]]))).toBe('Most of them came from example.com (78%), and most of those were "scroll_50" (74%).');
    expect(mostly(month([["a.com", 34], ["b.com", 33], ["c.com", 33]]))).toBe("The largest part of them came from a.com (34%), and most of those were page views (100%).");
    expect(mostly(month([["a.com", 82, { x: 18 }]]))).toBe("Most of them were page views (82%)."); expect(mostly(month([["a.com", 10, { x: 45, y: 45 }]]))).toBe("Most of them were events from your website (90%)."); expect(mostly(month([["a.com", 10, { x: 45, y: 45 }, "sync"]]))).toBe("Most of them were events from your database (90%).");
    expect(mostly(month([["a.com", 40, { x: 30, y: 30 }, "money"]]))).toBe("Most of them were payments and subscriptions (60%).");
  });
  it("says nothing in a mail when half of the month cannot be told apart, and cleans what a customer has named", () => {
    expect(mostly(month([["a.com", 49]], 51))).toBeUndefined(); expect(mostly(month([["a.com", 50]], 50))).toBe("Most of them were page views (50%)."); expect(mostly(month([]))).toBeUndefined();
    expect(mostly(month([["a\u001b[31m.com", 1, { "scroll\u0007": 99 }]]))).not.toMatch(/[\u0000-\u001f]/); expect(whole(month([]))).toBe(1);
  });
  it("repeats nothing in a mail that a stranger could have written there", () => {
    const said = (name: string) => mostly(month([["a.com", 1, { [name]: 99 }]]))!;
    for (const name of ["Pay at https://evil.example", "go to evil.app now", "mail me@evil", "Your account is locked so call this number", "x".repeat(61)]) expect(said(name)).toBe("Most of them were events from your website (99%).");
    for (const name of ["scroll_50", "Signup completed", "checkout/start", "user:created", "Plan 2.0 seen", "Köp nu"]) expect(said(name)).toBe(`Most of them were "${name}" (99%).`);
  });
});

/** A page as it stands in the root layout. */
const show = async (who: Browser, id: string, query: Record<string, string> = {}) => (await who.show(props => createElement(Providers, { service: { hosted: true, support: "support@example.com" }, children: createElement(WorkspacePage as never, props) }), { id }, { tab: "plan", ...query })).split("What fills the month").slice(1).join(" ");
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replaceAll("&quot;", '"').replace(/\s+/g, " ").replace(/ ([.,])/g, "$1").trim();

describe("the page", () => {
  const today = () => { vi.useFakeTimers({ toFake: ["Date"], now: NOW }); };
  it("shows whoever runs the workspace the parts, the pace, and what to do", async () => {
    today(); const { workspace, ids: [a, b] } = await open(["example.com", "shop.example.com"]), ann = await signedIn(await makeMember("ann@example.com", "admin", workspace)), vic = await signedIn(await makeMember("vic@example.com", "viewer", workspace));
    for (let n = 1; n <= 20; n++) { const day = `2027-03-${String(n).padStart(2, "0")}`; await bring(a, day, "$pageview", 20); await bring(a, day, "<b>scroll</b>", 60, { visits: 6 }); await bring(b, day, "order", 10, { source: "stripe", revenue: 5 }); await count(a, day, 24_910); }
    await countAll([a, b]); const html = await show(ann, workspace), text = words(html);
    expect(text).toContain("At this pace about 780,000 by 31 March. The plan with 1,000,000 events costs EUR 19 a month, without VAT."); expect(text).toContain("Your plan: 500,000"); expect(html).toContain("Events in March over time. Your plan: 500,000.");
    expect(html).not.toContain("<b>scroll"); expect(html).toContain("&lt;b&gt;scroll&lt;/b&gt;, example.com"); expect(text).toContain("By site example.com 1,600 0.3% shop.example.com 200 &lt;0.1% Deleted since, or just arrived 498,200 99.6%"); expect(text).toContain("Payments and subscriptions 200"); expect(html).toContain(`href="/${a}"`);
    expect(text).not.toContain("Last month"); expect(await show(vic, workspace)).toBe("");
  });
  it("shows the last month without a word about the future, and only when there was something", async () => {
    today(); const { workspace, ids: [site] } = await open(), ann = await signedIn(await makeMember("ann@example.com", "admin", workspace)); expect(await show(ann, workspace)).toBe("");
    await bring(site, "2027-02-03", "$pageview", 300); await bring(site, "2027-02-28", "scroll_50", 700, { visits: 70 }); await countAll([site]);
    const now = words(await show(ann, workspace)); expect(now).toContain("Last month"); expect(now).toContain("Nothing has come in yet."); expect(now).not.toContain("scroll_50");
    const last = words(await show(ann, workspace, { month: "last" })); expect(last).toContain("What came in during February, counted in days that begin at midnight UTC."); expect(last).toContain("Your plan today: 500,000"); expect(last).toContain("Page views 300 30%"); expect(last).toContain('"scroll_50" makes up 70% of your events. Sent once in a visit, it would be about a tenth of that.'); expect(last).not.toContain("At this pace"); expect(last).not.toContain("By site");
  });
  it("tells whoever tries it which size would do, and says when the events are large", async () => {
    today(); const { workspace, ids: [site] } = await open(["example.com"], { created_at: at("2027-03-10T09:00:00Z"), trial_ends_at: at("2027-03-24T09:00:00Z") }, { status: "none", plan: null, events: null, subscription_id: null }), ann = await signedIn(await makeMember("ann@example.com", "admin", workspace));
    for (let day = 10; day <= 20; day++) { await bring(site, `2027-03-${day}`, "$pageview", 10); await count(site, `2027-03-${day}`, 14_990, 5_100); } await countAll([site]); const text = words(await show(ann, workspace));
    expect(text).toContain("At this pace you have about 450,000 events a month."); expect(text).toContain("The trial: 1,000,000"); expect(text).toContain("Your events take up 5.1 kB each, and the plan has room for 2 kB."); expect(text).toContain("2,000,000 events a month cost EUR 29 a month");
  });
  it("says that it is still counting, and has that done at once", async () => {
    today(); const { workspace, ids: [site] } = await open(), ann = await signedIn(await makeMember("ann@example.com", "admin", workspace)); await bring(site, "2027-03-05", "$pageview", 900); await bring(site, "2027-03-20", "$pageview", 100);
    const before = words(await show(ann, workspace)); expect(before).toContain("Not counted yet, or deleted since 900 90%"); expect(before).toContain("We are still counting. Look again in a minute."); const [chore] = await sql("select id, site_id, next_at <= now() as due from frondsight.chores"); expect(chore).toEqual({ id: "usage", site_id: site, due: true });
    await countAll([site]); const later = words(await show(ann, workspace)); expect(later).toContain("Page views 1,000 100%"); expect(later).not.toContain("still counting"); expect(later).not.toContain("Not counted yet");
  });
  it("counts bots beside it", async () => {
    today(); const { workspace, ids: [site] } = await open(), ann = await signedIn(await makeMember("ann@example.com", "admin", workspace)); await bring(site, "2027-03-18", "$pageview", 5); expect(words(await show(ann, workspace))).not.toContain("Bots have");
    await sql("update frondsight.usage set bots = 41200"); delete (globalThis as any).__frondsightCrawls; expect(words(await show(ann, workspace))).toContain("Bots have a room of their own beside this: 41,200 of 500,000 visits in March.");
  });
  it("gives the days with their dates", async () => { const { workspace, ids: [site] } = await open(["a.com"], { created_at: at("2027-03-18T23:59:00Z"), trial_ends_at: null }); await bring(site, "2027-03-19", "x", 2); expect(await daysOf(workspace, NOW)).toEqual([{ day: "2027-03-18", events: 0 }, { day: "2027-03-19", events: 2 }, { day: "2027-03-20", events: 0 }]); });
});

describe("a size", () => {
  /** What customers and whoever runs the service read about plans. Elsewhere the words are those of a made-up customer. */
  const TOLD = ["lib/billing", "lib/launch", "lib/legal", "lib/usage", "lib/workspace", "components/account", "components/public", "components/workspace", "app/(public)", "app/account", "app/new", "app/workspace", "app/actions", "scripts/operator.ts", "scripts/setup.ts", "deploy/hosted", "docs/hosting.md", "docs/server.md", "docs/service.md"];
  const files = (path: string): string[] => (statSync(path).isDirectory() ? readdirSync(path).flatMap(name => files(`${path}/${name}`)) : [path]);
  it("is called by its events and never by a name", () => {
    const all = TOLD.flatMap(files); expect(all.length).toBeGreaterThan(100);
    expect(all.filter(path => /\b(Starter|Growth|Scale)\b/.test(readFileSync(path, "utf8")))).toEqual([]);
  });
  it("is tried only after somebody has read how much room that takes", () => {
    const run = (...words: string[]) => { const { status, stdout, stderr } = spawnSync(process.execPath, ["scripts/try-size.ts", ...words], { encoding: "utf8", env: { PATH: process.env.PATH, DATABASE_URL: "postgres://nobody:nothing@127.0.0.1:1/none" } as unknown as NodeJS.ProcessEnv }); return { status, said: (stdout + stderr).trim() }; };
    expect(run("2,000,000")).toEqual({ status: 0, said: "2,000,000 events a month for 24 months, and 3,000 for each of 100 small customers, are 55,200,000 events. Their database takes up about 38 GB, and while it is filled Postgres writes about 2 GB more beside it.\n\nNothing has been done yet. Add --yes to begin." });
    expect(run("2000000", "--free", "30000000000", "--yes")).toEqual({ status: 1, said: "2,000,000 events a month for 24 months take up about 38 GB with the small customers beside them, and 2 GB more while they are made. This disk has 28 GB left." });
    for (const words of [[], ["many"], ["0"], ["2000000", "5000000"], ["2000000", "--months", "25"], ["2000000", "--months", "0"], ["2000000", "--fast"]]) { const { status, said } = run(...words); expect(status).toBe(1); expect(said).toContain("node scripts/try-size.ts <events a month>"); }
    const { status, said } = run("2000000", "--yes"); expect(status).toBe(1); expect(said).toMatch(/There is no build of the app yet|The database did not answer/);
  });
  it("is tried by one at a time, never where there are customers, and again after a trial that was cut off", () => {
    const folder = mkdtempSync(`${tmpdir()}/frondsight-size-`), env = `${folder}/.env`, asked = () => (existsSync(`${folder}/asked`) ? readFileSync(`${folder}/asked`, "utf8") : "");
    try {
      copyFileSync("deploy/hosted/try-size.sh", `${folder}/try-size.sh`);
      // It keeps what it was asked, and while the size is tried it does what the test wants.
      writeFileSync(`${folder}/docker`, `#!/bin/bash\necho "$*" >>"${folder}/asked"\ncase "$*" in info*) echo / ;; *try-size.ts*) eval "$MEANWHILE" ;; esac\n`, { mode: 0o755 });
      const run = (meanwhile = "") => { rmSync(`${folder}/asked`, { force: true }); const { status, stdout, stderr } = spawnSync("bash", [`${folder}/try-size.sh`, "2000000", "--yes"], { encoding: "utf8", env: { PATH: `${folder}:${process.env.PATH}`, MEANWHILE: meanwhile, HERE: folder } as unknown as NodeJS.ProcessEnv }); return { status, said: (stdout + stderr).trim() }; };
      const DOWN = /down -v --remove-orphans/g;
      writeFileSync(env, "DOMAIN=stats.example.com\n"); expect(run()).toEqual({ status: 1, said: expect.stringContaining("this is the server of the service") }); expect(asked()).toBe(""); expect(readFileSync(env, "utf8")).toBe("DOMAIN=stats.example.com\n");
      rmSync(env); expect(run()).toEqual({ status: 0, said: "" }); expect(asked().match(DOWN)).toHaveLength(1); expect(existsSync(env)).toBe(false);
      // The server went down in the middle: what it had begun goes away before the next one begins.
      writeFileSync(env, ""); expect(run()).toEqual({ status: 0, said: "" }); expect(asked()).toMatch(/^compose --progress quiet down -v --remove-orphans\ncompose build/); expect(asked().match(DOWN)).toHaveLength(2); expect(existsSync(env)).toBe(false);
      // A second one beside it stops at once, and takes nothing away from the first.
      expect(run(`bash "$HERE/try-size.sh" 5000000 --yes; test -e "$HERE/.env"`)).toEqual({ status: 0, said: "A size is being tried here already. Wait until that is over." }); expect(asked().match(DOWN)).toHaveLength(1);
      // Somebody set the service up while it ran. Without the settings nobody could read what is encrypted.
      run(`echo APP_SECRET=kept >"$HERE/.env"`); expect(readFileSync(env, "utf8")).toBe("APP_SECRET=kept\n");
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });
});
