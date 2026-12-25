import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MetaAds, type MetaRow } from "../components/app/ad-sources.tsx";
import { MetricBoard } from "../components/arc-pro/analytics/metric-board.tsx";
import { Providers } from "../components/app/providers.tsx";
import { insert, keyTo, makeSite, reset, sql, stop } from "./helpers.ts";
import { POST as change } from "../app/api/v1/changes/[name]/route.ts";
import { forgetKept } from "../lib/core/kept.ts";
import { siteById } from "../lib/core/sites.ts";
import type { Model } from "../lib/query/attribution-math.ts";
import { costsOf, moneyReport, sourceReport } from "../lib/query/attribution.ts";
import { leadReport } from "../lib/query/leads.ts";
import { outcomes, ratedOf } from "../lib/query/outcomes.ts";
import { resolveRange, type Range } from "../lib/query/range.ts";
import { unusualDays } from "../lib/query/unusual.ts";
import { resultsOf } from "../lib/aim.ts";
import { reportByName } from "../lib/reports/registry.ts";
import { reportFor } from "../lib/reports/rights.ts";

vi.mock("next/navigation", () => ({ useRouter: () => ({}), usePathname: () => "/s1", useSearchParams: () => new URLSearchParams() }));

beforeEach(async () => { await reset(); forgetKept("s1"); });
afterAll(stop);
const ZONE = "Europe/Stockholm", LATER = new Date("2026-08-01T00:00:00Z"), site = async () => (await siteById("s1", true))!;
const from = (first: string, last: string, per?: string) => resolveRange({ range: "custom", from: first, to: last, per }, ZONE, LATER);
const cost = (first_day: string, last_day: string, amount: number, channel = "Paid search") => insert("spend", { site_id: "s1", first_day, last_day, channel, auto_channel: channel, amount });
const visit = (at: string, channel: string, account: string | null = null) => sql("insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, pageviews, channel, country, account_id) values (gen_random_uuid(), 's1', $1, $2, $2, 1, $3, 'SE', $4)", [account ?? at, at, channel, account]);
const paid = (account: string, ts: string, revenue: number) => insert("events", { site_id: "s1", account_id: account, ts, name: "payment", source: "server", revenue, currency: "EUR", dedupe_key: account + ts });

