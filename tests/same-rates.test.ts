/** A rate has one value, wherever it stands: on the overview, on Sources, Revenue and Buyers, on a shared page and in a mail. */
import { afterAll, beforeEach, expect, it } from "vitest";
import { signedIn } from "./signed-in.ts";
import { at, insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import Buyers from "../app/[site]/buyers/page.tsx";
import { summaryOf } from "../lib/alerts/summary.ts";
import { siteById } from "../lib/core/sites.ts";
import { periodOf } from "../lib/query/period.ts";
import { reportByName } from "../lib/reports/registry.ts";
import { sharedBuyers } from "../lib/share/buyers.ts";
import { shareView } from "../lib/share/view.ts";

beforeEach(reset);
afterAll(stop);
const WEEK = { from: "2026-12-14", to: "2026-12-20" }, MONDAY = at("2026-12-21T09:00:00Z");

/** The script came on a Thursday. Two customers had paid before that, and of the four visitors since then one did. */
async function shop() {
  await makeSite("s1", { currency: "EUR", timezone: "UTC" });
  for (const id of ["old1", "old2", "new"]) await insert("accounts", { site_id: "s1", id, created_at: at(id === "new" ? "2026-12-18T10:00:00Z" : "2026-11-02T10:00:00Z") });
  for (let i = 0; i < 4; i++) {
    const [{ id }] = await sql<{ id: string }>("insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, pageviews, channel, account_id) values (gen_random_uuid(), 's1', $1, $2, $2, 1, 'Email', $3) returning id", [`v${i}`, `2026-12-${17 + (i % 3)}T10:00:00Z`, i === 1 ? "new" : null]);
    await insert("events", { site_id: "s1", session_id: id, visitor_id: `v${i}`, account_id: i === 1 ? "new" : null, ts: at(`2026-12-${17 + (i % 3)}T10:00:00Z`), name: "$pageview", path: "/", source: "browser" });
  }
  for (const [id, day, revenue] of [["old1", 14, 500], ["old2", 15, 300], ["new", 18, 40]] as const) await insert("events", { site_id: "s1", account_id: id, ts: at(`2026-12-${day}T12:00:00Z`), name: "payment", source: "server", revenue, currency: "EUR", dedupe_key: id });
  return (await siteById("s1", true))!;
}

it("counts what was sold before the first visit nowhere against the visitors", async () => {
  const site = await shop(), run = (name: string, args: Record<string, unknown> = {}) => reportByName(name)!.run(site, { ...WEEK, ...args }) as Promise<any>, since = at("2026-12-17T10:00:00Z"), rates = { conversionRate: .25, revenuePerVisitor: 10 };
  const [overview, sources, revenue, buyers] = await Promise.all([run("get_overview"), run("get_sources"), run("get_revenue"), run("get_buyers", { parts: "where" })]);
  expect(overview.results).toMatchObject({ customers: 3, revenue: 840, ...rates }); expect(sources.totals).toMatchObject({ customers: 3, revenue: 840, ...rates }); expect(revenue.totals).toMatchObject({ customers: 3, revenue: 840, ...rates });
  expect(buyers).toMatchObject({ customers: 3, revenue: 840, where: { percentPaidOfAll: 25 } });
  expect([overview, sources, revenue, buyers.where].map(answer => new Date(answer.ratesSince))).toEqual([since, since, since, since]);
  // A period that begins after the first visit counts whole, and says nothing.
  expect(await run("get_sources", { from: "2026-12-18" })).not.toHaveProperty("ratesSince");
  const text = String(await (await signedIn(await makeMember())).show(Buyers as any, { site: "s1" }, WEEK)).replaceAll("<!-- -->", "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  expect(text).toMatch(/New customers 3 25(\.0)?% of visitors since 17 Dec/); expect(text).toMatch(/Per visitor EUR 10 Since 17 Dec/);
  expect((await sharedBuyers({ id: "x", site, viewer: shareView(["web", "money", "buyers"]), shows: ["web", "money", "buyers"] } as any, await periodOf(site, WEEK), "channel")).usual).toBe(.25);
});

it("has the rates of the overview in the mail about the week in which the script came", async () => {
  const site = await shop(), { message, facts } = await summaryOf(site, "week", MONDAY), said = JSON.stringify(message);
  expect(facts.figures).toMatchObject({ customers: { now: 3 }, revenue: { now: 840 }, perVisitor: { now: 10, before: null }, conversion: { now: .25, before: null } });
  expect(said).toContain("EUR 10 in revenue per visitor since 17 Dec"); expect(said).toMatch(/25(\.0)?% of visitors since 17 Dec became paying/);
});

it("does not round a share of less than one in a hundred to nothing", async () => {
  const site = await makeSite("s1", { currency: "EUR", timezone: "UTC" });
  await sql("insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, pageviews, channel) select gen_random_uuid(), 's1', 'v' || n, '2026-12-14T10:00:00Z', '2026-12-14T10:00:00Z', 1, 'Email' from generate_series(1, 300) n");
  await insert("events", { site_id: "s1", account_id: "one", ts: at("2026-12-14T12:00:00Z"), name: "payment", source: "server", revenue: 30, currency: "EUR", dedupe_key: "one" });
  const answer = (await reportByName("get_revenue")!.run(site, WEEK)) as any;
  expect(answer.totals).toMatchObject({ customers: 1, conversionRate: .0033, revenuePerVisitor: .1 }); expect(answer.series[0]).toMatchObject({ conversionRate: .0033 });
});
