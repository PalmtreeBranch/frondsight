import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { at, from, makeSite, reset, sql, stop } from "./helpers.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";
import { accountPath, latestPayments, moneyReport, sourceReport, UNKNOWN } from "../lib/query/attribution.ts";
import { collapse, credit, median, MODELS, type Model } from "../lib/query/attribution-math.ts";
import { accountText } from "../lib/query/as-text.ts";
import { resolveRange } from "../lib/query/range.ts";

beforeEach(reset);
afterAll(stop);
const DAY = 86_400_000, names = Object.keys(MODELS) as Model[];
const steps = (...list: [day: number, direct?: boolean][]) => list.map(([day, direct = false]) => ({ at: day * DAY, direct }));

describe("sharing one payment between visits", () => {
  it("gives away exactly the whole of it, whatever the path looks like", () => {
    let seed = 7; const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let round = 0; round < 400; round++) {
      const path = Array.from({ length: 1 + Math.floor(random() * 40) }, () => ({ at: random() * 900 * DAY, direct: random() < .4 })).sort((a, b) => a.at - b.at);
      for (const name of names) {
        const shares = credit(path, name);
        expect(shares).toHaveLength(path.length);
        expect(shares.every(share => share >= 0 && share <= 1)).toBe(true);
        expect(shares.reduce((sum, share) => sum + share, 0)).toBeCloseTo(1, 10);
      }
    }
    for (const name of names) expect(credit([], name)).toEqual([]);
  });
  it("follows each model to the letter", () => {
    const path = steps([0], [7], [14, true]);
    expect(credit(path, "first")).toEqual([1, 0, 0]);
    expect(credit(path, "last")).toEqual([0, 0, 1]);
    expect(credit(path, "last_known")).toEqual([0, 1, 0]);
    expect(credit(steps([0, true], [1, true]), "last_known")).toEqual([0, 1]);
    expect(credit(path, "linear").map(share => share.toFixed(3))).toEqual(["0.333", "0.333", "0.333"]);
    expect(credit(steps([0], [1], [2], [3]), "position").map(share => share.toFixed(2))).toEqual(["0.40", "0.10", "0.10", "0.40"]);
    expect(credit(steps([0], [1]), "position")).toEqual([.5, .5]);
    // A week old counts half, two weeks old a quarter: 1 + 2 + 4 = 7 parts.
    expect(credit(path, "decay").map(share => Math.round(share * 7))).toEqual([1, 2, 4]);
  });
  it("shortens a path and finds the middle", () => {
    expect(collapse(["Email", "Email", "Direct", "Email"])).toEqual(["Email", "Direct", "Email"]);
    expect([median([]), median([3]), median([1, 9, 2]), median([1, 2, 3, 10])]).toEqual([null, 3, 2, 2.5]);
  });
});

