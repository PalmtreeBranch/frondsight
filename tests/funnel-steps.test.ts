import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, insert, makeSite, reset, sql, stop } from "./helpers.ts";
import { Params } from "../lib/core/db.ts";
import { siteById } from "../lib/core/sites.ts";
import { eraseAccount } from "../lib/ingest/erase.ts";
import { conditionSql, parseCondition, stepLabel, type Condition } from "../lib/query/conditions.ts";
import { walk, type FunnelRow } from "../lib/query/funnel-math.ts";
import { beyondVisitors, originsAt, parseShape, peopleAt, revenueOf, runFunnel, seeFunnel, seeSteps, type FunnelShape } from "../lib/query/funnels.ts";
import { resolveRange } from "../lib/query/range.ts";
import { changeByName, runChange } from "../lib/reports/changes.ts";
import { reportByName } from "../lib/reports/registry.ts";

beforeEach(reset);
afterAll(stop);
const HOUR = 3_600_000, now = at("2026-12-20T12:00:00Z"), range = resolveRange({ from: "2026-12-01", to: "2026-12-10" }, "Europe/Stockholm", now);
const shape = (steps: FunnelShape["steps"], extra: Partial<FunnelShape> = {}): FunnelShape => ({ entity: "account", ordering: "sequential", window_hours: 48, steps, ...extra });
const event = (name: string, time: string, extra: object = {}) => insert("events", { site_id: "s1", name, source: "server", ts: at(time), ...extra });
const view = (path: string, time: string, extra: object = {}) => event("$pageview", time, { source: "browser", path, ...extra });

describe("a step about a page", () => {
  it("can be the page, any other, one that contains, begins or ends with something, and on one host only", async () => {
    await makeSite();
    for (const [i, [path, hostname]] of ([["/", "www.example.com"], ["/pricing", "www.example.com"], ["/pricing", "app.example.com"], ["/pricing/teams", "www.example.com"], ["/blog/Pricing_tips", "www.example.com"], ["/pricingold", "www.example.com"], [null, null]] as const).entries()) await view(path as string, `2026-12-02T10:0${i}:00Z`, { hostname, account_id: String(i) });
    await event("pricing", "2026-12-02T10:09:00Z", { account_id: "9" });
    const found = async (input: Condition) => { const params = new Params(), where = conditionSql(parseCondition(input), params); return (await sql<{ account_id: string }>(`select account_id from frondsight.events e where ${where} order by 1`, params.values)).map(row => row.account_id).join(""); };
    expect(await found({ page: "/pricing" })).toBe("12"); expect(await found({ page: "/pricing/", match: "is" })).toBe("12");
    expect(await found({ page: "/pricing/", match: "not" })).toBe("0345");
    expect(await found({ page: "/pricing/*" })).toBe("123"); expect(await found({ page: "/pricing/*", match: "not" })).toBe("045"); expect(await found({ page: "/pricing*" })).toBe("1235");
    expect(await found({ page: "pricing", match: "has" })).toBe("12345"); expect(await found({ page: "%", match: "has" })).toBe(""); expect(await found({ page: "_", match: "has" })).toBe("4");
    expect(await found({ page: "pricing/", match: "ends" })).toBe("12"); expect(await found({ page: "/", match: "ends" })).toBe("0"); expect(await found({ page: "tips", match: "ends" })).toBe("4");
    expect(await found({ page: "/pricing", host: "https://App.example.com/pricing" })).toBe("2"); expect(await found({ page: "/pricing", match: "not", host: "www.example.com" })).toBe("0345");
  });

  it("refuses what it would have to leave out, and says in words what it asks", () => {
    expect(() => parseCondition({ page: "/a", match: "like" })).toThrow("match must be"); expect(() => parseCondition({ event: "a", match: "has" })).toThrow("address of the page"); expect(() => parseCondition({ event: "a", host: "example.com" })).toThrow("address of the page"); expect(() => parseCondition({ page: "**", match: "has" })).toThrow("address of the page");
    const said = (step: object) => stepLabel(parseShape(shape([{ event: "a" }, step as Condition])).steps[1]);
    expect(said({ page: "/blog/*" })).toBe("Viewed a page under /blog"); expect(said({ page: "/blo*", host: "example.com" })).toBe("Viewed a page that begins with /blo on example.com"); expect(said({ page: "/a", match: "not" })).toBe("Viewed another page than /a");
    expect(said({ page: "/a", absent: true })).toBe("Did not view /a"); expect(said({ event: "went_away", absent: true })).toBe('Did not do "Went away"'); expect(said({ event: "went_away", absent: true, label: "Stayed" })).toBe("Stayed");
    expect(() => parseShape(shape([{ event: "a", absent: true }, { event: "b" }]))).toThrow("begins with something that happened"); expect(() => parseShape(shape([{ event: "a" }, { event: "b", absent: true }], { ordering: "any" }))).toThrow("follow each other"); expect(() => parseShape(shape([{ event: "a" }, { event: "b", absent: "yes" as never }]))).toThrow("true or false");
  });
});

