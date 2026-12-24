import { createHmac } from "node:crypto";
import { afterAll, beforeEach, expect, it } from "vitest";
import { at, from, makeSite, reset, sql, stop, UA } from "./helpers.ts";
import { POST } from "../app/api/stripe/[site]/route.ts";
import { encrypt } from "../lib/core/secret.ts";
import { eraseAccount } from "../lib/ingest/erase.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";
import { dropOldSalts } from "../lib/ingest/identity.ts";
import { recordStripe } from "../lib/stripe/record.ts";

beforeEach(reset);
afterAll(stop);
const page = (u: string, extra = {}) => ({ n: "$pageview", u, ...extra });

it("groups page views into visits, and starts a new one after 30 quiet minutes", async () => {
  const site = await makeSite();
  await recordBrowserHit(site, page("https://x.se/", { r: "https://www.google.com", tz: "Europe/Stockholm" }), from(), at("2026-12-01T10:00:00Z"));
  await recordBrowserHit(site, page("https://x.se/pricing"), from(), at("2026-12-01T10:20:00Z"));
  await recordBrowserHit(site, page("https://x.se/"), from(), at("2026-12-01T10:51:00Z"));
  await recordBrowserHit(site, page("https://x.se/"), from("5.6.7.8"), at("2026-12-01T10:51:00Z"));
  const sessions = await sql("select * from frondsight.sessions order by started_at, visitor_id");
  expect(sessions).toHaveLength(3);
  expect(sessions[0]).toMatchObject({ pageviews: 2, entry_path: "/", exit_path: "/pricing", channel: "Organic search", country: "SE", device: "Desktop", browser: "Chrome" });
  expect(new Set(sessions.map(row => row.visitor_id)).size).toBe(2);
  expect(JSON.stringify(await sql("select * from frondsight.events")) + JSON.stringify(sessions)).not.toContain("1.2.3.4");
});

it("keeps one visit running across midnight, then forgets the salt", async () => {
  const site = await makeSite();
  await recordBrowserHit(site, page("https://x.se/a"), from(), at("2026-12-01T23:50:00Z"));
  await recordBrowserHit(site, page("https://x.se/b"), from(), at("2026-12-02T00:05:00Z"));
  await recordBrowserHit(site, page("https://x.se/c"), from(), at("2026-12-02T00:32:00Z"));
  expect(await sql("select pageviews from frondsight.sessions")).toEqual([{ pageviews: 3 }]);
  await recordBrowserHit(site, page("https://x.se/a"), from(), at("2026-12-02T12:00:00Z"));
  expect(await sql("select distinct visitor_id from frondsight.sessions")).toHaveLength(1);
  expect(await sql("select distinct visitor_id from frondsight.events")).toHaveLength(1);
  await recordBrowserHit(site, page("https://x.se/a"), from(), at("2026-12-03T12:00:00Z"));
  expect(await sql("select distinct visitor_id from frondsight.sessions")).toHaveLength(2);
  await dropOldSalts(at("2026-12-05T01:00:00Z").getTime());
  expect(await sql("select * from frondsight.daily_salts")).toHaveLength(0);
});

it("does not open two visits when beacons arrive together", async () => {
  const site = await makeSite();
  await Promise.all(Array.from({ length: 12 }, (_, i) => recordBrowserHit(site, page(`https://x.se/${i}a`), from(), at("2026-12-01T10:00:00Z"))));
  expect(await sql("select pageviews from frondsight.sessions")).toEqual([{ pageviews: 12 }]);
});

it("turns away bots, other hostnames and repeats", async () => {
  const site = await makeSite("s1", { hostnames: ["x.se"] });
  expect(await recordBrowserHit(site, page("https://x.se/"), from("1.1.1.1", "Googlebot/2.1 (+http://www.google.com/bot.html)"))).toBe("bot");
  expect(await recordBrowserHit(site, page("https://evil.io/"), from())).toBe("host");
  expect(await recordBrowserHit(site, page("https://app.x.se/", { k: "abcdefgh-1" }), from())).toBe("ok");
  await recordBrowserHit(site, page("https://app.x.se/", { k: "abcdefgh-1" }), from());
  expect(await sql("select count(*) as n from frondsight.events")).toEqual([{ n: 1 }]);
});

