import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, from, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { aimEvent, goalIn, mainResult, readAim, resultsOf } from "../lib/aim.ts";
import { siteById } from "../lib/core/sites.ts";
import { recordBrowserHit, recordServerEvents } from "../lib/ingest/record.ts";
import { reports } from "../lib/reports/registry.ts";
import { setupState } from "../lib/setup.ts";

const signedIn = vi.hoisted(() => ({ now: true, id: "" }));
vi.mock("../lib/auth/session.ts", () => ({ currentMember: async () => (signedIn.now ? { id: signedIn.id, role: "viewer" } : null) }));
const { GET } = await import("../app/api/app/[site]/breakdown/route.ts"), { GET: download } = await import("../app/api/app/[site]/export/route.ts");

beforeEach(async () => { signedIn.now = true; await reset(); signedIn.id = (await makeMember("viewer@example.com", "viewer")).id; });
afterAll(stop);
const DAY = 86_400_000, ago = (days: number) => new Date(Date.now() - days * DAY), all = { account: true, lead: "somebody", paid: true, recurring: true }, keys = (results: { key: string }[]) => results.map(result => result.key);
const asked = async (query: string) => { const response = await GET(new Request(`http://localhost/api/app/s1/breakdown?${query}`), { params: Promise.resolve({ site: "s1" }) }); return response.ok ? ((await response.json()) as any[]) : response.status; };
const file = async (query: string) => (await (await download(new Request(`http://localhost/api/app/s1/export?report=breakdown&${query}`), { params: Promise.resolve({ site: "s1" }) })).text()).replace(/^\uFEFF/, "").trim().split(/\r?\n/);

/** Two came from a newsletter and one from a search. One of the first two signed up and paid, and came back over a search. */
async function shop() {
  const site = await makeSite(), visit = (vid: string, days: number, extra: Record<string, unknown> = {}, page = "/") => recordBrowserHit(site, { n: "$pageview", u: `https://x.se${page}`, vid: vid.padEnd(20, "x"), ...extra }, from(), ago(days));
  await visit("anna", 9, { us: "news", um: "email" }); await visit("anna", 8.99, { aid: "a", uid: "u" }, "/welcome"); await visit("bo", 7, { us: "news", um: "email" });
  await visit("cy", 6, { r: "https://www.google.com" }); await recordBrowserHit(site, { n: "demo", u: "https://x.se/", vid: "cy".padEnd(20, "x") }, from(), ago(5.99));
  await visit("anna", 3, { r: "https://www.google.com", aid: "a", uid: "u" });
  await recordServerEvents(site, [{ event: "signup_completed", accountId: "a", timestamp: ago(8.98).toISOString() }, { event: "paid", accountId: "a", revenue: 500, timestamp: ago(4).toISOString() }, { event: "paid", accountId: "a", revenue: 120, timestamp: ago(1).toISOString() }, { event: "refund", accountId: "a", revenue: -20, timestamp: ago(1).toISOString() }]);
  return site;
}

describe("the main figure of a site", () => {
  it("is only ever something that can be shown", () => {
    expect(["revenue", "recurring", "customers", "signups", "leads", "event:demo"].map(readAim)).toEqual(["revenue", "recurring", "customers", "signups", "leads", "event:demo"]);
    for (const wrong of ["auto", "", "event:", "goals", "toString", "visitors", `event:${"x".repeat(200)}`, null, undefined, 3, ["revenue"]]) expect([wrong, readAim(wrong)]).toEqual([wrong, null]);
    expect([aimEvent("event:demo"), aimEvent("event:"), aimEvent("revenue"), aimEvent(null)]).toEqual(["demo", null, null, null]);
  });
  it("is what was chosen, and otherwise what is closest to money", () => {
    const main = (has: object, aim: string | null = null, goal: string | null = aimEvent(aim)) => mainResult(resultsOf({ account: false, lead: null, paid: false, recurring: false, ...has }, "teams", goal), aim);
    expect([main(all), main({ ...all, paid: false }), main({ account: true, lead: true }), main({ lead: true }), main({}, null, "demo"), main({})]).toEqual(["revenue", "recurring", "signups", "leads", "goals", null]);
    expect([main(all, "leads"), main(all, "customers"), main(all, "event:demo")]).toEqual(["leads", "customers", "goals"]);
    // Set to something that has never happened, or to an event that the address took away.
    expect([main({ account: true }, "revenue"), main(all, "event:demo", null)]).toEqual(["signups", "revenue"]);
  });
  it("leaves out what can only be zero", () => {
    const some = { account: false, lead: null, paid: false, recurring: false };
    expect(keys(resultsOf(all, "teams", "demo"))).toEqual(["goals", "leads", "signups", "customers", "recurring", "revenue"]);
    expect([keys(resultsOf(some, "teams", null)), keys(resultsOf({ ...some, paid: true }, "teams", null)), keys(resultsOf({ ...some, recurring: true }, "teams", null)), keys(resultsOf({ ...some, account: true }, "teams", null))]).toEqual([[], ["customers", "revenue"], ["customers", "recurring"], ["signups"]]);
    expect(resultsOf(all, "teams", "demo_booked").map(result => result.label)).toEqual(["Demo booked", "Leads", "New teams", "New paying", "New recurring", "Revenue"]);
  });
  it("knows which event is counted", () => {
    expect([goalIn(undefined, null), goalIn(undefined, "event:demo"), goalIn("", "event:demo"), goalIn("none", "event:demo"), goalIn("call", "event:demo"), goalIn("call", "revenue"), goalIn(undefined, "revenue")]).toEqual([null, "demo", "demo", null, "call", "call", null]);
  });
  it("tells money that was paid from money that is only promised", async () => {
    const site = await makeSite();
    await sql("insert into frondsight.subscriptions (site_id, id, source, account_id, plan, status, currency, monthly, started_at) values ('s1', 'one', 'server', 'a', 'Pro', 'active', 'SEK', 100, now())");
    await recordServerEvents(site, [{ event: "signup_completed", accountId: "a" }]);
    expect(await setupState(site)).toMatchObject({ paid: false, recurring: true, money: true });
    await recordServerEvents(site, [{ event: "paid", accountId: "a", revenue: 5 }]);
    expect(await setupState(site)).toMatchObject({ paid: true, recurring: true, money: true });
    await sql("delete from frondsight.subscriptions");
    expect(await setupState(site)).toMatchObject({ paid: true, recurring: false, money: true });
  });
});

