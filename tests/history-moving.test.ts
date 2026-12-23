import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Queryable } from "../lib/core/db.ts";
import type { Site } from "../lib/core/sites.ts";
import type { Came } from "../lib/history/origins.ts";
import type { FunnelDraft } from "../lib/query/funnels.ts";
import { makeSite, reset, sql, stop } from "./helpers.ts";
import { datafastWorld, dayAfter, sumsBy, visitsFor, world, type Asked, type Buyer, type DatafastWorld, type Said } from "./history-services.ts";
import { TABLES } from "./history-tables.ts";

const { colorNear, customersOf, setUpOf, visitorIn, visitorKey } = await import("../lib/history/moving.ts"), { goOn, lookByKey, startReading } = await import("../lib/history/keys.ts"), store = await import("../lib/history/store.ts"), { setAttribution } = await import("../lib/ingest/origin.ts"), { readAim } = await import("../lib/aim.ts"), { parseFunnel } = await import("../lib/query/funnels.ts");

const NOW = new Date("2026-11-11T09:00:00Z"), WEBSITE = "665f0b3c4d2e1a0012345678", given = { key: "dft" + "_abcdefgh12345678", website: WEBSITE }, WHERE = "It stands in the address of your dashboard at DataFast, after /dashboard/.";
/** Where the customers wait for their payments, as the page that brings them would make it. */
const BROUGHT = "create table if not exists frondsight.brought_try (site_id text not null, key text not null, origin jsonb, first_seen date, primary key (site_id, key))";
let site: Site, end: (() => Promise<void>) | undefined, asked: Asked[];
beforeAll(async () => { process.env.APP_SECRET = "a secret for the tests of imports by key"; await reset(); await sql(TABLES); await sql(BROUGHT); });
beforeEach(async () => { await reset(); await sql("delete from frondsight.brought_try"); site = await makeSite("s1", { hostnames: ["example.com"], timezone: "America/New_York", signup_event: "signup" }); });
afterEach(async () => { vi.restoreAllMocks(); await end?.(); end = undefined; });
afterAll(async () => { await sql("drop table frondsight.brought_try"); await stop(); });

const opened = async (over: Partial<DatafastWorld> = {}) => { const there = await world(datafastWorld({ visits: [], ...over }).say); end = there.close; asked = there.asked; return there; };
const visitor = (n: number) => `a3ab2331-989f-4cfa-91c6-${String(n).padStart(12, "0")}`, key = (n: number) => createHash("sha256").update(visitor(n)).digest("hex");
const SOURCES: [Record<string, string | null>, object | null][] = [
  [{ referrer: "Google", utm_source: "google", utm_campaign: "Launch" }, { referrer: "google.com", utm_source: "google", utm_campaign: "launch" }], [{ referrer: "Direct/None", utm_source: null }, { channel: "Direct" }], [{ referrer: "news.example.org", ref: "partner" }, { referrer: "news.example.org", utm_source: "partner" }],
  [{ referrer: null }, null], [{ referrer: "Hacker News", utm_medium: "somebody@example.com" }, { referrer: "news.ycombinator.com" }],
];
const buyers = (n: number): Buyer[] => Array.from({ length: n }, (_, i) => ({ id: visitor(i), days: [dayAfter("2025-01-01", i % 600), dayAfter("2025-02-01", i % 600)], acquisition: SOURCES[i % 5][0] }));
const cameFor = (n: number): Came[] => Array.from({ length: n }, (_, i) => ({ who: key(i), first: dayAfter("2025-01-01", i % 600), origin: SOURCES[i % 5][1] as Came["origin"] }));
const byWho = (rows: Came[]) => [...rows].sort((a, b) => (a.who < b.who ? -1 : 1));
const everybody = async (given_ = given, forMs = 0) => { const rows: Came[] = [], seen: [number, number][] = []; let cursor: unknown; for (let i = 0; i < 1_000; i++) { const step = await customersOf(site, given_, cursor, { now: NOW, forMs }); rows.push(...step.rows); seen.push([step.done, step.of]); if (!step.cursor) return { rows, seen }; cursor = JSON.parse(JSON.stringify(step.cursor)); } throw new Error("It never ends"); };

