import { afterAll, beforeEach, expect, it } from "vitest";
import { insert, makeSite, reset, sql, stop } from "./helpers.ts";
import { moneyReport, moneyTotals, sourceReport } from "../lib/query/attribution.ts";
import { reportByName } from "../lib/reports/registry.ts";
import { figuresOf, valueIn } from "../lib/query/recurring-math.ts";
import { outcomes } from "../lib/query/outcomes.ts";
import { resolveRange } from "../lib/query/range.ts";

beforeEach(reset);
afterAll(stop);

interface Paid { account_id: string | null; ts: Date; revenue: number; reason: string | null; /** The name of the payment, also on a refund of it. */ payment?: string }
const PARTS = ["fresh", "renewed", "changed", "other", "refunds"] as const, cents = (value: number) => Math.round(value * 100) / 100;
/** The same made-up shop every time. */
function dice(seed: number) { return () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648; }; }
const store = (rows: Paid[]) => sql(`insert into frondsight.events (site_id, ts, name, source, account_id, revenue, currency, props)
  select 's1', * from (select t, case when r < 0 then 'refund' else 'invoice_paid' end, 'server', a, r, 'SEK', jsonb_strip_nulls(jsonb_build_object('reason', w, 'payment', p)) from unnest($1::timestamptz[], $2::text[], $3::numeric[], $4::text[], $5::text[]) x(t, a, r, w, p)) y`,
  [rows.map(row => row.ts), rows.map(row => row.account_id), rows.map(row => row.revenue), rows.map(row => row.reason), rows.map(row => row.payment ?? null)]);

/** Slowly, one payment after the other, by the words of the guide. */
function plainly(all: Paid[], from: Date, to: Date, renewals: boolean) {
  const sum = { revenue: 0, fresh: 0, renewed: 0, changed: 0, other: 0, refunds: 0, payments: 0, aside: 0 }, known = { new: "fresh", renewal: "renewed", change: "changed" } as const;
  const partOf = (row: Paid): (typeof PARTS)[number] => {
    if (row.revenue < 0) return "refunds";
    if (row.reason && row.reason in known) return known[row.reason as "new"];
    return row.account_id && !all.some(other => other.account_id === row.account_id && other.revenue > 0 && other.ts < row.ts) ? "fresh" : "other";
  };
  for (const row of all) {
    if (row.ts < from || row.ts >= to) continue;
    const part = partOf(row), earlier = all.filter(other => row.account_id && other.account_id === row.account_id && other.revenue > 0 && other.ts <= row.ts).sort((a, b) => +b.ts - +a.ts), latest = earlier.filter(other => +other.ts === +earlier[0].ts);
    const named = all.filter(other => row.payment && other.payment === row.payment && other.revenue > 0 && other.ts < to);
    const ofNew = part === "fresh" || (part === "refunds" && (row.reason && row.reason in known ? row.reason === "new" : (named.length ? named : latest).some(other => partOf(other) === "fresh")));
    if (!renewals && !ofNew) { if (!row.account_id) sum.aside += row.revenue; continue; }
    sum.revenue += row.revenue; sum[part] += row.revenue; if (row.revenue > 0) sum.payments++;
  }
  return Object.fromEntries(Object.entries(sum).map(([key, value]) => [key, cents(value)]));
}

it("splits thousands of payments as a slow count does, to the cent, over any step and with or without renewals", async () => {
  const site = await makeSite(), next = dice(7), pick = <T>(list: T[]) => list[Math.floor(next() * list.length)], end = new Date("2026-06-30T12:00:00Z"), rows: Paid[] = [];
  for (let i = 0; i < 80; i++) await insert("accounts", { site_id: "s1", id: `a${i}` });
  for (let i = 0; i < 2_500; i++) rows.push({ account_id: next() < .08 ? null : `a${Math.floor(next() * 80)}`, ts: new Date(+end - Math.floor(next() * 200 * 24) * 3_600_000), revenue: cents((next() < .15 ? -1 : 1) * (1 + next() * 300)), reason: pick(["new", "renewal", "renewal", "change", "manual", null, null]), payment: next() < .5 ? `p${i}` : undefined });
  for (const row of rows) if (row.revenue < 0) row.payment = pick([undefined, "gone", pick(rows).payment, pick(rows).payment]);
  await store(rows);
  for (const [range, per] of [["30d", "day"], ["90d", "week"], ["90d", "month"], ["24h", undefined]] as const) for (const renewals of [true, false]) {
    const period = resolveRange({ range, per }, site.timezone, end), expected = plainly(rows, period.from, period.to, renewals), { aside, ...parts } = expected, { payments, ...amounts } = parts;
    const totals = await moneyTotals(site, period, {}, "first", renewals), came = await outcomes(site, period, { by: ["channel"], renewals }), report = await moneyReport(site, period, { renewals }), sources = await sourceReport(site, period, { renewals });
    const only = (from: object) => Object.fromEntries(Object.entries(from).flatMap(([key, value]) => (key in parts ? [[key, cents(value as number)]] : [])));
    expect(only(totals)).toEqual(parts); expect(cents(totals.aside)).toBe(aside); expect(only(came.totals)).toEqual(parts); expect(only(report.totals)).toEqual(parts);
    expect([cents(sources.totals.revenue), sources.totals.payments]).toEqual([amounts.revenue, payments]);
    expect(cents(PARTS.reduce((sum, part) => sum + totals[part], 0))).toBe(amounts.revenue);
    for (const points of [came.points, report.series]) expect(only(Object.fromEntries(Object.keys(parts).map(key => [key, points.reduce((sum, point) => sum + (point as any)[key], 0)])))).toEqual(parts);
    // Who paid and who became a customer is the same with and without renewals.
    const all = await moneyTotals(site, period); expect([totals.payers, totals.customers]).toEqual([all.payers, all.customers]);
  }
});

