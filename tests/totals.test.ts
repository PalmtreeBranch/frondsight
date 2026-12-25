import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { history } from "../lib/chores/history.ts";
import type { Site } from "../lib/core/sites.ts";
import { resolveRange } from "../lib/query/range.ts";
import { signedIn } from "./signed-in.ts";
import pg from "pg";
import { admin, at, inDays, insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";

const { dropOldData } = await import("../lib/core/scheduler.ts"), { siteById, forgetSite } = await import("../lib/core/sites.ts");
const { keptTotals, letGo, LISTED, makeAhead, QUIET, LARGE } = await import("../lib/history/totals.ts"), { breakdown, webOverview } = await import("../lib/query/web.ts"), { visitorsBy } = await import("../lib/query/returning.ts");
const { deleteTotals, saveKeep, whatGoes } = await import("../app/actions/keep.ts");
type Key = import("../lib/query/web.ts").BreakdownKey;

const NOW = at("2026-12-23T12:00:00Z"), ZONE = "Europe/Stockholm", MEMBER = { kind: "member" as const, accounts: true }, PLAIN = { kind: "member" as const, accounts: false }, SHARE = { kind: "share" as const, accounts: false };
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
/** By the day, also when it is a single one: no total knows the hour. */
const range = (from: string, to: string) => ({ ...resolveRange({ from, to }, ZONE, NOW), bucket: "day" as const });
/** Everything that a page shows of one day, with what stands beside each value. */
async function shows(site: Site, day: string) {
  const period = range(day, day), { totals: { imported, ...totals }, series } = await webOverview(site, period), lists: Record<string, unknown> = {};
  for (const key of LISTS) for (const [name, viewer] of Object.entries(key === "event" ? { all: MEMBER, plain: PLAIN, share: SHARE, nobody: undefined } : { all: MEMBER })) lists[`${key} ${name}`] = (await breakdown(site, period, key, {}, 1_000, [], viewer)).map(({ value, visitors, extra }) => [value, visitors, extra]);
  return { totals, series: series.map(({ imported, ...point }) => point), lists };
}
const days = (first: string, n: number) => Array.from({ length: n }, (_, i) => new Date(at(`${first}T00:00:00Z`).getTime() + i * 86_400_000).toISOString().slice(0, 10));
/** Whatever a test did, the row knows how much room its totals take up. */
afterEach(async () => { expect(await sql("select i.id from frondsight.imports i where i.source = 'own' and i.rows <> (select count(*) from frondsight.imported d where d.import_id = i.id)")).toEqual([]); });
const gone = async () => (await sql("select days::text, first_day::text, last_day::text, redo_from::text from frondsight.imports where source = 'own'"))[0];

describe("a day that goes", () => {
  it("shows the same before, after its totals are written, half way, and when its visits are gone", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 1 }); await world();
    const all = days("2026-10-20", 12), before = new Map<string, Awaited<ReturnType<typeof shows>>>();
    for (const day of all) before.set(day, await shows(await site(), day));
    const same = async (step: string) => { for (const day of all) {
      const was = before.get(day)!, is = await shows(await site(), day), quiet = was.totals.visitors < QUIET && (await sql("select 1 from frondsight.imports i where i.source = 'own' and i.days @> $1::date", [day])).length;
      for (const key of ["country", "device", "browser", "os"]) if (quiet) { expect(is.lists[`${key} all`], `${step} ${day}`).toEqual([["(others)", was.totals.visitors, undefined]]); delete is.lists[`${key} all`]; }
      const wanted = quiet ? { ...was, lists: Object.fromEntries(Object.entries(was.lists).filter(([key]) => !/^(country|device|browser|os) /.test(key))) } : was;
      expect(is, `${step} ${day}`).toEqual({ ...wanted, totals: { ...was.totals, bounceRate: expect.closeTo(was.totals.bounceRate, 9), duration: expect.closeTo(was.totals.duration, 6) }, series: was.series.map(point => ({ ...point, bounceRate: expect.closeTo(point.bounceRate, 9), duration: expect.closeTo(point.duration, 6) })) });
    } };
    // A visitor who came by two sources stands in both, so lists by channel can only be compared where nobody did.
    const mixed = await sql("select 1 from frondsight.sessions group by (started_at at time zone $1)::date, visitor_id having count(distinct (channel, utm_campaign)) > 1", [ZONE]); expect(mixed.length).toBeGreaterThan(0);
    for (const view of before.values()) delete view.lists["channel all"]; const real = LISTS.splice(0, 1);
    const since = at("2026-10-26T00:00:00Z");
    expect(await letGo("s1", since)).toMatchObject({ until: at("2026-10-20T22:00:00Z"), more: true }); await same("one day");
    for (let more = true; more;) ({ more } = await letGo("s1", since)); await same("until the 25th");
    // Half of what may go is gone, and somebody pulls the plug.
    await sql("delete from frondsight.sessions where started_at < $1 and right(id::text, 1) in ('1', '3', '5', '7')", [at("2026-10-24T22:00:00Z")]); await same("half way");
    await dropOldData(await site(), at("2026-11-26T12:00:00Z")); await same("gone");
    expect(await sql("select min(started_at) >= '2026-10-25 22:00Z' as ok from frondsight.sessions")).toEqual([{ ok: true }]);
    await dropOldData(await site(), NOW); await same("all of it"); LISTS.unshift(...real);
    expect(await sql("select count(*)::int as n from frondsight.sessions")).toEqual([{ n: 0 }]);
    expect(await gone()).toMatchObject({ days: "{[2026-10-20,2026-11-23)}", first_day: "2026-10-20", last_day: "2026-11-22" });
    const whole = range("2026-10-20", "2026-10-31"), by = await visitorsBy(await site(), whole); expect(by.totals).toEqual({ new: 0, returning: 0, unknown: (await webOverview(await site(), whole)).totals.visitors });
  });

  it("adds up what a slow count of the same rows finds", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 1 }); await world("2026-10-23", 4, 40);
    const visits = await sql("select s.*, (s.started_at at time zone $1)::date::text as day from frondsight.sessions s where s.account_id is distinct from 'ours'", [ZONE]);
    const people = (list: any[]) => { const joined = new Map<string, string>(); for (const { visitor_id, user_id } of list) if (user_id) joined.set(visitor_id, user_id); return new Set(list.map(row => (row.user_id ? `u:${row.user_id}` : joined.has(row.visitor_id) ? `u:${joined.get(row.visitor_id)}` : row.visitor_id))).size; };
    const count = (list: any[]) => [people(list), list.length, list.reduce((n, row) => n + row.pageviews, 0), list.filter(row => row.pageviews <= 1 && !row.custom_events).length, Math.round(list.reduce((n, row) => n + (row.last_at - row.started_at) / 1_000, 0))].join(" ");
    const groups = (key: (row: any) => string) => { const found = new Map<string, any[]>(); for (const row of visits) found.set(`${row.day} ${key(row)}`, [...(found.get(`${row.day} ${key(row)}`) ?? []), row]); return Object.fromEntries([...found].map(([name, list]) => [name, count(list)])); };
    await dropOldData(await site(), at("2026-12-20T12:00:00Z"));
    const kept = async (kind: string, name: string) => Object.fromEntries((await sql(`select day::text || ' ' || ${name} as name, concat_ws(' ', visitors, visits, pageviews, bounces, seconds) as sums from frondsight.imported where kind = $1`, [kind])).map(row => [row.name, row.sums]));
    expect(await kept("all", "''")).toEqual(groups(() => "")); expect(await kept("exit", "value")).toEqual(groups(row => row.exit_path)); expect(await kept("country", "coalesce(value, '-')")).toEqual(groups(row => (people(visits.filter(({ day }) => day === row.day)) < QUIET ? "-" : row.country ?? "-")));
    expect(await kept("source", "concat_ws('|', channel, auto_channel, referrer_host, utm_source, utm_medium, utm_campaign)")).toEqual(groups(row => [row.channel, row.auto_channel, row.referrer_host, row.utm_source, row.utm_medium, row.utm_campaign].filter(Boolean).join("|")));
  });

  it("keeps the largest pages and names, and one row for the rest that every channel has of its own", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 1 });
    await sql(`insert into frondsight.sessions (site_id, id, visitor_id, started_at, last_at, pageviews, channel, auto_channel, referrer_host, entry_path) select 's1', md5('a' || i)::uuid, 'w' || i, '2026-10-01T10:00Z', '2026-10-01T10:00Z', 1, case when i % 2 = 0 then 'Social' else 'Referral' end, 'Referral', 'h' || i || '.example.com', '(others)' from generate_series(1, 201) i`);
    await sql("insert into frondsight.events (site_id, ts, name, source, path, session_id, visitor_id) select 's1', started_at, x.name, 'browser', case when x.name = '$pageview' then '/' || visitor_id end, id, visitor_id from frondsight.sessions cross join lateral (values ('$pageview'), ('e' || (substr(visitor_id, 2)::int % 60))) x (name)");
    await dropOldData(await site(), NOW); const day = range("2026-10-01", "2026-10-01"), now = await site();
    const pages = await breakdown(now, day, "page"), names = await breakdown(now, day, "event", {}, 100, [], MEMBER);
    expect(await sql("select kind, rest, count(*)::int as n, sum(visitors)::int as visitors from frondsight.imported where kind in ('page', 'event', 'source') group by 1, 2 order by 1, 2")).toEqual([{ kind: "event", rest: false, n: LISTED.event, visitors: expect.any(Number) }, { kind: "event", rest: true, n: 1, visitors: expect.any(Number) }, { kind: "page", rest: false, n: LISTED.page, visitors: 200 }, { kind: "page", rest: true, n: 1, visitors: 1 }, { kind: "source", rest: false, n: LISTED.source, visitors: 100 }, { kind: "source", rest: true, n: 2, visitors: 101 }]);
    expect(pages).toHaveLength(100); expect(names.find(row => row.value === "(others)")!.visitors + names.filter(row => row.value !== "(others)").reduce((n, row) => n + row.visitors, 0)).toBe(201);
    expect(Object.fromEntries((await breakdown(now, day, "channel")).map(row => [row.value, row.visitors]))).toEqual({ Social: 100, Referral: 101 }); expect(await breakdown(now, day, "entry")).toMatchObject([{ value: "(others)", visitors: 201 }]);
    // No totals of ours know a host, so nothing is claimed about one.
    expect(await breakdown(now, day, "host")).toEqual([]);
  });

  it("counts a visit for the day it began, also over midnight and when the clocks change", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 1 });
    // The clocks go back on 25 October: that day begins at 22:00 UTC and has 25 hours.
    await came("2026-10-23T21:50:00Z", {}, ["/late", "/later"], [], 20); await came("2026-10-24T21:59:00Z"); await came("2026-10-24T22:00:00Z"); await came("2026-10-25T22:59:00Z"); await came("2026-10-25T23:00:00Z");
    await dropOldData(await site(), NOW);
    expect(await sql("select day::text, visits from frondsight.imported where kind = 'all' order by 1")).toEqual([{ day: "2026-10-23", visits: 1 }, { day: "2026-10-24", visits: 1 }, { day: "2026-10-25", visits: 2 }, { day: "2026-10-26", visits: 1 }]);
    expect(await sql("select value, day::text from frondsight.imported where kind = 'page' and value like '/l%' order by 1")).toEqual([{ value: "/late", day: "2026-10-23" }, { value: "/later", day: "2026-10-23" }]);
  });

  it("does not count or lose a visit when the time zone changes in between", async () => {
    for (const [first, then] of [["UTC", "Asia/Kathmandu"], ["Asia/Kathmandu", "America/New_York"]]) {
      await reset(); await makeSite("s1", { timezone: first, retention_months: 1 }); for (let hour = 0; hour < 96; hour++) await came(new Date(at("2026-10-20T00:30:00Z").getTime() + hour * 3_600_000));
      await dropOldData(await site(), at("2026-11-22T12:00:00Z")); await sql("update frondsight.sites set timezone = $1", [then]);
      const count = async () => (await webOverview(await site(), resolveRange({ from: "2026-10-15", to: "2026-10-30" }, then, NOW))).totals.visits;
      expect(await sql("select count(*) > 0 and count(*) < 96 as some from frondsight.sessions")).toEqual([{ some: true }]); expect(await count(), then).toBe(96); await dropOldData(await site(), at("2026-11-23T12:00:00Z")); expect(await count(), then).toBe(96);
      await dropOldData(await site(), NOW); expect(await count(), then).toBe(96); expect(await sql("select 1 from frondsight.sessions")).toEqual([]);
    }
  });

  it("begin with the first visit, so the history of another tool still has room before it", async () => {
    // The limit moves on every day, also while a site has nothing old enough yet.
    await makeSite("s1", { timezone: ZONE, retention_months: 1, gone_until: at("2026-01-01T00:00:00Z") }); for (const day of ["03", "05"]) await came(`2026-10-${day}T12:00:00Z`);
    await dropOldData(await site(), at("2026-11-10T12:00:00Z")); expect(await gone()).toMatchObject({ first_day: "2026-10-03", days: "{[2026-10-03,2026-10-10)}" });
    await dropOldData(await site(), at("2026-11-12T12:00:00Z")); expect((await gone()).days).toBe("{[2026-10-03,2026-10-12)}");
  });

  it("goes altogether while the switch is off, and stays from the day it is on again", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 1, keep_totals: false }); for (const day of ["01", "02", "10", "11"]) await came(`2026-10-${day}T12:00:00Z`);
    const visits = async () => (await webOverview(await site(), range("2026-10-01", "2026-10-31"))).totals.visits;
    await dropOldData(await site(), at("2026-11-05T12:00:00Z")); expect(await visits()).toBe(2); expect(await keptTotals("s1")).toBeNull(); expect(await sql("select 1 from frondsight.imports")).toEqual([]);
    await sql("update frondsight.sites set keep_totals = true"); await dropOldData(await site(), NOW); expect(await visits()).toBe(2); expect(await keptTotals("s1")).toEqual({ days: 44, first: "2026-10-10", last: "2026-11-22" });
    // A longer time brings nothing back, and nothing is there twice.
    await sql("update frondsight.sites set retention_months = 24"); await came("2026-11-22T12:00:00Z"); await came("2026-11-23T12:00:00Z"); expect(await dropOldData(await site(), NOW)).toBe(2); expect(await visits()).toBe(2);
    expect((await webOverview(await site(), range("2026-10-01", "2026-12-20"))).totals.visits).toBe(3);
  });

  it("is written once when two processes are at it", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 1 }); for (let day = 1; day <= 9; day++) await came(`2026-10-0${day}T12:00:00Z`);
    const now = await site(); await Promise.all([1, 2, 3].map(() => dropOldData(now, NOW)));
    expect((await webOverview(now, range("2026-10-01", "2026-10-31"))).totals.visits).toBe(9); expect(await sql("select count(*)::int as n from frondsight.imported where kind = 'all'")).toEqual([{ n: 9 }]);
  });
});