describe("the customers of DataFast", () => {
  it("come with where they came from and since when, and with nothing about who they are", async () => {
    await opened({ customers: buyers(620) });
    const { rows, seen } = await everybody();
    expect(byWho(rows)).toEqual(byWho(cameFor(620)));
    // Three times 250, and once for whoever was there today.
    expect(seen).toEqual([[250, 620], [500, 620], [620, 620], [620, 620]]);
    expect(asked.map(({ path, query }) => [path, query.get("isCustomer"), query.get("startAt"), query.get("endAt"), query.get("limit"), query.get("offset"), query.get("websiteId")])).toEqual([["0", "2015-01-01", "2026-11-10"], ["250", "2015-01-01", "2026-11-10"], ["500", "2015-01-01", "2026-11-10"], ["0", "2026-11-11", "2026-11-11"]].map(([offset, from, to]) => ["/api/v1/visitors", "true", from, to, "250", offset, WEBSITE]));
    for (const word of ["a3ab2331", "San Francisco", "Chrome", "desktop", "secret-page", "US", "somebody"]) expect(JSON.stringify(rows)).not.toContain(word);
    // All at once, when there is time for it.
    expect(byWho((await customersOf(site, given, undefined, { now: NOW })).rows)).toEqual(byWho(cameFor(620)));
  });
  it("are all there when some of them come back while the list is read", async () => {
    const customers = buyers(600);
    let turned = 0;
    // Whoever is there today would jump to the top of the list, and somebody would be passed over.
    await opened({ customers, first: ({ query }) => { if (query.get("offset") === "250" && !turned++) for (const one of customers.slice(100, 140)) one.days.push("2026-11-11"); return undefined; } });
    const { rows } = await everybody(), first = new Map(rows.toReversed().map(row => [row.who, row]));
    expect([rows.length, first.size]).toEqual([640, 600]);
    expect(byWho([...first.values()])).toEqual(byWho(cameFor(600)));
  });
  it("count their first day where the site is, and leave out what cannot be read", async () => {
    await opened({ customers: [
      { id: visitor(1), days: ["2026-05-02"], first: "2026-05-02T02:30:00Z", acquisition: {} }, { id: visitor(2), days: ["2026-05-02"], first: "yesterday", acquisition: { referrer: "Bing" } }, { id: visitor(3), days: ["2026-05-02"], first: null, acquisition: {} },
      { id: visitor(4), days: ["2026-05-02"], first: "2031-01-01T00:00:00Z", acquisition: { referrer: "Bing" } }, { id: "x", days: ["2026-05-02"], acquisition: { referrer: "Bing" } }, { id: "somebody@example.com", days: ["2026-05-02"], acquisition: { referrer: "Bing" } },
    ] });
    expect(byWho((await everybody()).rows)).toEqual(byWho([{ who: key(1), first: "2026-05-01", origin: null }, { who: key(2), first: null, origin: { referrer: "bing.com" } }, { who: key(4), first: null, origin: { referrer: "bing.com" } }]));
  });
  it("end when the same page comes for ever, and without a word about how many there are", async () => {
    const row = (n: number) => ({ visitorId: visitor(n), visitorFirstSeenAt: "2026-05-01T09:20:00Z" }), page = (from: number, size: number) => Array.from({ length: size }, (_, i) => row(from + i));
    let say: (asked: Asked) => Said | undefined = () => ({ body: { status: "success", data: page(0, 250), pagination: { hasMore: true } } });
    await opened({ first: one => say(one) });
    expect([(await everybody()).rows.length, asked.length]).toEqual([1_000, 4]);
    say = ({ query }) => ({ body: { status: "success", data: query.get("startAt") === "2015-01-01" ? page(+query.get("offset")!, query.get("offset") === "500" ? 20 : 250) : [] } });
    expect((await everybody()).rows.length).toBe(520);
    say = () => ({ body: { status: "success", data: [null, 7, {}, { visitorId: null }] } });
    expect((await everybody()).rows).toEqual([]);
    say = () => ({ body: { status: "success", data: null } });
    expect((await everybody()).rows).toEqual([]);
  });
  it("say in a sentence why they do not come", async () => {
    let say: Said = {};
    await opened({ first: () => say });
    for (const [answer, words] of [[{ status: 400, body: { error: { message: "no" } } }, "DataFast did not understand the question for its customers."], [{ status: 401, body: {} }, "DataFast does not accept this key any more."], [{ status: 403, body: {} }, "It needs the permission analytics:read"], [{ body: "<html>" }, "cannot be read. Try again in a few minutes."], [{ status: 502, body: "x" }, "DataFast does not answer right now. Try again in a few minutes."], [{ status: 429, body: {} }, "wants us to wait a little"]] as const) { say = answer; await expect(customersOf(site, given, undefined, { now: NOW }), words).rejects.toThrow(words); }
    await expect(customersOf(site, { key: "nonsense" })).rejects.toThrow("This is not a key of DataFast.");
    // What is there already is given back, and the next call says why there was no more.
    const { say: usual } = datafastWorld({ visits: [], customers: buyers(400) });
    await end!(); await opened({ first: one => (one.query.get("offset") === "250" ? { status: 503, body: "x" } : usual(one)) });
    const some = await customersOf(site, given, undefined, { now: NOW });
    expect([some.rows.length, some.done, some.of]).toEqual([250, 250, 400]);
    await expect(customersOf(site, given, some.cursor, { now: NOW })).rejects.toThrow("DataFast does not answer right now.");
    // A cursor from a page is a text from anybody.
    for (const odd of ["x", 7, null, { last: "x", offset: 3 }, { last: "2026-01-01", offset: -1 }, { last: "2026-01-01", offset: "1" }]) { await expect(customersOf(site, given, odd, { now: NOW })).resolves.toMatchObject({ done: 250 }); expect(asked.at(-2)!.query.get("offset")).toBe("0"); }
  });
  it("are known again by what a shop wrote on a payment", () => {
    expect(visitorIn({ datafast_visitor_id: ` ${visitor(7)} `, order: "1" })).toBe(key(7));
    expect(visitorKey(visitor(7))).toBe(key(7));
    for (const none of [null, undefined, "x", 7, {}, { datafast_visitor_id: "" }, { datafast_visitor_id: 12345678 }, { datafast_visitor_id: "jo@example.com" }, { datafast_visitor_id: "a b c d e f g h" }]) expect(visitorIn(none)).toBeNull();
  });
});