describe("what ads cost before anybody was counted", () => {
  /** The script went onto the site on 15 May. Ads ran since March, and a server told since then where accounts came from. */
  async function shop() {
    await makeSite("s1", { currency: "EUR", timezone: ZONE });
    await cost("2026-03-01", "2026-05-14", 750); await cost("2026-05-15", "2026-06-14", 310);
    await insert("accounts", { site_id: "s1", id: "old", created_at: "2026-04-02T08:00:00Z", channel: "Paid search", attributed_by: "server" });
    await paid("old", "2026-04-02T09:00:00Z", 500); await paid("old", "2026-05-02T09:00:00Z", 500); await paid("old", "2026-05-15T07:00:00Z", 40); await paid("old", "2026-06-02T09:00:00Z", 70);
    await visit("2026-05-15T08:00:00Z", "Direct"); await visit("2026-05-20T08:00:00Z", "Paid search", "new"); await insert("accounts", { site_id: "s1", id: "new", created_at: "2026-05-20T08:01:00Z" }); await paid("new", "2026-05-21T09:00:00Z", 200);
    await insert("leads", { site_id: "s1", id: "l:1", source: "server", at: "2026-04-01T08:00:00Z", kind: "Demo", kind_key: "demo", channel: "Paid search" }); await insert("leads", { site_id: "s1", id: "l:2", source: "server", at: "2026-06-01T08:00:00Z", kind: "Demo", kind_key: "demo", channel: "Paid search" });
    return site();
  }
  const overview = async (range: Range, model: Model = "first") => { const it = await site(), all = { ads: true, model }, came = await outcomes(it, range, all), part = await ratedOf(it, range, all, came); return part ? part.ads : came.ads; };
  const plain = (ads: { spent: number; earned: number } | null | undefined) => ads && { spent: Math.round(ads.spent * 100) / 100, earned: Math.round(ads.earned * 100) / 100 };

  it("is left out of what came back, and every page says the same", async () => {
    const it = await shop(), since = new Date("2026-05-15T08:00:00Z");
    // By day, week and month alike. The payment an hour before the first visit stays out, although it falls into the same day, week and month.
    for (const per of ["day", "week", "month"]) {
      const range = from("2026-03-01", "2026-06-14", per), [sources, revenue, leads] = await Promise.all([sourceReport(it, range), moneyReport(it, range), leadReport(it, range)]), all = { spent: 310, earned: 270 };
      expect(plain(await overview(range))).toEqual(all); expect(plain(sources.ads)).toEqual(all); expect(plain(revenue.ads)).toEqual(all); expect(leads.ads).toEqual({ spent: 310, leads: 1 });
      expect(sources.rows.find(({ value }) => value === "Paid search")!.cost).toBeCloseTo(310); for (const { costsSince } of [sources, revenue, leads]) expect(costsSince).toEqual(since);
    }
    // Nothing is left out of a period that begins later, and none is told of when nothing was spent before.
    const june = from("2026-06-01", "2026-06-14"); expect(await sourceReport(it, june)).toMatchObject({ ads: { spent: 140, earned: 70 }, costsSince: null }); expect(plain(await overview(june))).toEqual({ spent: 140, earned: 70 });
    await sql("delete from frondsight.spend where first_day < '2026-05-15'"); expect(await sourceReport(it, from("2026-03-01", "2026-06-14"))).toMatchObject({ ads: { spent: 310 }, costsSince: null });
  });
  it("counts whole while there was no visit at all, and not for a period before the first one", async () => {
    const it = await shop(), early = from("2026-03-01", "2026-04-30");
    expect(await sourceReport(it, early)).toMatchObject({ ads: null, costsSince: new Date("2026-05-15T08:00:00Z") }); expect((await sourceReport(it, early)).rows.every(({ cost }) => cost === null)).toBe(true); expect(await overview(early)).toBeNull();
    await sql("delete from frondsight.sessions"); const whole = { spent: 610, earned: 500 };
    expect(plain((await sourceReport(it, early)).ads)).toEqual(whole); expect(plain((await moneyReport(it, early)).ads)).toEqual(whole); expect(plain(await overview(early))).toEqual(whole);
  });
  it("is told by the reports, and only to whoever may see money", async () => {
    const it = await shop(), long = { from: "2026-03-01", to: "2026-06-14" };
    for (const name of ["get_sources", "get_revenue", "get_leads"]) {
      const answer = await reportByName(name)!.run(it, long) as Record<string, unknown>; expect(new Date(answer.costsSince as string), name).toEqual(new Date("2026-05-15T08:00:00Z")); expect(answer.ads, name).toMatchObject({ spent: 310 });
      expect(await reportByName(name)!.run(it, { ...long, from: "2026-06-01" }), name).not.toHaveProperty("costsSince");
    }
    const { leftOut, ...rest } = await reportFor(reportByName("get_sources")!, it, long, ["read"]) as Record<string, unknown>; expect(JSON.stringify(rest)).not.toMatch(/costsSince|"ads"|"cost"/); expect(leftOut).toBeTruthy();
  });
  it("goes by the visits that stay, when those of old days are being deleted", async () => {
    await shop(); await visit("2026-03-10T08:00:00Z", "Email"); expect((await sourceReport(await site(), from("2026-03-01", "2026-06-14"))).costsSince).toEqual(new Date("2026-03-10T08:00:00Z"));
    await sql("update frondsight.sites set gone_until = '2026-05-01T00:00:00Z' where id = 's1'"); expect((await costsOf(await site(), from("2026-03-01", "2026-06-14"), "channel")).since).toEqual(new Date("2026-05-15T08:00:00Z"));
  });
  it("agrees on every page, whoever gets the credit, for shops made by chance", async () => {
    let seed = 7; const any = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n, day = (n: number) => new Date(Date.UTC(2026, 2, 1 + n, any(24), any(60))).toISOString(), CHANNELS = ["Paid search", "Paid social", "Email", "Direct", "Organic search"];
    for (let round = 0; round < 4; round++) {
      await reset(); await makeSite("s1", { currency: "EUR", timezone: ZONE }); const opens = any(60);
      for (let i = 0; i < 12; i++) { const first = any(90), last = first + any(20), at = (n: number) => new Date(Date.UTC(2026, 2, 1 + n)).toISOString().slice(0, 10); await cost(at(first), at(last), 1 + any(900) / 7, CHANNELS[any(2)]); }
      for (let i = 0; i < 25; i++) {
        const id = `a${i}`, told = any(3) === 0; await insert("accounts", { site_id: "s1", id, created_at: day(any(100)), ...(told ? { channel: CHANNELS[any(5)], attributed_by: "server" } : {}) });
        for (let n = any(4); n--;) await visit(day(opens + any(100 - opens)), CHANNELS[any(5)], id); for (let n = any(4); n--;) await paid(id, day(any(105)), any(5) ? 1 + any(9000) / 100 : -(1 + any(500) / 100));
      }
      const it = await site();
      for (const model of ["first", "last", "linear"] as Model[]) for (const range of [from("2026-03-01", "2026-06-13", "day"), from("2026-03-01", "2026-06-13", "month"), from("2026-04-10", "2026-05-20", "week")]) {
        const [one, two, three] = [await overview(range, model), (await sourceReport(it, range, { model })).ads, (await moneyReport(it, range, { model })).ads];
        for (const other of [two, three]) { expect(!other, `round ${round} ${model} ${range.bucket}`).toBe(!one); if (one) { expect(other!.spent).toBeCloseTo(one.spent, 6); expect(other!.earned, `round ${round} ${model} ${range.bucket}`).toBeCloseTo(one.earned, 6); } }
        const [{ spent }] = await sql<{ spent: number }>(`select coalesce(sum(c.amount / (c.last_day - c.first_day + 1)), 0)::float8 as spent from frondsight.spend c, generate_series(c.first_day::timestamp, c.last_day, '1 day') d where d::date between (greatest($1, (select min(started_at) from frondsight.sessions)) at time zone $3)::date and ($2::timestamptz - interval '1 second') at time zone $3`, [range.from, range.to, ZONE]);
        expect(one?.spent ?? 0).toBeCloseTo(spent, 6);
      }
    }
  });
});