describe("where the money came from", () => {
  const vid = "abcdefabcdefabcdef", visit = (site: any, day: string, extra = {}) => recordBrowserHit(site, { n: "$pageview", u: "https://x.se/", vid, ...extra }, from(), at(`2026-12-${day}T10:00:00Z`));
  const NOW = at("2026-12-22T12:00:00Z");

  async function story() {
    const site = await makeSite();
    await visit(site, "01", { r: "https://www.google.com" });
    await visit(site, "03", { us: "newsletter", um: "email", uc: "december" });
    await visit(site, "05", { aid: "org1", uid: "u1" });
    await recordServerEvents(site, [{ event: "signup_completed", accountId: "org1", timestamp: "2026-12-05T10:05:00Z" }], NOW);
    await visit(site, "06", { aid: "org1", uid: "u1" });
    await visit(site, "08", { aid: "org1", uid: "u1", us: "linkedin", um: "cpc" });
    await recordServerEvents(site, [
      { event: "paid", accountId: "org1", revenue: 100, timestamp: "2026-12-10T10:00:00Z" }, { event: "paid", accountId: "org1", revenue: 100, timestamp: "2026-12-20T10:00:00Z" }, { event: "refund", accountId: "org1", revenue: -20, timestamp: "2026-12-21T10:00:00Z" },
      { event: "paid", accountId: "org2", revenue: 50, timestamp: "2026-12-12T10:00:00Z" }, { event: "paid", accountId: "org3", revenue: 30, timestamp: "2026-12-12T10:00:00Z" },
      { event: "paid", accountId: "demo", revenue: 9999, timestamp: "2026-12-12T10:00:00Z" }, { event: "paid", accountId: "org2", revenue: 7, currency: "EUR", timestamp: "2026-12-12T10:00:00Z" },
    ], NOW);
    // Signed up through a form that noted where they came from.
    await recordIdentify(site, { accountId: "org2", accountCreatedAt: "2026-12-11T10:00:00Z", attribution: { utm_medium: "affiliate", utm_source: "acme" } }, NOW);
    await sql("update frondsight.accounts set excluded = true where id = 'demo'");
    return site;
  }
  const range = resolveRange({ from: "2026-12-01", to: "2026-12-22" }, "Europe/Stockholm", NOW);

  it("shares every payment over the visits before the first one", async () => {
    const site = await story(), of = async (model: Model) => Object.fromEntries((await moneyReport(site, range, { model })).rows.map(row => [row.value, Math.round(row.revenue * 100) / 100]));
    // Organic search, Email, Direct before signup, Paid social. The direct visit on the 6th is someone using the product.
    expect(await of("first")).toMatchObject({ "Organic search": 180, Partner: 50, [UNKNOWN]: 30 });
    expect(await of("last")).toMatchObject({ "Paid social": 180, Partner: 50, [UNKNOWN]: 30 });
    expect(await of("linear")).toMatchObject({ "Organic search": 45, Email: 45, Direct: 45, "Paid social": 45 });
    expect(await of("position")).toMatchObject({ "Organic search": 72, Email: 18, Direct: 18, "Paid social": 72 });
    const report = await moneyReport(site, range, { model: "first" });
    expect(report.totals).toEqual({ revenue: 260, fresh: 180, other: 100, renewed: 0, changed: 0, repeat: 100, payments: 4, aside: 0, refunds: -20, unlinked: 0, payers: 3, customers: 3 });
    expect(report.unknown).toBe(30);
    expect(report.otherCurrencies).toEqual([{ currency: "EUR", revenue: 7 }]);
    for (const name of names) expect(report.rows.reduce((sum, row) => sum + row.models[name], 0), name).toBeCloseTo(260, 6);
    expect(report.paths[0]).toMatchObject({ steps: ["Organic search", "Email", "Direct", "Paid social"], customers: 1, revenue: 180, days: 9 });
    expect(report.timing).toMatchObject({ visits: 2.5, byVisits: [{ customers: 1 }, { customers: 0 }, { customers: 0 }, { customers: 1 }, { customers: 0 }] });
    expect(report.series).toHaveLength(22);
    expect(report.series.reduce((sum, slot) => sum + slot.revenue, 0)).toBeCloseTo(260, 6);
    expect(report.series.reduce((sum, slot) => sum + slot.fresh, 0)).toBeCloseTo(180, 6);
    expect((await moneyReport(site, range, { by: "utm_campaign", model: "linear" })).rows.find(row => row.value === "december")!.revenue).toBe(45);
  });

  it("adds up a payment that names nobody, and says how much of the money that is", async () => {
    const site = await story(); await recordServerEvents(site, [{ event: "paid", userId: "u9", revenue: 25, timestamp: "2026-12-13T10:00:00Z" }], NOW);
    await sql("insert into frondsight.events (site_id, ts, name, source, revenue, currency) values ($1, '2026-12-14T10:00:00Z', 'paid', 'stripe', 40, 'SEK')", [site.id]);
    const report = await moneyReport(site, range);
    // Somebody who is only known as a user is still a customer. The payment without either is not.
    expect(report.totals).toEqual({ revenue: 325, fresh: 205, other: 140, renewed: 0, changed: 0, repeat: 140, payments: 6, aside: 0, refunds: -20, unlinked: 40, payers: 4, customers: 4 }); expect(report.unknown).toBe(95);
  });

  it("counts a renewal for the visits that won the customer, also when they are older than the period", async () => {
    const site = await story(), late = resolveRange({ from: "2026-12-15", to: "2026-12-22" }, "Europe/Stockholm", NOW), report = await moneyReport(site, late);
    expect(report.totals).toMatchObject({ revenue: 80, fresh: 0, repeat: 100, refunds: -20, customers: 0, payers: 1 });
    expect(report.rows.filter(row => row.revenue).map(row => [row.value, row.revenue])).toEqual([["Organic search", 80]]);
  });

  it("puts visitors, signups, customers, money and what it cost on one line", async () => {
    const site = await story();
    await sql("insert into frondsight.spend (site_id, first_day, last_day, channel, auto_channel, amount) values ('s1', '2026-12-01', '2026-12-31', 'Paid social', 'Paid social', 310), ('s1', '2026-11-01', '2026-11-30', 'Paid social', 'Paid social', 999)");
    const report = await sourceReport(site, range, { model: "last", goal: "paid" });
    expect(report.totals).toMatchObject({ visitors: 1, signups: 2, goals: 3, customers: 3, revenue: 260 });
    expect(report.ads).toEqual({ spent: 220, earned: 180 });
    expect(report.rows.find(row => row.value === "Paid social")).toEqual({ value: "Paid social", visitors: 1, leads: 0, signups: 0, goals: 1, customers: 1, recurring: 0, payments: 2, revenue: 180, cost: 220, against: { customers: 1, revenue: 180 } });
    // What a part of a day cost nobody knows, so there is no number and no return.
    const hours = await sourceReport(site, resolveRange({ from: "2026-12-02T08:00Z", to: "2026-12-12T09:00Z" }, "Europe/Stockholm", NOW), { model: "last", goal: "paid" }); expect([hours.ads, hours.rows.every(row => row.cost === null)]).toEqual([null, true]);
    // At signup the last visit was the direct one.
    expect(report.rows.find(row => row.value === "Direct")).toMatchObject({ signups: 1 });
    expect(report.rows.at(-1)).toMatchObject({ value: UNKNOWN, revenue: 30, customers: 1 });
    expect((await sourceReport(site, range, { by: "entry" })).rows.map(row => row.value)).toContain("/");
  });

  it("narrows to one source without moving any credit", async () => {
    const site = await story();
    const paid = await sourceReport(site, range, { by: "utm_source", model: "linear", filters: { channel: "Paid social" } });
    expect(paid.totals).toMatchObject({ visitors: 1, revenue: 45 });
    expect(paid.rows.map(row => [row.value, row.revenue])).toEqual([["linkedin", 45]]);
    // What the signup form noted passes the filters by what it says.
    expect((await sourceReport(site, range, { by: "utm_source", filters: { channel: "Partner" } })).rows).toEqual([expect.objectContaining({ value: "acme", revenue: 50, signups: 1 })]);
    // Filters on the visit itself, such as the page it began on or an event in it, work too.
    expect((await sourceReport(site, range, { model: "linear", filters: { entry: "/" } })).totals.revenue).toBeCloseTo(180, 6);
    expect((await sourceReport(site, range, { filters: { event: "never_happened" } })).totals).toMatchObject({ visitors: 0, revenue: 0, signups: 0 });
    for (const filters of [{ referrer: "(none)" }, { country: "SE", device: "desktop" }, { utm_term: "x", utm_content: "y" }, { exit: "/", browser: "Chrome", os: "macOS", page: "/" }]) await sourceReport(site, range, { by: "country", filters });
  });

  it("credits a saved campaign link, the most exact one first", async () => {
    const site = await story();
    const [[broad], [exact]] = [await sql("insert into frondsight.links (site_id, name, url, utm_source) values ('s1', 'All LinkedIn', 'https://x.se/?utm_source=linkedin', 'linkedin') returning id"), await sql("insert into frondsight.links (site_id, name, url, utm_source, utm_medium) values ('s1', 'Paid LinkedIn', 'https://x.se/?utm_source=linkedin&utm_medium=cpc', 'linkedin', 'cpc') returning id")];
    const rows = (await sourceReport(site, range, { by: "link", model: "last" })).rows;
    expect(rows.find(row => row.value === exact.id)).toMatchObject({ visitors: 1, revenue: 180 });
    expect(rows.find(row => row.value === broad.id)).toBeUndefined();
  });

  it("splits money by a property of the account, the same under every model", async () => {
    const site = await story();
    await sql("update frondsight.accounts set props = '{\"plan\": \"pro\"}' where id = 'org1'");
    for (const model of names) expect((await moneyReport(site, range, { by: "prop:plan", model })).rows.map(row => [row.value, row.revenue])).toEqual([["pro", 180], ["(none)", 80]]);
  });

  it("says beside each payment where the sums put it, also when nobody told the signup", async () => {
    // Many sites only ever name who is signed in. Whoever paid before their first visit here was won by none of them.
    const site = await makeSite(), paid = (accountId: string, day: string) => ({ event: "paid", accountId, revenue: 10, timestamp: `2026-12-${day}T10:00:00Z` });
    await visit(site, "03", { us: "podcast", um: "audio", uc: "member", aid: "org1", uid: "u1" }); await visit(site, "04", { r: "https://www.google.com", vid: "bcdefabcdefabcdefa", aid: "org1", uid: "u1" });
    await visit(site, "08", { r: "https://www.google.com", vid: "cdefabcdefabcdefab", aid: "old", uid: "u2" });
    await recordServerEvents(site, [paid("org1", "05"), paid("org1", "20"), paid("old", "06"), paid("old", "09"), paid("never", "10")], NOW);
    const report = await moneyReport(site, range), says = (rows: typeof report.recent) => rows.map(row => [row.account_id, row.channel, row.utm_campaign, row.landing_path, row.visited]);
    expect(report.rows.filter(row => row.revenue).map(row => [row.value, row.revenue])).toEqual([[UNKNOWN, 30], ["Other campaign", 20]]);
    expect(says(report.recent)).toEqual([["org1", "Other campaign", "member", "/", true], ["never", null, null, null, false], ["old", null, null, null, true], ["old", null, null, null, true], ["org1", "Other campaign", "member", "/", true]]);
    for (const renewals of [true, false]) expect(says(await latestPayments(site, range, { renewals, limit: 9 })).filter(([who]) => who === "org1")).toEqual(Array(renewals ? 2 : 1).fill(["org1", "Other campaign", "member", "/", true]));
    // The page of the account shows the visit, so it cannot say in the same breath that there is none.
    expect(await accountText(site, "org1")).toContain("Its source is unknown. Nobody said when this account signed up, so it may be older than its first visit here."); expect(await accountText(site, "never")).toContain("Its source is unknown. No visit was linked to this account.");
    await recordIdentify(site, { accountId: "old", accountCreatedAt: "2025-03-01T10:00:00Z" }, NOW); expect(await accountText(site, "old")).toContain("Its source is unknown. This account is older than its first visit here.");
  });

  it("answers for an empty site", async () => {
    const site = await makeSite();
    expect(await sourceReport(site, range)).toMatchObject({ rows: [], totals: { visitors: 0, signups: 0, revenue: 0 }, ads: null });
    expect(await moneyReport(site, range)).toMatchObject({ rows: [], paths: [], totals: { revenue: 0, customers: 0 }, timing: { days: null, visits: null } });
  });

  it("shows the way of one account, with the shares that add up", async () => {
    const site = await story(), path = await accountPath(site, "org1");
    expect(path.steps.map(step => step.channel)).toEqual(["Organic search", "Email", "Direct", "Paid social"]);
    for (const name of names) expect(path.steps.reduce((sum, step) => sum + step.shares[name], 0)).toBeCloseTo(1, 10);
    expect(path.firstPaid?.toISOString()).toBe("2026-12-10T10:00:00.000Z");
    expect(await accountPath(site, "org2")).toMatchObject({ steps: [{ channel: "Partner", recorded: true }] });
    expect((await accountPath(site, "org3")).steps).toEqual([]);
  });

  it("follows people and strangers too, not only accounts", async () => {
    const site = await makeSite();
    await visit(site, "10", { us: "podcast", uid: "u7" });
    await recordServerEvents(site, [{ event: "bought", userId: "u7", revenue: 40, timestamp: "2026-12-11T10:00:00Z" }], NOW);
    await recordBrowserHit(site, { n: "$pageview", u: "https://x.se/", r: "https://www.bing.com" }, from("9.9.9.9"), at("2026-12-12T10:00:00Z"));
    await recordBrowserHit(site, { n: "newsletter_joined", u: "https://x.se/" }, from("9.9.9.9"), at("2026-12-12T10:01:00Z"));
    const report = await sourceReport(site, range, { goal: "newsletter_joined" });
    expect(report.rows.find(row => row.value === "Other campaign")).toMatchObject({ revenue: 40, customers: 1 });
    expect(report.rows.find(row => row.value === "Organic search")).toMatchObject({ goals: 1, visitors: 1 });
  });
});
