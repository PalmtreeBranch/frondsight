import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import EventPage from "../app/[site]/events/[name]/page.tsx";
import Events from "../app/[site]/events/page.tsx";
import NewFunnel from "../app/[site]/funnels/new/page.tsx";
import { aimAtEvent, hideEvent, renameEvent } from "../app/actions/event.ts";
import { GET as file } from "../app/api/app/[site]/export/route.ts";
import { about } from "../lib/alerts/match.ts";
import { tx } from "../lib/core/db.ts";
import { forgetKept } from "../lib/core/kept.ts";
import { siteById, type Site } from "../lib/core/sites.ts";
import { colorsOf, drawnOf, type EventLine } from "../lib/event-lines.ts";
import { hiddenEvents, MOST_NAMES, nameEvent, nameOfEvent, titles } from "../lib/event-names.ts";
import { likelyOf, type Rating } from "../lib/insights/shown.ts";
import { filterWords } from "../lib/labels.ts";
import { boughtIn, doneBefore } from "../lib/query/buyers.ts";
import { runFunnel } from "../lib/query/funnels.ts";
import { choiceRows } from "../lib/query/outcomes.ts";
import { doneAfter } from "../lib/query/funnel-insights.ts";
import { journeys } from "../lib/query/journeys.ts";
import { suggestFunnels } from "../lib/query/suggest.ts";
import { eventProps, everybody, inOrderOfTime, shareOf } from "../lib/query/events.ts";
import { known } from "../lib/query/known.ts";
import { resolveRange } from "../lib/query/range.ts";
import { accountWay } from "../lib/query/timeline.ts";
import { valuesOf } from "../lib/query/values.ts";
import { listVisits } from "../lib/query/visits.ts";
import { runChange, changeByName } from "../lib/reports/changes.ts";
import { reportByName } from "../lib/reports/registry.ts";
import { keyView } from "../lib/share/view.ts";

let site: Site;
const HOUR = 3_600_000, ago = (ms: number) => new Date(Date.now() - ms), month = () => resolveRange({}, "Europe/Stockholm"), run = (name: string, args: object = {}): Promise<any> => reportByName(name)!.run(site, args);
const put = (name: string, back = HOUR, more: Record<string, unknown> = {}) => insert("events", { site_id: "s1", ts: ago(back), name, source: "server", props: "{}", ...more });
beforeEach(async () => { await reset(); forgetKept("s1"); site = await makeSite("s1"); });
afterAll(stop);