it("counts a beacon once, however often it arrives", async () => {
  const site = await makeSite(), first = page("https://x.se/a", { k: "abcdefgh-1", us: "google" }), time = at("2026-12-01T10:00:00Z"), visits = async () => (await sql("select utm_source, exit_path, pageviews, custom_events from frondsight.sessions order by started_at")).map(row => Object.values(row));
  await Promise.all(Array.from({ length: 4 }, () => recordBrowserHit(site, first, from(), time)));
  expect(await visits()).toEqual([["google", "/a", 1, 0]]);
  // It comes again after the visitor has gone on, clicked an ad and changed networks. Nothing moves back, and no visit is opened for it.
  await recordBrowserHit(site, { n: "opened", u: "https://x.se/b", k: "abcdefgh-2" }, from(), at("2026-12-01T10:00:10Z"));
  await recordBrowserHit(site, page("https://x.se/c", { k: "abcdefgh-3", us: "newsletter" }), from(), at("2026-12-01T10:00:20Z"));
  for (const headers of [from(), from("5.6.7.8")]) await recordBrowserHit(site, first, headers, at("2026-12-01T10:00:30Z"));
  await recordBrowserHit(site, { n: "opened", u: "https://x.se/b", k: "abcdefgh-2" }, from(), at("2026-12-01T10:00:40Z"));
  expect(await visits()).toEqual([["google", "/b", 1, 1], ["newsletter", "/c", 1, 0]]);
  expect(await sql("select count(*) as n from frondsight.events")).toEqual([{ n: 3 }]);
  // And over three networks in the same moment.
  await Promise.all(["1.1.1.1", "5.6.7.8", "9.10.11.12"].map(ip => recordBrowserHit(site, page("https://x.se/d", { k: "abcdefgh-4" }), from(ip), at("2026-12-02T10:00:00Z"))));
  expect((await visits()).slice(2)).toEqual([[null, "/d", 1, 0]]);
});

it("begins a visit of its own at each click on an ad, also when nothing but the mark of the ad platform tells of it", async () => {
  const site = await makeSite(); let second = 10; const open = (extra = {}) => recordBrowserHit(site, page("https://x.se/", extra), from(), at(`2026-12-01T10:00:${second++}Z`));
  for (const extra of [{}, { ci: "gclid" }, {}, { ci: "gclid" }, { ci: "gbraid" }, { ci: "msclkid" }, { ci: "msclkid", uc: "spring" }]) await open(extra);
  expect((await sql("select click_id, utm_campaign, channel, pageviews from frondsight.sessions order by started_at")).map(row => Object.values(row))).toEqual([[null, null, "Direct", 1], ["gclid", null, "Paid search", 3], ["gbraid", null, "Paid search", 1], ["msclkid", null, "Paid search", 1], ["msclkid", "spring", "Paid search", 1]]);
});

it("links a visit to the account that signs up in it, and gives the account its channel", async () => {
  const site = await makeSite();
  const now = new Date(), t = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
  await recordBrowserHit(site, page("https://x.se/", { us: "facebook", um: "cpc", uc: "winter" }), from(), t(-20));
  await recordBrowserHit(site, page("https://x.se/signup"), from(), t(-10));
  await recordBrowserHit(site, { n: "signup_completed", u: "https://x.se/signup", uid: "u1", aid: "org1" }, from(), t(-5));
  expect(await sql("select distinct account_id, user_id, channel from frondsight.events")).toEqual([{ account_id: "org1", user_id: "u1", channel: "Paid social" }]);
  const [account] = await sql("select * from frondsight.accounts");
  expect(account).toMatchObject({ channel: "Paid social", utm_campaign: "winter", landing_path: "/", attributed_by: "visit" });
  expect(account.created_at).not.toBe(null);
});

it("does not call an old customer who signs in a new Direct account", async () => {
  const site = await makeSite();
  await recordBrowserHit(site, page("https://x.se/app", { uid: "u1", aid: "org1" }), from(), new Date());
  expect((await sql("select channel, created_at from frondsight.accounts"))[0]).toEqual({ channel: null, created_at: null });
});

it("starts a new visit when another account signs in on the same machine", async () => {
  const site = await makeSite();
  await recordBrowserHit(site, page("https://x.se/app", { aid: "org1" }), from(), at("2026-12-01T10:00:00Z"));
  await recordBrowserHit(site, page("https://x.se/app", { aid: "org2" }), from(), at("2026-12-01T10:01:00Z"));
  expect((await sql("select account_id from frondsight.sessions order by account_id")).map(row => row.account_id)).toEqual(["org1", "org2"]);
});

