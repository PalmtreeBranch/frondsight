import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { recordBrowserHit, recordServerEvents } from "../lib/ingest/record.ts";
import { listAccounts } from "../lib/query/accounts.ts";
import { eventAccounts, eventList, eventReport, latestEvents, niceStep, pickEvents, splitEvent, splitLabel, splitsOf, whoOf } from "../lib/query/events.ts";
import { journeys, MOST_UNITS } from "../lib/query/journeys.ts";
import { eventNames, known } from "../lib/query/known.ts";
import { resolveRange } from "../lib/query/range.ts";
import { breakdown } from "../lib/query/web.ts";
import { reports } from "../lib/reports/registry.ts";
import { from, makeSite, reset, sql, stop } from "./helpers.ts";

beforeEach(reset);
afterAll(stop);
const HOUR = 3_600_000, DAY = 24 * HOUR, ago = (ms: number) => new Date(Date.now() - ms).toISOString(), month = () => resolveRange({}, "Europe/Stockholm");
const ev = (accountId: string, event: string, back: number, more: object = {}) => ({ event, accountId, timestamp: ago(back), ...more });

/** Puts events straight into the table, for places and times the recorders would not take. */
const put = (rows: { name: string; back: number; source?: string; account?: string; visitor?: string; props?: object; path?: string }[]) => Promise.all(rows.map(row => sql(
  "insert into frondsight.events (site_id, ts, name, source, account_id, visitor_id, props, path) values ('s1', $1, $2, $3, $4, $5, $6, $7)", [ago(row.back), row.name, row.source ?? "server", row.account ?? null, row.visitor ?? null, JSON.stringify(row.props ?? {}), row.path ?? null])));

describe("the names of events", () => {
  it("counts the last 90 days, most common first, without page views and accounts left out", async () => {
    await makeSite();
    await sql("insert into frondsight.accounts (site_id, id, excluded) values ('s1', 'a', false), ('s1', 'us', true)");
    await put([{ name: "order", back: HOUR, account: "a" }, { name: "order", back: 2 * HOUR, account: "a" }, { name: "order", back: HOUR, account: "us" }, { name: "alpha", back: HOUR, visitor: "v" }, { name: "old", back: 100 * DAY, account: "a" }, { name: "$pageview", back: HOUR, visitor: "v", path: "/" }]);
    expect((await eventNames("s1")).map(({ name, count }) => [name, count])).toEqual([["order", 2], ["alpha", 1], ["old", 0]]);
    expect(await known("s1")).toMatchObject({ events: ["order", "alpha", "old"], pages: ["/"], counts: { order: 2, "/": 1 } });
    expect(await eventNames("nothing")).toEqual([]);
  });
});

describe("the list of events", () => {
  it("says how often, by whom, from where, and what stopped", async () => {
    const site = await makeSite();
    await sql("insert into frondsight.accounts (site_id, id, excluded) values ('s1', 'a', false), ('s1', 'b', false), ('s1', 'us', true)");
    await put([
      { name: "order", back: HOUR, account: "a" }, { name: "order", back: 3 * DAY, account: "b", source: "sync" }, { name: "order", back: 3 * DAY, account: "a", source: "sync" }, { name: "order", back: HOUR, account: "us" }, { name: "order", back: 35 * DAY, account: "a" },
      { name: "click", back: HOUR, visitor: "v1", source: "browser" }, { name: "click", back: 2 * HOUR, visitor: "v1", source: "browser" }, { name: "click", back: 2 * HOUR, visitor: "v2", source: "browser" }, { name: "click", back: 2 * HOUR, visitor: "v3", source: "browser" },
      { name: "gone", back: 40 * DAY, account: "a" }, { name: "$pageview", back: HOUR, visitor: "v1", source: "browser", path: "/" },
    ]);
    const { rows, missing } = await eventList(site, month());
    expect(rows).toMatchObject([{ name: "click", count: 4, previous: 0, accounts: 0, visitors: 3, origins: ["browser"] }, { name: "order", count: 3, previous: 1, accounts: 2, visitors: 0, origins: ["server", "sync"] }]);
    expect(rows[1].trend).toHaveLength(30);
    expect(rows[1].trend.reduce((sum, value) => sum + value, 0)).toBe(3);
    expect(missing).toMatchObject([{ name: "gone", previous: 1 }]);
    expect(pickEvents(rows, { origin: "sync" }).map(row => row.name)).toEqual(["order"]);
    expect(pickEvents(rows, { q: " Ord " }).map(row => row.name)).toEqual(["order"]);
    expect(pickEvents(rows, { sort: "accounts" }).map(row => row.name)).toEqual(["order", "click"]);
    // Every payment provider is a place of its own, in the list, for one event and in a split.
    await put(["polar", "dodo", "shopify", "stripe"].map(source => ({ name: "checkout_paid", back: HOUR, account: "a", source }))); const paid = (await eventList(site, month())).rows; expect(paid.find(row => row.name === "checkout_paid")).toMatchObject({ count: 4, origins: ["stripe", "polar", "dodo", "shopify"] });
    expect(pickEvents(paid, { origin: "dodo" }).map(row => row.name)).toEqual(["checkout_paid"]); expect((await eventReport(site, month(), "checkout_paid"))!.origins).toEqual(["stripe", "polar", "dodo", "shopify"]);
    expect((await splitEvent(site, month(), "checkout_paid", "origin", "account")).rows.map(row => splitLabel("origin", row.value)).sort()).toEqual(["Dodo Payments", "Polar", "Shopify", "Stripe"]);
  });
});