describe("a step that says what should not happen", () => {
  const did = (text: string) => text.split(" ").map((word): FunnelRow => ({ entity: "x", at: Number(word.slice(1)) * HOUR, mask: 1 << "abcd".indexOf(word[0]) }));
  const go = (text: string, absent: boolean[], hours: number, until = 1_000) => { const [found] = walk(did(text), absent.length, hours * HOUR, { from: 0, to: 1_000 * HOUR }, "sequential", undefined, { absent, now: until * HOUR }); return found && `${found.reached}${found.out ? " out" : ""} ${found.times.map(time => time / HOUR).join()}`; };
  it("lets go on who did not do it in between, and nobody else", () => {
    const middle = [false, true, false];
    expect(go("a1 c3", middle, 10)).toBe("3 1,3,3"); expect(go("a1 b2 c3", middle, 10)).toBe("1 out 1"); expect(go("a1 c3 b4", middle, 10)).toBe("3 1,3,3");
    // Whoever begins again after it has a new way through.
    expect(go("a1 b2 a3 c4", middle, 10)).toBe("3 3,4,4");
    // Without the last step the time decides: until it is over nobody knows whether they will still do it.
    expect(go("a1", middle, 10, 5)).toBe("1 1"); expect(go("a1", middle, 10, 11)).toBe("2 1,11"); expect(go("a1 b12", middle, 10)).toBe("2 1,11");
  });
  it("is reached as the last one when the time is over", () => {
    expect(go("a1", [false, true], 10, 10)).toBe("1 1"); expect(go("a1", [false, true], 10, 11)).toBe("2 1,11"); expect(go("a1 b11", [false, true], 10)).toBe("1 out 1"); expect(go("a1 b12", [false, true], 10)).toBe("2 1,11");
    // Somebody who comes back every day is not started anew each day.
    expect(go("a1 a5 a9 a13", [false, true], 10, 14)).toBe("2 1,11"); expect(go("a1 a5 b14", [false, true], 10, 30)).toBe("2 1,11");
  });
  it("tells several in a row apart", () => {
    const two = [false, true, true, false];
    expect(go("a1 c2", two, 10)).toBe("2 out 1,2"); expect(go("a1 b2", two, 10)).toBe("1 out 1"); expect(go("a1 c2 b3", two, 10)).toBe("1 out 1"); expect(go("a1 d2", two, 10)).toBe("4 1,2,2,2"); expect(go("a1", two, 10)).toBe("3 1,11,11");
  });
  it("agrees with trying every way through", () => {
    let seed = 11; const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647, W = 12;
    for (let round = 0; round < 4_000; round++) {
      const absent = [[false, true], [false, true, false], [false, false, true, false], [false, true, false, false]][round % 4], until = 20 + Math.floor(random() * 30), at = [...new Set(Array.from({ length: 2 + Math.floor(random() * 9) }, () => Math.floor(random() * 20)))].sort((a, b) => a - b);
      const all = at.map(time => ({ time, step: Math.floor(random() * absent.length) })), start = all.findIndex(row => row.step === 0);
      // Whoever starts again before a later step is measured by the newest start, so there one start is enough to compare.
      const rows = round % 4 === 2 ? all.filter((row, i) => row.step || i === start) : all, clean = (step: number, from: number, to: number, last: boolean) => !rows.some(row => absent[row.step] && row.step > step && absent.slice(step + 1, row.step + 1).every(Boolean) && row.time > from && (last ? row.time <= to : row.time < to));
      // How far somebody comes who did `step` at `time`, having started at `start`.
      const far = (step: number, time: number, start: number): number => {
        let next = step + 1; while (next < absent.length && absent[next]) next++;
        const ways = next < absent.length ? rows.filter(row => row.step === next && row.time > time && row.time - start <= W && clean(step, time, row.time, false)).map(row => far(next, row.time, start)) : [];
        return Math.max(step + 1, next > step + 1 && start + W <= until && clean(step, time, start + W, true) ? next : 0, ...ways);
      };
      const want = Math.max(0, ...rows.filter(row => row.step === 0).map(row => far(0, row.time, row.time)));
      const [found] = walk(rows.map(row => ({ entity: "x", at: row.time * HOUR, mask: 1 << row.step })), absent.length, W * HOUR, { from: 0, to: 100 * HOUR }, "sequential", undefined, { absent, now: until * HOUR });
      expect(found?.reached ?? 0, `${JSON.stringify(rows)} ${absent} ${until}`).toBe(want);
    }
  });
  it("counts in a whole funnel, says who still has time, and gives the time to the step after it", async () => {
    const site = await makeSite();
    for (const [id, day] of [["left", "02"], ["stayed", "02"], ["fresh", "09"]]) await event("signup", `2026-12-${day}T10:00:00Z`, { account_id: id });
    await event("left", "2026-12-02T20:00:00Z", { account_id: "left" }); await event("paid_up", "2026-12-03T10:00:00Z", { account_id: "stayed" });
    const steps = [{ event: "signup" }, { event: "left", absent: true as const }, { event: "paid_up" }], seen = at("2026-12-10T10:00:00Z"), { steps: found } = await runFunnel(site, shape(steps), range, undefined, seen);
    expect(found.map(step => [step.count, step.dropped, step.waiting, step.medianSeconds])).toEqual([[3, 1, 1, null], [1, 0, 0, null], [1, 0, 0, 24 * 3600]]);
    expect(found[1]).toMatchObject({ absent: true, label: 'Did not do "Left"' });
    const last = await runFunnel(site, shape(steps.slice(0, 2)), range, undefined, seen); expect([last.completed, last.medianSeconds, last.steps[0].waiting]).toEqual([1, null, 1]);
    // Whoever is out a moment after the start cannot go on, however much of their time is left.
    await event("signup", "2026-12-10T08:00:00Z", { account_id: "gone" }); await event("left", "2026-12-10T09:00:00Z", { account_id: "gone" });
    const { steps: later, progress } = await runFunnel(site, shape(steps), range, undefined, seen); expect([later[0].count, later[0].dropped, later[0].waiting]).toEqual([4, 2, 1]); expect(progress.find(entry => entry.entity === "gone")).toMatchObject({ reached: 1, out: true });
  });
});

