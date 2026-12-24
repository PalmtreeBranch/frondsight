import { readdirSync, readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, from, hostedOn, insert, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { tx } from "../lib/core/db.ts";
import { Gate } from "../lib/core/gate.ts";
import { applyRules, applyRulesSoon, saveRules, sorted, sortingText, unsort, type RuleInput } from "../lib/core/rules.ts";
import { siteById } from "../lib/core/sites.ts";
import { ruleFor, type ChannelRule } from "../lib/ingest/channel.ts";
import { recordBrowserHit } from "../lib/ingest/record.ts";
import { ask, askOne, patiently, step, workOut } from "../lib/query/ask.ts";
import { BUSY, busyText } from "../lib/query/busy.ts";
import { NONE, SOURCE_BY, sourceReport, type SourceBy } from "../lib/query/attribution.ts";
import { DIMENSIONS, type Dimension } from "../lib/query/filters.ts";
import { runBefore, runFunnel } from "../lib/query/funnels.ts";
import { resolveRange } from "../lib/query/range.ts";
import { breakdown } from "../lib/query/web.ts";
import { WHOLE, writeLink } from "../lib/query/whole-link.ts";
import { listSpend, renameCampaign, saveSpend } from "../lib/spend.ts";
import { tally } from "../lib/usage/meter.ts";

// What counts as stored is passed on. The tests only listen.
vi.mock("../lib/usage/meter.ts", async original => { const real = await original<typeof import("../lib/usage/meter.ts")>(); return { ...real, tally: vi.fn(real.tally) }; });

const world = globalThis as unknown as Record<string, unknown>;
/** Every test begins with empty lines, and with gates made for the settings it has. */
const forgetGates = () => { delete world.__frondsightAsk; delete world.__frondsightFunnel; delete world.__frondsightSteps; };
beforeEach(async () => { forgetGates(); await reset(); });
afterAll(stop);

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
/** Waits for what has to happen, however long this computer takes for it. */
async function until(what: () => Promise<unknown> | unknown) { for (;;) { if (await what()) return; await wait(5); } }

/**
 * Questions that stay at the database until the test lets them go. Each names who asks in a comment, so the server can say
 * how many of whom it holds. The lock belongs to this database alone, so other tests on the same server are not touched.
 */
async function held() {
  const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
  await client.connect(); await client.query("select pg_advisory_lock(4140)");
  return {
    text: (who: string) => `/* ${who} */ select pg_advisory_xact_lock_shared(4140), 1 as n`,
    /** Who is at the database now, such as { a: 3, b: 3 }. */
    async inside() {
      const { rows } = await client.query("select substring(query from '^/\\* (\\w+) \\*/') as who, count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event = 'advisory' and query like '/* %' group by 1 order by 1");
      return Object.fromEntries(rows.map(row => [row.who, row.n]));
    },
    async letGo() { await client.query("select pg_advisory_unlock_all()"); await client.end(); },
  };
}
/** Asks so many at once, and says what became of each. */
const many = (n: number, run: () => Promise<unknown>) => Array.from({ length: n }, () => run().then(() => "answered", error => (error as Error).message));

describe("questions of reports with many customers in one place", () => {
  beforeAll(() => hostedOn());

  it("lets three of a workspace through and seven in all, and page views find a connection all the while", async () => {
    const [a, b, c] = [await workspaceIn("open"), await workspaceIn("open"), await workspaceIn("open")];
    // Two sites of one workspace share its three places.
    const [a1, a2, b1, c1] = [await makeSite("a1", { workspace_id: a }), await makeSite("a2", { workspace_id: a }), await makeSite("b1", { workspace_id: b }), await makeSite("c1", { workspace_id: c })];
    const { text, inside, letGo } = await held(), all: Promise<string>[] = [];
    try {
      for (const site of [a1, a2]) all.push(...many(15, () => ask(site.id, text("a"))));
      await until(async () => (await inside()).a === 3);
      all.push(...many(15, () => ask(b1.id, text("b"))));
      await until(async () => (await inside()).b === 3);
      all.push(...many(15, () => ask(c1.id, text("c"))));
      await until(async () => (await inside()).c === 1);
      const began = performance.now();
      for (let i = 0; i < 20; i++) expect(await recordBrowserHit(a1, { n: "$pageview", u: `https://x.example.com/${i}` }, from(`1.2.3.${i}`))).toBe("ok");
      // Without the gate they would wait for ten seconds for a connection, and then be lost.
      expect(performance.now() - began).toBeLessThan(5_000);
      expect(await inside()).toEqual({ a: 3, b: 3, c: 1 });
    } finally { await letGo(); }
    expect(new Set(await Promise.all(all))).toEqual(new Set(["answered"]));
  });

  it("counts pages and the API together, although each has a copy of the file", async () => {
    const site = await makeSite(), { text, inside, letGo } = await held(), all: Promise<string>[] = [];
    vi.resetModules();
    const other = await import("../lib/query/ask.ts");
    expect(other.ask).not.toBe(ask);
    try {
      all.push(...many(5, () => ask(site.id, text("page"))), ...many(5, () => other.ask(site.id, text("api"))));
      await until(async () => (await inside()).page === 3);
      await wait(100);
      expect(await inside()).toEqual({ page: 3 });
    } finally { await letGo(); }
    expect(await Promise.all(all)).toEqual(Array.from({ length: 10 }, () => "answered"));
  });

  it("takes its size from the pool, and leaves room even in a small one", async () => {
    const sizes: number[] = [];
    for (const size of ["1", "2", "10", "40"]) {
      const back = hostedOn({ DATABASE_POOL_SIZE: size }); forgetGates();
      try { await ask("nobody", "select 1"); sizes.push((world.__frondsightAsk as unknown as { options: { all: number } }).options.all); } finally { back(); }
    }
    expect(sizes).toEqual([1, 1, 7, 28]);
  });

  it("says after half a minute that the reports are busy, and nobody waits for a question any more that is not wanted", async () => {
    const site = await makeSite(), { text, inside, letGo } = await held(), late = vi.fn();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const all = many(3, () => ask(site.id, text("a")));
      const tooMany = ask(site.id, "select 1 as n").catch(error => { late(); return error as Error; });
      // The lookup of the site and the way into the line take a moment that no clock measures.
      while ((await inside()).a !== 3) await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(29_900);
      expect(late).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      const error = await tooMany;
      expect(error).toMatchObject({ message: BUSY, digest: "busy" });
      expect(busyText(error)).toBe(BUSY); expect(busyText({ digest: "busy" })).toBe(BUSY); expect(busyText(new Error("x"))).toBeNull(); expect(busyText(undefined)).toBeNull();
      vi.useRealTimers(); await letGo();
      expect(await Promise.all(all)).toEqual(["answered", "answered", "answered"]);
      // Everything is free again.
      expect(await askOne(site.id, "select 2 as n")).toEqual({ n: 2 });
    } finally { vi.useRealTimers(); }
  });

  it("lets work that nobody waits for wait as long as it takes, in a line of its own", async () => {
    const site = await makeSite(), { text, inside, letGo } = await held(), begun = vi.fn();
    // Impatient on purpose: whoever waits longer than 20 ms is turned away.
    world.__frondsightAsk = new Gate({ each: 1, all: 2, line: 1, patience: 20 });
    const pages = many(3, () => ask(site.id, text("page")));
    await until(async () => (await inside()).page === 1);
    const work = patiently(async () => { begun(); return Promise.all(many(4, () => ask(site.id, text("work")))); });
    // Neither does whoever sorts a history, although nobody said there that it can wait.
    const sorting = many(1, () => step(site.id, db => db.query("select 1")));
    // The background is not behind the pages of its workspace, and what is over the line there asks again.
    await until(async () => (await inside()).work === 1);
    expect(await inside()).toEqual({ page: 1, work: 1 });
    await wait(1_200); await letGo();
    expect((await Promise.all(pages)).sort()).toEqual(["answered", BUSY, BUSY].sort());
    expect(await work).toEqual(["answered", "answered", "answered", "answered"]); expect(begun).toHaveBeenCalledTimes(1); expect(await Promise.all(sorting)).toEqual(["answered"]);
  });

  it("gives a step the place of a question, so what is left for page views stays theirs", async () => {
    const sites = [await makeSite("a"), await makeSite("b"), await makeSite("c")], { text, inside, letGo } = await held(), all: Promise<string>[] = [];
    try {
      for (const { id } of sites) all.push(...many(3, () => step(id, db => db.query(text("step")))));
      await until(async () => (await inside()).step === 2);
      for (const { id } of sites) all.push(...many(3, () => ask(id, text("ask"))));
      await until(async () => (await inside()).ask === 5); await wait(100);
      expect(await inside()).toEqual({ ask: 5, step: 2 });
    } finally { await letGo(); }
    expect(new Set(await Promise.all(all))).toEqual(new Set(["answered"]));
  });

  it("passes on what the database says, and frees the place", async () => {
    const site = await makeSite();
    for (let i = 0; i < 4; i++) await expect(ask(site.id, "select 1 / 0")).rejects.toThrow(/division by zero/);
    await expect(patiently(() => ask(site.id, "select 1 / 0"))).rejects.toThrow(/division by zero/);
    expect(await askOne(site.id, "select $1::int as n", [7])).toEqual({ n: 7 });
    expect(await askOne(site.id, "select 1 where false")).toBeUndefined();
  });

  it("works out one funnel at a time for a workspace and two in all, also when a page asks for each of them twice", async () => {
    const [a, b, c] = [await makeSite("a"), await makeSite("b"), await makeSite("c")], going: string[] = [], together: string[] = [];
    const work = (who: string) => async () => { going.push(who); together.push([...going].sort().join("")); await wait(5); going.splice(going.indexOf(who), 1); };
    await Promise.all([a, b, c].flatMap(site => Array.from({ length: 8 }, () => workOut(site.id, work(site.id)))));
    expect(together).toHaveLength(24);
    expect(new Set(together)).not.toContain("aa"); expect(Math.max(...together.map(text => text.length))).toBe(2);

    // The real one stands in both lines, one inside the other, and must not wait for itself.
    const funnel = { entity: "account" as const, ordering: "sequential" as const, window_hours: 24, steps: [{ event: "signup" }, { event: "paid" }] }, range = resolveRange({ range: "7d" }, a.timezone);
    await insert("accounts", { site_id: "a", id: "acme" });
    for (const [name, minutes] of [["signup", 50], ["paid", 10]] as const) await insert("events", { site_id: "a", account_id: "acme", name, source: "server", ts: new Date(Date.now() - minutes * 60_000) });
    const results = await Promise.all(Array.from({ length: 6 }, () => Promise.all([runFunnel(a, funnel, range), runBefore(a, funnel, range)])));
    for (const [now, past] of results) { expect(now.steps.map(step => step.count)).toEqual([1, 1]); expect(past.entered).toBe(0); }
  });
});