describe("customers that come along with the numbers", () => {
  /** What the page has to do with them: the first word counts, and it says how many are new. */
  const keep = async (db: Queryable, { id }: Site, rows: Came[]) => (await db.query("insert into frondsight.brought_try (site_id, key, origin, first_seen) select $1, * from unnest($2::text[], $3::jsonb[], $4::date[]) on conflict do nothing", [id, rows.map(({ who }) => who), rows.map(({ origin }) => origin && JSON.stringify(origin)), rows.map(({ first }) => first)])).rowCount!;
  const visits = visitsFor("2026-10-20", 12), begin = async (over: Partial<DatafastWorld>, customers = true) => {
    await opened({ visits, customers: buyers(300), timezone: "America/New_York", ...over });
    const found = await lookByKey(site, "datafast", given, { now: NOW }), look = "look" in found ? found.look : null!;
    return (await startReading(site, { source: "datafast", given, days: look.stretches, mark: look.mark, customers }, NOW)).id;
  };
  const go = (id: number, over: object = {}) => goOn(site, id, { forMs: 20_000, clock: () => NOW, keep, ...over }), state = async () => (await sql("select state, error, secret_enc from frondsight.imports"))[0], people = async () => (await sql("select count(*) as n from frondsight.brought_try"))[0].n;
  it("come first, and in one step with how far it is", async () => {
    const customers = buyers(300), id = await begin({ customers, first: one => { if (one.path.endsWith("/visitors")) customers[0].days.push("2026-11-11"); return undefined; } });
    const { length } = asked;
    expect(await go(id)).toBe("ready");
    expect(asked.slice(length).findLastIndex(({ path }) => path.endsWith("/visitors"))).toBe(2);
    // Who came again today was there already, and keeps what was said first.
    expect((await sql("select key, origin, first_seen from frondsight.brought_try order by key")).map(({ key, origin, first_seen }) => ({ who: key, origin, first: first_seen }))).toEqual(byWho(cameFor(300)));
    expect(await store.listImports(site)).toMatchObject([{ status: "ready", customers: 300, notes: [] }]);
    const all = sumsBy(visits, () => ["?"])["?"];
    expect((await sql("select sum(visitors) as visitors, sum(visits) as visits from frondsight.imported where kind = 'all'"))[0]).toEqual({ visitors: all.visitors, visits: all.visits });
  });
  it("stay out when nobody asked for them, and count once when two go on at the same moment", async () => {
    const id = await begin({}, false);
    await go(id);
    expect([asked.some(({ path }) => path.endsWith("/visitors")), await people(), (await store.listImports(site))[0].customers]).toEqual([false, 0, null]);
    await store.takeBack(site, id); await end!();
    const again = await begin({});
    await Promise.all([go(again), go(again)]);
    expect([await people(), (await store.listImports(site))[0].customers]).toEqual([300, 300]);
  });
  it("wait with the numbers when DataFast is away, and go on where they were", async () => {
    let away = true;
    const id = await begin({ first: ({ path, query }) => (away && path.endsWith("/visitors") && query.get("offset") === "250" ? { status: 500, body: "x" } : undefined) });
    expect([await go(id), await people(), (await state()).error]).toEqual(["waiting", 250, "DataFast does not answer right now."]);
    away = false;
    await store.tryAgain(site, id);
    const { length } = asked;
    expect(await go(id)).toBe("ready");
    expect([asked[length].query.get("offset"), await people()]).toEqual(["250", 300]);
  });
  it("do not hold up the numbers when DataFast does not understand the question", async () => {
    const id = await begin({ first: ({ path }) => (path.endsWith("/visitors") ? { status: 400, body: { error: { message: "Unsupported" } } } : undefined) });
    expect(await go(id)).toBe("ready");
    expect(await store.listImports(site)).toMatchObject([{ customers: 0, notes: ["DataFast did not understand the question for your customers, so where they came from is missing."] }]);
  });
  it("are not lost when they cannot be stored, and nothing about them gets into a log", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {}), id = await begin({});
    for (const broken of [undefined, async () => { throw new Error("This table is not there"); }]) {
      expect(await go(id, { keep: broken })).toBe("waiting");
      expect([await people(), (await state()).state.step ?? 0, (await state()).error]).toEqual([0, 0, "Something went wrong here while reading. It is tried again by itself."]);
      await store.tryAgain(site, id);
    }
    expect(said.mock.calls.map(([text]) => String(text).split("     at ")[0])).toEqual([`[frondsight] import ${id}: Error: Customers come along with this import, and nobody has said who stores them`, `[frondsight] import ${id}: Error: This table is not there`]);
    for (const word of [key(0), visitor(0), "news.ycombinator.com"]) expect(JSON.stringify(said.mock.calls)).not.toContain(word);
    expect([await go(id), await people()]).toEqual(["ready", 300]);
  });
  it("come along with an import that was begun without them", async () => {
    let away = true;
    const id = await begin({ first: ({ path }) => (away && path.endsWith("/overview") && asked.length > 20 ? { status: 401, body: {} } : undefined) }, false);
    expect(await go(id)).toBe("stopped");
    away = false;
    const found = await lookByKey(site, "datafast", given, { now: NOW }), look = "look" in found ? found.look : null!, more = { source: "datafast" as const, given, days: look.stretches, mark: look.mark, customers: true };
    expect((await startReading(site, more, NOW)).id).toBe(id);
    expect([await go(id), await people()]).toEqual(["ready", 300]);
  });
  it("find their account through a payment, and an account with a visit of its own keeps that", async () => {
    // What the report shows for `broughtFor`.
    const broughtFor = async (db: Queryable, site: Site, account: string, metadata: unknown): Promise<boolean> => {
      const who = visitorIn(metadata), row = who && (await db.query("delete from frondsight.brought_try where site_id = $1 and key = $2 returning origin, first_seen", [site.id, who])).rows[0];
      if (!row) return false;
      const { rows: [there] } = await db.query("select attributed_by from frondsight.accounts where site_id = $1 and id = $2 for update", [site.id, account]);
      if (row.origin && there && (there.attributed_by === null || there.attributed_by === "import")) await setAttribution(db, site, account, row.origin, "import");
      if (row.first_seen) await db.query("update frondsight.accounts set first_seen_at = least(first_seen_at, $3::date::timestamp at time zone $4) where site_id = $1 and id = $2", [site.id, account, row.first_seen, site.timezone]);
      return true;
    };
    const { tx } = await import("../lib/core/db.ts");
    await sql("insert into frondsight.accounts (site_id, id, first_seen_at, last_seen_at, utm_source, attributed_by) values ('s1', 'new', '2026-11-01', '2026-11-01', null, null), ('s1', 'known', '2026-11-01', '2026-11-01', 'own', 'visit')");
    await tx(db => keep(db, site, cameFor(3)));
    expect(await tx(async db => [await broughtFor(db, site, "new", { datafast_visitor_id: visitor(0) }), await broughtFor(db, site, "known", { datafast_visitor_id: visitor(2) }), await broughtFor(db, site, "new", { datafast_visitor_id: visitor(0) }), await broughtFor(db, site, "new", {})])).toEqual([true, true, false, false]);
    expect((await sql("select id, utm_source, utm_campaign, referrer_host, attributed_by, (first_seen_at at time zone 'America/New_York')::date as first from frondsight.accounts order by 1")).map(row => Object.values(row))).toEqual([["known", "own", null, null, "visit", "2025-01-03"], ["new", "google", "launch", "google.com", "import", "2025-01-01"]]);
    expect(await people()).toBe(1);
  });
});