describe("what a step is worth", () => {
  const pay = (account: string | null, time: string, revenue: number, extra: object = {}) => event("invoice_paid", time, { source: "stripe", account_id: account, revenue, currency: "EUR", ...extra });
  it("adds up what was paid from the step on and within the time, with refunds taken off", async () => {
    const site = await makeSite("s1", { currency: "EUR" });
    for (const id of ["one", "two", "three"]) await event("signup", "2026-12-02T10:00:00Z", { account_id: id });
    for (const id of ["one", "two"]) await event("live", "2026-12-02T20:00:00Z", { account_id: id });
    await pay("one", "2026-12-02T09:00:00Z", 1_000); await pay("one", "2026-12-02T12:00:00Z", 10); await pay("one", "2026-12-03T12:00:00Z", 100); await pay("one", "2026-12-03T13:00:00Z", -40, { name: "refund" });
    await pay("one", "2026-12-20T12:00:00Z", 5_000); await pay("two", "2026-12-03T09:00:00Z", 7, { currency: "USD" }); await pay("three", "2026-12-04T09:00:00Z", 3); await pay(null, "2026-12-03T09:00:00Z", 99); await pay("stranger", "2026-12-03T09:00:00Z", 99);
    const funnel = shape([{ event: "signup" }, { event: "live" }]), result = await runFunnel(site, funnel, range, undefined, now);
    expect(await revenueOf(site, funnel, range, result)).toEqual([73, 60]);
    // The payment that is itself the step belongs to it.
    const paid = shape([{ event: "signup" }, { event: "paid" }]), bought = await runFunnel(site, paid, range, undefined, now);
    expect(bought.steps.map(step => step.count)).toEqual([3, 3]); expect(await revenueOf(site, paid, range, bought)).toEqual([73, 73]);
    expect((await runFunnel(site, shape([{ event: "signup" }, { event: "refunded" }]), range, undefined, now)).steps[1].count).toBe(1);
    await sql("delete from frondsight.events where revenue is not null"); expect(await revenueOf(site, funnel, range, result)).toBeNull();
  });
  it("finds the money of an account for the visitors behind it, and counts it once", async () => {
    const site = await makeSite("s1", { currency: "EUR" });
    for (const [i, id] of ["v1", "v2"].entries()) { await insert("sessions", { id: `00000000-0000-4000-8000-00000000000${i}`, site_id: "s1", visitor_id: id, account_id: "org", started_at: at("2026-12-02T09:00:00Z"), last_at: at("2026-12-02T09:30:00Z"), country: "SE", channel: "Direct", entry_path: "/pricing" }); await view("/pricing", "2026-12-02T09:00:00Z", { visitor_id: id }); }
    await view("/docs", "2026-12-02T09:10:00Z", { visitor_id: "v1" }); await pay("org", "2026-12-02T10:00:00Z", 50);
    const funnel = shape([{ page: "/pricing" }, { page: "/docs" }], { entity: "visitor" }), result = await runFunnel(site, funnel, range, undefined, now);
    expect(await revenueOf(site, funnel, range, result)).toEqual([50, 50]);
    // What an account that is left out pays counts nowhere, also when somebody behind it came as a visitor before.
    await insert("accounts", { site_id: "s1", id: "org", excluded: true }); expect(await revenueOf(site, funnel, range, result)).toBeNull(); await sql("update frondsight.accounts set excluded = false");
    expect((await peopleAt(site, funnel, result.progress, 0, "reached", now)).map(row => [row.entity, row.wentOn, row.visit?.id.slice(-1), row.channel])).toEqual([["v1", true, "0", "Direct"], ["v2", false, "1", "Direct"]]);
    expect(await originsAt(site, funnel, range, result, 0)).toEqual([{ by: "channel", rows: [{ value: "Direct", people: 2, wentOn: 1 }] }, { by: "country", rows: [{ value: "SE", people: 2, wentOn: 1 }] }, { by: "entry", rows: [{ value: "/pricing", people: 2, wentOn: 1 }] }]);
    // No visitor can reach what only an account does, whatever it is called.
    expect(await beyondVisitors(site, { entity: "visitor", steps: [{ page: "/pricing" }, { event: "invoice_paid" }, { event: "paid" }, { event: "never_seen" }] })).toEqual([{ step: 1, money: true }, { step: 2, money: true }]);
    expect(await beyondVisitors(site, { entity: "mixed", steps: [{ event: "invoice_paid" }] })).toEqual([]);
  });
  it("follows a trial until it is paid for, whatever the provider calls that", async () => {
    const site = await makeSite("s1", { currency: "EUR" }), starts = (id: string, time: string, props: object) => event("subscription_started", time, { account_id: id, source: "stripe", props: JSON.stringify(props) });
    for (const id of ["one", "two"]) await event("trial_started", "2026-12-02T10:00:00Z", { account_id: id, source: "stripe" });
    await starts("one", "2026-12-03T10:00:00Z", { plan: "Growth", trial: true }); await starts("three", "2026-12-05T10:00:00Z", { plan: "Growth" }); await event("trial_converted", "2026-12-03T11:00:00Z", { account_id: "two" });
    const steps = [{ event: "trial_started" }, { event: "trial_converted" }], count = async (list: object[]) => (await runFunnel(site, shape(list as never), range, undefined, now)).steps.map(step => step.count);
    // An event of the site that is called the same counts too.
    expect(await count(steps)).toEqual([2, 2]); expect(await count(steps.slice(1))).toEqual([2]); expect(await count([{ event: "subscription_started" }])).toEqual([2]);
    await sql("delete from frondsight.events where name = 'trial_converted'"); expect(await count(steps)).toEqual([2, 1]); expect(await count([{ event: "trial_converted", filters: [{ key: "plan", op: "is", value: "Growth" }] }])).toEqual([1]);
    expect(stepLabel(steps[1])).toBe("Trial went on to pay"); expect(await beyondVisitors(site, { entity: "visitor", steps })).toEqual([{ step: 0, money: true }, { step: 1, money: true }]);
    await event("invoice_paid", "2026-12-07T10:00:00Z", { visitor_id: "v1", revenue: 5, currency: "EUR" }); expect(await beyondVisitors(site, { entity: "visitor", steps })).toEqual([{ step: 0, money: true }, { step: 1, money: true }]);
  });
});

