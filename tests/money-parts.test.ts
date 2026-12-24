import { afterAll, beforeEach, expect, it } from "vitest";
import { insert, makeSite, reset, sql, stop } from "./helpers.ts";
import { moneyReport, moneyTotals, sourceReport } from "../lib/query/attribution.ts";
import { revenueOf } from "../lib/query/funnels.ts";
import { outcomes } from "../lib/query/outcomes.ts";
import { resolveRange } from "../lib/query/range.ts";

beforeEach(reset);
afterAll(stop);

interface Paid { account_id: string | null; ts: Date; revenue: number; reason: string | null }
const PARTS = ["fresh", "renewed", "changed", "other", "refunds"] as const, cents = (value: number) => Math.round(value * 100) / 100;
/** The same made-up shop every time. */
function dice(seed: number) { return () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648; }; }
const store = (rows: Paid[]) => sql(`insert into frondsight.events (site_id, ts, name, source, account_id, revenue, currency, props)
  select 's1', * from (select t, case when r < 0 then 'refund' else 'invoice_paid' end, 'server', a, r, 'SEK', case when w is null then '{}'::jsonb else jsonb_build_object('reason', w) end from unnest($1::timestamptz[], $2::text[], $3::numeric[], $4::text[]) x(t, a, r, w)) y`,
  [rows.map(row => row.ts), rows.map(row => row.account_id), rows.map(row => row.revenue), rows.map(row => row.reason)]);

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
    const ofNew = part === "fresh" || (part === "refunds" && (row.reason === "new" || ((row.reason ?? "manual") === "manual" && latest.some(other => partOf(other) === "fresh"))));
    if (!renewals && !ofNew) { if (!row.account_id) sum.aside += row.revenue; continue; }
    sum.revenue += row.revenue; sum[part] += row.revenue; if (row.revenue > 0) sum.payments++;
  }
  return Object.fromEntries(Object.entries(sum).map(([key, value]) => [key, cents(value)]));
}

it("splits thousands of payments as a slow count does, to the cent, over any step and with or without renewals", async () => {
  const site = await makeSite(), next = dice(7), pick = <T>(list: T[]) => list[Math.floor(next() * list.length)], end = new Date("2026-06-30T12:00:00Z"), rows: Paid[] = [];
  for (let i = 0; i < 80; i++) await insert("accounts", { site_id: "s1", id: `a${i}` });
  for (let i = 0; i < 2_500; i++) rows.push({ account_id: next() < .08 ? null : `a${Math.floor(next() * 80)}`, ts: new Date(+end - Math.floor(next() * 200 * 24) * 3_600_000), revenue: cents((next() < .15 ? -1 : 1) * (1 + next() * 300)), reason: pick(["new", "renewal", "renewal", "change", "manual", null, null]) });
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