it("links every earlier visit when the person agreed to a lasting id", async () => {
  const site = await makeSite(), vid = "0123456789abcdef0123";
  await recordBrowserHit(site, page("https://x.se/", { vid }), from(), at("2026-12-01T10:00:00Z"));
  await recordBrowserHit(site, page("https://x.se/", { vid }), from("9.9.9.9"), at("2026-12-03T10:00:00Z"));
  await recordBrowserHit(site, { n: "$identify", u: "https://x.se/", vid, aid: "org1", uid: "u1", p: { plan: "pro", email: "a@b.se" } }, from(), at("2026-12-03T10:05:00Z"));
  expect(await sql("select count(*) as n from frondsight.events where account_id = 'org1'")).toEqual([{ n: 2 }]);
  expect(await sql("select count(*) as n from frondsight.sessions where account_id = 'org1'")).toEqual([{ n: 2 }]);
  expect((await sql("select props from frondsight.accounts"))[0].props).toEqual({ plan: "pro" });
});

it("takes server events once, explains what it refuses, and never trusts money from a browser", async () => {
  const site = await makeSite();
  const result = await recordServerEvents(site, [
    { event: "plan_started", accountId: "org1", id: "a", revenue: "1499", currency: "sek", props: { plan: "pro", phone: "x" } }, { event: "plan_started", accountId: "org1", id: "a" },
    { event: "x" }, { event: "x", accountId: "anna@example.com" }, { event: "$pageview", accountId: "org1" }, { event: "x", accountId: "org1", timestamp: "2099-01-01" },
  ]);
  expect(result).toMatchObject({ accepted: 1, duplicates: 1, droppedProps: ["phone"] });
  expect(result.errors.map(error => error.index)).toEqual([2, 3, 4, 5]);
  await recordBrowserHit(site, { n: "bought", u: "https://x.se/", p: { revenue: 1e9 }, aid: "org1" }, from());
  expect(await sql("select sum(revenue) as total from frondsight.events")).toEqual([{ total: 1499 }]);
});

it("fills in the account from a known user, and prefers the attribution your own app recorded", async () => {
  const site = await makeSite();
  await recordIdentify(site, { userId: "u1", accountId: "org1", accountProps: { plan: "start" }, accountCreatedAt: "2026-12-01T10:00:00Z", attribution: { utm_source: "google", utm_medium: "cpc" } });
  await recordServerEvents(site, [{ event: "opened", userId: "u1" }]);
  expect((await sql("select account_id from frondsight.events"))[0].account_id).toBe("org1");
  expect((await sql("select channel, attributed_by from frondsight.accounts"))[0]).toEqual({ channel: "Paid search", attributed_by: "api" });
});

it("counts Stripe payments and each refund once, and links payments that came before the account was known", async () => {
  const site = await makeSite(), created = 1_796_000_000;
  const event = (id: string, type: string, object: object, previous = {}) => ({ id, type, created, data: { object, previous_attributes: previous } });
  const invoice = event("e1", "invoice.paid", { id: "in_1", customer: "cus_1", amount_paid: 149900, currency: "sek", customer_email: "anna@example.com" });
  await recordStripe(site, invoice); await recordStripe(site, { ...invoice, id: "e1b" });
  expect(await recordStripe(site, event("e2", "checkout.session.completed", { id: "cs_1", mode: "subscription", customer: "cus_1", client_reference_id: "org1", payment_status: "paid", amount_total: 149900, currency: "sek" }))).toBe("linked");
  await recordStripe(site, event("e3", "charge.refunded", { id: "ch_1", customer: "cus_1", amount_refunded: 50000, currency: "sek" }, { amount_refunded: 0 }));
  await recordStripe(site, event("e4", "charge.refunded", { id: "ch_1", customer: "cus_1", amount_refunded: 60000, currency: "sek" }, { amount_refunded: 50000 }));
  expect(await sql("select account_id, sum(revenue) as total, count(*) as n from frondsight.events group by 1")).toEqual([{ account_id: "org1", total: 899, n: 3 }]);
  expect(JSON.stringify(await sql("select * from frondsight.events"))).not.toContain("anna");
});