/** Everything that the documents show for a website, with a few things that somebody could have set. */
const ADMIN = {
  [`/websites/${WEBSITE}`]: { data: [{ _id: WEBSITE, domain: "example.com", name: "Example", timezone: "Europe/Paris", currency: "eur", kpi: "demo_booked", revenueMetric: "revenue", includeRenewalRevenue: false, allowedHostnames: ["example.com"], excludedIps: ["203.0.113.7", "2001:DB8::1", "10.0.0.0/8", "203.0.113.300"], excludedPaths: ["/admin", "/preview/*", "/users/12345678", "*"], excludedCountries: ["China", "RU", "Atlantis"], excludedHostnames: ["Staging.example.com", "www.example.org", "not a host"] }] },
  [`/websites/${WEBSITE}/goals/customizations`]: { data: [
    { goalName: "signup_started", displayName: "Signup started", color: "#8dcdff", description: "Visitor opened the signup flow", hidden: false }, { goalName: "scroll", displayName: null, color: null, description: null, hidden: true }, { goalName: "plain", displayName: "plain", color: "#888888", description: "", hidden: false },
    { goalName: "call", displayName: "Call jo@example.com", color: "#ef4444", description: "Ring +46 70 123 45 67", hidden: false }, { goalName: "signup_started", displayName: "Again", color: null, description: null, hidden: false }, null,
  ], colors: [{ color: "#ef4444", family: "red", label: "Red" }] },
  [`/websites/${WEBSITE}/funnels`]: { data: [
    { id: "f1", name: "Signup funnel", isActive: true, steps: [{ id: "landing", name: "Landing", type: "pageview", url: "/", goalCompletionType: "completed" }, { id: "signup", name: "Signup", type: "goal", goalName: "signup", goalCompletionType: "completed" }] },
    { id: "f2", name: "Blog", steps: [{ name: "Any post", type: "pageview", url: "/blog/", urlMatchType: "starts_with" }, { name: "Prices", type: "pageview", url: "https://example.com/pricing?x=1" }] }, { id: "f3", name: "Old", isActive: false, steps: [] },
  ] },
  [`/websites/${WEBSITE}/notes`]: { data: [
    { id: "n1", text: "Launched the new  landing page", timestamp: "2026-09-05T10:00:00.000Z", author: { id: "x", name: "Marc", image: null } }, { id: "n2", text: "Asked jo@example.com for a quote", timestamp: "2026-09-03T22:00:00.000Z", author: null }, { id: "n3", text: "Call +46 70 123 45 67", timestamp: "2026-09-02T10:00:00.000Z" }, { id: "n4", text: "No time", timestamp: "soon" },
  ], pagination: { limit: 1_000, offset: 0, total: 4, hasMore: false } },
};
const NONE = { paths: [], addresses: [], countries: [], hosts: [] };