describe("one event", () => {
  it("adds up times, people and money, and compares with the period before", async () => {
    const site = await makeSite();
    await recordServerEvents(site, [ev("a", "order", HOUR, { revenue: 100, currency: "SEK" }), ev("a", "order", 2 * HOUR, { revenue: 50, currency: "SEK" }), ev("b", "order", 3 * DAY, { revenue: 9, currency: "EUR" }), ev("c", "order", 40 * DAY)]);
    const report = (await eventReport(site, month(), "order"))!;
    expect(report).toMatchObject({ totals: { count: 3, accounts: 2, visitors: 0, revenue: 150 }, previous: { count: 1, accounts: 1, revenue: 0 }, origins: ["server"] });
    expect(report.points).toHaveLength(30); expect(report.previousPoints).toHaveLength(30);
    expect(report.points.reduce((sum, point) => sum + point.count, 0)).toBe(3);
    expect(await eventReport(site, month(), "never")).toBeUndefined();
    expect(await whoOf("s1", "order")).toBe("account");
    expect(await eventAccounts(site, month(), "order", 10)).toMatchObject([{ id: "a", count: 2, revenue: 150 }, { id: "b", count: 1, revenue: 0 }]);
    expect((await latestEvents(site, month(), "order", 2)).map(event => event.account_id)).toEqual(["a", "a"]);
  });

  it("splits by a property of its own or of the account, with the ones that lack it", async () => {
    const site = await makeSite();
    await sql("insert into frondsight.accounts (site_id, id, props, channel) values ('s1', 'a', '{\"plan\":\"pro\"}', 'Direct'), ('s1', 'b', '{}', null)");
    await put([{ name: "export", back: HOUR, account: "a", props: { format: "pdf" } }, { name: "export", back: HOUR, account: "a", props: { format: "pdf" } }, { name: "export", back: HOUR, account: "b", props: { format: "csv" } }, { name: "export", back: HOUR, account: "b" }]);
    expect(await splitEvent(site, month(), "export", "prop:format", "account")).toEqual({ values: 3, rows: [{ value: "pdf", count: 2, people: 1 }, { value: "csv", count: 1, people: 1 }, { value: null, count: 1, people: 1 }] });
    expect((await splitEvent(site, month(), "export", "account:plan", "account")).rows).toEqual([{ value: "pro", count: 2, people: 1 }, { value: null, count: 2, people: 1 }]);
    expect((await splitEvent(site, month(), "export", "channel", "account")).rows.map(row => splitLabel("channel", row.value))).toEqual(["Direct", "No known visit"]);
    expect(splitLabel("prop:format", null)).toBe("No format"); expect(splitLabel("origin", "sync")).toBe("Database");
    expect(splitsOf({ props: ["format"], accountProps: ["plan"], origins: ["server"], noun: "workspace" })).toEqual([{ value: "prop:format", label: "format" }, { value: "channel", label: "Channel" }, { value: "account:plan", label: "Workspace: plan" }]);
    // The number of a customer comes with every payment, and says nothing when payments are split by it. Whoever wants to see it still can.
    const of = (props: string[]) => splitsOf({ props, accountProps: ["plan"], origins: ["server"], noun: "account" }).map(split => split.value); expect(of(["customer", "payment", "product"])).toEqual(["prop:product", "channel", "account:plan", "prop:customer", "prop:payment"]);
    expect(of(["order_id", "customer"])).toEqual(["channel", "account:plan", "prop:order_id", "prop:customer"]); expect(of(["paid", "customers"])).toEqual(["prop:paid", "prop:customers", "channel", "account:plan"]);
  });

  it("lists a few numbers in order, and puts many into ranges", async () => {
    const site = await makeSite();
    await put([5, 2, 2, 10].map((stars, i) => ({ name: "review", back: HOUR + i, account: "a", props: { stars } })));
    const few = await splitEvent(site, month(), "review", "prop:stars", "account");
    expect(few.rows.map(row => row.value)).toEqual(["2", "5", "10"]);
    expect(few.numbers).toEqual({ count: 4, sum: 19, mean: 4.75, middle: 3.5, low: 2, high: 10 });
    await put([...Array.from({ length: 100 }, (_, i) => ({ name: "call", back: HOUR + i, account: `a${i % 3}`, props: { seconds: i } })), { name: "call", back: HOUR, account: "a0", props: { seconds: 5000 } }, { name: "call", back: HOUR, account: "a0" }]);
    const many = await splitEvent(site, month(), "call", "prop:seconds", "account");
    expect(many.rows.map(row => [row.value, row.count])).toEqual([["0 to 19", 20], ["20 to 39", 20], ["40 to 59", 20], ["60 to 79", 20], ["80 to 99", 20], ["100 or more", 1], [null, 1]]);
    expect(many.numbers).toMatchObject({ count: 101, low: 0, high: 5000 });
    await put([0.5, "n/a", "n/a"].map((price, i) => ({ name: "quote", back: HOUR + i, props: { price } })));
    expect((await splitEvent(site, month(), "quote", "prop:price", "account")).numbers).toBeUndefined();
  });
  it.each([[100, true, 20], [8, true, 1], [3, true, 1], [0.8, false, 0.1], [299, true, 50], [0, true, 1], [1e6, false, 200000]])("cuts %d into steps of a round size", (span, whole, step) => expect(niceStep(span, whole)).toBeCloseTo(step, 9));
  it("is there for Claude, with a clear answer to a wrong name", async () => {
    const site = await makeSite(), report = reports.find(item => item.name === "get_event")!;
    await expect(report.run(site, { event: "order" })).rejects.toThrow(/list_events/);
    await recordServerEvents(site, [ev("a", "order", HOUR, { props: { size: "L" } })]);
    expect(await report.run(site, { event: "order" })).toMatchObject({ event: "order", sentFrom: ["Server"], totals: { count: 1 }, by: "prop:size", rows: [{ value: "L", times: 1, accounts: 1 }], most: [{ account: "a", times: 1 }], latest: [{ account: "a", props: { size: "L" } }] });
    await expect(report.run(site, { event: "order", by: "name; drop table" })).rejects.toThrow(/by must be/);
  });
});