describe("totals of a large site, made ahead", () => {
  const ahead = async () => { let n = 0; while (await makeAhead("s1", NOW)) n++; return n; }, sums = () => sql("select day::text, visits from frondsight.imported where kind = 'all' order by 1");
  it("stand ready up to the last finished day, change nothing, and are made anew from where something changed", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    try {
      await makeSite("s1", { timezone: ZONE, retention_months: 24 }); for (const day of ["10", "11", "18", "19", "20", "22"]) await came(`2026-12-${day}T12:00:00Z`);
      const before = await shows(await site(), "2026-12-11"); await ahead(); expect(await sums()).toEqual(["10", "11", "18", "19"].map(day => ({ day: `2026-12-${day}`, visits: 1 }))); expect(await shows(await site(), "2026-12-11")).toEqual(before); expect(await keptTotals("s1")).toBeNull();
      expect(await gone()).toMatchObject({ days: "{}", first_day: "2026-12-10", last_day: "2026-12-19", redo_from: null }); expect(await ahead()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it("are made anew from the day on that something changed, whoever changed it", async () => {
    // By the clock of the database, which decides what is long ago.
    await makeSite("s1", { timezone: "UTC", retention_months: 24 }); await insert("accounts", { site_id: "s1", id: "acme" }); const noon = (ago: number) => { const day = inDays(-ago); day.setUTCHours(12, 0, 0, 0); return day; }, day = (ago: number) => noon(ago).toISOString().slice(0, 10);
    const ids: string[] = []; for (let ago = 40; ago >= 0; ago--) ids[ago] = await came(noon(ago), ago === 20 ? { account_id: "acme", user_id: "u" } : {}, ["/"], ["clicked"]);
    const again = async () => { while (await makeAhead("s1")); return (await gone()).redo_from; }, redo = async () => (await gone()).redo_from, visits = async (ago: number) => (await sql("select visits, visitors from frondsight.imported where kind = 'all' and day = $1", [day(ago)]))[0];
    expect(await again()).toBeNull(); expect(await gone()).toMatchObject({ first_day: day(40), last_day: day(4) });
    // What happens now and yesterday is not in any totals yet.
    await came(noon(0)); await came(noon(1)); await sql("update frondsight.sessions set pageviews = 3 where id = $1", [ids[1]]); expect(await redo()).toBeNull();
    await came(noon(10)); expect(await redo()).toBe(day(11)); await came(noon(30), {}, []); expect(await redo()).toBe(day(30)); await came(noon(25)); expect(await redo()).toBe(day(30)); expect(await again()).toBeNull(); expect([await visits(30), await visits(10), await visits(9)]).toEqual([2, 2, 1].map(n => ({ visits: n, visitors: n })));
    for (const [change, from] of [["delete from frondsight.sessions where id = $1", 15], ["update frondsight.sessions set user_id = 'x' where id = $1", 15], ["update frondsight.events set name = 'pressed' where name = 'clicked' and session_id = $1", 16], ["delete from frondsight.events where session_id = $1", 16]] as const) { await sql(change, [ids[15]]); if (change.includes("sessions") && change.includes("update")) expect(await redo(), change).toBeNull(); else expect(await redo(), change).toBe(day(from)); await again(); }
    await insert("events", { site_id: "s1", ts: noon(12), name: "paid", source: "stripe", account_id: "acme", revenue: 5 }); expect(await redo()).toBe(day(13)); await again(); await sql("update frondsight.events set revenue = 4 where name = 'paid'"); expect(await redo()).toBeNull();
    await sql("update frondsight.accounts set props = '{}'"); expect(await redo()).toBeNull(); await sql("update frondsight.accounts set excluded = true"); expect(await redo()).toBe(day(20)); await again(); expect(await visits(20)).toBeUndefined(); expect(await visits(19)).toEqual({ visits: 1, visitors: 1 });
    await sql("update frondsight.sites set name = 'Other'"); expect(await redo()).toBeNull(); await sql("update frondsight.sites set timezone = 'Asia/Kathmandu'"); expect(await redo()).toBe(day(40)); expect(await again()).toBeNull();
  });

  it("are only made for a site that has so many visits", async () => {
    await makeSite("s1", { timezone: "UTC", retention_months: 24 }); for (let ago = 12; ago >= 5; ago--) await came(inDays(-ago)); const run = async () => history.run(await site(), { state: {}, now: new Date(), signal: new AbortController().signal } as never);
    expect(await run()).toBeUndefined(); expect(await gone()).toBeUndefined();
    await sql("insert into frondsight.events (site_id, ts, name, source, visitor_id) select 's1', now() - interval '1 minute', '$pageview', 'browser', 'v' from generate_series(1, $1::int)", [LARGE]);
    expect(await run()).toBeUndefined(); expect((await sql("select sum(visits)::int as n from frondsight.imported where kind = 'all'"))[0].n).toBe(8);
  });

  it("wait for a change that is not committed yet, and one that comes while a day is made is not missed", async () => {
    await makeSite("s1", { timezone: "UTC", retention_months: 24 }); for (let ago = 12; ago >= 5; ago--) await came(inDays(-ago)); while (await makeAhead("s1"));
    const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await client.connect();
    await client.query("begin"); await client.query("select 1 from frondsight.imports where source = 'own' for update"); const late = came(inDays(-8)); await vi.waitFor(async () => expect((await admin("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rowCount).toBeGreaterThan(0), { timeout: 20_000 });
    await client.query("commit"); await client.end(); await late; expect((await gone()).redo_from).not.toBeNull(); while (await makeAhead("s1")); expect((await sql("select sum(visits)::int as n from frondsight.imported where kind = 'all'"))[0].n).toBe(9);
  });

  it("are made once more when the visits go, and go with them when nothing should stay", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 24 }); for (const day of ["10", "11", "12"]) await came(`2026-10-${day}T12:00:00Z`); await ahead(); await came("2026-10-10T13:00:00Z");
    await letGo("s1", at("2026-10-11T12:00:00Z")); expect(await sums()).toMatchObject([{ visits: 2 }, { visits: 1 }, { visits: 1 }]); expect(await gone()).toMatchObject({ days: "{[2026-10-10,2026-10-11)}", last_day: "2026-12-19" });
    // A day whose visits are gone is never made anew.
    expect((await gone()).redo_from).toBe("2026-10-11"); await ahead(); await sql("delete from frondsight.sessions where started_at < '2026-10-11'"); expect((await gone()).redo_from).toBeNull(); await sql("update frondsight.sites set timezone = 'UTC'"); expect((await gone()).redo_from).toBe("2026-10-11");
    await sql("update frondsight.sites set keep_totals = false"); await letGo("s1", at("2026-10-12T12:00:00Z")); expect((await sums()).map(row => row.day)).toEqual(["2026-10-10", "2026-10-12"]);
  });
});

describe("how long data is kept", () => {
  it("asks for the name of the site before visits go, and not when nothing goes", async () => {
    const jo = await signedIn(await makeMember()); await makeSite("s1", { timezone: ZONE, retention_months: 24, name: "Shop" }); const now = async () => (await sql("select retention_months, keep_totals from frondsight.sites"))[0];
    expect(await jo.run(() => saveKeep("s1", { months: 12, totals: true }))).toEqual({ ok: true }); await came(inDays(-300)); await came(inDays(-10));
    expect(await jo.run(() => whatGoes("s1", 6))).toMatchObject({ ok: true, goes: { visits: 1, since: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) } }); expect(await jo.run(() => whatGoes("s1", 0))).toEqual({ ok: true, goes: null });
    for (const typed of [undefined, "", "shop", {}]) expect(await jo.run(() => saveKeep("s1", { months: 6, totals: false, typed: typed as string }))).toEqual({ ok: false, error: 'Write "Shop" to confirm.' }); expect(await now()).toEqual({ retention_months: 12, keep_totals: true });
    expect(await jo.run(() => saveKeep("s1", { months: 6, totals: false, typed: " Shop " }))).toEqual({ ok: true }); expect(await now()).toEqual({ retention_months: 6, keep_totals: false }); expect(await jo.run(() => saveKeep("s1", { months: 0, totals: true }))).toEqual({ ok: true }); expect(await now()).toEqual({ retention_months: null, keep_totals: true });
  });

  it("lets the totals of old days be deleted, and leaves the visits and what was made ahead", async () => {
    const jo = await signedIn(await makeMember()); await makeSite("s1", { timezone: ZONE, retention_months: 24, name: "Shop" }); for (const day of ["10", "11", "12"]) await came(`2026-10-${day}T12:00:00Z`);
    while (await makeAhead("s1", NOW)); await sql("update frondsight.sites set retention_months = 1"); await dropOldData(await site(), at("2026-11-12T12:00:00Z")); expect(await keptTotals("s1")).toEqual({ days: 2, first: "2026-10-10", last: "2026-10-11" });
    expect(await jo.run(() => deleteTotals("s1", "no"))).toMatchObject({ ok: false }); expect(await jo.run(() => deleteTotals("s1", "Shop"))).toEqual({ ok: true }); expect(await keptTotals("s1")).toBeNull();
    expect((await webOverview(await site(), range("2026-10-01", "2026-10-31"))).totals.visits).toBe(1); expect(await sql("select day::text from frondsight.imported where kind = 'all'")).toEqual([{ day: "2026-10-12" }]); expect(await gone()).toMatchObject({ days: "{}", first_day: "2026-10-12" });
    await dropOldData(await site(), NOW); expect(await jo.run(() => deleteTotals("s1", "Shop"))).toEqual({ ok: true }); expect(await sql("select (select count(*) from frondsight.imports)::int as imports, (select count(*) from frondsight.imported)::int as rows")).toEqual([{ imports: 1, rows: 0 }]);
    // The next day that goes is kept again.
    await came("2026-11-24T12:00:00Z"); await dropOldData(await site(), at("2027-01-05T12:00:00Z")); expect(await keptTotals("s1")).toMatchObject({ last: "2026-12-04" });
  });
});