it("takes a refund off the payment that it is for", async () => {
  const site = await makeSite(), day = (n: number) => new Date(Date.UTC(2026, 5, n, 9)), range = resolveRange({ range: "30d" }, site.timezone, new Date("2026-06-28T12:00:00Z"));
  for (const id of ["a", "b", "c"]) await insert("accounts", { site_id: "s1", id });
  const paid = (account_id: string | null, n: number, revenue: number, reason: string | null = null): Paid => ({ account_id, ts: day(n), revenue, reason });
  await store([
    // One renewal went back, and the provider says so. The first payment stays.
    paid("a", 2, 100, "new"), paid("a", 9, 100, "renewal"), paid("a", 10, -100, "renewal"),
    // Nobody says what these were. More went back than came, and later something of the second one.
    paid("b", 3, 40), paid("b", 4, -50), paid("b", 12, 60), paid("b", 13, -10),
    // Went back before it came, and something of nobody.
    paid("c", 5, -7), paid("c", 6, 20), paid(null, 7, 500),
  ]);
  expect(await moneyTotals(site, range)).toMatchObject({ revenue: 653, fresh: 160, renewed: 100, changed: 0, other: 560, repeat: 660, refunds: -167, payments: 6, unlinked: 500, aside: 0, payers: 3 });
  expect(await moneyTotals(site, range, {}, "first", false)).toMatchObject({ revenue: 110, fresh: 160, renewed: 0, other: 0, repeat: 0, refunds: -50, payments: 3, unlinked: 0, aside: 500, payers: 3, customers: 3 });
});

it("tells programs the same: parts, a series, single payments, and all of it without renewals", async () => {
  const site = await makeSite(), ago = (days: number) => new Date(Date.now() - days * 86_400_000), run = (name: string, args: object = {}) => reportByName(name)!.run(site, args) as Promise<any>;
  for (const id of ["a", "b"]) { await insert("accounts", { site_id: "s1", id, channel: "Email", utm_source: "news", created_at: ago(20) }); await insert("events", { site_id: "s1", ts: ago(20), name: "signup", source: "server", account_id: id }); }
  await store([["a", 19, 100, "new"], ["a", 9, 100, "renewal"], ["a", 5, 150, "change"], ["a", 4, -30, "renewal"], ["b", 8, 40, null], ["b", 3, 25, null]].map(([account_id, days, revenue, reason]) => ({ account_id, ts: ago(days as number), revenue, reason }) as Paid));
  const all = await run("get_revenue"), first = await run("get_revenue", { renewals: false }), weekly = await run("get_revenue", { per: "week" });
  expect(all.totals).toMatchObject({ revenue: 385, fresh: 140, repeat: 275, renewals: 100, upgrades: 150, otherPayments: 25, refunds: -30, payments: 5, customers: 2 }); expect(all.totals).not.toHaveProperty("renewed");
  expect(first.totals).toMatchObject({ revenue: 140, fresh: 140, repeat: 0, refunds: 0, payments: 2, customers: 2, leftOutUnlinked: 0 });
  for (const { totals, series } of [all, first, weekly]) for (const key of ["revenue", "renewals", "upgrades", "refunds", "payments"]) expect(series.reduce((sum: number, point: any) => sum + point[key], 0), key).toBe(totals[key]);
  expect([weekly.per, weekly.series.length < all.series.length]).toEqual(["week", true]);
  expect((await run("get_overview", { renewals: false })).results).toMatchObject({ revenue: 140, firstPayments: 140, laterPayments: 0, renewals: 0 }); expect((await run("get_sources", { renewals: false })).rows.reduce((sum: number, row: any) => sum + row.revenue, 0)).toBe(140); expect((await run("get_breakdown", { by: "channel", renewals: false })).rows.reduce((sum: number, row: any) => sum + row.revenue, 0)).toBe(140);
  // Two steps at the time, and none twice.
  const one = await run("get_payments", { limit: 4 }), two = await run("get_payments", { limit: 4, after: one.next }); expect([...one.payments, ...two.payments].map((row: any) => [row.what, row.amount])).toEqual([["other", 25], ["refund", -30], ["upgrade", 150], ["new", 40], ["renewal", 100], ["new", 100]]); expect(two.next).toBeNull();
  expect(one.payments[0]).toMatchObject({ account: "b", channel: "Email", source: "news", visitKnown: false }); expect((await run("get_payments", { for: "renewals" })).payments).toHaveLength(1);
  await expect(run("get_payments", { for: "gifts" })).rejects.toThrow("for must be one of"); await expect(run("get_payments", { after: "x" })).rejects.toThrow("after must be");
  const funnel = { steps: [{ event: "signup" }, { event: "invoice_paid" }], window_hours: 24 * 30 }, whole = await run("run_funnel", funnel), fresh = await run("run_funnel", { ...funnel, renewals: false });
  expect([whole.steps[0].revenue, fresh.steps[0].revenue]).toEqual([385, 140]); expect(fresh.steps.map((step: any) => step.count)).toEqual(whole.steps.map((step: any) => step.count));
});

it("says what a customer of one source is worth only from ten customers on, of whom five left", () => {
  const month = 30.436875 * 86_400_000, row = (paying: number, left: number) => ({ ...figuresOf([], 0, month), closing: paying * 20, payers: paying, openingPayers: paying, months: paying, moves: { ...figuresOf([], 0, month).moves, lost: { payers: left, monthly: 0 } } });
  expect([valueIn(row(9, 6)), valueIn(row(20, 4))]).toEqual([null, null]); expect(valueIn(row(20, 5))).toBeCloseTo(80);
});
