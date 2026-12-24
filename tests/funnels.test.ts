import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { at, from, insert, makeSite, reset, sql, stop } from "./helpers.ts";
import { forgetKept } from "../lib/core/kept.ts";
import { nameEvent } from "../lib/event-names.ts";
import { recordBrowserHit, recordServerEvents } from "../lib/ingest/record.ts";
import { doneAfter, drivers, reachedStep } from "../lib/query/funnel-insights.ts";
import { apart, trend, walk, type FunnelRow } from "../lib/query/funnel-math.ts";
import { beyondVisitors, getFunnel, isSplit, parseFunnel, parseShape, runBefore, runFunnel, type FunnelShape } from "../lib/query/funnels.ts";
import { known } from "../lib/query/known.ts";
import { resolveRange, slotAt, slotsOf } from "../lib/query/range.ts";
import { suggestFunnels, usualOrder, type First } from "../lib/query/suggest.ts";
import { reportByName } from "../lib/reports/registry.ts";

beforeEach(async () => { await reset(); forgetKept("s1"); });
afterAll(stop);
const HOUR = 3_600_000, now = at("2026-12-15T12:00:00Z"), range = resolveRange({ from: "2026-12-01", to: "2026-12-10" }, "Europe/Stockholm", now);
const shape = (steps: FunnelShape["steps"], extra: Partial<FunnelShape> = {}): FunnelShape => ({ entity: "account", ordering: "sequential", window_hours: 168, steps, ...extra });
const random = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

