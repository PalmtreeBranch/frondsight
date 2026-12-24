import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { from, makeSite, reset, sql, stop } from "./helpers.ts";
import { tx } from "../lib/core/db.ts";
import { recordLeads } from "../lib/ingest/leads.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";
import { saveSubscription } from "../lib/ingest/subscriptions.ts";
import { accountPath, sourceReport, UNKNOWN } from "../lib/query/attribution.ts";
import { accountLeads, leadKeys, leadKinds, leadReport, leadRows, type LeadBy } from "../lib/query/leads.ts";
import { resolveRange } from "../lib/query/range.ts";
import { breakdown, webOverview } from "../lib/query/web.ts";
import { productTotals } from "../lib/query/accounts.ts";
import { weeklyMessage } from "../lib/alerts/weekly.ts";
import { reportByName } from "../lib/reports/registry.ts";

beforeEach(reset);
afterAll(stop);
const DAY = 86_400_000, NOW = Date.now(), ago = (days: number) => new Date(NOW - days * DAY), range = () => resolveRange({ range: "30d" }, "Europe/Stockholm", new Date(NOW));
const seen = (site: any, who: string, days: number, extra = {}) => recordBrowserHit(site, { n: "$pageview", u: "https://x.se/", vid: who.repeat(18), ...extra }, from(), ago(days));
const asked = (site: any, who: string, days: number, kind: string, props = {}, extra = {}) => seen(site, who, days - .001, { n: "lead", u: "https://x.se/demo", p: { ...props, kind }, ...extra });
const paid = (site: any, accountId: string, days: number, revenue: number) => recordServerEvents(site, [{ event: "paid", accountId, revenue, timestamp: ago(days).toISOString() }], new Date(NOW));
const born = (site: any, accountId: string, days: number) => recordIdentify(site, { accountId, accountCreatedAt: ago(days).toISOString() }, ago(days));

/** Five leads: one that pays, one that never said more, a call from an ad that subscribes, an old customer, and a call nobody knows anything about. */
async function story() {
  const site = await makeSite();
  await seen(site, "a", 20, { us: "google", um: "cpc", uc: "brand" }); await asked(site, "a", 20, "Demo request", { size: "5 rooms" });
  await born(site, "org1", 18); await seen(site, "a", 18, { aid: "org1", uid: "u1" }); await paid(site, "org1", 15, 500); await paid(site, "org1", 5, 500);
  await seen(site, "b", 12, { us: "newsletter", um: "email" }); await asked(site, "b", 12, "demo request");
  await recordLeads(site, [{ id: "call1", kind: "Phone call", timestamp: ago(10).getTime(), props: { size: "5 rooms" }, attribution: { utm_source: "meta", utm_medium: "cpc", utm_campaign: "spring" } }], ago(10));
  await born(site, "org2", 8); await recordLeads(site, [{ id: "call1", accountId: "org2", status: "won" }], ago(8));
  await tx(db => saveSubscription(db, "s1", { id: "sub", source: "server", accountId: "org2", plan: "Pro", status: "active", currency: "SEK", monthly: 990, startedAt: ago(6), byDates: true }, ago(6), ago(6)));
  await born(site, "org3", 60); await paid(site, "org3", 50, 80); await recordLeads(site, [{ id: "back", kind: "Callback", accountId: "org3", timestamp: ago(3).getTime() }], ago(3)); await paid(site, "org3", 2, 70);
  await recordLeads(site, [{ id: "call2", kind: "Phone call", timestamp: ago(2).getTime() }], ago(2));
  await born(site, "own", 9); await recordLeads(site, [{ id: "test", kind: "Demo request", accountId: "own", timestamp: ago(4).getTime() }], ago(4)); await sql("update frondsight.accounts set excluded = true where id = 'own'");
  return site;
}
const table = async (site: any, by: LeadBy, more = {}) => Object.fromEntries((await leadReport(site, range(), { by, ...more }, new Date(NOW))).rows.map(row => [row.value, [row.leads, row.accounts, row.customers, row.revenue, row.recurring]]));

