import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Browser, signedIn } from "./signed-in.ts";
import { insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { judge, makeWorld, type Judge, type World } from "./plain.ts";
import { forgetKept } from "../lib/core/kept.ts";
import { DIMENSIONS, NONE, NO_RIGHT, type Dimension, type FilterKey } from "../lib/query/filters.ts";
import { propNames, valuesOf } from "../lib/query/values.ts";
import { memberView } from "../lib/share/view.ts";

/** What the menu of filters offers to choose from. */
const ME = memberView("admin"), LESS = { accounts: false };
let world: World, plain: Judge, me: Browser;
beforeAll(async () => { await reset(); const ada = await makeMember("ada@example.com", "admin"); world = await makeWorld({ now: new Date(Date.now() - 3_600_000) }); plain = judge(world); me = await signedIn(ada); });
afterAll(stop);
const counted = (values: (string | null)[]) => { const found = new Map<string, number>(); for (const value of values) found.set(value ?? NONE, (found.get(value ?? NONE) ?? 0) + 1); return [...found].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || (a.value < b.value ? -1 : 1)); };
const sorted = (rows: { value: string; count: number | null }[]) => [...rows].sort((a, b) => b.count! - a.count! || (a.value < b.value ? -1 : 1));

describe("the values of a field", () => {
  it("are those of the visits, the most common first", async () => {
    for (const key of Object.keys(DIMENSIONS) as Dimension[]) {
      const { rows, more } = await valuesOf(world.site, ME, key), here = world.visits.filter(visit => !plain.excluded(visit.account_id)).map(visit => plain.said(visit, key, true) as string | null);
      // A country can be chosen by its name before anybody comes from there.
      expect(sorted(rows.filter(row => row.count)), key).toEqual(counted(here)); expect(rows.map(row => row.count!), key).toEqual(rows.map(row => row.count!).sort((a, b) => b - a)); expect(more).toBe(false);
      expect(rows.some(row => row.count === 0), key).toBe(key === "country");
    }
    expect((await valuesOf(world.site, ME, "country")).rows.length).toBeGreaterThan(200);
  });
  it("are views for a page, and accounts for a property", async () => {
    expect(sorted((await valuesOf(world.site, ME, "page")).rows)).toEqual(counted(world.events.filter(event => event.name === "$pageview").map(event => event.path)));
    for (const name of ["plan", "seats", "vip", "__proto__", "plan.not", "nothing"]) expect(sorted((await valuesOf(world.site, ME, `account:${name}`)).rows), name).toEqual(counted(world.accounts.filter(account => !account.excluded).map(account => (Object.hasOwn(account.props, name) ? String(account.props[name]) : null))));
    expect((await propNames(world.site, ME)).sort()).toEqual(["__proto__", "plan", "plan.not", "seats", "vip"]);
  });
  it("of what was reached begin with what is meant by a word, and leave out an event that is called the same", async () => {
    const { rows } = await valuesOf(world.site, ME, "reached"), words = rows.filter(row => row.count === null).map(row => row.value);
    expect(words).toEqual(["signed_up", "lead", "paid", "renewed", "refunded", "trial_started", "trial_converted", "subscription_started"]);
    expect(rows.map(row => row.value)).toEqual([...new Set(rows.map(row => row.value))]); expect(rows.find(row => row.value === "demo_booked")!.count).toBe(world.events.filter(event => event.name === "demo_booked" && !plain.excluded(event.account_id)).length);
    // As events of a visit they are offered by their own names, "paid" too, because here a name is a name.
    const events = (await valuesOf(world.site, ME, "event")).rows.map(row => row.value); expect(events).toContain("paid"); expect(events).toContain("invoice_paid"); expect(events).not.toContain("$pageview");
  });
  it("say nothing about customers to whoever may not see them", async () => {
    expect(await propNames(world.site, LESS)).toEqual([]); expect(() => valuesOf(world.site, LESS, "account:plan")).toThrow(NO_RIGHT);
    const reached = (await valuesOf(world.site, LESS, "reached")).rows, events = (await valuesOf(world.site, LESS, "event")).rows;
    expect(reached.map(row => row.value).sort()).toEqual(["call", "demo_booked", "report_made", "signup"]); expect(events.some(row => row.value === "invoice_paid" || row.value === "refund")).toBe(false);
  });
  it("offer only the words that something stands behind", async () => {
    const site = await makeSite("empty"); expect(await valuesOf(site, ME, "reached")).toEqual({ rows: [], more: false }); expect(await valuesOf(site, ME, "page")).toEqual({ rows: [], more: false }); expect(await valuesOf(site, ME, "visits")).toEqual({ rows: [], more: false });
    await insert("leads", { site_id: "empty", id: "l1", at: new Date(), source: "browser", kind: "Demo", kind_key: "demo", props: "{}" }); forgetKept("empty"); expect((await valuesOf(site, ME, "reached")).rows).toEqual([{ value: "lead", count: null }]);
    // Somebody subscribed, and nobody after a trial.
    const starts = async (props: object) => { await insert("events", { site_id: "empty", ts: new Date(), name: "subscription_started", source: "stripe", account_id: "a", props: JSON.stringify(props) }); forgetKept("empty"); return (await valuesOf(site, ME, "reached")).rows.map(({ value }) => value); };
    expect(await starts({ plan: "Growth" })).toEqual(["lead", "subscription_started"]); expect(await starts({ plan: "Growth", trial: true })).toEqual(["lead", "trial_converted", "subscription_started"]);
    // A site that says so itself, by an event of this name, means the same.
    await sql("update frondsight.events set name = 'trial_converted', props = '{}', source = 'server' where site_id = 'empty' and props ->> 'trial' = 'true'"); forgetKept("empty"); expect((await valuesOf(site, ME, "reached")).rows.map(({ value }) => value)).toEqual(["lead", "trial_converted", "subscription_started"]);
  });
  it("are looked up again soon while they are few, and stay for ten minutes when many rows made them", async () => {
    await makeSite("new"); const site = { id: "new" }, start = performance.now(), clock = vi.spyOn(performance, "now"), after = (seconds: number) => clock.mockReturnValue(start + seconds * 1_000); after(0);
    const visit = (n: number, source: string) => sql(`insert into frondsight.sessions (site_id, id, visitor_id, started_at, last_at, entry_path, exit_path, channel, utm_source) select 'new', gen_random_uuid(), 'v' || n, now(), now(), '/', '/', 'Email', $1 from generate_series(1, $2::int) n`, [source, n]), sources = async () => (await valuesOf(site, ME, "utm_source")).rows.map(({ value }) => value);
    expect([await sources(), await propNames(site, ME)]).toEqual([[], []]);
    await visit(2, "first"); await sql("insert into frondsight.accounts (site_id, id, props, first_seen_at) values ('new', 'a', '{\"plan\": \"Pro\"}', now())"); after(9); expect([await sources(), await propNames(site, ME)]).toEqual([[], []]); after(11); expect([await sources(), await propNames(site, ME)]).toEqual([["first"], ["plan"]]);
    await visit(6_000, "many"); after(30); expect(await sources()).toEqual(["many", "first"]); await visit(1, "last"); after(620); expect(await sources()).toEqual(["many", "first"]); after(640); expect(await sources()).toEqual(["many", "first", "last"]); clock.mockRestore();
  });
  it("stop at a thousand, and say so", async () => {
    const site = await makeSite("many"); await sql(`insert into frondsight.accounts (site_id, id, props, first_seen_at, last_seen_at) select 'many', 'a' || n, jsonb_build_object('name', repeat('x', 400) || n, 'team', n, 'deep', jsonb_build_object('a', 1)), now(), now() from generate_series(1, 1200) n`);
    const { rows, more } = await valuesOf(site, ME, "account:team"); expect(rows).toHaveLength(1_000); expect(more).toBe(true); expect((await propNames(site, ME)).sort()).toEqual(["name", "team"]);
    // As long as a value may be. Longer ones cannot be told apart, and none can be asked for as a whole.
    expect((await valuesOf(site, ME, "account:name")).rows).toEqual([{ value: "x".repeat(300), count: 1_200 }]);
  });
});

describe("the route behind the menu", () => {
  const ask = async (query: string, site = "s1") => { const { GET } = await import("../app/api/app/[site]/values/route.ts"), answer: Response = await me.ask(GET, `/api/app/${site}/values?${query}`, { site }, { method: "GET" }); return { status: answer.status, body: await answer.json() }; };
  it("gives the names of the properties, and the values of a field", async () => {
    expect((await ask("")).body.props.sort()).toEqual(["__proto__", "plan", "plan.not", "seats", "vip"]);
    expect((await ask("by=device")).body).toEqual(await valuesOf(world.site, ME, "device" as FilterKey)); expect((await ask(`by=${encodeURIComponent("account:plan.not")}`)).body.rows).toContainEqual(expect.objectContaining({ value: "odd" }));
  });
  it("says what it does not know", async () => { for (const by of ["nothing", "account:", "toString", "channel.not", "ip"]) expect(await ask(`by=${by}`), by).toEqual({ status: 400, body: { error: "There is no such filter." } }); });
});