describe("reading a funnel", () => {
  it("leaves out repeats without changing a single answer", async () => {
    const site = await makeSite(), next = random(7), names = ["a", "b", "c", "x"], rows: { entity: string; at: number; name: string }[] = [];
    for (let i = 0; i < 1500; i++) rows.push({ entity: `org${Math.floor(next() * 60)}`, at: at("2026-11-29T00:00:00Z").getTime() + Math.floor(next() * 14 * 24) * HOUR + Math.floor(next() * 3) * 60_000, name: names[Math.floor(next() ** 2 * 4)] });
    // Long rows of the same step, which is what the shortcut is for.
    for (let i = 0; i < 40; i++) for (let n = 0; n < 12; n++) rows.push({ entity: `org${i}`, at: at("2026-12-03T00:00:00Z").getTime() + (i * 7 + n) * HOUR, name: "a" });
    for (let i = 0; i < rows.length; i += 400) await recordServerEvents(site, rows.slice(i, i + 400).map(row => ({ event: row.name, accountId: row.entity, timestamp: new Date(row.at).toISOString(), props: { n: row.at % 2 } })), now);
    for (const ordering of ["sequential", "any"] as const) for (const window_hours of [3, 48, 200]) for (const steps of [["a", "b", "c"], ["a", "a", "b"], ["b", "a", "b", "a"]]) {
      const funnel = shape(steps.map(event => ({ event })), { ordering, window_hours }), plain: FunnelRow[] = rows
        .map(row => ({ entity: row.entity, at: row.at, mask: steps.reduce((mask, name, i) => mask | (name === row.name ? 1 << i : 0), 0) })).filter(row => row.mask && row.at >= range.from.getTime() - (ordering === "any" ? window_hours * HOUR : 0) && row.at < range.to.getTime() + window_hours * HOUR)
        .sort((a, b) => (a.entity < b.entity ? -1 : a.entity > b.entity ? 1 : a.at - b.at || (a.mask & -a.mask) - (b.mask & -b.mask)));
      const want = walk(plain, steps.length, window_hours * HOUR, { from: range.from.getTime(), to: range.to.getTime() }, ordering), got = (await runFunnel(site, funnel, range, undefined, now)).progress;
      expect(got, `${ordering} ${window_hours} ${steps}`).toEqual(want);
    }
  });

  it("splits by where somebody came from, for accounts and for visitors who become one", async () => {
    const site = await makeSite(), visit = (ip: string, path: string, extra: object, time: string, headers: Record<string, string> = {}) => { const all = from(ip); for (const [key, value] of Object.entries(headers)) all.set(key, value); return recordBrowserHit(site, { n: "$pageview", u: `https://x.se${path}`, ...extra }, all, at(time)); };
    await visit("1.1.1.1", "/pricing", { us: "news", um: "email", uc: "launch" }, "2026-12-02T10:00:00Z", { "cf-ipcountry": "SE" });
    await visit("1.1.1.1", "/welcome", { n: site.signup_event, aid: "org1" }, "2026-12-02T10:05:00Z", { "cf-ipcountry": "SE" });
    await visit("2.2.2.2", "/pricing", { r: "https://www.google.com/" }, "2026-12-03T10:00:00Z", { "cf-ipcountry": "NO" });
    const mixed = shape([{ page: "/pricing" }, { event: site.signup_event }], { entity: "mixed" }), by = async (split: string, funnel = mixed) => Object.fromEntries((await runFunnel(site, funnel, range, isSplit(split) ? split : undefined, now)).segments.map(row => [row.value, row.counts]));
    expect(await by("channel")).toEqual({ Email: [1, 1], "Organic search": [1, 0] });
    expect(await by("utm_campaign")).toEqual({ launch: [1, 1], "(none)": [1, 0] });
    expect(await by("entry")).toEqual({ "/pricing": [2, 1] });
    expect(Object.values(await by("country")).flat().reduce((sum, n) => sum + n, 0)).toBe(3);
    expect(await by("device", shape([{ page: "/pricing" }, { event: site.signup_event }], { entity: "account" }))).toEqual({ Desktop: [1, 1] });
    expect(isSplit("prop:plan") && isSplit("utm_term")).toBe(true);
    expect(isSplit("id; drop table") || isSplit("prop:") || isSplit(undefined) || isSplit("exit")).toBe(false);
  });

  it("compares with the same days before, seen as they stood after the same time", async () => {
    const site = await makeSite(), week = resolveRange({ from: "2026-12-08", to: "2026-12-14" }, "Europe/Stockholm", at("2026-12-14T12:00:00Z")), today = at("2026-12-14T12:00:00Z");
    await recordServerEvents(site, [
      // Started on the last day before, and finished three days later. That could not be known at the time.
      { event: "a", accountId: "late", timestamp: "2026-12-07T08:00:00Z" }, { event: "b", accountId: "late", timestamp: "2026-12-10T08:00:00Z" },
      { event: "a", accountId: "quick", timestamp: "2026-12-02T08:00:00Z" }, { event: "b", accountId: "quick", timestamp: "2026-12-03T08:00:00Z" },
    ], today);
    const before = await runBefore(site, shape([{ event: "a" }, { event: "b" }]), week, today);
    expect(before.steps.map(step => step.count)).toEqual([2, 1]);
    expect(before.steps[0].waiting).toBe(1);
  });

  it("says which step is wrong, and refuses an id that is none", async () => {
    await makeSite();
    expect(() => parseFunnel({ name: "x", entity: "account", window_hours: 1, steps: [{ event: "a" }, { event: " " }] })).toThrow("Step 2: Choose an event or a page.");
    expect(() => parseFunnel({ name: "x", entity: "account", window_hours: 1, steps: [{ event: "a", filters: [{ key: "n", op: "gt", value: "many" }] }, { event: "b" }] })).toThrow('Step 1: "many" is not a number.');
    expect(() => parseShape({ entity: "account", window_hours: 1, steps: [] }, 1)).toThrow("Choose the first step.");
    expect(() => parseShape({ entity: "account", window_hours: 9000, steps: [{ event: "a" }] }, 1)).toThrow(/one year/);
    expect(parseShape({ entity: "account", window_hours: 1, steps: [{ page: "pricing", label: " Prices " }] }, 1).steps).toEqual([{ page: "/pricing", label: "Prices" }]);
    expect(await getFunnel("s1", "-".repeat(36))).toBeUndefined();
    expect(await getFunnel("s1", "'; drop table frondsight.funnels; --")).toBeUndefined();
  });
});

