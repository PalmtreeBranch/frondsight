import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { at, from, makeSite, reset, sql, stop } from "./helpers.ts";
import { eraseAccount, eraseUser } from "../lib/ingest/erase.ts";
import { classify } from "../lib/ingest/channel.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";
import { recordStripe } from "../lib/stripe/record.ts";
import { forgetSite, siteById } from "../lib/core/sites.ts";
import { withLease } from "../lib/core/lease.ts";
import { dropOldData } from "../lib/core/scheduler.ts";

/** Which visit belongs to whom, and what happens when someone asks to be forgotten. */
beforeEach(reset);
afterAll(stop);
const NOW = at("2026-12-22T10:00:00Z"), later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const page = (u: string, extra = {}) => ({ n: "$pageview", u, ...extra });
const KEY = "0f8fad5b-d9cb-469f-a165-70867728950e";
const sessions = () => sql("select channel, utm_source, pageviews, account_id, left(visitor_id, 1) as kind from frondsight.sessions order by started_at");

describe("where a visit starts", () => {
  it("begins again when someone clicks a campaign in the middle of a visit, and only then", async () => {
    const site = await makeSite("s1", { hostnames: ["x.se"] });
    await recordBrowserHit(site, page("https://x.se/", { r: "https://www.google.com" }), from(), NOW);
    await recordBrowserHit(site, page("https://x.se/news", { us: "newsletter", um: "email" }), from(), later(5));
    await recordBrowserHit(site, page("https://x.se/news", { us: "newsletter", um: "email" }), from(), later(6));
    await recordBrowserHit(site, page("https://x.se/pricing", { us: "footer", r: "https://x.se" }), from(), later(7));
    await recordBrowserHit(site, page("https://app.x.se/start", { us: "website", r: "https://x.se" }), from(), later(8));
    expect(await sessions()).toMatchObject([{ channel: "Organic search", pageviews: 1 }, { channel: "Email", utm_source: "newsletter", pageviews: 4 }]);
  });
  it("does not call the way back from a payment or a sign-in a referral", async () => {
    const site = await makeSite();
    await recordBrowserHit(site, page("https://x.se/thanks", { r: "https://checkout.stripe.com" }), from("1.1.1.1"), NOW);
    await recordBrowserHit(site, page("https://x.se/home", { r: "https://accounts.google.com" }), from("1.1.1.2"), NOW);
    expect((await sessions()).map(row => row.channel)).toEqual(["Direct", "Direct"]);
  });
  it("moves today's visit to the lasting id when the visitor agrees to one", async () => {
    const site = await makeSite(), vid = "abcdefabcdefabcdef";
    await recordBrowserHit(site, page("https://x.se/", { us: "podcast" }), from(), NOW);
    await recordBrowserHit(site, { n: "$ping", u: "https://x.se/", vid, vn: 1 }, from(), later(1));
    await recordBrowserHit(site, page("https://x.se/pricing", { vid }), from(), later(2));
    expect(await sessions()).toMatchObject([{ utm_source: "podcast", pageviews: 2, kind: "p" }]);
    // Someone else on the same network, without a lasting id, starts a visit of their own.
    await recordBrowserHit(site, page("https://x.se/"), from(), later(3));
    expect(await sessions()).toHaveLength(2);
  });
  it("follows your own channel rules before the built-in ones", async () => {
    await makeSite();
    await sql("insert into frondsight.channel_rules (site_id, field, op, value, channel, position) values ('s1', 'utm_source', 'contains', 'Podcast', 'Podcasts', 1), ('s1', 'landing_path', 'starts', '/partner', 'Partners', 2)");
    forgetSite("s1");
    const site = (await siteById("s1"))!;
    await recordBrowserHit(site, page("https://x.se/", { us: "acme-podcast" }), from("1.1.1.1"), NOW);
    await recordBrowserHit(site, page("https://x.se/partner/acme"), from("1.1.1.2"), NOW);
    expect(await sql("select channel, auto_channel from frondsight.sessions order by entry_path")).toEqual([{ channel: "Podcasts", auto_channel: "Other campaign" }, { channel: "Partners", auto_channel: "Direct" }]);
    await recordIdentify(site, { accountId: "a1", attribution: { utm_source: "Podcast-12" } }, NOW);
    expect(await sql("select channel, auto_channel from frondsight.accounts")).toEqual([{ channel: "Podcasts", auto_channel: "Other campaign" }]);
  });
  it("knows a Google search from a Google document", () => {
    const channel = (referrerHost: string) => classify({ referrerHost, source: null, medium: null, campaign: null });
    expect(["google.com", "google.co.uk", "google.se", "images.google.com", "bing.com"].map(channel)).toEqual(Array(5).fill("Organic search"));
    expect(["docs.google.com", "sites.google.com", "groups.google.com"].map(channel)).toEqual(Array(3).fill("Referral"));
    expect(channel("gemini.google.com")).toBe("AI assistants");
    expect(channel("mail.google.com")).toBe("Email");
  });
});