it("works out who reached which step once for a page, and anew for a program", async () => {
  const site = await makeSite(); await event("a", "2026-12-02T10:00:00Z", { account_id: "one" }); await event("b", "2026-12-02T11:00:00Z", { account_id: "one" });
  const funnel = shape([{ event: "a" }, { event: "b" }]), first = await seeFunnel(site, funnel, range); expect(first.steps.map(step => step.count)).toEqual([1, 1]);
  await event("a", "2026-12-02T10:00:00Z", { account_id: "two" });
  expect((await seeFunnel(site, { ...funnel, steps: [{ event: "a", label: "Began" }, { event: "b" }] }, range)).steps[0]).toMatchObject({ count: 1, label: "Began" });
  expect((await seeFunnel(site, funnel, range)).progress).toEqual(first.progress); expect(await seeSteps(site, funnel, range)).toMatchObject({ entered: 1, steps: first.steps });
  expect((await runFunnel(site, funnel, range)).steps[0].count).toBe(2); expect((await seeFunnel(site, funnel, range, undefined, { channel: "Direct" })).entered).toBe(0);
});

it("keeps for a page what took long for five minutes, and what took no second for a quarter of one", async () => {
  const site = await makeSite(), funnel = shape([{ event: "a" }, { event: "b" }]), many = async () => (await seeFunnel(site, funnel, range)).entered, real = performance.now.bind(performance); let later = 0, slow = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => real() + (later += slow)); try {
    await event("a", "2026-12-02T10:00:00Z", { account_id: "one" }); expect(await many()).toBe(1); await event("a", "2026-12-02T10:00:00Z", { account_id: "two" });
    later += 10_000; expect(await many()).toBe(1); later += 6_000; expect(await many()).toBe(2);
    later += 400_000; slow = 1_500; expect(await many()).toBe(2); slow = 0; await event("a", "2026-12-02T10:00:00Z", { account_id: "three" });
    later += 200_000; expect(await many()).toBe(2); later += 110_000; expect(await many()).toBe(3);
  } finally { clock.mockRestore(); }
});