describe("the chart of a funnel", () => {
  it("has a place for every day, also where the clock changes", () => {
    const spring = resolveRange({ from: "2026-03-27", to: "2026-03-31" }, "Europe/Stockholm", now), slots = slotsOf(spring, "Europe/Stockholm");
    expect(slots.map(slot => slot.at)).toEqual(["2026-03-27T00:00", "2026-03-28T00:00", "2026-03-29T00:00", "2026-03-30T00:00", "2026-03-31T00:00"]);
    expect((slots[3].start - slots[2].start) / HOUR).toBe(23);
    const autumn = slotsOf({ from: at("2026-10-24T22:00:00Z"), to: at("2026-10-25T23:00:00Z"), bucket: "hour" }, "Europe/Stockholm");
    expect(autumn).toHaveLength(25);
    expect(autumn.slice(1, 5).map(slot => slot.at.slice(11))).toEqual(["01:00", "02:00", "02:00", "03:00"]);
    expect(slotsOf({ from: at("2026-12-02T23:00:00Z"), to: at("2026-12-20T23:00:00Z"), bucket: "week" }, "Europe/Stockholm").map(slot => slot.at.slice(0, 10))).toEqual(["2026-11-30", "2026-12-07", "2026-12-14"]);
    expect(slotsOf({ from: at("2026-10-31T23:00:00Z"), to: at("2027-02-01T10:00:00Z"), bucket: "month" }, "Europe/Stockholm").map(slot => slot.at.slice(0, 10))).toEqual(["2026-11-01", "2026-12-01", "2027-01-01", "2027-02-01"]);
  });
  it("matches the slots that Postgres makes for the other charts", async () => {
    const site = await makeSite(), { webOverview } = await import("../lib/query/web.ts");
    for (const [a, b] of [["2026-03-28", "2026-03-29"], ["2026-10-24", "2026-10-25"], ["2026-12-01", "2026-12-10"], ["2026-01-01", "2026-05-20"], ["2025-11-05", "2026-12-03"]]) {
      const period = resolveRange({ from: a, to: b }, site.timezone, now), unique = <T>(list: T[]) => [...new Set(list)];
      expect(unique(slotsOf(period, site.timezone).map(slot => slot.at)), `${a} ${b} ${period.bucket}`).toEqual(expect.arrayContaining(unique((await webOverview(site, period)).series.map(point => point.at)).filter(slot => !slot.startsWith("2026-03-29T02"))));
    }
  });
  it("puts each start in its slot", () => {
    const slots = [{ at: "one", start: 10 }, { at: "two", start: 20 }, { at: "three", start: 30 }], entry = (entered: number, reached: number) => ({ entity: `${entered}`, reached, times: [], entered });
    expect([9, 10, 19, 20, 99].map(value => slotAt(slots, value))).toEqual([-1, 0, 0, 1, 2]);
    expect(trend([entry(9, 2), entry(10, 2), entry(19, 1), entry(35, 2)], 2, slots)).toEqual([{ at: "one", entered: 2, completed: 1 }, { at: "two", entered: 0, completed: 0 }, { at: "three", entered: 1, completed: 1 }]);
  });
});