describe("the reference to a visit", () => {
  const visit = `fs_visit_${KEY}`;
  it("credits a signup that your server reports", async () => {
    const site = await makeSite();
    await recordBrowserHit(site, page("https://x.se/", { us: "producthunt", k: KEY }), from(), NOW);
    await recordServerEvents(site, [{ event: "signup_completed", accountId: "org1", userId: "u1", visit }], later(3));
    expect(await sql("select channel, utm_source, attributed_by from frondsight.accounts")).toMatchObject([{ utm_source: "producthunt", attributed_by: "visit" }]);
    expect((await sessions())[0].account_id).toBe("org1");
    // Someone who copies the reference cannot take the visit over.
    await recordIdentify(site, { accountId: "org2", visit }, later(4));
    expect((await sessions())[0].account_id).toBe("org1");
  });
  it("credits a payment made straight from a Stripe payment link, and its refund", async () => {
    const site = await makeSite();
    await recordBrowserHit(site, page("https://x.se/", { us: "newsletter", um: "email", k: KEY }), from(), NOW);
    const created = later(5).getTime() / 1000;
    expect(await recordStripe(site, { id: "evt_1", type: "checkout.session.completed", created, data: { object: { id: "cs_1", mode: "payment", payment_status: "paid", amount_total: 49900, currency: "sek", client_reference_id: visit, customer: null, payment_intent: "pi_1" } } })).toBe("recorded");
    expect(await recordStripe(site, { id: "evt_2", type: "charge.refunded", created, data: { object: { id: "ch_1", amount_refunded: 9900, currency: "sek", customer: null, payment_intent: "pi_1" }, previous_attributes: { amount_refunded: 0 } } })).toBe("recorded");
    expect(await sql("select a.id, a.channel, sum(e.revenue) as total from frondsight.accounts a join frondsight.events e on e.account_id = a.id where revenue is not null group by a.id, a.channel")).toEqual([{ id: "buyer_0f8fad5bd9cb", channel: "Email", total: 400 }]);
  });
  it("credits a subscription whose invoice arrives before the checkout", async () => {
    const site = await makeSite(), created = later(5).getTime() / 1000;
    await recordBrowserHit(site, page("https://x.se/", { r: "https://chatgpt.com", k: KEY }), from(), NOW);
    expect(await recordStripe(site, { id: "evt_1", type: "invoice.paid", created, data: { object: { id: "in_1", amount_paid: 29900, currency: "sek", customer: "cus_1", billing_reason: "subscription_create" } } })).toBe("recorded");
    expect(await recordStripe(site, { id: "evt_2", type: "checkout.session.completed", created, data: { object: { id: "cs_1", mode: "subscription", payment_status: "paid", client_reference_id: visit, customer: "cus_1", invoice: "in_1" } } })).toBe("linked");
    expect(await sql("select e.account_id, e.revenue, e.props, a.channel from frondsight.events e join frondsight.accounts a on a.id = e.account_id where e.source = 'stripe'")).toEqual([{ account_id: "cus_1", revenue: 299, props: { customer: "cus_1", reason: "new" }, channel: "AI assistants" }]);
  });
});