describe("on an install of your own", () => {
  it("asks the database directly, as many at once as there are connections", async () => {
    const site = await makeSite(), { text, inside, letGo } = await held();
    const all = many(6, () => ask(site.id, text("own")));
    await until(async () => (await inside()).own === 6);
    await letGo();
    expect(new Set(await Promise.all(all))).toEqual(new Set(["answered"]));
    expect(world.__frondsightAsk).toBeUndefined();
    let going = 0, most = 0;
    await Promise.all(Array.from({ length: 5 }, () => workOut(site.id, async () => { most = Math.max(most, ++going); await wait(5); going--; })));
    expect(most).toBe(5); expect(world.__frondsightFunnel).toBeUndefined();
  });
});

describe("lists of visitors", () => {
  it("count everybody once for each value, however often they came, signed in or not, and put them beside everybody there was", async () => {
    const site = await makeSite(), now = Date.now(), range = resolveRange({ range: "30d" }, site.timezone, new Date(now));
    let seed = 11; const one = <T>(...list: T[]) => { seed = (seed * 16_807) % 2_147_483_647; return list[seed % list.length]; };
    const visits = Array.from({ length: 400 }, (_, i) => ({ who: one(...Array(60).keys()), i })).map(({ who, i }) => ({
      site_id: "s1", id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, visitor_id: `v${who}`, user_id: who < 8 ? one(null, "u1", "u2", "u3") : null, started_at: new Date(now - i * 7_200_000).toISOString(), channel: one("Direct", "Email", "Social"),
      referrer_host: one(null, "a.example.com", "b.example.com"), utm_source: one(null, "news"), utm_medium: one(null, "email"), utm_campaign: one(null, "spring", "autumn"), utm_content: one(null, "blue", "red"), utm_term: one(null, "x"),
      entry_path: one(null, "/", "/a"), exit_path: one(null, "/", "/b"), country: one(null, "SE", "NO"), region: one(null, "Vest", "Nord"), city: one(null, "Nord", "By"), device: one(null, "desktop", "mobile"), browser: one(null, "Firefox"), os: one(null, "Linux"), hostname: one(null, "example.com", "app.example.com"),
    }));
    const events = visits.flatMap(visit => Array.from({ length: one(0, 1, 2, 5) }, (_, n) => ({ site_id: "s1", ts: visit.started_at, source: "browser", visitor_id: visit.visitor_id, session_id: visit.id, ...one<object>({ name: "$pageview", path: "/" }, { name: "$pageview", path: "/a" }, { name: "click" }, { name: "play" }) } as Record<string, string>)));
    for (const [table, rows] of [["sessions", visits], ["events", events]] as const) { const columns = [...new Set(rows.flatMap(row => Object.keys(row)))].join(", "); await sql(`insert into frondsight.${table} (${columns}${table === "sessions" ? ", last_at" : ""}) select ${columns}${table === "sessions" ? ", started_at" : ""} from json_populate_recordset(null::frondsight.${table}, $1)`, [JSON.stringify(rows)]); }

    const seen = visits.filter(visit => Date.parse(visit.started_at) >= +range.from && Date.parse(visit.started_at) < +range.to), inside = new Map(seen.map(visit => [visit.id, visit]));
    /** Whoever signed in counts once, however many days they came, and with them the visits they made on the same day before they did. */
    const people = (list: Pick<(typeof visits)[number], "visitor_id" | "user_id">[]) => { const known = new Set(list.filter(visit => visit.user_id).map(visit => visit.visitor_id)); return new Set(list.flatMap(visit => (visit.user_id ? [`user ${visit.user_id}`] : known.has(visit.visitor_id) ? [] : [visit.visitor_id]))).size; }, all = people(seen);
    /** What a visit says. A region and a city stand with where they lie. */
    const says = (visit: (typeof visits)[number], key: Dimension) => (key === "region" ? visit.country && visit.region && `${visit.country}:${visit.region}` : key === "city" ? visit.country && visit.city && `${visit.country}:${visit.region ?? ""}:${visit.city}` : key === "service" ? visit.utm_source ?? visit.referrer_host : visit[DIMENSIONS[key].column]);
    /** The plain way: every value with the people behind it, and how often it was. */
    const count = (rows: { value: string | null; visit: (typeof visits)[number] }[]) => { const found: Record<string, { who: (typeof visits)[number][]; times: number }> = {}; for (const { value, visit } of rows) if (value !== null) { const entry = (found[value] ??= { who: [], times: 0 }); entry.who.push(visit); entry.times++; } return Object.entries(found).map(([value, { who, times }]) => ({ value, visitors: people(who), times })); };
    expect(seen.length).toBeGreaterThan(300); expect(seen.length).toBeLessThan(visits.length); expect(all).toBeGreaterThan(50);
    for (const key of Object.keys(DIMENSIONS) as Dimension[]) {
      const none = /^(utm_|referrer|service)/.test(key) ? null : NONE, rows = await breakdown(site, range, key), right = count(seen.map(visit => ({ value: says(visit, key) ?? none, visit })));
      expect([key, Object.fromEntries(rows.map(row => [row.value, [row.visitors, row.share]]))]).toEqual([key, Object.fromEntries(right.map(({ value, visitors }) => [value, [visitors, visitors / all]]))]);
    }
    for (const key of ["page", "event"] as const) {
      const right = count(events.filter(event => inside.has(event.session_id) && (event.name === "$pageview") === (key === "page")).map(event => ({ value: key === "page" ? event.path : event.name, visit: inside.get(event.session_id)! }))), rows = await breakdown(site, range, key);
      expect([key, Object.fromEntries(rows.map(row => [row.value, [row.visitors, row.extra, row.share]]))]).toEqual([key, Object.fromEntries(right.map(({ value, visitors, times }) => [value, [visitors, times, visitors / all]]))]);
    }
    for (const by of Object.keys(SOURCE_BY).filter(key => key !== "link") as SourceBy[]) {
      const right = count(seen.map(visit => ({ value: by === "whole_link" ? writeLink(WHOLE.map(part => says(visit, part) ?? null)) : says(visit, by as Dimension) ?? NONE, visit }))), report = await sourceReport(site, range, { by });
      expect([by, Object.fromEntries(report.rows.map(row => [row.value, row.visitors])), report.totals.visitors, report.direct]).toEqual([by, Object.fromEntries(right.map(({ value, visitors }) => [value, visitors])), all, people(seen.filter(visit => visit.channel === "Direct"))]);
    }
  });
});