describe("what goes together with finishing", () => {
  const start = at("2026-12-02T08:00:00Z").getTime(), time = (hours: number) => new Date(start + hours * HOUR).toISOString();
  const steps = [{ event: "signup" }, { event: "paid" }];

  it("finds what finishers did more often, and not what they only had more time for", async () => {
    const site = await makeSite(), events: object[] = [];
    for (let i = 0; i < 80; i++) {
      const accountId = `org${i}`, invited = i % 2 === 0, paid = invited ? i % 8 !== 0 : i % 8 === 1;
      events.push({ event: "signup", accountId, timestamp: time(0) }, { event: "opened", accountId, timestamp: time(.2) });
      if (invited) events.push({ event: "invited", accountId, timestamp: time(1) });
      // Everybody who is still around on the third day reads the guide, and most who stay that long have paid by then.
      if (paid) events.push({ event: "paid", accountId, timestamp: time(20 + (i % 5) * 10) }, { event: "read_guide", accountId, timestamp: time(80) });
    }
    for (let i = 0; i < events.length; i += 300) await recordServerEvents(site, events.slice(i, i + 300), now);
    await sql("update frondsight.accounts set channel = case when substr(id, 4)::int % 4 = 0 then 'Email' else 'Direct' end, props = jsonb_build_object('plan', case when substr(id, 4)::int % 2 = 0 then 'pro' else 'free' end)");
    const funnel = shape(steps), { progress } = await runFunnel(site, funnel, range, undefined, now), found = await drivers(site, funnel, progress, now);
    expect(found.thin).toBe(false);
    expect(found.up.filter(driver => driver.kind === "event").map(driver => driver.name)).toEqual(["Invited"]);
    expect(found.up).toContainEqual(expect.objectContaining({ kind: "prop", name: "plan", value: "pro", people: 40, finished: 30, others: 40, othersFinished: 10 }));
    expect(found.down).toContainEqual(expect.objectContaining({ kind: "prop", name: "plan", value: "free" }));
    expect([...found.up, ...found.down].map(driver => driver.name)).not.toContain("Read guide");
    expect([...found.up, ...found.down].map(driver => driver.name)).not.toContain("Opened");
    expect((await drivers(site, funnel, progress.slice(0, 12), now)).thin).toBe(true);
    const instead = await doneAfter(site, funnel, reachedStep(progress, 0, true));
    expect(instead.map(item => [item.label, item.count])).toEqual([["Opened", 40], ["Invited", 10]]);
    expect(instead[0]).toMatchObject({ step: { event: "opened" }, share: 1 });
    await nameEvent(site, "invited", { hidden: true }); expect((await drivers(site, funnel, progress, now)).up.map(driver => driver.kind)).not.toContain("event");
  });

  it("follows visitors and the accounts they become, page by page", async () => {
    const site = await makeSite(), hit = (ip: string, name: string, path: string, minute: number, aid?: string) => recordBrowserHit(site, { n: name, u: `https://x.se${path}`, ...(aid ? { aid } : {}) }, from(ip), new Date(start + minute * 60_000));
    await hit("1.1.1.1", "$pageview", "/", 0); await hit("1.1.1.1", "$pageview", "/pricing", 1); await hit("1.1.1.1", "signup", "/join", 2, "org1"); await hit("1.1.1.1", "$pageview", "/app", 3, "org1");
    await hit("2.2.2.2", "$pageview", "/", 0); await hit("2.2.2.2", "$pageview", "/blog/one", 1);
    const funnel = shape([{ page: "/" }], { entity: "mixed" }), { progress } = await runFunnel(site, funnel, range, undefined, now), next = await doneAfter(site, funnel, reachedStep(progress, 0));
    expect(next.map(item => [item.label, item.count]).sort()).toEqual([["Signup", 1], ["Viewed /app", 1], ["Viewed /blog/one", 1], ["Viewed /pricing", 1]]);
    expect((await doneAfter(site, { ...funnel, steps: [{ page: "/*" }] }, reachedStep(progress, 0))).map(item => item.label)).toEqual(["Signup"]);
    // Many people write a slash at the end. Pages are stored without it.
    const slash = { ...funnel, steps: [{ page: "/" }, { page: "/pricing/" }] }; expect((await runFunnel(site, slash, range, undefined, now)).steps.map(step => step.count)).toEqual([2, 1]);
    expect((await doneAfter(site, slash, reachedStep(progress, 0))).map(item => item.label).sort()).toEqual(["Signup", "Viewed /app", "Viewed /blog/one"]);
  });

  it("says which steps no visitor reaches, because no browser ever sends their events", async () => {
    const site = await makeSite(), day = (hour: number) => new Date(start + hour * HOUR);
    for (const ip of ["1.1.1.1", "2.2.2.2"]) await recordBrowserHit(site, { n: "$pageview", u: "https://x.se/pricing" }, from(ip), day(0));
    await recordBrowserHit(site, { n: "asked", u: "https://x.se/pricing" }, from("1.1.1.1"), day(1)); await recordServerEvents(site, [{ event: "asked", accountId: "org1", timestamp: day(2).toISOString() }, { event: "activated", accountId: "org1", timestamp: day(2).toISOString() }], now);
    for (const [source, name] of [["stripe", "invoice_paid"], ["dodo", "checkout_paid"], ["sync", "report_sent"]]) await sql("insert into frondsight.events (site_id, ts, name, source, account_id) values ($1, $2, $3, $4, 'org1')", [site.id, day(3), name, source]);
    const beyond = async (events: string[], entity: FunnelShape["entity"] = "visitor") => { const funnel = shape([{ page: "/pricing" }, ...events.map(event => ({ event }))], { entity }); return [(await runFunnel(site, funnel, range, undefined, now)).steps.map(step => step.count), await beyondVisitors(site, funnel)]; };
    expect(await beyond(["invoice_paid"])).toEqual([[2, 0], [{ step: 1, money: true }]]); expect(await beyond(["checkout_paid"])).toEqual([[2, 0], [{ step: 1, money: true }]]);
    expect(await beyond(["activated"])).toEqual([[2, 0], [{ step: 1, money: false }]]); expect(await beyond(["report_sent"])).toEqual([[2, 0], [{ step: 1, money: false }]]);
    expect(await beyond(["asked", "activated", "invoice_paid"])).toEqual([[2, 1, 0, 0], [{ step: 2, money: false }, { step: 3, money: true }]]);
    // Nothing is said of an event that browsers send as well, of one that never came, or where not only visitors are counted.
    expect(await beyond(["asked"])).toEqual([[2, 1], []]); expect(await beyond(["never_sent"])).toEqual([[2, 0], []]);
    expect((await beyond(["invoice_paid"], "mixed"))[1]).toEqual([]); expect((await beyond(["invoice_paid"], "account"))[1]).toEqual([]);
    // A browser sent it, only not in this period.
    await recordBrowserHit(site, { n: "activated", u: "https://x.se/" }, from("3.3.3.3"), now); expect(await beyond(["activated"])).toEqual([[2, 0], []]);
  });

  it("counts a difference in standard errors", () => {
    expect(apart(30, 40, 40, 80)).toBeCloseTo(4.47, 1);
    expect(apart(10, 40, 40, 80)).toBeCloseTo(-4.47, 1);
    expect(apart(20, 40, 40, 80)).toBe(0);
    expect(apart(0, 0, 0, 0)).toBe(0);
    expect(apart(5, 5, 5, 5)).toBe(0);
  });
});