describe("reports that choose a page or a part first", () => {
  it("sorts and pages accounts, and looks up the numbers of each", async () => {
    const site = await makeSite();
    await recordServerEvents(site, [ev("a", "x", HOUR), ev("b", "x", 2 * HOUR, { userId: "u1" }), ev("b", "x", 3 * DAY, { userId: "u2" }), ev("b", "x", 40 * DAY), ev("c", "x", 3 * HOUR, { revenue: 70, currency: "SEK" }), ev("c", "x", 3 * HOUR, { revenue: 5, currency: "EUR" })]);
    const list = async (options: Parameters<typeof listAccounts>[1]) => { const { rows, total } = await listAccounts(site, options); return [rows.map(row => row.id).join(""), total]; };
    expect(await list({})).toEqual(["abc", 3]); expect(await list({ perPage: 2 })).toEqual(["ab", 3]); expect(await list({ perPage: 2, page: 2 })).toEqual(["c", 3]); expect(await list({ perPage: 2, page: 3 })).toEqual(["", 3]);
    expect(await list({ sort: "events" })).toEqual(["bca", 3]); expect(await list({ sort: "revenue" })).toEqual(["cab", 3]); expect(await list({ search: "B" })).toEqual(["b", 1]);
    const { rows } = await listAccounts(site, { sort: "events" });
    expect(rows).toMatchObject([{ id: "b", events: 2, activeDays: 2, users: 2, revenue: 0 }, { id: "c", events: 2, activeDays: 1, revenue: 70 }, { id: "a", events: 1, users: 0 }]);
  });

  it("counts a visitor once per page, and every view", async () => {
    const site = await makeSite(), see = (path: string, ip: string) => recordBrowserHit(site, { n: "$pageview", u: `https://x.se${path}` }, from(ip));
    await see("/", "1.1.1.1"); await see("/a", "1.1.1.1"); await see("/", "1.1.1.1"); await see("/", "2.2.2.2");
    expect((await breakdown(site, month(), "page", {}, 10)).map(({ value, visitors, extra, share }) => [value, visitors, extra, share])).toEqual([["/", 2, 3, 1], ["/a", 1, 1, .5]]);
  });

  it("follows a part of the visits when there are too many, and says so", async () => {
    const site = await makeSite(), limit = MOST_UNITS.session, ask = { unit: "session" as const, show: "pages" as const, depth: 3 };
    for (const ip of ["1.1.1.1", "2.2.2.2", "3.3.3.3"]) for (const path of ["/", "/a"]) await recordBrowserHit(site, { n: "$pageview", u: `https://x.se${path}` }, from(ip));
    expect(await journeys(site, month(), ask)).toMatchObject({ total: 3, sampled: false, paths: [{ count: 3 }] });
    MOST_UNITS.session = 2;
    try {
      expect(await journeys(site, month(), ask)).toMatchObject({ total: 2, sampled: true });
      expect(await journeys(site, month(), { ...ask, start: "/a" })).toMatchObject({ total: 2, sampled: true, paths: [{ count: 2 }] });
    } finally { MOST_UNITS.session = limit; }
  });
});