/** Holds rows, so the work that comes to them stops there until the test lets it go or breaks it off. */
async function holding(text: string, values: unknown[] = []) {
  const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }), stopped = "from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'";
  await client.connect(); await client.query("begin"); await client.query(text, values);
  return {
    reached: () => until(async () => (await admin(`select 1 ${stopped}`)).rowCount),
    /** What happens to a transaction when the process or the database goes away. */
    breakOff: () => admin(`select pg_terminate_backend(pid) ${stopped}`),
    async letGo() { await client.query("rollback"); await client.end(); },
  };
}

describe("sorting a long history again", () => {
  const VISITS = 2_600, NUMBER = "21837465910";
  /** Visits with their events, accounts and leads, so many that each takes a few steps. Accounts and leads of the other site are called the same. 1,300 visits always have the same time, and many rows are from before there was a second column for the channel. */
  async function history() {
    await makeSite("s1"); await makeSite("s2");
    const origin = `'Other campaign', case when i % 6 > 0 then 'Other campaign' end, case when i % 5 = 1 then 'News.Example.com' end, (array['google', 'podcast-x', 'newsletter', null])[i % 4 + 1], case when i % 3 = 0 then 'cpc' end,
      case when i % 5 = 0 then '${NUMBER}' when i % 5 < 3 then 'spring-' || i % 2 end, case when i % 5 = 0 then '${NUMBER}' end, '/P' || i % 7`;
    for (const site of ["s1", "s2"]) await sql(`insert into frondsight.sessions (site_id, id, visitor_id, started_at, last_at, channel, auto_channel, referrer_host, utm_source, utm_medium, utm_campaign, campaign_id, entry_path, auto_campaign)
      select $1, md5($1 || i)::uuid, 'v' || i, t, t, ${origin}, i % 5 = 0 from (select i, timestamptz '2026-12-02' - (i / 1300) * interval '1 day' as t from generate_series(1, $2::int) i) x`, [site, VISITS]);
    await sql("insert into frondsight.events (site_id, ts, name, source, visitor_id, session_id, channel) select site_id, started_at, name, 'browser', visitor_id, id, channel from frondsight.sessions, unnest(array['$pageview', 'signup']) name");
    await insert("events", { site_id: "s1", ts: "2026-12-01", name: "paid", source: "server", channel: "Direct" });
    await sql(`insert into frondsight.accounts (site_id, id, channel, auto_channel, referrer_host, utm_source, utm_medium, utm_campaign, campaign_id, landing_path) select site, 'org' || i, ${origin} from generate_series(1, 1500) i, unnest(array['s1', 's2']) site`);
    await sql("update frondsight.accounts set channel = null, auto_channel = null where id like '%7'");
    // Every second lead has no visit any more and says itself where it came from.
    await sql(`insert into frondsight.leads (site_id, id, source, at, kind, kind_key, channel, auto_channel, referrer_host, utm_source, utm_medium, utm_campaign, campaign_id, landing_path) select site, 's:' || i, 'server', now(), 'Lead', 'lead', ${origin} from generate_series(1, 1200) i, unnest(array['s1', 's2']) site`);
    await sql("update frondsight.leads set session_id = md5(site_id || substr(id, 3))::uuid, channel = null, auto_channel = null, referrer_host = null, utm_source = null, utm_medium = null, utm_campaign = null, campaign_id = null, landing_path = null where substr(id, 3)::int % 2 = 0");
    await sql("insert into frondsight.events (site_id, ts, name, source, session_id, channel, dedupe_key) select l.site_id, l.at, 'lead', 'server', l.session_id, coalesce(l.channel, s.channel), 'l:' || l.id from frondsight.leads l left join frondsight.sessions s on s.site_id = l.site_id and s.id = l.session_id");
    for (const name of ["sessions", "events", "accounts", "leads"]) await sql(`analyze frondsight.${name}`);
  }
  const RULES: RuleInput[] = [
    { field: "referrer_host", op: "contains", value: "EXAMPLE", channel: "Friends" }, { field: "utm_source", op: "is", value: "podcast-x", channel: "Podcast" },
    { field: "utm_campaign", op: "starts", value: "spring", channel: "Spring" }, { field: "landing_path", op: "is", value: "/p3", channel: "Flyer" },
  ];
  const everything = async (site = "s1") => ({
    sessions: await sql("select id, channel, auto_channel, referrer_host, utm_source, utm_medium, utm_campaign, entry_path as landing_path, auto_campaign from frondsight.sessions where site_id = $1 order by id", [site]),
    accounts: await sql("select id, channel, auto_channel, referrer_host, utm_source, utm_medium, utm_campaign, landing_path, campaign_id from frondsight.accounts where site_id = $1 order by id", [site]),
    leads: await sql("select id, session_id, channel, auto_channel, referrer_host, utm_source, utm_medium, utm_campaign, landing_path, campaign_id from frondsight.leads where site_id = $1 order by id", [site]),
    events: await sql("select id, session_id, dedupe_key, channel from frondsight.events where site_id = $1 order by id", [site]),
  });
  /** Works out for every row by itself where it belongs, with the function that sorts a visit when it arrives. */
  function expected(before: Record<"sessions" | "accounts" | "leads" | "events", any[]>, rules: RuleInput[]) {
    const by = (row: any) => ({ ...row, channel: row.channel && (ruleFor(rules as ChannelRule[], row) ?? row.auto_channel ?? row.channel) });
    const [sessions, accounts, leads] = [before.sessions.map(by), before.accounts.map(by), before.leads.map(by)], visit = new Map(sessions.map(row => [row.id, row.channel])), lead = new Map(leads.map(row => [`l:${row.id}`, row.channel]));
    return { sessions, accounts, leads, events: before.events.map(row => ({ ...row, channel: lead.get(row.dedupe_key) ?? visit.get(row.session_id) ?? row.channel })) };
  }
  const note = async () => (await sql("select unsorted_at::text as at from frondsight.sites where id = 's1'"))[0].at, older = () => sql("update frondsight.sites set unsorted_at = unsorted_at - interval '1 minute'");
  const counts = async () => Object.fromEntries((await sql("select channel, count(*)::int as n from frondsight.sessions where site_id = 's1' group by 1 order by 1")).map(row => [row.channel, row.n]));

  it("puts every visit, event, account and lead where a new one would go, and leaves other sites alone", async () => {
    await history();
    const before = await everything(), others = await everything("s2"), right = expected(before, RULES);
    await saveRules("s1", RULES);
    expect(await applyRules("s1")).toBe(right.sessions.filter((row, i) => row.channel !== before.sessions[i].channel).length);
    expect(await everything()).toEqual(right); expect(new Set(right.sessions.map(row => row.channel))).toEqual(new Set(["Friends", "Podcast", "Spring", "Flyer", "Other campaign"]));
    expect(await applyRules("s1")).toBe(0); expect(await everything()).toEqual(right); expect(await everything("s2")).toEqual(others);
    // Without rules each goes back to what was worked out when it arrived, as far as somebody wrote that down.
    await saveRules("s1", []); await applyRules("s1");
    expect(await everything()).toEqual(expected(right, [])); expect((await counts())["Other campaign"]).toBeGreaterThan(VISITS * .8);
  });

  it("says that it is not done, until everybody knows the rules and a whole look has gone through", async () => {
    await history();
    const text = async () => sortingText((await siteById("s1"))!);
    expect(await text()).toBeNull();
    await saveRules("s1", RULES);
    expect(await text()).toBe("The history is still being sorted. Until that is done, older visits can stand under the channel or the campaign they had before.");
    // Another process may go by the old rules for a few seconds more, so what it takes in has to be looked at again.
    await applyRules("s1"); expect(await text()).not.toBeNull();
    await insert("sessions", { site_id: "s1", id: "00000000-0000-4000-8000-000000000001", visitor_id: "late", started_at: new Date(), last_at: new Date(), channel: "Other campaign", utm_source: "podcast-x" });
    await older();
    expect(await applyRules("s1")).toBe(1); expect(await text()).toBeNull(); expect(await note()).toBeNull();
    expect(await applyRules("s1")).toBe(0); expect(await applyRules("nobody")).toBe(0);
    // Of two who change something at the same moment, the second one knows about the first. Whoever is done takes away the note they began with, and no newer one.
    let go = () => {}; const begun = vi.fn(), first = tx(async db => { const mine = await unsort(db, "s1"); begun(); await new Promise<void>(done => { go = done; }); return mine; });
    await until(() => begun.mock.calls.length); const second = tx(db => unsort(db, "s1"));
    await until(async () => (await admin("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rowCount); go();
    const [old, newer] = [await first, await second]; expect([old.alone, newer.alone]).toEqual([true, false]);
    await sorted("s1", old); expect(await note()).toBe(newer.mark); await sorted("s1", newer); expect(await note()).toBeNull();
    // Another process saved a rule, and this one still remembers those from before.
    await siteById("s1"); await sql("delete from frondsight.channel_rules"); await insert("channel_rules", { site_id: "s1", field: "utm_source", op: "is", value: "podcast-x", channel: "Elsewhere", position: 0 }); await sql("update frondsight.sites set unsorted_at = now()");
    await applyRules("s1"); expect((await counts()).Elsewhere).toBe(VISITS / 4 + 1);
  });

  it("waits for whoever is at it, and looks a second time when everybody knows the rules", async () => {
    await makeSite(); const visit = (id: number) => insert("sessions", { site_id: "s1", id: `00000000-0000-4000-8000-00000000000${id}`, visitor_id: `v${id}`, started_at: new Date(), last_at: new Date(), channel: "Other campaign", utm_source: "podcast-x" });
    await visit(1); await saveRules("s1", RULES); await insert("leases", { name: "rules:s1", holder: "somebody else", until: new Date(Date.now() + 60_000) });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const work = applyRulesSoon("s1"), free = async () => !(await sql("select 1 from frondsight.leases")).length;
      for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(1_000);
      expect(await counts()).toEqual({ "Other campaign": 1 });
      await sql("delete from frondsight.leases");
      while (!(await counts()).Podcast || !(await free())) await vi.advanceTimersByTimeAsync(100);
      expect(await note()).not.toBeNull();
      // This one still went by the old rules.
      await visit(2); await older(); await vi.advanceTimersByTimeAsync(16_000); await work;
      expect(await counts()).toEqual({ Podcast: 2 }); expect(await note()).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("commits a thousand visits at a time, so page views go on, and begins anew when the rules change in the middle", async () => {
    await history(); await saveRules("s1", RULES); await older();
    const site = (await siteById("s1", true))!, first = await note(), [last] = await sql("select id from frondsight.sessions where site_id = 's1' order by started_at, id limit 1");
    const { reached, letGo } = await holding("select 1 from frondsight.sessions where id = $1 for update", [last.id]);
    const pass = applyRules("s1");
    await reached();
    // Two steps are visible to everybody, and the third waits.
    expect((await counts())["Other campaign"]).toBeGreaterThan(0); expect(await sql("select 1 from frondsight.sessions where site_id = 's1' and utm_source = 'podcast-x' and channel = 'Podcast'")).not.toHaveLength(0);
    const [done] = await sql("select visitor_id from frondsight.sessions where site_id = 's1' order by started_at desc, id desc limit 1");
    await sql("update frondsight.sessions set last_at = now() where site_id = 's1' and visitor_id = $1", [done.visitor_id]);
    expect(await recordBrowserHit(site, { n: "$pageview", u: "https://x.example.com/" }, from())).toBe("ok");
    expect(await applyRules("s1")).toBeUndefined();
    const other: RuleInput[] = [{ field: "utm_source", op: "is", value: "newsletter", channel: "Letters" }];
    await saveRules("s1", other); expect(await note()).not.toBe(first);
    await letGo(); await pass;
    // The one that was going on stops where it is. It does not say that it is done, and what it left half done is put right.
    expect(await sql("select 1 from frondsight.accounts where site_id = 's1' and channel = any($1)", [RULES.map(rule => rule.channel)])).toEqual([]);
    expect(await note()).not.toBeNull(); expect(await note()).not.toBe(first);
    await older(); await applyRules("s1");
    expect(await note()).toBeNull(); expect((await counts()).Letters).toBe(VISITS / 4);
    expect(await sql("select distinct channel from frondsight.sessions where site_id = 's1' and auto_channel is not null and visitor_id like 'v%' order by 1")).toEqual([{ channel: "Letters" }, { channel: "Other campaign" }]);
    expect((await sql("select count(*)::int as n from frondsight.events e join frondsight.sessions s on s.id = e.session_id where e.channel is distinct from s.channel"))[0].n).toBe(0);
  });

  it("keeps what is done when it is broken off, and goes on from the note that is left", async () => {
    await history(); await saveRules("s1", RULES); await older();
    const right = expected(await everything(), RULES), [last] = await sql("select id from frondsight.sessions where site_id = 's1' order by started_at, id limit 1");
    const { reached, breakOff, letGo } = await holding("select 1 from frondsight.sessions where id = $1 for update", [last.id]);
    const pass = applyRules("s1").catch(error => error as Error);
    await reached(); await breakOff(); await letGo();
    expect(await pass).toBeInstanceOf(Error); expect((await counts()).Podcast).toBeGreaterThan(0); expect(await note()).not.toBeNull();
    await applyRules("s1");
    expect(await everything()).toEqual(right); expect(await note()).toBeNull();
  });

  it("does not mix the rules of two people who save at the same moment", async () => {
    await makeSite(); const rules = (channel: string) => Array.from({ length: 5 }, (_, i): RuleInput => ({ field: "utm_source", op: "is", value: `x${i}`, channel }));
    await Promise.all(["A", "B", "C"].map(channel => saveRules("s1", rules(channel))));
    const saved = (await siteById("s1", true))!.channel_rules; expect(saved).toHaveLength(5); expect(new Set(saved.map(rule => rule.channel)).size).toBe(1);
  });

  const names = async () => Object.fromEntries(await Promise.all(["sessions", "accounts", "leads"].map(async table => [table, Object.fromEntries((await sql(`select utm_campaign as name, count(*)::int as n from frondsight.${table} where site_id = 's1' and campaign_id = $1 group by 1 order by 1`, [NUMBER])).map(row => [row.name, row.n]))])));
  it("carries the name of a campaign over in steps too, to what had only its number", async () => {
    await history(); await sql("update frondsight.sessions set auto_campaign = false, utm_campaign = 'chosen' where id = md5('s1' || 5)::uuid"); await sql("delete from frondsight.campaigns"); const others = await everything("s2");
    // Another site has a campaign with the same number and the same title, and calls it something else.
    await insert("campaigns", { site_id: "s2", id: NUMBER, name: "theirs", title: "Sale" }); const costs = async () => (await sql("select utm_campaign as name from frondsight.spend order by first_day")).map(row => row.name);
    for (const [i, campaign_id] of [NUMBER, null].entries()) await insert("spend", { site_id: "s1", first_day: `2026-12-0${i + 1}`, last_day: `2026-12-0${i + 1}`, channel: "Paid search", auto_channel: "Paid search", title: "Sale", campaign_id, amount: 5 });
    expect(await renameCampaign("s1", NUMBER, "winter")).toEqual({ sort: false });
    expect(await names()).toEqual({ sessions: { chosen: 1, winter: VISITS / 5 - 1 }, accounts: { winter: 300 }, leads: { winter: 120 } }); expect(await costs()).toEqual(["winter", "Sale"]); expect(await note()).toBeNull(); expect(await everything("s2")).toEqual(others);
    // When the history waits to be sorted already, this does not say that it is done.
    await saveRules("s1", RULES); const waiting = await note();
    expect(await renameCampaign("s1", NUMBER, "summer")).toEqual({ sort: true }); expect(await note()).not.toBeNull(); expect(await note()).not.toBe(waiting);
    // A name that a rule asks for changes the channel, and nobody has to ask for it twice.
    await older(); await applyRules("s1"); expect(await note()).toBeNull(); expect(await names()).toEqual({ sessions: { chosen: 1, summer: VISITS / 5 - 1 }, accounts: { summer: 300 }, leads: { summer: 120 } });
    await saveRules("s1", [{ field: "utm_campaign", op: "is", value: "autumn", channel: "Autumn" }]); await older(); await applyRules("s1");
    expect(await renameCampaign("s1", NUMBER, "autumn")).toEqual({ sort: true }); await applyRules("s1"); expect((await counts()).Autumn).toBe(VISITS / 5 - 1);
    // The same name once more changes nothing, also not that the history still has to be sorted.
    expect(await renameCampaign("s1", NUMBER, "autumn")).toEqual({ sort: false }); expect(await note()).not.toBeNull(); expect(await costs()).toEqual(["autumn", "Sale"]);
    await older(); await applyRules("s1"); expect(await note()).toBeNull();
    // It goes by its number again when it has no title, and nothing is kept about a number that never had a name.
    await renameCampaign("s1", NUMBER, null); expect((await names()).leads).toEqual({ [NUMBER]: 120 });
    await renameCampaign("s1", "99999999999", null); expect(await sql("select id from frondsight.campaigns where site_id = 's1'")).toEqual([{ id: NUMBER }]); expect(await everything("s2")).toEqual(others);
  });

  it("finishes the names that somebody was stopped with", async () => {
    await history(); const [last] = await sql("select id from frondsight.sessions where site_id = 's1' and auto_campaign order by started_at, id limit 1");
    await sql("update frondsight.sessions set auto_campaign = true, campaign_id = $1, utm_campaign = $1 where site_id = 's1'", [NUMBER]);
    const { reached, breakOff, letGo } = await holding("select 1 from frondsight.sessions where id = $1 for update", [last.id]);
    const rename = renameCampaign("s1", NUMBER, "winter").catch(error => error as Error);
    await reached(); await breakOff(); await letGo();
    expect(await rename).toBeInstanceOf(Error); const half = (await names()).sessions; expect(half.winter).toBeGreaterThanOrEqual(1_000); expect(half[NUMBER]).toBeGreaterThan(0);
    await older(); await applyRules("s1");
    expect(await names()).toEqual({ sessions: { winter: VISITS }, accounts: { winter: 300 }, leads: { winter: 120 } }); expect(await note()).toBeNull();
  });
});

it("tells whoever waits when a connection is lost in the middle of a transaction, and the process goes on", async () => {
  // Without somebody who listens, this would be an uncaught exception, and the run of the tests fails for one.
  await expect(tx(async db => { await db.query("select 1"); return db.query("select pg_terminate_backend(pg_backend_pid())"); })).rejects.toThrow(/terminat/i);
  expect(await sql("select 1 as n")).toEqual([{ n: 1 }]);
});

describe("what a customer can make of names and costs", () => {
  beforeAll(() => hostedOn());
  const cost = (n: number, day = "2026-12-01") => ({ from: day, to: day, channel: "Paid search", source: "google", campaign: `campaign-${n}`, campaignId: String(10_000_000 + n), amount: 1 });

  it("has room for 500 campaigns with a name, and saves nothing of an import that does not fit", async () => {
    const site = await makeSite(), FULL = "A site has room for 500 campaigns with a name. Remove what you no longer need, or write to support@example.com.";
    await expect(saveSpend(site.id, Array.from({ length: 501 }, (_, n) => cost(n)))).rejects.toThrow(FULL); expect(await listSpend(site.id)).toEqual([]);
    await saveSpend(site.id, Array.from({ length: 499 }, (_, n) => cost(n)));
    // The last place goes to one of two who want it at the same moment.
    const both = await Promise.all([renameCampaign(site.id, "77777771", "a"), renameCampaign(site.id, "77777772", "b")].map(work => work.then(() => "ok", error => (error as Error).message))); expect(both.sort()).toEqual([FULL, "ok"].sort());
    // What has a name already can get another one, come in again and be left without.
    await renameCampaign(site.id, "10000001", "mine"); await saveSpend(site.id, [cost(2, "2026-12-02"), { ...cost(3), campaign: "other" }]); await renameCampaign(site.id, "10000001", null);
    await expect(saveSpend(site.id, [cost(4, "2026-12-03"), cost(900)])).rejects.toThrow(FULL);
    // A cost without the number of a campaign gives nobody a name.
    expect(await saveSpend(site.id, [{ ...cost(5, "2026-12-04"), campaignId: undefined }])).toEqual({ saved: 1, sort: false });
    expect((await sql("select count(*)::int as n from frondsight.campaigns"))[0].n).toBe(500);
  });

  it("brings in one list of costs at a time for a customer, and whoever waits for that holds no connection", async () => {
    const site = await makeSite(), lock = `spend:${site.id}`, { reached, letGo } = await holding("select pg_advisory_xact_lock(hashtextextended($1, 0))", [lock]);
    const all = [...Array.from({ length: 12 }, (_, n) => saveSpend(site.id, [cost(n)])), ...Array.from({ length: 4 }, (_, n) => renameCampaign(site.id, String(20_000_000 + n), "mine"))];
    await reached(); await wait(200);
    expect((await admin("select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rows).toEqual([{ n: 1 }]);
    for (let i = 0; i < 10; i++) expect(await recordBrowserHit(site, { n: "$pageview", u: `https://x.example.com/${i}` }, from(`1.2.3.${i}`))).toBe("ok");
    await letGo(); await Promise.all(all);
    expect((await sql("select count(*)::int as n from frondsight.spend"))[0].n).toBe(12); expect((await sql("select count(*)::int as n from frondsight.campaigns"))[0].n).toBe(16);
  });

  it("reads the visits of a campaign before it locks anything that others wait for", async () => {
    const site = await makeSite(), { reached, letGo } = await holding("lock table frondsight.sessions in access exclusive mode"), work = saveSpend(site.id, [cost(1)]);
    try { await reached(); expect(await sql("select 1 from frondsight.workspaces where id = $1 for update nowait", [site.workspace_id])).toHaveLength(1); }
    finally { await letGo(); }
    expect(await work).toEqual({ saved: 1, sort: false });
  });

  it("calls a campaign what the links of its own site say, and hears nothing from another one", async () => {
    const site = await makeSite(), [ours, theirs] = [cost(1), cost(2)]; await makeSite("s2");
    for (const [site_id, { campaignId: campaign_id }, utm_campaign] of [["s1", ours, "spring"], ["s2", ours, "secret"], ["s2", theirs, "secret"]] as const) await insert("sessions", { site_id, id: crypto.randomUUID(), visitor_id: "v", started_at: new Date(), last_at: new Date(), campaign_id, utm_campaign });
    await saveSpend(site.id, [ours, theirs]);
    expect(await sql("select name, title from frondsight.campaigns order by id")).toEqual([{ name: "spring", title: ours.campaign }, { name: theirs.campaign, title: theirs.campaign }]);
  });

  it("does one step at a time for a workspace, two in all, and nobody has to wait for a whole pass of somebody else", async () => {
    const together: string[] = [], going: string[] = [], a = await workspaceIn("open");
    const sites = [await makeSite("a1", { workspace_id: a }), await makeSite("a2", { workspace_id: a }), await makeSite("b1"), await makeSite("c1")];
    const work = (who: string) => async () => { going.push(who); together.push([...going].sort().join("")); await wait(3); going.splice(going.indexOf(who), 1); return who; };
    const ended: string[] = [];
    await Promise.all(sites.flatMap(({ id }) => Array.from({ length: id === "b1" ? 2 : 10 }, () => step(id, work(id[0])).then(who => ended.push(who)))));
    expect(new Set(together)).not.toContain("aa"); expect(Math.max(...together.map(text => text.length))).toBe(2); expect(ended.lastIndexOf("b")).toBeLessThan(10);
  });
});

it("has no question of a report that goes past the line", () => {
  const files = readdirSync("lib/query").filter(name => name !== "ask.ts");
  expect(files.length).toBeGreaterThan(15);
  for (const name of files) {
    const text = readFileSync(`lib/query/${name}`, "utf8"), taken = [...text.matchAll(/import \{([^}]*)\} from "\.\.\/core\/db\.ts"/g)].flatMap(([, names]) => names.split(",").map(part => part.trim().replace(/^type /, "")));
    expect([name, taken.filter(part => !["Params", "isUuid"].includes(part))]).toEqual([name, []]);
    expect([name, /from "pg"|core\/db\.ts"\)/.test(text)]).toEqual([name, false]);
  }
});