describe("what ads earned before their costs were known", () => {
  /** Ads have run on Google since January. Its script came on 1 June and sent no older day, and Meta has told its costs since March. */
  async function shop() {
    await makeSite("s1", { currency: "EUR", timezone: ZONE }); await visit("2026-01-02T08:00:00Z", "Direct");
    for (const [id, at, channel] of [["g", "2026-01-10", "Paid search"], ["m", "2026-03-10", "Paid social"], ["n", "2026-06-05", "Paid search"]]) { await visit(`${at}T08:00:00Z`, channel, id); await insert("accounts", { site_id: "s1", id, created_at: `${at}T08:01:00Z` }); }
    for (const month of ["02", "03", "04", "05", "06"]) await paid("g", `2026-${month}-11T09:00:00Z`, 100); await paid("m", "2026-04-02T09:00:00Z", 60); await paid("n", "2026-06-06T09:00:00Z", 40);
    // Midnight in Stockholm parts the day before the first cost from the day of it.
    await paid("g", "2026-05-31T21:59:59Z", 7); await paid("g", "2026-05-31T22:00:00Z", 3);
    await cost("2026-06-01", "2026-06-30", 300); await cost("2026-03-01", "2026-06-30", 122, "Paid social");
    for (const [i, at] of ["2026-05-30T08:00:00Z", "2026-06-03T08:00:00Z"].entries()) await insert("leads", { site_id: "s1", id: `l:${i}`, source: "server", at, kind: "Demo", kind_key: "demo", channel: "Paid search" });
    return site();
  }
  it("stands in no return, on no page and in no row, and is told", async () => {
    const it = await shop();
    for (const per of ["week", "month"]) {
      const range = from("2026-01-01", "2026-06-30", per), all = { spent: 422, earned: 203, before: 407 }, [came, sources, revenue, leads] = await Promise.all([outcomes(it, range, { ads: true }), sourceReport(it, range), moneyReport(it, range), leadReport(it, range)]);
      // The whole half year begins before the first visit, so the overview goes by the part since then.
      const { ads } = (await ratedOf(it, range, { ads: true }, came))!; expect(ads).toMatchObject(all); for (const report of [sources, revenue]) { expect(report.ads).toEqual(all); expect(report.costsSince).toBeNull(); }
      expect(ads!.points!.reduce((sum, { earned }) => sum + earned, 0)).toBe(203);
      for (const report of [sources, revenue]) expect(report.rows.find(({ value }) => value === "Paid search")).toMatchObject({ revenue: 550, customers: 2, cost: 300, against: { revenue: 143, customers: 1 } });
      expect(leads.ads).toEqual({ spent: 422, leads: 1, before: 1 }); expect(leads.rows.find(({ value }) => value === "Paid search")).toMatchObject({ leads: 2, against: { leads: 1 } });
    }
    expect((await sourceReport(it, from("2026-06-01", "2026-06-30"))).ads).toEqual({ spent: 330, earned: 143 });
  });
  it("is told by the reports beside the return", async () => {
    const it = await shop(), half = { from: "2026-01-01", to: "2026-06-30" }, ads = async (name: string, args: object) => (await reportByName(name)!.run(it, args) as Record<string, unknown>).ads;
    for (const name of ["get_overview", "get_sources", "get_revenue"]) { expect(await ads(name, half), name).toEqual({ spent: 422, earned: 203, return: .48, earnedBefore: 407 }); expect(await ads(name, { from: "2026-06-01", to: "2026-06-30" }), name).toEqual({ spent: 330, earned: 143, return: .43 }); }
    expect(await ads("get_leads", half)).toEqual({ spent: 422, leads: 1, leadsBefore: 1 }); expect(JSON.stringify(await reportByName("get_sources")!.run(it, half))).not.toContain("against");
  });
});