describe("the name of an event", () => {
  it("stands in place of the words, until it is taken away again", async () => {
    await put("demo_booked"); await put("order");
    expect(await titles("s1")).toEqual({});
    expect(await nameEvent(site, "demo_booked", { title: "  Booked \n a demo ", note: "Sent by the form", color: "teal" })).toEqual({ name: "demo_booked", title: "Booked a demo", note: "Sent by the form", color: "teal", hidden: false });
    expect(await titles("s1")).toEqual({ demo_booked: "Booked a demo" });
    // What is not named stays, and dry changes nothing.
    await nameEvent(site, "demo_booked", { hidden: true }); expect(await nameOfEvent("s1", "demo_booked")).toMatchObject({ title: "Booked a demo", hidden: true });
    expect(await nameEvent(site, "demo_booked", { title: "" }, true)).toMatchObject({ title: null }); expect(await titles("s1")).toEqual({ demo_booked: "Booked a demo" });
    await nameEvent(site, "demo_booked", { title: "", note: null, color: "", hidden: false }); expect(await sql("select 1 from frondsight.event_names")).toEqual([]); expect(await titles("s1")).toEqual({});
  });
  it("is not shown when two events have the same", async () => {
    for (const name of ["a_one", "a_two", "__proto__", "constructor"]) await put(name);
    await nameEvent(site, "a_one", { title: "Paid" }); await nameEvent(site, "a_two", { title: "paid" }); await nameEvent(site, "__proto__", { title: "Odd" });
    const named = await titles("s1"); expect(Object.entries(named).sort()).toEqual([["__proto__", "Odd"], ["a_one", "a_one"], ["a_two", "a_two"]]);
    expect((await run("list_events")).map((row: any) => row.title).sort()).toEqual(["Constructor", "Odd", "a_one", "a_two"]);
    // A message that an alert sends says the same.
    const ids = (await sql<{ id: string }>("select id from frondsight.events")).map(({ id }) => Number(id)); expect([...(await tx(db => about(db, "s1", ids))).values()].map(({ name, title }) => [name, title]).sort()).toEqual([["__proto__", "Odd"], ["a_one", "a_one"], ["a_two", "a_two"], ["constructor", null]]);
  });
  it("says what is wrong, and there is room for so many", async () => {
    await put("order"); await put("last");
    for (const [name, change, why] of [["never", { title: "x" }, "No event has that name."], ["$pageview", { hidden: true }, "Page views cannot be"], [{}, { title: "x" }, "No event has"], ["order", { title: "x".repeat(81) }, "80 characters. This one has 81."], ["order", { note: "x".repeat(301) }, "300 characters"], ["order", { color: "#fff" }, "eight colours"], ["order", { hidden: "yes" }, "true or false"]] as const) await expect(nameEvent(site, name, change), why).rejects.toThrow(why);
    await sql("insert into frondsight.event_names (site_id, name, title) select 's1', 'e' || n, 'T' || n from generate_series(1, $1::int) n", [MOST_NAMES - 1]);
    const both = await Promise.allSettled(["order", "last"].map(name => nameEvent(site, name, { title: name }))); expect(both.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    await expect(nameEvent(site, "order", {}).then(() => nameEvent(site, "last", { title: "x" })).then(() => nameEvent(site, "order", { title: "x" }))).rejects.toThrow("This site has names for 500 events. Take one away first.");
  });
  it("keeps a hidden one out of menus, and goes on counting it", async () => {
    await put("order"); await put("noise"); await valuesOf(site, { accounts: true }, "event");
    await nameEvent(site, "noise", { hidden: true });
    expect((await known("s1")).events).toEqual(["order"]); expect((await valuesOf(site, { accounts: true }, "event")).rows.map(row => row.value)).toEqual(["order"]); expect([...await hiddenEvents("s1")]).toEqual(["noise"]);
    expect(await run("get_event", { event: "noise" })).toMatchObject({ hidden: true, totals: { count: 1 } });
    expect((await run("list_events")).map((row: any) => row.name)).toEqual(["order"]); expect((await run("list_events", { hidden: true })).events.map((row: any) => [row.name, row.hidden])).toEqual([["noise", true], ["order", undefined]]);
  });
});

it("leaves a hidden event out of suggestions, of what people did next and of journeys, unless somebody begins or ends there", async () => {
  for (let i = 0; i < 12; i++) { const account_id = `a${i}`; await insert("accounts", { site_id: "s1", id: account_id, created_at: ago(9 * HOUR), last_seen_at: ago(HOUR) }); for (const [n, name] of ["signup_completed", "scrolled", "first_report"].entries()) await put(name, (8 - n) * HOUR, { account_id }); }
  const start = { entity: "account" as const, window_hours: 24, steps: [{ event: "signup_completed" }] }, all = async () => {
    const made = await suggestFunnels(site, await known("s1")), next = await doneAfter(site, start, [{ entity: "a1", at: Date.now() - 8 * HOUR }]), way = (start?: string, end?: string) => journeys(site, month(), { unit: "account", show: "events", depth: 4, start, end }), { paths, starts } = await way();
    return { made: made.find(one => one.key === "usual")?.draft.steps.map(step => step.event), next: next.map(one => one.step.event), way: paths.map(path => path.steps), menu: starts.map(one => one.value).sort(), from: (await way("scrolled")).paths.map(path => path.steps), to: (await way(undefined, "scrolled")).paths.map(path => path.steps) };
  };
  expect(await all()).toEqual({ made: ["signup_completed", "scrolled", "first_report"], next: ["first_report", "scrolled"], way: [["Signup completed", "Scrolled", "First report"]], menu: ["first_report", "scrolled", "signup_completed"], from: [["Scrolled", "First report"]], to: [["Signup completed", "Scrolled"]] });
  await nameEvent(site, "scrolled", { hidden: true });
  expect(await all()).toEqual({ made: ["signup_completed", "first_report"], next: ["first_report"], way: [["Signup completed", "First report"]], menu: ["first_report", "signup_completed"], from: [["Scrolled", "First report"]], to: [["Signup completed", "Scrolled"]] });
});

it("stands among what speaks for an account that is likely to pay", async () => {
  await put("report_exported"); await nameEvent(site, "report_exported", { title: "Took it along" }); const rating = { known: { chances: [], usual: 0, signs: [{ id: "step:0", kind: "step", step: { event: "report_exported" }, paid: 71, others: 12, has: 1, lacks: -1 }] }, day: null, text: "" } as unknown as Rating;
  expect((await likelyOf(site, rating, { score: 5, score_why: ["step:0"] }))?.signs[0].text).toBe("Took it along, as 71 of 100 who paid did and 12 of 100 others.");
});

const SEEN = "00000000-0000-4000-8000-000000000001";
it("stands on the way of an account, in its visits and among what buyers did before", async () => {
  await insert("accounts", { site_id: "s1", id: "acme", created_at: ago(9 * HOUR), last_seen_at: ago(HOUR) }); await insert("sessions", { id: SEEN, site_id: "s1", visitor_id: "v1", account_id: "acme", started_at: ago(2 * HOUR), last_at: ago(1.9 * HOUR), channel: "Direct" });
  await put("report_exported", 1.8 * HOUR, { account_id: "acme", session_id: SEEN }); await put("scrolled", 1.7 * HOUR, { account_id: "acme" }); await put("invoice_paid", HOUR, { account_id: "acme", revenue: 9, currency: "SEK", source: "server" });
  const told = async () => ({ way: (await accountWay(site, "acme", { hidePages: true })).steps.map(step => step.title), visit: (await listVisits(site, keyView(["read", "visits", "money"]), month())).visits?.[0].did, before: (await doneBefore(site, month(), (await boughtIn(site, month())).buyers)).rows.map(row => row.label) });
  expect(await told()).toEqual({ way: ["Invoice paid", "Scrolled", "Report exported"], visit: ["Report exported"], before: ["Report exported", "Scrolled"] });
  await nameEvent(site, "report_exported", { title: "Took it along" }); await nameEvent(site, "scrolled", { hidden: true });
  // What one account did is shown whole. Only the list of what many did leaves the hidden one out.
  expect(await told()).toEqual({ way: ["Invoice paid", "Scrolled", "Took it along"], visit: ["Took it along"], before: ["Took it along"] });
});

describe("lines", () => {
  const line = (name: string, place: number, color: EventLine["color"] = null): EventLine => ({ name, title: name, color, place, trend: [] });
  it("keep the colour of their place, and no two have the same", () => {
    const all = Array.from({ length: 12 }, (_, i) => line(`e${i}`, i));
    expect(colorsOf([all[2], all[0]])).toEqual(new Map([["e0", "blue"], ["e2", "teal"]]));
    expect(colorsOf([all[8], all[0]])).toEqual(new Map([["e0", "blue"], ["e8", "orange"]]));
    expect(colorsOf([all[0], line("mine", 5, "blue")]).get("mine")).toBe("blue"); expect(new Set(colorsOf(all.slice(4)).values()).size).toBe(8);
    expect(drawnOf(all, null)).toHaveLength(5); expect(drawnOf(all, all.map(one => one.name))).toHaveLength(8); expect(drawnOf(all, ["gone"])).toEqual([]);
  });
  it("go by when an event first came, whatever the filter", async () => { await put("late"); await put("early", 90 * 24 * HOUR); await put("late", 2 * HOUR); await put("$pageview", 99 * 24 * HOUR); expect(await inOrderOfTime("s1")).toEqual(["early", "late"]); });
});

describe("a share", () => {
  it("holds those who did it against everybody, and says nothing of a few", async () => {
    await sql("insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, country) select gen_random_uuid(), 's1', 'v' || n, now() - interval '2 hours', now() - interval '1 hour', case when n <= 10 then 'SE' else 'NO' end from generate_series(1, 40) n");
    await sql("insert into frondsight.events (site_id, ts, name, source, visitor_id, session_id, props) select 's1', now() - interval '1 hour', 'click', 'browser', visitor_id, id, '{}'::jsonb from frondsight.sessions where site_id = 's1' and country = 'SE' union all select 's1', now() - interval '1 hour', 'click', 'browser', 'v1', null, '{}'::jsonb");
    await sql("insert into frondsight.accounts (site_id, id) select 's1', 'a' || n from generate_series(1, 50) n"); await sql("insert into frondsight.events (site_id, ts, name, source, account_id, props) select 's1', now() - interval '1 hour', case when n <= 20 then 'export' else 'open' end, 'server', 'a' || n, '{}'::jsonb from generate_series(1, 50) n");
    expect(await everybody(site, month())).toEqual({ visitors: 40, accounts: 50 }); expect(await everybody(site, month(), { country: "SE" })).toEqual({ visitors: 10, accounts: 0 });
    const { events, ...rest } = await run("list_events", { range: "30d" }); expect(rest).toMatchObject({ visitors: 40, activeAccounts: 50 });
    expect(Object.fromEntries(events.map((row: any) => [row.name, [row.times, row.accounts, row.shareOfActive, row.visitors, row.shareOfVisitors]]))).toEqual({ click: [11, 0, null, 10, .25], export: [20, 20, .4, 0, null], open: [30, 30, .6, 0, null] });
    expect(await run("get_event", { event: "click" })).toMatchObject({ title: "Click", shareOfVisitors: .25, shareOfActive: null });
    // What a payment company tells says nothing about who was active, so it is no share of those.
    await put("trial_started", HOUR, { account_id: "a1" }); expect((await run("list_events", { range: "30d" })).events.find((row: any) => row.name === "trial_started")).toMatchObject({ accounts: 1, shareOfActive: null });
    expect([shareOf(3, 29), shareOf(31, 30), shareOf(0, 30)]).toEqual([null, null, 0]);
  });
});

describe("all properties at once", () => {
  it("begin with the one that repeats most, and end with ids", async () => {
    for (let i = 0; i < 12; i++) await put("order", HOUR + i, { account_id: `a${i % 3}`, props: JSON.stringify({ id: `n${i}`, plan: i % 4 ? "pro" : "free", size: i % 6, ...(i ? {} : { note: null }) }) });
    const { props, read, more } = await eventProps(site, month(), "order", "account", {}, 2);
    expect([read, more]).toEqual([12, false]); expect(props.map(({ key, given, values }) => [key, given, values])).toEqual([["plan", 12, 2], ["size", 12, 6], ["id", 12, 12]]);
    expect(props[0].top).toEqual([{ value: "pro", count: 9, people: 3 }, { value: "free", count: 3, people: 3 }]); expect(props[1].top).toHaveLength(2);
    await put("bare"); expect(await eventProps(site, month(), "bare", "account")).toEqual({ props: [], read: 1, more: false });
    expect((await run("get_event", { event: "order", by: "prop:id", limit: 1_000 }))).toMatchObject({ values: 12, cameWith: [{ property: "plan", top: [{ value: "pro", times: 9, accounts: 3 }, { value: "free" }] }, { property: "size" }, { property: "id" }] });
  });
});

describe("elsewhere", () => {
  it("a name stands in filters, funnels and lists, and a hidden event leaves only the lists", async () => {
    const visit = "00000000-0000-4000-8000-000000000001"; await sql("insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at) values ($1, 's1', 'v1', now() - interval '2 hours', now() - interval '1 hour')", [visit]);
    for (const name of ["demo_booked", "noise"]) await put(name, HOUR, { source: "browser", visitor_id: "v1", session_id: visit });
    await nameEvent(site, "demo_booked", { title: "Booked a demo" }); await nameEvent(site, "noise", { title: "Rustling", hidden: true }); const named = await titles("s1");
    expect(filterWords({ key: "event", test: "is", values: ["demo_booked", "noise"] }, undefined, undefined, false, named).value).toBe("Booked a demo or Rustling"); expect(filterWords({ key: "event", test: "is", values: ["demo_booked"] }).value).toBe("Demo booked");
    const { steps } = await runFunnel(site, { entity: "visitor", ordering: "sequential", window_hours: 24, steps: [{ event: "demo_booked" }, { event: "noise" }, { event: "demo_booked", label: "Mine" }] }, month()); expect(steps.map(step => step.label)).toEqual(["Booked a demo", "Rustling", "Mine"]); expect(steps[0].count).toBe(1);
    const list = async (filters = {}) => (await choiceRows(site, month(), "event", { filters, limit: 10, results: false, viewer: { kind: "member", accounts: true } as never })).map(row => row.value);
    expect(await list()).toEqual(["demo_booked"]); expect((await list({ event: "noise" })).sort()).toEqual(["demo_booked", "noise"]);
  });
});

describe("a change from outside", () => {
  it("names and hides, and says with dry what would be there", async () => {
    await put("order"); const by = { kind: "key", id: "1", name: "Key" } as const, change = (name: string, body: object): Promise<any> => runChange(changeByName(name)!, site, body as Record<string, unknown>, by);
    expect(await change("name_event", { event: "order", title: "Bought", dry: true })).toEqual({ event: { name: "order", title: "Bought", note: null, color: null, hidden: false } }); expect(await titles("s1")).toEqual({});
    await change("name_event", { event: "order", title: "Bought", color: "red" }); await change("hide_event", { event: "order" }); expect(await nameOfEvent("s1", "order")).toMatchObject({ title: "Bought", color: "red", hidden: true });
    expect(await change("hide_event", { event: "order", hidden: false })).toMatchObject({ event: { hidden: false } });
    await expect(change("name_event", { event: "order" })).rejects.toThrow("nothing changes"); await expect(change("name_event", { event: "ordr", title: "x" })).rejects.toThrow("list_events"); await expect(change("name_event", { title: "x" })).rejects.toThrow("event is missing");
  });
});

describe("the pages", () => {
  let ed: Browser, vic: Browser;
  const plain = (html: unknown) => String(html).replace(/<!-- -->/g, "").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  beforeEach(async () => { [ed, vic] = [await signedIn(await makeMember("ed@example.com", "editor", site.workspace_id)), await signedIn(await makeMember("vic@example.com", "viewer", site.workspace_id))]; });
  const list = async (who: Browser, query = {}) => plain(await who.show(Events, { site: "s1" }, query)), one = async (who: Browser, name: string, query = {}) => plain(await who.show(EventPage, { site: "s1", name }, query));

  it("show the name, find by it and keep what is hidden apart", async () => {
    await put("demo_booked", HOUR, { account_id: "a", props: JSON.stringify({ plan: "pro" }) }); await put("noise");
    expect(await ed.run(() => renameEvent("s1", "demo_booked", { title: "<b>Big</b> demo", note: "Asked on /demo", color: "pink" }))).toEqual({ ok: true }); expect(await ed.run(() => hideEvent("s1", "noise", true))).toEqual({ ok: true });
    const page = await list(ed); expect(page).toContain("&lt;b&gt;Big&lt;/b&gt; demo"); expect(page).not.toContain("Noise"); expect(page).toContain("Show hidden (1)");
    expect(await list(ed, { hidden: "1" })).toContain("Show Noise again"); expect(await list(vic, { hidden: "1" })).not.toContain("Show Noise again"); expect(await list(ed, { q: "big" })).toContain("demo_booked"); expect(await list(ed, { q: "zzz" })).toContain("No events match");
    const shown = await one(ed, "demo_booked"); expect(shown).toContain("Asked on /demo"); expect(shown).toContain("1 account did this."); expect(shown).toContain("What it came with"); expect(await one(ed, "noise")).toContain("hidden from lists");
    const csv = await (await ed.ask(file, "/api/app/s1/export?report=events", { site: "s1" })).text(); expect(csv).toContain("<b>Big</b> demo"); expect(csv).not.toContain("noise");
  });
  it("name every company that sends a payment, and leave its ids out of what it came with", async () => {
    for (const [i, source] of ["stripe", "polar", "paddle"].entries()) await put("checkout_paid", (i + 1) * HOUR, { source, account_id: "a", revenue: 10, currency: "EUR", props: JSON.stringify({ product: "Handbook", payment: `pay_${i}`, customer: `cus_${i}`, via: "link" }) });
    const page = await one(ed, "checkout_paid"), cards = [...page.matchAll(/<h3>([^<]*)<\/h3>/g)].map(match => match[1]); expect(page).toContain("Sent from Stripe, Polar and Paddle."); expect(cards).toContain("product"); for (const id of ["payment", "customer", "via"]) expect(cards).not.toContain(id);
    // Whoever checks what arrives still sees them with each payment, and an event that no such company sends keeps its cards whatever they are called.
    expect(page).toContain("cus_1"); await put("order", HOUR, { props: JSON.stringify({ customer: "north" }) }); expect(await one(ed, "order")).toContain("<h3>customer</h3>");
    // The shop's own server tells of the same payments too.
    await put("checkout_paid", HOUR, { account_id: "a", props: JSON.stringify({ product: "Handbook", customer: "cus_0" }) }); expect(await one(ed, "checkout_paid")).not.toContain("<h3>customer</h3>");
    expect(await list(ed)).toContain(", Stripe, Polar and Paddle");
  });
  it("lead a viewer from a new funnel back to all of them", async () => {
    await put("order"); const page = plain(await vic.show(NewFunnel, { site: "s1" }, { start: "order" })); expect(page).toContain("Only an editor or an admin can do this."); expect(page).toMatch(/href="\/s1\/funnels"[^>]*>(?:<[^>]*>)*All funnels/);
  });
  it("make an event the main figure, which a viewer cannot", async () => {
    await put("order"); expect(await vic.run(() => aimAtEvent("s1", "order"))).toMatchObject({ ok: false }); expect(await ed.run(() => aimAtEvent("s1", "nothing"))).toMatchObject({ ok: false });
    expect(await ed.run(() => aimAtEvent("s1", "order"))).toEqual({ ok: true }); expect((await siteById("s1"))!.aim).toBe("event:order");
    for (const name of ["__proto__", "%", "x".repeat(64)]) { await put(name); expect(await list(ed)).toContain(encodeURIComponent(name)); expect(await one(ed, encodeURIComponent(name))).toContain("In more detail"); }
  });
});