describe("what became of leads", () => {
  it("counts each lead once, and what its account did after it", async () => {
    const site = await story(), report = await leadReport(site, range(), {}, new Date(NOW));
    expect(report.totals).toMatchObject({ leads: 5, accounts: 2, customers: 2, revenue: 1000, recurring: 990, already: 1 }); expect(report.totals.days).toBeCloseTo(4.5, 1);
    expect(await table(site, "channel")).toEqual({ "Paid search": [1, 1, 1, 1000, 0], "Paid social": [1, 1, 1, 0, 990], Email: [1, 0, 0, 0, 0], [UNKNOWN]: [2, 0, 0, 0, 0] });
    expect(report.rows.at(-1)!.value).toBe(UNKNOWN); expect(report.points.reduce((sum, point) => sum + point.leads, 0)).toBe(5); expect(report.points.reduce((sum, point) => sum + point.customers, 0)).toBe(2);
    expect(report.points.find(point => point.customers && point.at.startsWith(ago(20).toISOString().slice(0, 8)))).toBeTruthy();
    // The latest first, and each says what it is by now.
    const rows = await leadRows("s1", report.listed);
    expect(rows.map(row => [row.kind, row.channel, row.campaign, row.page, row.accountId, row.status])).toEqual([["Phone call", null, null, null, null, null], ["Callback", null, null, null, "org3", null], ["Phone call", "Paid social", "spring", null, "org2", "won"], ["demo request", "Email", null, "/demo", null, null], ["Demo request", "Paid search", "brand", "/demo", "org1", null]]);
    expect(rows.map(row => { const became = report.became.get(row.id); return became && became !== "already" ? Math.round(became.days) : became ?? null; })).toEqual([null, "already", 4, null, 5]);
  });
  it("can be split by what was asked, how far it got, the page and any detail", async () => {
    const site = await story();
    expect(await table(site, "kind")).toEqual({ demorequest: [2, 1, 1, 1000, 0], phonecall: [2, 1, 1, 0, 990], callback: [1, 0, 0, 0, 0] });
    expect((await leadKinds("s1")).map(({ key, count }) => [key, count])).toEqual([["demorequest", 2], ["phonecall", 2], ["callback", 1]]);
    expect(await table(site, "status")).toEqual({ won: [1, 1, 1, 0, 990], "(none)": [4, 1, 1, 1000, 0] }); expect(await table(site, "page")).toEqual({ "/demo": [2, 1, 1, 1000, 0], "(none)": [3, 1, 1, 0, 990] });
    expect(await table(site, "prop:size")).toEqual({ "5 rooms": [2, 2, 2, 1000, 990], "(none)": [3, 0, 0, 0, 0] }); expect(await leadKeys("s1")).toEqual(["size"]);
    expect(await table(site, "utm_campaign")).toMatchObject({ brand: [1, 1, 1, 1000, 0], spring: [1, 1, 1, 0, 990], "(none)": [1, 0, 0, 0, 0] });
  });
  it("can be narrowed to one kind and to where they came from", async () => {
    const site = await story();
    expect((await leadReport(site, range(), { kind: "phonecall" }, new Date(NOW))).totals).toMatchObject({ leads: 2, customers: 1, recurring: 990, already: 0 });
    const narrow = await leadReport(site, range(), { by: "kind", filters: { channel: "Paid search" } }, new Date(NOW));
    expect(narrow.rows.map(row => [row.value, row.leads])).toEqual([["demorequest", 1]]); expect(narrow.listed).toHaveLength(1);
    expect((await leadReport(site, range(), { filters: { country: "SE" } }, new Date(NOW))).totals.leads).toBe(0);
  });
  it("shares an account between its leads, and between the visits before each of them", async () => {
    const site = await makeSite();
    await seen(site, "a", 20, { us: "news", um: "email" }); await seen(site, "a", 15, { us: "google", um: "cpc" }); await asked(site, "a", 15, "Demo request");
    await seen(site, "a", 10, { us: "meta", um: "cpc" }); await asked(site, "a", 10, "Phone"); await born(site, "org1", 9); await seen(site, "a", 9, { aid: "org1", uid: "u1" }); await paid(site, "org1", 5, 900); await asked(site, "a", 1, "Support", {}, { aid: "org1", uid: "u1" });
    const split = async (model: any) => { const { rows, totals } = await leadReport(site, range(), { model }, new Date(NOW)); expect(totals.already).toBe(1); expect(totals.accounts).toBeCloseTo(1, 9); expect(totals.customers).toBeCloseTo(1, 9); expect(totals.leads).toBeCloseTo(3, 9); expect(totals.revenue).toBeCloseTo(900, 6); return Object.fromEntries(rows.filter(row => row.revenue).map(row => [row.value, Math.round(row.revenue)])); };
    expect(await split("first")).toEqual({ Email: 900 }); expect(await split("last")).toEqual({ "Paid social": 900 });
    // Half to each lead. The first one had two visits before it, the second one three.
    expect(await split("linear")).toEqual({ Email: 375, "Paid search": 375, "Paid social": 150 });
    expect(await table(site, "kind", { model: "linear" })).toEqual({ demorequest: [1, .5, .5, 450, 0], phone: [1, .5, .5, 450, 0], support: [1, 0, 0, 0, 0] });
  });
  it("judges the period before after the same time", async () => {
    const site = await makeSite();
    for (const [i, bought] of [[1, 34], [2, 20]]) { await recordLeads(site, [{ id: i, kind: "Demo", timestamp: ago(40).getTime() }], ago(40)); await born(site, `org${i}`, 39); await recordLeads(site, [{ id: i, accountId: `org${i}` }], ago(39)); await paid(site, `org${i}`, bought, 100); }
    const report = await leadReport(site, range(), {}, new Date(NOW));
    // Both are customers today. Thirty days ago, only one of them was.
    expect(report.previous).toMatchObject({ leads: 2, customers: 1, revenue: 100 }); expect(report.totals.leads).toBe(0); expect(report.points.reduce((sum, point) => sum + (point.before?.leads ?? 0), 0)).toBe(2);
  });
  it("says what a lead cost", async () => {
    const site = await story(), day = ago(10).toISOString().slice(0, 10);
    await sql("insert into frondsight.spend (site_id, first_day, last_day, channel, auto_channel, utm_source, utm_campaign, amount) values ('s1', $1, $1, 'Paid social', 'Paid social', 'meta', 'spring', 400), ('s1', $1, $1, 'Display', 'Display', 'gdn', null, 100)", [day]);
    const { rows, ads } = await leadReport(site, range(), {}, new Date(NOW));
    expect(Object.fromEntries(rows.map(row => [row.value, [row.leads, row.cost]]))).toMatchObject({ "Paid social": [1, 400], "Paid search": [1, 0], Display: [0, 100] }); expect(ads).toEqual({ spent: 500, leads: 1 });
    expect((await leadReport(site, range(), { by: "kind" }, new Date(NOW))).rows[0].cost).toBeNull();
  });
});