describe("unusual days", () => {
  const crowd = (first: string, last: string, n: number) => sql(`insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, channel, entry_path, country)
    select gen_random_uuid(), 's1', gen_random_uuid()::text, t, t, 'Direct', '/', 'SE' from generate_series($1::date, $2::date, interval '1 day') d, generate_series(1, $3::int) i, lateral (select (d::timestamp + interval '12 hours') at time zone '${ZONE}' + i * interval '1 second' as t) x`, [first, last, n]);
  it("are not held against days whose visits are being deleted", async () => {
    await makeSite("s1", { timezone: ZONE }); await crowd("2026-04-01", "2026-06-10", 30); await crowd("2026-06-05", "2026-06-05", 270);
    const range = from("2026-06-01", "2026-06-10"), days = async () => { forgetKept("s1"); return (await unusualDays(await site(), range, LATER)).map(({ day }) => day); };
    expect(await days()).toEqual(["2026-06-05"]);
    // Two weeks are left, and that is not enough to know what is usual. What goes on being deleted meanwhile would look like empty days.
    await sql("update frondsight.sites set gone_until = '2026-05-22T00:00:00Z' where id = 's1'"); await sql("delete from frondsight.sessions where started_at < '2026-04-20'"); expect(await days()).toEqual([]);
  });
});

describe("the settings for bots, over the API", () => {
  const send = async (key: string, body: string) => { const answer = await change(new Request("https://stats.example.com/api/v1/changes/save_bots", { method: "POST", headers: { authorization: `Bearer ${key}` }, body }) as never, { params: Promise.resolve({ name: "save_bots" }) } as never); return { status: answer.status, body: await answer.json() as any }; };
  const stored = async () => (await sql<{ bots: unknown }>("select bots from frondsight.sites where id = 's1'"))[0].bots;
  it("take known words alone, whatever is sent", async () => {
    await makeSite("s1"); const key = await keyTo("s1", "read", "manage"), odd = ["<script>alert(1)</script>", "=1+1", "@everyone", "gpt\nbot", "\u202egptbot", "x".repeat(10_000), "__proto__", "constructor", "company:__proto__", "company:constructor", "class:toString", "kind:", "%", "_", "'", "\\", "gptbot\0", "", "company:"], was = await stored();
    for (const field of ["off", "unseen"]) for (const word of odd) { const { status, body } = await send(key, JSON.stringify({ [field]: [word] })); expect([status, body.code, body.field], word.slice(0, 30)).toEqual([400, "wrong_value", field]); expect(body.error.length).toBeLessThan(400); }
    for (const body of [{ off: null }, { off: {} }, { off: "all" }, { off: [1] }, { off: [["gptbot"]] }, { proven: 1 }, { proven: null }, { hidden: "false" }, { off: ["gptbot"], unseen: ["nobody"] }]) expect((await send(key, JSON.stringify(body))).status, JSON.stringify(body)).toBe(400);
    expect((await send(key, '{"__proto__":{"off":["gptbot"]}}')).status).toBe(400); expect(await stored()).toEqual(was);
    // The same word a thousand times is one word, and two changes at once keep each other's part.
    expect((await send(key, JSON.stringify({ off: Array(1_000).fill("GPTBot ") }))).body.settings.off).toEqual(["gptbot"]);
    await Promise.all([send(key, '{"unseen":["ccbot"]}'), send(key, '{"proven":true}'), send(key, '{"hidden":true}')]); expect(await stored()).toMatchObject({ off: ["gptbot"], unseen: ["ccbot"], proven: true, hidden: true });
  });
  it("want the right to manage, and a key of this site", async () => {
    await makeSite("s1"); await makeSite("s2"); const was = await stored(), reads = await keyTo("s1", "read", "visits", "notes", "money");
    expect(await send(reads, '{"off":["gptbot"]}')).toMatchObject({ status: 403, body: { code: "no_right" } }); expect((await send("fs_read_none", '{"off":["gptbot"]}')).status).toBe(401);
    await send(await keyTo("s2", "read", "manage"), '{"off":["gptbot"]}'); expect(await stored()).toEqual(was);
  });
});