it("reads an invoice in the shape Stripe gives it today, and the older one", async () => {
  const site = await makeSite(), metadata = { account_id: "org1" };
  const invoice = (id: string, more: object) => ({ id: `evt_${id}`, object: "event", api_version: "2026-12-16.endive", type: "invoice.paid", created: 1_796_000_000, livemode: true, data: { object: { id, object: "invoice", customer: "cus_1", amount_paid: 4900, currency: "eur", billing_reason: "subscription_cycle", status_transitions: { paid_at: 1_795_990_000 }, metadata: {}, lines: { object: "list", data: [] }, ...more } } });
  expect(await recordStripe(site, invoice("in_1", { parent: { type: "subscription_details", subscription_details: { metadata, subscription: "sub_1" } } }))).toBe("recorded");
  expect(await recordStripe(site, invoice("in_2", { customer: "cus_2", subscription_details: { metadata: { account_id: "org2" } } }))).toBe("recorded");
  // Later payments by the same customer need no metadata.
  expect(await recordStripe(site, invoice("in_3", { parent: null }))).toBe("recorded");
  expect(await sql("select account_id, revenue, currency, ts, props ->> 'reason' as reason from frondsight.events order by dedupe_key")).toEqual([
    { account_id: "org1", revenue: 49, currency: "EUR", ts: new Date(1_795_990_000_000), reason: "renewal" }, { account_id: "org2", revenue: 49, currency: "EUR", ts: new Date(1_795_990_000_000), reason: "renewal" }, { account_id: "org1", revenue: 49, currency: "EUR", ts: new Date(1_795_990_000_000), reason: "renewal" }]);
});

it("counts partial refunds once, also when Stripe leaves out the total before", async () => {
  const site = await makeSite();
  const refund = (id: string, total: number, more: object = {}, data: object = {}) => recordStripe(site, { id, object: "event", type: "charge.refunded", created: 1_796_000_000, livemode: true, data: { object: { id: "ch_1", payment_intent: "pi_1", amount_refunded: total, currency: "eur", ...more }, ...data } });
  const total = async () => (await sql("select sum(revenue) as total, count(*) as n from frondsight.events"))[0];
  await refund("evt_1", 1000); await refund("evt_2", 2550); await refund("evt_2", 2550);
  expect(await total()).toEqual({ total: -25.5, n: 2 });
  // The one that says what was refunded before, and one that arrives late.
  await refund("evt_3", 3000, {}, { previous_attributes: { amount_refunded: 2550 } }); await refund("evt_4", 1000);
  expect(await total()).toEqual({ total: -30, n: 3 });
  await Promise.all([refund("evt_5", 500, { id: "ch_2", payment_intent: null }), refund("evt_6", 900, { id: "ch_2", payment_intent: null })]);
  expect((await total()).total).toBe(-39);
});

it("says so when Stripe sends the format that holds no amounts", async () => {
  const secret = "whsec_test", site = await makeSite("s1", { stripe_secret_enc: encrypt(secret) });
  const send = (event: object, key = secret) => {
    const body = JSON.stringify(event), time = Math.floor(Date.now() / 1000), sign = createHmac("sha256", key).update(`${time}.${body}`).digest("hex");
    return POST(new Request(`http://localhost/api/stripe/${site.id}`, { method: "POST", body, headers: { "stripe-signature": `t=${time},v1=${sign}` } }), { params: Promise.resolve({ site: site.id }) });
  };
  const thin = { id: "evt_1", object: "v2.core.event", type: "v1.invoice.paid", livemode: true, created: "2026-12-16T13:00:28.435Z", related_object: { id: "in_1", type: "invoice", url: "/v1/invoices/in_1" } };
  const refused = await send(thin);
  expect(refused.status).toBe(400);
  expect((await refused.json()).error).toContain("Snapshot");
  expect(await sql("select kind from frondsight.signals")).toEqual([{ kind: "stripe_thin" }]);
  expect((await send(thin, "whsec_other")).status).toBe(400);
  const paid = await send({ id: "evt_2", object: "event", type: "invoice.paid", created: 1_796_000_000, livemode: true, data: { object: { id: "in_1", customer: "cus_1", amount_paid: 4900, currency: "eur" } } });
  expect([paid.status, await paid.json()]).toEqual([200, { result: "recorded" }]);
  expect(await sql("select revenue from frondsight.events")).toEqual([{ revenue: 49 }]);
});

it("erases everything about an account", async () => {
  const site = await makeSite();
  await recordBrowserHit(site, page("https://x.se/", { aid: "org1", uid: "u1" }), from(), at("2026-12-01T10:00:00Z"));
  await recordBrowserHit(site, page("https://x.se/", { aid: "org2" }), from("4.4.4.4", UA), at("2026-12-01T10:00:00Z"));
  expect(await eraseAccount(site.id, "org1")).toEqual({ found: true, events: 1 });
  expect(await eraseAccount(site.id, "org9")).toEqual({ found: false, events: 0 });
  for (const table of ["events", "sessions", "accounts"]) expect((await sql(`select count(*) as n from frondsight.${table}`))[0].n, table).toBe(1);
  expect(await sql("select * from frondsight.users")).toHaveLength(0);
});