describe("a list of the overview", () => {
  it("says what its rows brought only when it is asked", async () => {
    await shop();
    const plain = (await asked("by=channel")) as any[];
    expect(plain.map(row => [row.value, row.visitors])).toEqual([["Organic search", 2], ["Email", 2]].sort((a, b) => (plain[0].value === b[0] ? 1 : -1))); expect(plain.some(row => "brought" in row)).toBe(false);
    const rows = Object.fromEntries(((await asked("by=channel&results=1&goal=demo")) as any[]).map(row => [row.value, row.brought]));
    expect(rows).toMatchObject({ Email: { signups: 1, customers: 1, revenue: 600, goals: 0 }, "Organic search": { signups: 0, customers: 0, revenue: 0, goals: 1 } });
    // Of the pages, both that were seen in the visit that brought it.
    expect(((await asked("by=page&results=1")) as any[]).map(row => [row.value, row.visitors, row.brought.revenue]).sort()).toEqual([["/", 3, 600], ["/welcome", 1, 600]]);
  });
  it("counts the event the site is set to, unless the address says otherwise", async () => {
    await shop(); await sql("update frondsight.sites set aim = 'event:demo'"); await siteById("s1", true);
    const goals = async (query: string) => ((await asked(`by=channel&results=1${query}`)) as any[]).reduce((sum, row) => sum + row.brought.goals, 0);
    expect([await goals(""), await goals("&goal=none"), await goals("&goal=paid"), await goals("&goal=nothing")]).toEqual([1, 0, 1, 0]);
  });
  it("is narrowed by the filters of the page and closed to strangers", async () => {
    await shop();
    expect(((await asked("by=country&results=1&channel=Email")) as any[])[0]).toMatchObject({ visitors: 2, brought: { revenue: 600 } });
    expect(((await asked("by=country&results=1&channel.not=Email")) as any[])[0]).toMatchObject({ visitors: 2, brought: { revenue: 0 } });
    signedIn.now = false; expect(await asked("by=channel")).toBe(401);
  });
  it("can be taken along whole", async () => {
    await shop();
    expect((await file("by=channel&range=30d")).sort()).toEqual(["Channel,Visitors,Leads,New accounts,New paying,Payments,Revenue SEK", "Email,2,0,1,1,2,600", "Organic search,2,0,0,0,0,0"]);
    expect((await file("by=page&range=30d&goal=demo")).sort()).toEqual(["/,3,4,0,1,1,1,2,600", "/welcome,1,1,0,0,1,1,2,600", "Page,Visitors,Views,Leads,demo,New accounts,New paying,Payments,Revenue SEK"]);
    expect((await file("by=event&range=30d"))[0]).toBe("Event,Visitors,Times,Leads,New accounts,New paying,Payments,Revenue SEK");
  });
});

it("tells an assistant what visits brought, like the page does", async () => {
  const site = await shop(), run = (name: string, args: Record<string, unknown> = {}) => reports.find(report => report.name === name)!.run(site, args) as Promise<any>;
  const overview = await run("get_overview", { goal: "demo" });
  expect(overview.results).toEqual({ leads: 0, signups: 1, customers: 1, recurring: 0, revenue: 600, refunds: -20, goals: 1, firstPayments: 500, laterPayments: 120, renewals: 0, upgrades: 0, otherPayments: 120, payments: 2, conversionRate: .3333, signupRate: .3333, goalRate: .3333, revenuePerVisitor: 200 });
  expect(overview.resultsBefore).toMatchObject({ signups: 0, revenue: 0, goals: 0 });
  expect(overview.series.reduce((sum: number, point: any) => sum + point.revenue, 0)).toBe(600); expect(overview.series.every((point: any) => "visitors" in point && "goals" in point && "firstPayments" in point)).toBe(true);
  const plain = await run("get_overview", { versus: "none", filters: { channel: "Organic search" } }); expect(plain.results).toMatchObject({ signups: 0, revenue: 0 }); expect([Object.hasOwn(plain.results, "goals"), Object.hasOwn(plain, "resultsBefore")]).toEqual([false, false]);
  // The visit that came last before the payment is the one from the newsletter as well, so only the credit for the signup could move.
  const rows = (await run("get_breakdown", { by: "channel", goal: "demo" })).rows; expect(Object.fromEntries(rows.map((row: any) => [row.value, [row.visitors, row.revenue, row.goals]]))).toEqual({ Email: [2, 600, 0], "Organic search": [2, 0, 1] });
  expect(rows.every((row: any) => typeof row.share === "number" && !("brought" in row))).toBe(true); expect(Object.hasOwn((await run("get_breakdown", { by: "channel" })).rows[0], "goals")).toBe(false);
  await expect(run("get_breakdown", { by: "channel", credit: "all" })).rejects.toThrow("credit must be one of"); await expect(run("get_overview", { credit: "all" })).rejects.toThrow("credit must be one of");
  expect(admin).toBeTruthy();
});