describe("someone who was erased", () => {
  it("does not come back from your server, your database, Stripe or an open tab", async () => {
    const site = await makeSite(), created = NOW.getTime() / 1000;
    await recordServerEvents(site, [{ event: "signup_completed", accountId: "org1", userId: "u1" }], NOW);
    await recordStripe(site, { id: "evt_0", type: "invoice.paid", created, data: { object: { id: "in_0", amount_paid: 100, currency: "sek", customer: "cus_1", metadata: { account_id: "org1" } } } });
    await recordBrowserHit(site, page("https://x.se/", { uid: "u1", aid: "org1" }), from(), NOW);
    await eraseAccount("s1", "org1");
    for (const table of ["events", "sessions", "accounts", "users", "stripe_customers"]) expect((await sql(`select count(*) as n from frondsight.${table}`))[0].n, table).toBe(0);
    expect(JSON.stringify(await sql("select * from frondsight.erased"))).not.toMatch(/org1|u1"|cus_1/);

    expect(await recordServerEvents(site, [{ event: "x", accountId: "org1" }, { event: "x", userId: "u1" }, { event: "x", accountId: "org2", userId: "u1" }], NOW)).toMatchObject({ accepted: 1, erased: 2 });
    expect(await recordIdentify(site, { accountId: "org1", accountProps: { plan: "pro" } }, NOW)).toEqual({ droppedProps: [], account: null, user: null, visit: null, created: false });
    expect(await recordStripe(site, { id: "evt_1", type: "invoice.paid", created, data: { object: { id: "in_1", amount_paid: 100, currency: "sek", customer: "cus_1" } } })).toBe("ignored");
    expect(await recordBrowserHit(site, page("https://x.se/", { uid: "u1", aid: "org1" }), from("9.9.9.9"), NOW)).toBe("ok");
    expect(await sql("select id from frondsight.accounts")).toEqual([{ id: "org2" }]);
    expect(await sql("select user_id, account_id from frondsight.events order by id")).toEqual([{ user_id: null, account_id: "org2" }, { user_id: null, account_id: null }]);
  });
  it("can be one person, while the account stays", async () => {
    const site = await makeSite();
    await recordServerEvents(site, [{ event: "a", accountId: "org1", userId: "u1" }, { event: "a", accountId: "org1", userId: "u2" }], NOW);
    expect(await eraseUser("s1", "u1")).toEqual({ found: true, events: 1 });
    expect(await recordServerEvents(site, [{ event: "b", accountId: "org1", userId: "u1" }], NOW)).toMatchObject({ accepted: 1 });
    expect(await sql("select user_id from frondsight.events order by id")).toEqual([{ user_id: "u2" }, { user_id: null }]);
  });
});

describe("background work", () => {
  it("is done by one process at a time, and is taken over when that one is gone", async () => {
    let inside = 0, most = 0, refused = 0, end = () => {};
    // It goes on until the other two were turned away, however slow the computer is.
    const both = new Promise<void>(resolve => { end = resolve; }), work = async () => { most = Math.max(most, ++inside); await both; inside--; return "done"; };
    const results = await Promise.all([1, 2, 3].map(async () => { const result = await withLease("t", work); if (!result && ++refused === 2) end(); return result; }));
    expect(results.filter(Boolean)).toEqual(["done"]);
    expect(most).toBe(1);
    await sql("insert into frondsight.leases values ('t', 'someone who crashed', now() - interval '1 second')");
    expect(await withLease("t", work)).toBe("done");
  });
  it("deletes what is older than the site keeps, and never a payment", async () => {
    const site = await makeSite("s1", { retention_months: 6 }), old = at("2026-01-10T00:00:00Z");
    await recordServerEvents(site, [{ event: "a", accountId: "org1", timestamp: old.toISOString() }, { event: "paid", accountId: "org1", revenue: 5, timestamp: old.toISOString() }, { event: "b", accountId: "org1" }], NOW);
    await recordBrowserHit(site, page("https://x.se/"), from(), old);
    expect(await dropOldData(site, NOW)).toBe(3);
    expect((await sql("select name from frondsight.events order by name")).map(row => row.name)).toEqual(["b", "paid"]);
    expect(await sql("select count(*) as n from frondsight.sessions")).toEqual([{ n: 0 }]);
  });
});