it("names nobody any more who was erased a moment ago", async () => {
  const site = await makeSite(); for (const id of ["one", "two"]) { await insert("accounts", { site_id: "s1", id }); await event("came", "2026-12-02T10:00:00Z", { account_id: id }); }
  const funnel = shape([{ event: "came" }, { event: "went" }]), there = async () => (await seeFunnel(site, funnel, range)).progress.map(entry => entry.entity).sort(); expect(await there()).toEqual(["one", "two"]);
  await eraseAccount("s1", "one"); expect(await there()).toEqual(["two"]);
});

describe("funnels from outside", () => {
  const by = { kind: "key", id: "1", name: "Key" } as const, steps = [{ event: "a" }, { page: "/pricing", match: "has", absent: true }];
  const change = async (name: string, body: object): Promise<any> => runChange(changeByName(name)!, (await siteById("s1"))!, body as Record<string, unknown>, by), list = async (): Promise<any> => reportByName("list_funnels")!.run((await siteById("s1"))!, {});
  it("are saved, changed, switched off, put in order and deleted, and with dry nothing happens", async () => {
    await makeSite(); expect(await change("save_funnel", { name: "One", steps, dry: true })).toEqual({ funnel: { name: "One", counts: "account", ordering: "sequential", window_hours: 720, steps, off: false } }); expect(await list()).toEqual([]);
    const { funnel: one } = await change("save_funnel", { name: "One", steps }), { funnel: two } = await change("save_funnel", { name: "Two", steps, counts: "visitor", window_hours: 24 });
    await expect(change("save_funnel", { name: "one", steps })).rejects.toThrow(one.id); await expect(change("save_funnel", { name: "Three" })).rejects.toThrow("at least two steps");
    expect((await change("save_funnel", { id: one.id, window_hours: 48 })).funnel).toEqual({ ...one, window_hours: 48 });
    expect((await list()).map((row: any) => [row.name, row.main, row.off])).toEqual([["One", true, false], ["Two", false, false]]);
    await change("switch_funnel", { id: one.id, on: false }); expect((await list()).map((row: any) => [row.name, row.main, row.off])).toEqual([["One", false, true], ["Two", true, false]]);
    expect(await reportByName("run_funnel")!.run((await siteById("s1"))!, { funnel_id: one.id })).toMatchObject({ off: true, revenuePerStart: null });
    expect(await change("order_funnels", { ids: [two.id] })).toEqual({ ids: [two.id, one.id] }); expect((await list()).map((row: any) => row.name)).toEqual(["Two", "One"]);
    await expect(change("order_funnels", { ids: ["00000000-0000-4000-8000-000000000000"] })).rejects.toThrow("no longer exists"); await expect(change("switch_funnel", { id: "x", on: true })).rejects.toThrow("list_funnels"); await expect(change("switch_funnel", { id: one.id, on: "no" })).rejects.toThrow("true or false");
    expect(await change("delete_funnel", { id: two.id, dry: true })).toEqual({ deleted: { id: two.id, name: "Two" } }); await change("delete_funnel", { id: two.id }); expect((await list()).map((row: any) => row.name)).toEqual(["One"]);
  });
  it("say what each step brought, and which one no visitor can reach", async () => {
    await makeSite("s1", { currency: "EUR" }); const day = (hours: number) => new Date(Date.now() - 5 * 86_400_000 + hours * HOUR).toISOString();
    for (const id of ["one", "two"]) await event("a", day(0), { account_id: id }); await event("invoice_paid", day(1), { source: "stripe", account_id: "one", revenue: 9, currency: "EUR" });
    const run = async (args: object): Promise<any> => reportByName("run_funnel")!.run((await siteById("s1"))!, args);
    const said = await run({ steps: [{ event: "a" }, { event: "paid" }] }); expect([said.currency, said.revenuePerStart, said.steps.map((step: any) => step.revenue), said.beyond]).toEqual(["EUR", 4.5, [9, 9], undefined]);
    expect((await run({ steps: [{ page: "/" }, { event: "paid" }], counts: "visitor" })).beyond).toMatchObject([{ step: 2 }]);
  });
});