describe("suggested funnels", () => {
  const first = (names: string[], accounts: number, keep: number[], jitter = 0): First[] => names.flatMap((name, i) => Array.from({ length: Math.round(accounts * keep[i]) }, (_, n) => ({ account: `org${n}`, name, at: (i + (jitter && n % jitter === 0 ? -2 : 0)) * HOUR })));
  it("follow the usual order, from most to fewest", () => {
    expect(usualOrder(first(["signup", "setup", "invite", "paid"], 100, [1, .8, .5, .2]), "signup").events).toEqual(["signup", "setup", "invite", "paid"]);
    expect(usualOrder(first(["signup", "a", "b", "c", "d", "e", "paid"], 100, [1, .95, .9, .5, .45, .3, .1]), "signup").events).toHaveLength(5);
    expect(usualOrder(first(["signup", "a", "b", "c", "d", "e", "paid"], 100, [1, .95, .9, .5, .45, .3, .1]), "signup").events.at(-1)).toBe("paid");
  });
  it("leave out what comes in any order, at the same moment, or for almost nobody", () => {
    expect(usualOrder([...first(["signup", "setup"], 100, [1, .8]), ...first(["x", "y", "random"], 100, [0, 0, .6], 2)], "signup").events).toEqual(["signup", "setup"]);
    expect(usualOrder([...first(["signup", "setup"], 100, [1, .8]), ...Array.from({ length: 60 }, (_, n) => ({ account: `org${n}`, name: "twin", at: HOUR + 50 }))], "signup").events).toEqual(["signup", "setup"]);
    expect(usualOrder([...first(["signup"], 100, [1]), { account: "org1", name: "rare", at: HOUR }], "signup").events).toEqual(["signup"]);
    expect(usualOrder([], "signup")).toEqual({ events: [], hours: 0 });
    // Two that equally many did stand in the order of time, whichever the database names first.
    const same = first(["signup", "seen", "made"], 12, [1, 1, 1]); for (const rows of [same, [...same].reverse()]) expect(usualOrder(rows, "signup").events).toEqual(["signup", "seen", "made"]);
  });
  it("end with the first payment, and leave out what comes after it", () => {
    const rows = [...first(["signup", "setup", "paid", "monthly_report", "export"], 100, [1, .8, .3, .28, .25])];
    expect(usualOrder(rows, "signup").events).toEqual(["signup", "setup", "paid", "monthly_report", "export"]);
    expect(usualOrder(rows, "signup", "paid").events).toEqual(["signup", "setup", "paid"]);
  });
  it("are the same in whatever order the database gives what it found, also where equally many did two things", () => {
    const rows = first(["signup", "setup", "invite", "paid"], 5, [1, 1, 1, .8]), usual = ["signup", "setup", "invite", "paid"];
    const by = (sort: (a: First, b: First) => number) => usualOrder([...rows].sort(sort), "signup").events, backwards = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);
    expect([by(() => 0), by((a, b) => b.at - a.at), by((a, b) => backwards(a.name, b.name)), by((a, b) => backwards(b.name, a.name))]).toEqual([usual, usual, usual, usual]);
    // At the same moment nothing came first, so their names decide.
    const twins = [...first(["signup"], 5, [1]), ...["b", "a"].flatMap(name => first(["", name], 5, [0, 1]))]; expect([usualOrder(twins, "signup").events, usualOrder(twins.reverse(), "signup").events]).toEqual([["signup", "a"], ["signup", "a"]]);
  });
  it("are drawn with an axis that fits", async () => {
    const { niceScale } = await import("../components/arc-pro/analytics/chart.tsx"), ticks = (min: number, max: number, unit: "count" | "percent" | "seconds" | "money") => niceScale(min, max, unit).ticks.map(tick => Math.round(tick * 1000) / 1000);
    for (const [most, marks] of [[0, [0, 1]], [1, [0, 1]], [2, [0, 1, 2]], [3, [0, 1, 2, 3]]] as const) expect(ticks(0, most, "count")).toEqual(marks);
    expect(ticks(0, 8, "count")).toEqual([0, 3, 6, 9]);
    expect(ticks(0, 64, "count")).toEqual([0, 25, 50, 75]);
    expect(ticks(0, 1, "percent")).toEqual([0, .25, .5, .75, 1]);
    expect(ticks(.62, .9, "percent")).toEqual([.2, .4, .6, .8, 1]);
    expect(ticks(0, 80, "seconds")).toEqual([0, 30, 60, 90]);
    expect(ticks(-1, 14, "money")).toEqual([-5, 0, 5, 10, 15]);
    expect(ticks(0, .03, "money")).toEqual([0, .01, .02, .03]);
  });
  it("are made from what a site records, and each of them runs", async () => {
    const site = await makeSite(), ago = (hours: number) => new Date(Date.now() - hours * HOUR);
    expect(await suggestFunnels(site, await known(site.id))).toEqual([]);
    for (let i = 0; i < 12; i++) {
      await recordBrowserHit(site, { n: "$pageview", u: "https://x.se/" }, from(`5.5.5.${i}`), ago(100)); await recordBrowserHit(site, { n: "$pageview", u: "https://x.se/en/pricing" }, from(`5.5.5.${i}`), ago(99.9));
      await recordServerEvents(site, [{ event: site.signup_event, accountId: `org${i}`, timestamp: ago(90).toISOString() }, ...(i < 9 ? [{ event: "went_live", accountId: `org${i}`, timestamp: ago(60).toISOString() }] : []), ...(i < 5 ? [{ event: "payment", accountId: `org${i}`, revenue: 100, timestamp: ago(30).toISOString() }] : [])]);
    }
    const found = await suggestFunnels(site, await known(site.id));
    expect(found.map(item => item.key)).toEqual(["usual", "signup", "payment"]);
    expect(found[0].draft).toMatchObject({ name: "Signup to first payment", entity: "account", window_hours: 72, steps: [{ event: site.signup_event }, { event: "went_live" }, { event: "payment" }] });
    expect(found[1].draft.steps).toEqual([{ page: "/*", label: "Visited the website" }, { page: "/en/pricing", label: "Looked at the prices" }, { event: site.signup_event }]);
    for (const { draft } of found) expect(parseFunnel(JSON.parse(JSON.stringify(draft)))).toEqual(draft);
    const asked = await reportByName("suggest_funnels")!.run(site, {}) as any[];
    expect(asked[0]).toMatchObject({ reached: [{ count: 12 }, { count: 9 }, { count: 5 }] });
    expect(parseFunnel(JSON.parse(new URL(asked[0].open, "https://x.se").searchParams.get("draft")!)).steps).toHaveLength(3);
  });
  it("begin with what came first where nobody signs up", async () => {
    const site = await makeSite(), names = ["uploaded", "shared", "invited", "exported"];
    for (let i = 0; i < 4; i++) await recordServerEvents(site, names.map((event, n) => ({ event, accountId: `org${i}`, timestamp: new Date(Date.now() - (90 - n * 5) * HOUR).toISOString() })).reverse());
    expect((await suggestFunnels(site, await known(site.id)))[0].draft).toMatchObject({ name: "Uploaded to exported", steps: names.map(event => ({ event })) });
  });
  it("count visitors only up to something that a visitor does", async () => {
    const site = await makeSite(), ago = (hours: number) => new Date(Date.now() - hours * HOUR), last = async () => (await suggestFunnels(site, await known(site.id))).at(-1);
    for (let i = 0; i < 3; i++) await recordBrowserHit(site, { n: "$pageview", u: "https://x.se/" }, from(`5.5.5.${i}`), ago(3));
    // Stripe tells most of all that a subscription began, and never which visitor that was.
    for (let i = 0; i < 6; i++) await insert("events", { site_id: site.id, account_id: `org${i}`, name: "subscription_started", source: "stripe", ts: ago(2) });
    for (let i = 0; i < 3; i++) await insert("events", { site_id: site.id, account_id: `org${i}`, name: "invoice_paid", source: "stripe", revenue: 19, currency: "EUR", ts: ago(2) });
    expect(await last()).toMatchObject({ key: "payment" });
    await recordBrowserHit(site, { n: "price_opened", u: "https://x.se/" }, from("5.5.5.1"), ago(2.9)); expect(await last()).toMatchObject({ key: "goal", draft: { entity: "visitor", steps: [{ page: "/*" }, { event: "price_opened" }] } });
  });
});

