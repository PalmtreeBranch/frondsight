import { afterAll, beforeEach, expect, it } from "vitest";
import { at, from, makeSite, reset, sql, stop, UA } from "./helpers.ts";
import { eraseAccount } from "../lib/ingest/erase.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";
import { dropOldSalts } from "../lib/ingest/identity.ts";
import { recordStripe } from "../lib/ingest/stripe.ts";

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

it("links a visit to the account that signs up in it, and gives the account its channel", async () => {
  const site = await makeSite();
  const now = new Date(), t = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
  await recordBrowserHit(site, page("https://x.se/", { us: "facebook", um: "cpc", uc: "winter" }), from(), t(-20));
  await recordBrowserHit(site, page("https://x.se/signup"), from(), t(-10));
  await recordBrowserHit(site, { n: "signup_completed", u: "https://x.se/signup", uid: "u1", aid: "org1" }, from(), t(-5));
  expect(await sql("select distinct account_id, user_id from frondsight.events")).toEqual([{ account_id: "org1", user_id: "u1" }]);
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

it("erases everything about an account", async () => {
  const site = await makeSite();
  await recordBrowserHit(site, page("https://x.se/", { aid: "org1", uid: "u1" }), from(), at("2026-12-01T10:00:00Z"));
  await recordBrowserHit(site, page("https://x.se/", { aid: "org2" }), from("4.4.4.4", UA), at("2026-12-01T10:00:00Z"));
  expect(await eraseAccount(site.id, "org1")).toEqual({ found: true, events: 1 });
  expect(await eraseAccount(site.id, "org9")).toEqual({ found: false, events: 0 });
  for (const table of ["events", "sessions", "accounts"]) expect((await sql(`select count(*) as n from frondsight.${table}`))[0].n, table).toBe(1);
  expect(await sql("select * from frondsight.users")).toHaveLength(0);
});