describe("the campaigns of an ad account at Meta", () => {
  it("say why nothing of an account counts that came later", () => {
    const account = (id: string, name: string) => ({ id, name, currency: "SEK", chosen: true, last: null }), campaign = (id: string, account: string, chosen: boolean) => ({ id, name: `Campaign ${id}`, account, chosen });
    const row: MetaRow = { label: "Connected", connected: true, accounts: [account("1", "Acme"), account("2", "Second")], problem: null, reading: false, rest: null, doubled: [], costs: 1, campaigns: [campaign("10", "Acme", true), campaign("20", "Second", false)], every: false };
    const shown = (over: Partial<MetaRow> = {}) => renderToStaticMarkup(createElement(Providers, { service: { hosted: false, support: undefined }, children: createElement(MetaAds, { siteId: "s1", row: { ...row, ...over }, ask: null }) } as never)).match(/(?:\d), SEK[^<]*/g);
    const why = "no campaign of it is ticked, so nothing counts";
    expect(shown()).toEqual(["1, SEK", `2, SEK, ${why}`]); expect(shown({ every: true })).toEqual(["1, SEK", "2, SEK"]); expect(shown({ campaigns: [campaign("20", "Second", true)] })).toEqual([`1, SEK, ${why}`, "2, SEK"]);
  });
});

describe("the return on ads as a line", () => {
  const at = (values: Record<string, number>, i: number) => ({ at: `2026-06-0${i + 1}T00:00`, day: `2026-06-0${i + 1}`, label: `${i + 1} Jun`, long: `${i + 1} June`, values: { visitors: 5, ...values }, previous: {} });
  const drawn = (points: Record<string, number>[], bucket = "day") => { const html = renderToStaticMarkup(createElement(MetricBoard, { label: "Visits", metrics: [{ key: "return", label: "Return on ads", unit: "times" }], apart: true, results: resultsOf({ account: true, lead: null, paid: true, recurring: false }, "accounts", null), totals: { visitors: 20, adSpent: 100, adEarned: 60 }, previousTotals: {}, points: points.map(at), period: { bucket, buckets: [], usual: bucket, first: "2026-06-01", last: "2026-06-04", versus: "none", running: false }, currency: "EUR" } as never)); return { line: html.match(/<path[^>]*_line[^>]*d="([^"]*)"|<path[^>]*d="([^"]*)"[^>]*_line/)?.slice(1).find(Boolean)?.trim() ?? "", html }; };
  it("stops on days without costs, and does not say that ads brought nothing back", () => {
    const paid = (earned: number) => ({ adSpent: 50, adEarned: earned }), whole = drawn([paid(50), paid(0), paid(10), paid(5)]).line, some = drawn([paid(50), paid(0), {}, paid(5)]).line;
    expect(whole.match(/M/g)).toHaveLength(1); expect(some.match(/M/g)).toHaveLength(2); expect(some).toMatch(/h6$/); expect(drawn([{}, {}, {}, {}]).line).toBe("");
    expect(drawn([{}, {}, {}, {}]).html).toContain("No costs in this period"); expect(drawn([paid(50), {}, {}, {}]).html).not.toContain("No costs in this period");
  });
  it("is left out of hours, where costs are known by the day alone", () => { const { line, html } = drawn([{}, {}, {}], "hour"); expect(line).toBe(""); expect(html).toContain("0.60x"); expect(html).toContain("Costs are known by the day, so there is no line for shorter times"); });
});