describe("funnels for an assistant", () => {
  const run = (name: string, site: Awaited<ReturnType<typeof makeSite>>, args: object) => reportByName(name)!.run(site, args) as Promise<any>;
  it("can be written into the question, also as text", async () => {
    const site = await makeSite(), stamp = new Date(Date.now() - 50 * HOUR).toISOString();
    await recordServerEvents(site, [{ event: "a", accountId: "one", timestamp: stamp }, { event: "b", accountId: "one", timestamp: new Date(Date.now() - 40 * HOUR).toISOString() }, { event: "a", accountId: "two", timestamp: stamp }]);
    const steps = [{ event: "a" }, { event: "b" }], result = await run("run_funnel", site, { steps, window_hours: 24 });
    expect(result).toMatchObject({ counts: "account", window_hours: 24, entered: 2, completed: 1, steps: [{ count: 2, dropped: 1 }, { count: 1, fromPrevious: 50, before: 0 }] });
    expect(result.progress).toBeUndefined();
    expect(await run("run_funnel", site, { steps: JSON.stringify(steps), window_hours: "24", by: "channel" })).toMatchObject({ entered: 2, segments: [{ value: "(unknown)", counts: [2, 1] }] });
    expect(await run("get_stuck_accounts", site, { steps, step: 1, window_hours: 24 })).toMatchObject({ total: 1, waiting: 0, accounts: [{ accountId: "two" }] });
    expect(await run("explain_funnel", site, { steps, window_hours: 24 })).toMatchObject({ thin: true, stoppedAfter: { step: 1, count: 1 } });
  });
  it("refuses a question it would answer wrongly", async () => {
    const site = await makeSite(), steps = [{ event: "a" }, { event: "b" }];
    await expect(run("run_funnel", site, { steps, by: "plan" })).rejects.toThrow(/by must be one of .*prop:/);
    await expect(run("run_funnel", site, {})).rejects.toThrow("Give a funnel_id, or steps.");
    await expect(run("run_funnel", site, { steps: "a,b" })).rejects.toThrow(/written as JSON/);
    await expect(run("run_funnel", site, { funnel_id: "-".repeat(36) })).rejects.toThrow(/not valid/);
    await expect(run("run_funnel", site, { steps, range: "14d" })).rejects.toThrow(/range must be one of 30m, today, .*12m/);
    await expect(run("get_overview", site, { from: "2026-12-01" })).rejects.toThrow(/both from and to/);
    await expect(run("get_overview", site, { from: "1/12/2026", to: "2026-12-02" })).rejects.toThrow(/YYYY-MM-DD/);
    await expect(run("get_overview", site, { from: "2026-12-05", to: "2026-12-02" })).rejects.toThrow(/from first/);
    await expect(run("get_breakdown", site, { by: "colour" })).rejects.toThrow(/by must be one of page, event, channel/);
    await expect(run("explain_funnel", site, { steps, step: 2 })).rejects.toThrow("step must be between 1 and 1.");
  });
});