describe("leads in the other reports", () => {
  it("are a figure of every source, and bring their source to the money", async () => {
    const site = await story(), report = await sourceReport(site, range());
    expect(Object.fromEntries(report.rows.map(row => [row.value, [row.leads, row.customers]]))).toMatchObject({ "Paid search": [1, 1], "Paid social": [1, 1], Email: [1, 0], [UNKNOWN]: [2, 0] }); expect(report.totals.leads).toBe(5);
    expect((await sourceReport(site, range(), { by: "country" })).totals.leads).toBe(5);
    // A call can carry the tags of a saved link too.
    await sql("insert into frondsight.links (id, site_id, name, url, utm_source, utm_campaign) values ('11111111-2222-4333-8444-555555555555', 's1', 'Spring ad', 'https://x.se/', 'meta', 'spring')");
    expect((await sourceReport(site, range(), { by: "link" })).rows.find(row => row.value.startsWith("1111"))).toMatchObject({ leads: 1, customers: 1 });
  });
  it("are found in their visit, also when they say that they are older than it", async () => {
    const site = await makeSite(), period = range(), visits = async (filters: object) => (await webOverview(site, period, filters)).totals.visits;
    await seen(site, "a", 20, { k: "view-000001" }); await seen(site, "a", 19.999, { n: "order" }); await seen(site, "b", 10);
    await recordLeads(site, [{ id: "call", kind: "Phone call", visit: "fs_visit_view-000001", timestamp: ago(40).getTime() }], ago(19));
    expect(await sql("select ts < $1 as before, session_id is not null as visit from frondsight.events where name = 'lead'", [period.from])).toEqual([{ before: true, visit: true }]);
    expect((await breakdown(site, period, "event")).map(row => [row.value, row.visitors, row.extra])).toEqual([["lead", 1, 1], ["order", 1, 1]]);
    expect([await visits({ event: "lead" }), await visits({ event: "order" }), await visits({ page: "/" }), await visits({ event: "lead", page: "/" }), await visits({ event: "never" })]).toEqual([1, 1, 2, 1, 0]);
  });
  it("stand on the way of the account, among its visits", async () => {
    const site = await story();
    const { steps } = await accountPath(site, "org2"); expect(steps).toMatchObject([{ channel: "Paid social", campaign: "spring", lead: "Phone call", recorded: false }]);
    // What the signup recorded still takes the place of what is nearest to it, and the call is not counted twice.
    await sql("update frondsight.accounts set channel = 'Partner', attributed_by = 'api' where id = 'org2'");
    expect((await accountPath(site, "org2")).steps.map(step => [step.channel, step.lead, step.recorded])).toEqual([["Paid social", "Phone call", false], ["Partner", null, true]]);
    expect((await accountLeads("s1", "org1")).map(lead => [lead.kind, lead.channel])).toEqual([["Demo request", "Paid search"]]);
  });
});