describe("the set-up at DataFast", () => {
  it("comes as data, in the words of FrondSight", async () => {
    await opened({ admin: ADMIN, customers: buyers(260) });
    const found = await setUpOf(site, given, { now: NOW });
    expect(found).toEqual({
      needsId: false, customers: { found: 260, why: null },
      settings: { why: null, found: { timezone: "Europe/Paris", currency: "EUR", aim: "event:demo_booked", renewals: false, leftOut: { paths: ["/admin", "/preview/*"], addresses: ["203.0.113.7", "2001:db8::1", "10.0.0.0/8"], countries: ["CN", "RU"], hosts: ["staging.example.com", "example.org"] }, unread: ["/users/12345678", "*", "203.0.113.300", "Atlantis", "not a host"] } },
      events: { why: null, found: [{ event: "signup_started", title: "Signup started", note: "Visitor opened the signup flow", color: "blue", hidden: false }, { event: "scroll", title: null, note: null, color: null, hidden: true }, { event: "call", title: null, note: null, color: "red", hidden: false }] },
      funnels: { why: null, found: [
        { name: "Signup funnel", why: null, draft: { name: "Signup funnel", entity: "mixed", ordering: "sequential", window_hours: 720, steps: [{ page: "/", label: "Landing" }, { event: "signup", label: "Signup" }] } },
        { name: "Blog", why: null, draft: { name: "Blog", entity: "visitor", ordering: "sequential", window_hours: 24, steps: [{ page: "/blog/*", label: "Any post" }, { page: "/pricing", label: "Prices" }] } },
      ] },
      // Midnight in Paris is a day, and nobody's name or address comes along.
      notes: { why: null, found: { left: 2, notes: [{ key: "datafast:n1", text: "Launched the new landing page", at: "2026-09-05T10:00:00.000Z" }, { key: "datafast:n2", text: "Asked … for a quote", day: "2026-09-04" }] } },
    });
    expect(readAim(found.settings.found!.aim)).toBe("event:demo_booked");
    expect(asked).toHaveLength(5);
    expect(Object.fromEntries(asked.find(({ path }) => path.endsWith("/notes"))!.query)).toEqual({ startAt: "2015-01-01", endAt: "2026-11-11", timezone: "America/New_York", limit: "1000", offset: "0", order: "desc" });
    // Without the guard nothing is hidden from whoever wrote it.
    const open = await setUpOf({ ...site, privacy_guard: false }, given, { now: NOW });
    expect(open.notes.found).toMatchObject({ left: 1, notes: [{}, { text: "Asked jo@example.com for a quote" }, { text: "Call +46 70 123 45 67" }] });
  });
  it("does without the rights that the key does not have, and names them", async () => {
    await opened({ customers: buyers(3) });
    const why = (what: string, right: string) => `The token may not read ${what}. Tick ${right} at DataFast, or go on without them.`;
    // Whatever every key may know is there all the same.
    expect(await setUpOf(site, given, { now: NOW })).toEqual({
      needsId: false, customers: { found: 3, why: null }, settings: { found: { timezone: "America/New_York", currency: "USD", aim: "signups", renewals: null, leftOut: NONE, unread: [] }, why: why("settings", "settings:read") },
      events: { found: null, why: why("goals", "goals:read") }, funnels: { found: null, why: why("funnels", "funnels:read") }, notes: { found: null, why: why("notes", "notes:read") },
    });
    // The list of goals says the same as their names, and it goes with the settings.
    await end!(); await opened({ admin: { [`/websites/${WEBSITE}/goals`]: { data: [{ name: "signup", displayName: "Signed up", color: "#22c55e", hidden: false, total: 482, uv: 391 }, { name: "never_named", total: 3 }] } } });
    expect((await setUpOf(site, given, { now: NOW })).events).toEqual({ found: [{ event: "signup", title: "Signed up", note: null, color: "green", hidden: false }], why: null });
  });
  it("wants to know the id of the website when the key does not say it", async () => {
    const key = "df" + "_abcdefgh12345678", text = `This key does not say which website it is for. Give the id of the website as well. ${WHERE}`;
    await opened({ key, admin: ADMIN, customers: buyers(3) });
    expect(await setUpOf(site, { key }, { now: NOW })).toMatchObject({ needsId: true, customers: { found: 3 }, settings: { found: { timezone: "America/New_York", currency: "USD" }, why: text }, events: { found: null, why: text }, funnels: { found: null, why: text }, notes: { found: null, why: text } });
    expect(asked.every(({ path }) => !path.includes("/admin/"))).toBe(true);
    expect(await setUpOf(site, { key, website: WEBSITE }, { now: NOW })).toMatchObject({ needsId: false, settings: { found: { currency: "EUR" }, why: null }, events: { why: null }, funnels: { why: null }, notes: { why: null } });
    expect((await setUpOf(site, { key, website: "665f0b3c4d2e1a0000000000" }, { now: NOW })).funnels).toEqual({ found: null, why: `This key belongs to another website than the one with this id. ${WHERE}` });
    // The number in the script is another one.
    await expect(setUpOf(site, { key, website: "dfid_abc123" })).rejects.toThrow(`This is not the id of a website at DataFast. ${WHERE}`);
    await expect(setUpOf(site, { key: given.key })).rejects.toThrow("Choose one of them first.");
  });
  it("is empty, half, late or a page for people, and says so", async () => {
    let say: (asked: Asked) => Said | undefined = () => ({ body: { status: "success", data: [] } });
    await opened({ first: one => say(one) });
    const nothing = { found: { timezone: null, currency: null, aim: null, renewals: null, leftOut: NONE, unread: [] }, why: null };
    expect(await setUpOf(site, given, { now: NOW })).toEqual({ needsId: false, settings: nothing, events: { found: [], why: null }, funnels: { found: [], why: null }, notes: { found: { notes: [], left: 0 }, why: null }, customers: { found: 0, why: null } });
    say = () => ({ body: { status: "success", data: [{}, null, 7, "x"] } });
    expect(await setUpOf(site, given, { now: NOW })).toMatchObject({ settings: nothing, events: { found: [] }, notes: { found: { notes: [], left: 4 } }, funnels: { found: Array.from({ length: 4 }, () => ({ name: "A funnel without a name", draft: null, why: "A funnel needs at least two steps." })) } });
    for (const [answer, why] of [[{ status: 500, body: "x" }, "DataFast does not answer right now. Try again in a few minutes."], [{ body: "<html>We will be back</html>" }, "DataFast answered with something that cannot be read. Try again in a few minutes."], [{ status: 429, body: {} }, "DataFast wants us to wait a little before we ask more. Try again in a minute."], [{ status: 401, body: {} }, "DataFast does not accept this key any more. Make a new one in DataFast, and paste it here."]] as const) {
      say = () => answer;
      const { needsId, ...parts } = await setUpOf(site, given, { now: NOW });
      expect(Object.values(parts), why).toEqual(Object.values(parts).map(() => ({ found: null, why })));
    }
    // One part that is away does not take the others along.
    say = ({ path }) => (path.endsWith("/funnels") ? { status: 503, body: "x" } : undefined);
    await end!(); await opened({ admin: ADMIN, first: one => say(one) });
    expect(await setUpOf(site, given, { now: NOW })).toMatchObject({ funnels: { found: null }, notes: { why: null }, events: { why: null }, settings: { why: null } });
  });
  it("knows the main figure in each of its forms", async () => {
    const aims: [object, string | null][] = [[{ kpi: "signup" }, "signups"], [{ kpi: "revenue", revenueMetric: "mrr" }, "recurring"], [{ kpi: "MRR" }, "recurring"], [{ kpi: "revenue" }, "revenue"], [{ kpi: null, revenueMetric: "revenue" }, "revenue"], [{ kpi: "", revenueMetric: "mrr" }, "recurring"], [{ kpi: null }, null], [{ kpi: "trial started", revenueMetric: "mrr" }, "event:trial started"], [{ kpi: "jo@example.com" }, null], [{ kpi: "constructor" }, "event:constructor"], [{ revenueMetric: "constructor" }, null], [{ kpi: 7 }, null]];
    let one: object;
    await opened({ admin: { [`/websites/${WEBSITE}`]: () => ({ body: { status: "success", data: [one] } }) } });
    for (const [says, aim] of aims) { one = { ...says, timezone: "Mars/Base", currency: "XQQ" }; expect([says, (await setUpOf(site, given, { now: NOW })).settings.found]).toMatchObject([says, { aim, timezone: null, currency: null }]); }
  });
  it("brings every note once, however many pages they fill", async () => {
    const all = Array.from({ length: 2_300 }, (_, i) => ({ id: `n${i}`, text: `Note ${i}`, timestamp: new Date(Date.UTC(2026, 0, 1) - i * 3_600_000).toISOString() }));
    let page = ({ query }: Asked): Said => { const offset = +query.get("offset")!; return { body: { status: "success", data: all.slice(offset, offset + 1_000), pagination: { total: all.length } } }; };
    await opened({ admin: { ...ADMIN, [`/websites/${WEBSITE}/notes`]: one => page(one) } });
    const notes = async () => (await setUpOf(site, given, { now: NOW })).notes.found!;
    expect((await notes()).notes.map(({ text }) => text)).toEqual(all.map(({ text }) => text));
    expect(asked.filter(({ path }) => path.endsWith("/notes")).map(({ query }) => query.get("offset"))).toEqual(["0", "1000", "2000"]);
    // The same page for ever, and more than a site has room for.
    page = () => ({ body: { status: "success", data: all.slice(0, 1_000), pagination: { hasMore: true } } });
    asked.length = 0;
    expect([(await notes()).notes.length, asked.filter(({ path }) => path.endsWith("/notes")).length]).toEqual([1_000, 2]);
    page = ({ query }) => ({ body: { status: "success", data: Array.from({ length: 1_000 }, (_, i) => ({ id: `m${+query.get("offset")! + i}`, text: "x", timestamp: "2026-01-01T00:00:00Z" })), pagination: { hasMore: true } } });
    expect((await notes()).notes.length).toBe(5_000);
    // Without an id the words and the time have to do.
    page = () => ({ body: { status: "success", data: [{ text: "Same", timestamp: "2026-01-01T10:00:00Z" }, { text: "Same", timestamp: "2026-01-01T10:00:00Z" }, { text: "Same", timestamp: "2026-01-02T10:00:00Z" }, { id: "../x", text: "y".repeat(700), timestamp: "2026-01-02T10:00:00Z" }] } });
    const { notes: some } = await notes();
    expect([some.length, some[2].text.length, some.every(({ key }) => /^datafast:[\da-f]{40}$/.test(key))]).toEqual([3, 500, true]);
  });
  it("gives a colour that is near", () => {
    for (const [hex, color] of [["#8dcdff", "blue"], ["#ef4444", "red"], ["#f97316", "orange"], ["#eab308", "yellow"], ["#22c55e", "green"], ["#14b8a6", "teal"], ["#8b5cf6", "purple"], ["#ec4899", "pink"], ["#f43f5e", "red"], ["3B82F6", "blue"], ["#64748b", "blue"], ["#737373", null], ["#fff", null], ["red", null], [null, null], [7, null]]) expect([hex, colorNear(hex)]).toEqual([hex, color]);
  });
});

