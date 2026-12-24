import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { signedIn } from "./signed-in.ts";
import { insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { GET as file } from "../app/api/app/[site]/export/route.ts";
import { GET as list } from "../app/api/app/[site]/breakdown/route.ts";
import { moneyTotals } from "../lib/query/attribution.ts";
import { outcomes, ratedOf } from "../lib/query/outcomes.ts";
import { resolveRange, slotsOf, type Bucket } from "../lib/query/range.ts";
import { reportByName } from "../lib/reports/registry.ts";

beforeEach(reset);
afterAll(stop);
const DAY = 86_400_000, cents = (value: number) => Math.round(value * 100) / 100;
const pay = (account_id: string | null, ts: Date, revenue: number, props: Record<string, unknown> = {}, more: Record<string, unknown> = {}) => insert("events", { site_id: "s1", ts, name: revenue < 0 ? "refund" : "checkout_paid", source: "polar", account_id, revenue, currency: "SEK", props: JSON.stringify(props), ...more });

describe("without renewals", () => {
  it("takes what went back off the payment that it names, and not off the latest one", async () => {
    const site = await makeSite(), day = (n: number) => new Date(Date.UTC(2026, 5, n, 9)), range = resolveRange({ range: "30d" }, site.timezone, new Date("2026-06-28T12:00:00Z")), first = async () => { const { revenue, refunds, fresh } = await moneyTotals(site, range, {}, "first", false); return [fresh, refunds, revenue]; };
    for (const id of ["a", "b", "c"]) await insert("accounts", { site_id: "s1", id });
    await pay("a", day(1), 100, { payment: "p1" }); await pay("a", day(3), 40, { payment: "p2" }); await pay("a", day(5), -100, { payment: "p1" });
    expect(await first()).toEqual([100, -100, 0]);
    await pay("b", day(1), 70, { payment: "q1" }); await pay("b", day(3), 30, { payment: "q2" }); await pay("b", day(5), -30, { payment: "q2" });
    expect(await first()).toEqual([170, -100, 70]);
    // Both at once would count twice, and a refund whose payment is not here goes by the one before it.
    await pay("b", day(6), -5, { payment: "gone" }); expect(await first()).toEqual([170, -100, 70]);
    await pay("c", day(2), 60, { payment: "r1" }); await pay("c", day(6), -10, { payment: "gone, too" }); expect(await first()).toEqual([230, -110, 120]);
  });
});

it("says without renewals what nobody is linked to, in every report that leaves it out", async () => {
  const site = await makeSite(), run = (name: string, args: object = {}) => reportByName(name)!.run(site, { renewals: false, ...args }) as Promise<any>; await insert("accounts", { site_id: "s1", id: "a" });
  await pay("a", new Date(Date.now() - 2 * DAY), 50); await pay(null, new Date(Date.now() - DAY), 30); await pay(null, new Date(Date.now() - DAY), 9, { reason: "new" }); await pay(null, new Date(Date.now() - DAY), -4);
  // A renewal of somebody who is known is left out because it is one, and not because nobody knows whose it is.
  await pay("a", new Date(Date.now() - DAY), 500, { reason: "renewal" });
  for (const [name, of] of [["get_overview", (a: any) => [a.results.revenue, a.leftOutUnlinked]], ["get_sources", (a: any) => [a.totals.revenue, a.leftOutUnlinked]], ["get_revenue", (a: any) => [a.totals.revenue, a.totals.leftOutUnlinked]]] as const) {
    expect(of(await run(name)), name).toEqual([59, 26]); expect(JSON.stringify(await run(name, { renewals: true }))).not.toContain("leftOut");
    // Only a filter that needs a visit leaves them out before.
    expect(of(await run(name, { filters: { "channel.not": "Email" } })), name).toEqual([59, 26]); expect(of(await run(name, { filters: { channel: "Email" } })), name).toEqual([0, 0]);
  }
});

it("puts an amount on the day of the zone that a program asked for", async () => {
  const site = await makeSite("s1", { timezone: "UTC" }), late = new Date(Date.now() - 3 * DAY), days = async (name: string, timezone: string) => ((await reportByName(name)!.run(site, { range: "7d", per: "day", timezone })) as any).series.filter((point: any) => point.revenue).map((point: any) => point.at.slice(0, 10)); late.setUTCHours(20, 0, 0, 0);
  await insert("accounts", { site_id: "s1", id: "a" }); await pay("a", late, 77);
  for (const name of ["get_overview", "get_revenue"]) { expect(await days(name, "UTC"), name).toEqual([late.toISOString().slice(0, 10)]); expect(await days(name, "Asia/Tokyo"), name).toEqual([new Date(+late + DAY).toISOString().slice(0, 10)]); }
});

describe("rates from the first visit on", () => {
  it.each([["7d", "hour"], ["30d", "day"], ["90d", "week"], ["12m", "month"], ["all", undefined], ["month", "week"]] as const)("belong to the same points as the rest, %s by %s", async (key, per) => {
    const site = await makeSite("s1", { timezone: "Europe/Stockholm" }), now = new Date("2026-04-02T10:30:00Z");
    await insert("accounts", { site_id: "s1", id: "a" });
    for (let i = 0; i < 380; i++) await pay("a", new Date(+now - i * DAY * .97), 10 + i, { reason: "renewal" });
    // The night when the clocks change, the middle of a week and of a month, an hour that has begun.
    for (const since of ["2026-03-29T00:30:00Z", "2026-03-28T23:00:00Z", "2026-03-31T10:59:59Z", "2026-04-02T10:00:00Z"].map(at => new Date(at))) {
      await sql("truncate frondsight.sessions cascade"); await insert("sessions", { id: "00000000-0000-4000-8000-000000000001", site_id: "s1", visitor_id: "v", started_at: since, last_at: since });
      const range = resolveRange({ range: key, per: per as Bucket | undefined }, site.timezone, now, new Date(+now - 380 * DAY)), came = await outcomes(site, range), part = (await ratedOf(site, range, {}, came))!, slots = slotsOf(range, site.timezone);
      if (since <= range.from) { expect(part).toBeNull(); continue; }
      const [{ sum }] = await sql<{ sum: number }>("select coalesce(sum(revenue), 0)::float8 as sum from frondsight.events where ts >= $1 and ts < $2", [since, range.to]);
      expect(part.totals.revenue).toBeCloseTo(sum); expect(part.points).toHaveLength(came.points.length); expect(part.points.reduce((all, point) => all + point.revenue, 0)).toBeCloseTo(sum);
      slots.forEach(({ start }, i) => { const end = slots[i + 1]?.start ?? +range.to; if (start >= +since) expect(part.points[i], `${key} ${i}`).toEqual(came.points[i]); else if (end <= +since) expect(part.points[i].revenue).toBe(0); });
    }
  });
});

describe("get_payments", () => {
  it("says of each payment what the sums say, also of somebody who has no account", async () => {
    const site = await makeSite(), at = (days: number) => new Date(Date.now() - days * DAY), run = (args: object = {}) => reportByName("get_payments")!.run(site, args) as Promise<any>;
    await insert("accounts", { site_id: "s1", id: "a" }); await insert("accounts", { site_id: "s1", id: "out", excluded: true });
    // The first one of `a` was long before the period, and one in another currency was none here.
    await pay("a", at(200), 5); await pay("a", at(9), 6); await pay("a", at(8), 7, { reason: "change" }); await pay("a", at(7), -1); await pay("out", at(6), 9); await pay(null, at(5), 8);
    await pay(null, at(4), 11, {}, { user_id: "u" }); await pay(null, at(3), 12, {}, { user_id: "u" }); await pay("a", at(2), 1, {}, { currency: "USD" }); await pay(null, at(1.5), 3, { reason: "__proto__" });
    // They signed in with the account before and after: it is somebody else than the one without.
    await pay("a", at(4.5), 2, {}, { user_id: "u" }); await pay("a", at(1), 13, {}, { user_id: "u" });
    await insert("accounts", { site_id: "s1", id: "z" }); await pay("z", at(20), 5, {}, { currency: "USD" }); await pay("z", at(10), 14);
    const { payments } = await run(), sums = (await (reportByName("get_revenue")!.run(site, {}) as Promise<any>)).totals;
    expect(payments.map((row: any) => [row.amount, row.what])).toEqual([[13, "other"], [3, "other"], [12, "other"], [11, "new"], [2, "other"], [8, "other"], [-1, "refund"], [7, "upgrade"], [6, "other"], [14, "new"]]);
    for (const [what, sum] of [["new", sums.fresh], ["upgrade", sums.upgrades], ["other", sums.otherPayments], ["refund", sums.refunds]]) expect(payments.reduce((all: number, row: any) => all + (row.what === what ? row.amount : 0), 0), what).toBe(sum);
    expect((await run({ for: "other", limit: 2 })).payments.map((row: any) => row.amount)).toEqual([13, 3]);
  });

  it("goes through all of them once, also when many came in the same second, and says nothing about another site", async () => {
    const site = await makeSite(), ts = new Date(Date.now() - DAY); await insert("accounts", { site_id: "s1", id: "a" });
    for (let i = 0; i < 7; i++) await pay("a", ts, i + 1);
    const run = (args: object) => reportByName("get_payments")!.run(site, args) as Promise<any>, seen: string[] = [];
    for (let after: string | undefined, n = 0; n < 9; n++) { const { payments, next } = await run({ limit: 2, ...(after ? { after } : {}) }); seen.push(...payments.map((row: any) => row.id)); if (!next) break; after = next; }
    expect([seen.length, new Set(seen).size]).toEqual([7, 7]);
    await makeSite("s2"); const other = await insert("events", { site_id: "s2", ts: new Date(), name: "x", source: "server", revenue: 1, currency: "SEK" });
    // Whether the number of an event belongs to somebody else is nothing that an answer may tell.
    for (const after of [String(other.id), "987654321", "99999999999999999999", "-1", "1.5", "x"]) await expect(run({ after }), after).rejects.toThrow("after must be");
    for (const limit of [0, -3, 1e9, "x"]) await expect(run({ limit }), String(limit)).rejects.toThrow("limit must be a whole number from 1 to 1,000.");
  });
});

/** Twelve customers over three channels, with every kind of payment, refunds, and money of nobody. */
async function shop() {
  const site = await makeSite(), now = Date.now(), channels = ["Email", "Direct", "Organic search"];
  for (let i = 0; i < 12; i++) {
    const id = `a${i}`, at = new Date(now - (25 - i) * DAY); await insert("accounts", { site_id: "s1", id, created_at: at, channel: channels[i % 3] });
    for (let n = 0; n < 1 + i % 3; n++) await insert("sessions", { id: `00000000-0000-4000-8000-${String(i * 10 + n).padStart(12, "0")}`, site_id: "s1", visitor_id: `v${i}`, account_id: id, started_at: new Date(+at + n * DAY / 4), last_at: new Date(+at + n * DAY / 4), pageviews: 2, channel: channels[(i + n) % 3] });
    for (let n = 0; n < 4; n++) await pay(id, new Date(+at + (n + 1) * DAY), 10 * (i + 1) + n / 4, { payment: `${id}/${n}`, reason: ["new", "renewal", "change", null][n] });
    if (i % 4 === 0) await pay(id, new Date(+at + 6 * DAY), -5, { payment: `${id}/0` });
  }
  await pay(null, new Date(now - 3 * DAY), 77);
  return site;
}
it("says the same amount in every place, whatever is asked", async () => {
  const site = await shop(), run = (name: string, args: object) => reportByName(name)!.run(site, args) as Promise<any>;
  for (const renewals of [true, false]) for (const filters of [{}, { channel: "Email" }, { "channel.not": "Email" }, { country: "SE" }]) for (const credit of ["first", "linear"] as const) {
    const args = { range: "30d", renewals, credit, ...(Object.keys(filters).length ? { filters } : {}) }, told = async (name: string, more: object, of: (answer: any) => number) => cents(of(await run(name, { ...args, ...more })));
    const sums = { overview: await told("get_overview", {}, a => a.results.revenue), revenue: await told("get_revenue", {}, a => a.totals.revenue), rows: await told("get_revenue", {}, a => a.rows.reduce((sum: number, row: any) => sum + row.revenue, 0)), sources: await told("get_sources", {}, a => a.rows.reduce((sum: number, row: any) => sum + row.revenue, 0)), breakdown: await told("get_breakdown", { by: "channel" }, a => a.rows.reduce((sum: number, row: any) => sum + (row.revenue ?? 0), 0)) };
    expect(new Set(Object.values(sums)).size, JSON.stringify([args, sums])).toBe(1);
    // Each point is rounded to the cent on its own.
    expect(Math.abs(await told("get_revenue", {}, a => a.series.reduce((sum: number, row: any) => sum + row.revenue, 0)) - sums.revenue)).toBeLessThan(.2);
  }
});

it("says it in files and lists as well, and takes nothing for an answer that is none", async () => {
  await shop(); const viewer = await signedIn(await makeMember("vic@example.com", "viewer"));
  const table = async (query: string) => { const response = await viewer.ask(file, `/api/app/s1/export?${query}`, { site: "s1" }), [head, ...rows] = (await response.text()).replace(/^\uFEFF/, "").trim().split(/\r?\n/).map((line: string) => line.split(/,(?! )/)); return { status: response.status, sum: (name: string) => { const at = head.indexOf(name); expect(at, name).toBeGreaterThan(-1); return cents(rows.reduce((all: number, row: string[]) => all + Number(row[at]), 0)); } }; };
  for (const more of ["", "&renewals=without", "&renewals=without&channel=Email", "&credit=linear", "&renewals=0", "&renewals=__proto__"]) {
    const [revenue, sources, breakdown] = await Promise.all(["report=revenue", "report=sources", "report=breakdown&by=channel"].map(name => table(`${name}${more}`))), parts = ["New SEK", "Renewals SEK", "Upgrades SEK", "Other payments SEK", "Refunds SEK"].map(revenue.sum), all = revenue.sum("Revenue SEK");
    expect(cents(parts.reduce((sum, part) => sum + part, 0)), more).toBeCloseTo(all, 1); expect([sources, breakdown].map(({ sum }) => sum("Revenue SEK")), more).toEqual([all, all]);
    if (more.includes("without")) expect(parts.slice(1, 4)).toEqual([0, 0, 0]); else for (const part of parts) expect(part).not.toBe(0);
  }
  const shown = async (more: string) => (await (await viewer.ask(list, `/api/app/s1/breakdown?by=channel&results=1${more}`, { site: "s1" })).json()).reduce((sum: number, row: any) => sum + row.brought.revenue, 0);
  expect(cents(await shown("&renewals=without"))).toBe((await table("report=revenue&renewals=without")).sum("Revenue SEK")); expect(cents(await shown(""))).toBe((await table("report=revenue")).sum("Revenue SEK"));
  // Somebody of another workspace learns as little as about a site that is not there.
  await makeSite("s2"); const other = await signedIn(await makeMember("eve@example.com", "viewer", undefined, ["s2"]));
  for (const site of ["s1", "nothing"]) for (const [route, path] of [[file, "export?report=revenue"], [list, "breakdown?by=channel"]] as const) expect((await other.ask(route, `/api/app/${site}/${path}`, { site })).status, `${site} ${path}`).toBe(404);
});