describe("leads for an assistant and in the weekly message", () => {
  const ask = async (site: any, args = {}) => JSON.parse(JSON.stringify(await reportByName("get_leads")!.run(site, { range: "30d", ...args })));
  it("come with what became of them, without the ids only FrondSight knows", async () => {
    const site = await story(), answer = await ask(site, { by: "kind", limit: 3 });
    expect(answer.totals).toEqual({ leads: 5, accounts: 2, customers: 2, revenue: 1000, recurring: 990, daysToCustomer: expect.closeTo(4.5, 1), alreadyCustomers: 1 });
    expect(answer.rows.map((row: any) => [row.value, row.leads])).toEqual([[expect.stringMatching(/demo request/i), 2], ["Phone call", 2], ["Callback", 1]]); expect(answer).toMatchObject({ details: ["size"], kinds: [{ kind: expect.stringMatching(/demo request/i), everRecorded: 2 }, { kind: "Phone call" }, { kind: "Callback" }] });
    expect(answer.latest.map((lead: any) => [lead.id, lead.kind, lead.account, lead.customer])).toEqual([["call2", "Phone call", null, null], ["back", "Callback", "org3", "before this lead"], ["call1", "Phone call", "org2", "after 4 days"]]);
    expect((await ask(site, { limit: 5 })).latest.map((lead: any) => "id" in lead)).toEqual([true, true, true, false, false]);
    expect((await ask(site, { kind: "phone CALL", by: "status" })).rows.map((row: any) => [row.value, row.leads])).toEqual([["won", 1], ["(none)", 1]]);
    await expect(ask(site, { kind: "Fax" })).rejects.toThrow(/There are .*Phone call/); await expect(ask(site, { by: "name; drop" })).rejects.toThrow(/by must be/);
    expect((await reportByName("get_account")!.run(site, { account_id: "org2" }) as any).leads).toMatchObject([{ id: "call1", status: "won", campaign: "spring" }]);
    for (const [account, days] of [["org4", 3], ["org5", 3.9]] as const) { await born(site, account, 4); await recordLeads(site, [{ id: account, kind: "Fair", accountId: account, timestamp: ago(4).getTime() }], ago(4)); await paid(site, account, days, 10); }
    expect((await ask(site, { kind: "Fair" })).latest.map((lead: any) => [lead.id, lead.customer]).sort()).toEqual([["org4", "after 1 day"], ["org5", "on the same day"]]);
  });
  it("answer on a site without any", async () => {
    const site = await makeSite("s2"); expect(await ask(site)).toMatchObject({ totals: { leads: 0, daysToCustomer: null }, kinds: [], rows: [], latest: [] }); await expect(ask(site, { kind: "Call" })).rejects.toThrow(/No leads have been recorded/);
  });
  it("are a line of the weekly message, with the source that brought most, and none when nobody asked for anything", async () => {
    const site = await makeSite(), monday = new Date("2026-12-21T08:00:00Z"), day = (n: number) => new Date(Date.UTC(2026, 11, n, 12)), said = async (site: any) => (await weeklyMessage(site, monday)).lines.map(line => line.text).filter(text => /lead/.test(text));
    await recordLeads(site, [...[15, 16, 17].map(n => ({ id: n, kind: "Call", timestamp: day(n).getTime(), attribution: { utm_source: "meta", utm_medium: "cpc" } })), { id: 18, kind: "Call", timestamp: day(18).getTime() }, { id: 9, kind: "Call", timestamp: day(9).getTime() }, { id: 1, kind: "Call", timestamp: day(1).getTime() }], monday);
    expect(await said(site)).toEqual(["4 leads, 1 the week before. Most came from Paid social (3)"]); expect(await said(await makeSite("s2"))).toEqual([]);
  });
  it("are counted on the overview, without those of accounts that are left out", async () => {
    const site = await story(), { from, to } = range(); expect((await productTotals(site, from, to)).leads).toBe(5);
  });
});