describe("a funnel of DataFast", () => {
  /** What saves a funnel once a step can say more, as the package for goals describes it. */
  const later = (input: unknown): FunnelDraft => { const { steps } = input as FunnelDraft; return { ...parseFunnel(input), steps: steps.map(step => ({ ...step })) }; };
  const page = (url: string, urlMatchType?: string, more: object = {}) => ({ name: "Second", type: "pageview", url, urlMatchType, ...more }), signup = { name: "Signup", type: "goal", goalName: "signup" };
  const funnel = async (steps: object[], parse?: typeof later) => {
    await opened({ admin: { [`/websites/${WEBSITE}/funnels`]: { data: [{ name: "Try", steps }] } } });
    const { found } = (await setUpOf(site, given, { now: NOW, parse })).funnels;
    await end!(); end = undefined;
    return found![0];
  };
  it("compares pages in each way that can be said, today and later", async () => {
    // How a step would look here, and why it cannot be taken over as long as a step knows only pages and events.
    const ways: [object, object, string | null][] = [
      [page("/pricing"), { page: "/pricing" }, null], [page("/pricing/", "equals"), { page: "/pricing" }, null], [page("/docs", "starts_with"), { page: "/docs*" }, null], [page("/docs/", "starts_with"), { page: "/docs/*" }, null], [page("/", "starts_with"), { page: "/*" }, null],
      [page("/blog/*", "wildcard"), { page: "/blog/*" }, null], [page("/blog*", "wildcard"), { page: "/blog*" }, null], [page("*", "wildcard"), { page: "/*" }, null], [page("/pricing", "wildcard"), { page: "/pricing" }, null], [page("/blog/*"), { page: "/blog/*" }, null],
      [page("price", "contains"), { page: "price", match: "has" }, 'is about pages that contain "price"'], [page("*price*", "wildcard"), { page: "price", match: "has" }, 'is about pages that contain "price"'], [page("/thanks", "ends_with"), { page: "/thanks", match: "ends" }, 'is about pages that end with "/thanks"'], [page("*/thanks", "wildcard"), { page: "/thanks", match: "ends" }, 'is about pages that end with "/thanks"'],
      [page("/pricing", "not_equals"), { page: "/pricing", match: "not" }, 'is about pages that are not "/pricing"'], [page("/pricing", "equals", { hostname: "App.example.com" }), { page: "/pricing", host: "app.example.com" }, "is about app.example.com alone"],
      [{ ...signup, name: "Second", goalCompletionType: "not_completed" }, { event: "signup", absent: true }, "is about something that did not happen"],
    ];
    for (const [theirs, ours, why] of ways) {
      const whole = { ...await funnel([page("/"), theirs], later) }, now = await funnel([page("/"), theirs]);
      expect([theirs, whole.why, whole.draft?.steps[1]]).toEqual([theirs, null, { ...ours, label: "Second" }]);
      expect([theirs, now.why]).toEqual([theirs, why && `"Second" ${why}, and a step here cannot say that.`]);
      expect(now.draft === null).toBe(why !== null);
    }
  });
  it("is left out with a reason when something in it cannot be said", async () => {
    const cases: [object[], string][] = [
      [[page("/"), page("/a", "not_contains")], '"Second" compares its page with "not contains", and a step here cannot say that.'], [[page("/"), page("/a/*/b", "wildcard")], '"Second" has a * in the middle of its page, and a step here cannot say that.'], [[page("/"), page("/orders/12345678")], '"Second" is about one page with an id, and ids of pages are not kept here.'],
      [[{ ...signup, goalCompletionType: "not_completed" }, page("/")], "It begins with something that did not happen, and a funnel here begins with something that did."], [[page("/"), { name: "Call jo@example.com", type: "goal" }], '"Step 2" names no goal.'], [[page("/"), page("")], '"Second" names no page.'],
      [[page("/"), page("jo@example.com", "contains")], '"Second" names somebody.'], [[page("/"), page("/a", "equals", { hostname: "not a host" })], '"Second" is about a host that cannot be read.'], [[page("/")], "A funnel needs at least two steps."], [Array.from({ length: 13 }, () => page("/")), "A funnel can have up to 12 steps."],
    ];
    for (const [steps, why] of cases) expect([await funnel(steps, later), steps.length]).toEqual([{ name: "Try", draft: null, why }, steps.length]);
  });
});
