import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import Account from "../app/[site]/accounts/[id]/page.tsx";
import { Payments } from "../app/[site]/revenue/payments.tsx";
import { Recurring } from "../app/[site]/revenue/recurring.tsx";
import Visit from "../app/[site]/visits/[id]/page.tsx";
import { GET as timeline } from "../app/api/app/[site]/timeline/route.ts";
import { sendDue } from "../lib/alerts/due.ts";
import { tellWhatHappened } from "../lib/alerts/happen.ts";
import { awaitsOf } from "../lib/alerts/kinds.ts";
import { parseRule } from "../lib/alerts/rules.ts";
import type { Outside } from "../lib/core/outside.ts";
import { encrypt } from "../lib/core/secret.ts";
import { forgetSite, siteById } from "../lib/core/sites.ts";
import { payersFor, payersOf } from "../lib/payments/payer.ts";
import { liveNow } from "../lib/query/live.ts";
import { resolveRange } from "../lib/query/range.ts";
import { visitOf } from "../lib/query/visits.ts";
import { reportByName } from "../lib/reports/registry.ts";
import { memberView, shareView } from "../lib/share/view.ts";
import { demo } from "../scripts/demo.ts";
import { openChats } from "./chat-services.ts";
import { insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";

/* "cus_…" names nobody. Wherever it stands, one click has to lead to the same customer over there, or say what to look for. */

const holder = globalThis as unknown as { __frondsightOutside?: Outside; __frondsightKept?: unknown };
let chats: Awaited<ReturnType<typeof openChats>>, ann: Browser;
beforeAll(async () => { chats = await openChats(); });
beforeEach(async () => { await reset(); delete holder.__frondsightKept; holder.__frondsightOutside = { instead: to => chats.instead(to) }; await makeSite("s1", { name: "Shop", currency: "EUR", timezone: "UTC" }); await makeSite("s2"); ann = await signedIn(await makeMember("ann@example.com")); });
afterAll(async () => { vi.unstubAllEnvs(); delete holder.__frondsightOutside; await chats.close(); await stop(); });

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000), site = async () => (await siteById("s1", true))!, UUID = "0b1e2c3d-0000-4000-8000-000000000007", STRIPE = "https://dashboard.stripe.com";
const connect = (provider: string, over: Record<string, unknown> = {}) => insert("payment_connections", { site_id: "s1", provider, settings: "{}", ...over });
const stripe = (test = false) => insert("stripe_connections", { site_id: "s1", key_enc: encrypt("rk_live_1"), key_end: "0001", heard_at: ago(5), test });
const paid = (minutes: number, over: Record<string, unknown> = {}) => insert("events", { site_id: "s1", ts: ago(minutes), name: "checkout_paid", source: "stripe", revenue: 49, currency: "EUR", ...over, props: JSON.stringify(over.props ?? { customer: "cus_1", payment: "pi_1" }) });
const joined = (id: string, ...customers: string[]) => Promise.all([insert("accounts", { site_id: "s1", id }), ...customers.map(customer_id => insert("stripe_customers", { site_id: "s1", customer_id, account_id: id }))]);
const text = (html: string) => html.replaceAll("<!-- -->", "").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " "), away = (html: string) => [...html.matchAll(/<a [^>]*href="(https:[^"]+)"[^>]*>/g)].map(([tag, address]) => { expect(tag).toContain('target="_blank"'); expect(tag).toContain('rel="noreferrer"'); return address; });

describe("who paid, as the provider knows them", () => {
  it("has the page of a customer at each provider that has one, also when it is not connected any more", async () => {
    const { who } = await payersOf("s1");
    expect(who("cus_1")).toEqual({ provider: "Stripe", what: "customer", id: "cus_1", page: `${STRIPE}/customers/cus_1` }); expect(who(`polar:${UUID}`)).toEqual({ provider: "Polar", what: "customer", id: UUID, page: `https://polar.sh/to/dashboard/customers/${UUID}` });
    expect(who("paddle:ctm_01")).toEqual({ provider: "Paddle", what: "customer", id: "ctm_01", page: "https://vendors.paddle.com/customers-v2/ctm_01" });
    // The address of a shop went with its connection.
    expect(who("wc_524")).toMatchObject({ provider: "WooCommerce", id: "524", page: null }); expect(who("shopify_700")).toMatchObject({ provider: "Shopify", id: "700", page: null });
    await connect("woocommerce", { settings: JSON.stringify({ shop: "https://shop.example.com" }) }); await connect("shopify", { settings: JSON.stringify({ shop: "acme.myshopify.com" }) }); const now = await payersOf("s1");
    expect([now.who("wc_524")!.page, now.who("shopify_700")!.page]).toEqual(["https://shop.example.com/wp-admin/user-edit.php?user_id=524", "https://acme.myshopify.com/admin/customers/700"]);
  });
  it("gives the number where nobody can link to them: at Dodo Payments, at Creem, and for a guest of a shop", async () => {
    await connect("woocommerce", { settings: JSON.stringify({ shop: "https://shop.example.com" }) }); const { who } = await payersOf("s1");
    expect(who("dodo:cus_9")).toEqual({ provider: "Dodo Payments", what: "customer", id: "cus_9", page: null }); expect(who("creem:cust_9")).toEqual({ provider: "Creem", what: "customer", id: "cust_9", page: null });
    expect(who("wc_order_727")).toEqual({ provider: "WooCommerce", what: "order", id: "727", page: null });
  });
  it("goes to the test data while a test key is connected", async () => {
    await stripe(true); await connect("polar", { test: true }); await connect("paddle", { test: true }); const { who, of } = await payersOf("s1");
    expect([who("cus_1"), who(`polar:${UUID}`), who("paddle:ctm_01"), of({ source: "stripe", props: { payment: "pi_1" } })].map(payer => payer!.page)).toEqual([`${STRIPE}/test/customers/cus_1`, `https://sandbox.polar.sh/to/dashboard/customers/${UUID}`, "https://sandbox-vendors.paddle.com/customers-v2/ctm_01", `${STRIPE}/test/payments/pi_1`]);
    // Another site has its own key.
    expect((await payersOf("s2")).who("cus_1")!.page).toBe(`${STRIPE}/customers/cus_1`);
  });
  it("goes to the payment where Stripe made no customer, and nowhere for what no provider told of", async () => {
    const { who, of } = await payersOf("s1");
    expect(of({ source: "stripe", props: { payment: "pi_1", via: "link" } })).toEqual({ provider: "Stripe", what: "payment", id: "pi_1", page: `${STRIPE}/payments/pi_1` });
    for (const event of [{ source: "server", props: { customer: "cus_1", payment: "pi_1" } }, { source: "browser", props: { customer: "cus_1" } }, { source: "stripe", props: { payment: "inv_1" } }, { source: "stripe", props: null }, { source: "polar", props: { payment: "po:1" } }]) expect(of(event), JSON.stringify(event)).toBeNull();
    // Nothing that is no number gets into an address.
    for (const wrong of [null, undefined, 5, "", "acme", "cus_", "cus_1/../../x", "cus_1?a=b", "polar:", "buyer_12", {}]) expect(who(wrong), String(wrong)).toBeNull();
  });
  it("finds everything one account is called, and the last payment of one that has no customer", async () => {
    await joined("acme", "polar:p1", "cus_2", "dodo:cus_3"); expect((await payersFor("s1", "acme")).map(payer => [payer.provider, payer.id])).toEqual([["Stripe", "cus_2"], ["Dodo Payments", "cus_3"], ["Polar", "p1"]]);
    // Nobody knows more about this one than its number, so it goes by that.
    await joined("cus_7", "cus_7"); expect((await payersFor("s1", "cus_7")).map(payer => payer.id)).toEqual(["cus_7"]);
    await joined("buyer_1"); await paid(20, { account_id: "buyer_1", props: { payment: "pi_old" } }); await paid(10, { account_id: "buyer_1", props: { payment: "pi_new" } }); expect(await payersFor("s1", "buyer_1")).toEqual([{ provider: "Stripe", what: "payment", id: "pi_new", page: `${STRIPE}/payments/pi_new` }]);
    expect(await payersFor("s2", "acme")).toEqual([]); expect(await payersFor("s1", "nobody")).toEqual([]);
  });
  it("leads nobody to Stripe for a customer of the made-up site", async () => {
    await demo(); const { of } = await payersOf("demo"), told = await sql("select source, props from frondsight.events where site_id = 'demo' and source = 'stripe'"); expect(told.length).toBeGreaterThan(50); expect(told.filter(({ source, props }) => of({ source, props }))).toEqual([]);
  });
});

describe("the page of an account", () => {
  const show = async (id: string): Promise<string> => ann.show(Account, { site: "s1", id: encodeURIComponent(id) });
  it("opens a customer with one click, and so does each payment in the list", async () => {
    await joined("acme", "cus_1"); await paid(5, { account_id: "acme" }); const html = await show("acme"), page = `${STRIPE}/customers/cus_1`;
    expect(away(html)).toEqual([page, page]); expect(text(html)).toContain("Open in Stripe Actions"); expect(text(html)).not.toContain("At the payment provider");
    const older = await (await ann.ask(timeline, "/api/app/s1/timeline?account=acme", { site: "s1" })).json(); expect(older.steps[0].payer).toEqual({ provider: "Stripe", what: "customer", id: "cus_1", page });
  });
  it("keeps to itself how a payment was tied to its visit", async () => {
    await joined("acme", "cus_1"); await paid(5, { account_id: "acme", props: { customer: "cus_1", payment: "pi_1", subscription: "sub_1", invoice: "in_1", charge: "pi_1", guess: true, total: 60, via: "link", reason: "subscription_create", plan: "Pro" } });
    const { steps } = await (await ann.ask(timeline, "/api/app/s1/timeline?account=acme", { site: "s1" })).json(); expect(steps[0].props).toEqual({ reason: "subscription_create", plan: "Pro" }); expect(text(await show("acme"))).not.toMatch(/guess|via|charge|total/);
  });
  it("lists them when there are several, with a number to copy where there is no page", async () => {
    await joined("acme", "cus_1", "cus_2", "dodo:cus_3"); await paid(5, { account_id: "acme", source: "dodo", props: { customer: "dodo:cus_3", payment: "dodo:pay_1" } }); const html = await show("acme"), words = text(html);
    expect(away(html)).toEqual([`${STRIPE}/customers/cus_1`, `${STRIPE}/customers/cus_2`]); expect(words).toContain("At the payment provider Stripe Customer cus_1 Open Stripe Customer cus_2 Open Dodo Payments Customer cus_3"); expect(words).not.toContain("Open in Stripe"); expect(html).toContain('aria-label="Copy the number of the customer"');
  });
  it("shows nothing of it for one that never paid", async () => { await joined("acme"); const html = await show("acme"); expect(away(html)).toEqual([]); expect(text(html)).not.toMatch(/Open in|payment provider/); });
});

describe("a visit and Live", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  beforeEach(async () => {
    await joined("acme", "cus_1"); await insert("sessions", { id, site_id: "s1", visitor_id: "v1", account_id: "acme", started_at: ago(3), last_at: ago(1), entry_path: "/", exit_path: "/thanks", pageviews: 1, channel: "Direct" });
    await insert("events", { site_id: "s1", session_id: id, visitor_id: "v1", account_id: "acme", ts: ago(3), name: "$pageview", path: "/", source: "browser" }); await paid(2, { account_id: "acme" });
  });
  const payer = { provider: "Stripe", what: "customer", id: "cus_1", page: `${STRIPE}/customers/cus_1` };
  it("lead there for whoever may see both the account and the money", async () => {
    expect((await visitOf(await site(), memberView("viewer"), id))!.entries.map(entry => entry.payer)).toEqual([undefined, payer]); expect((await liveNow(await site(), memberView("viewer"))).events!.map(event => event.payer)).toEqual([payer, undefined]);
    const html = await ann.show(Visit, { site: "s1", id }); expect(new Set(away(html))).toEqual(new Set([payer.page])); expect(text(html)).toMatch(/Who paid Open in Stripe Recognised Signed in/);
  });
  it("name each by its number where the account paid as several customers, and lead to all of them", async () => {
    await joined("other"); for (const customer_id of ["cus_2", "creem:cust_9"]) await insert("stripe_customers", { site_id: "s1", customer_id, account_id: "acme" });
    const several = await ann.show(Visit, { site: "s1", id }); expect(text(several)).toMatch(/Who paid Creem cust_9 Stripe cus_1 Stripe cus_2 Recognised/); expect(several).toContain('aria-label="Open in Stripe: customer cus_2"');
    await insert("stripe_customers", { site_id: "s1", customer_id: "cus_3", account_id: "acme" }); const html = await ann.show(Visit, { site: "s1", id }); expect(text(html)).toMatch(/Who paid (\S+ \S+ ){3}All of them Recognised/); expect(html).toMatch(/href="\/s1\/accounts\/acme\?range=30d"[^>]*>All of them/);
  });
  it("do not call somebody signed in who only paid", async () => {
    for (const number of ["buyer_0123456789ab", "cus_1", "polar:p1"]) { await sql("update frondsight.accounts set id = $1 where site_id = 's1'", [number]); for (const table of ["sessions", "events"]) await sql(`update frondsight.${table} set account_id = $1 where site_id = 's1'`, [number]); expect(text(await ann.show(Visit, { site: "s1", id })), number).toContain("Recognised By their payment"); }
  });
  it("say nothing of it to anybody else", async () => {
    for (const view of [shareView(["visits"]), { ...memberView("viewer"), accounts: false }, { ...memberView("viewer"), money: false }]) {
      delete holder.__frondsightKept; const seen = JSON.stringify([await visitOf(await site(), view, id), await liveNow(await site(), view)]); expect(seen).not.toMatch(/cus_1|pi_1|dashboard\.stripe/);
    }
  });
  it("give programs what they gave before, and the customer with the account", async () => {
    const ask = async (name: string, args: object) => JSON.stringify(await reportByName(name)!.run(await site(), args as never)); expect(await ask("get_visit", { visit_id: id })).not.toMatch(/cus_1|dashboard/); expect(await ask("get_live", {})).not.toMatch(/cus_1|dashboard/);
    expect(JSON.parse(await ask("get_account", { account_id: "acme" })).payers).toEqual([payer]);
  });
});

describe("revenue", () => {
  const show = async (part: typeof Payments | typeof Recurring): Promise<string> => { const range = resolveRange({ range: "30d" }, "UTC"), here = await site(); return ann.show(() => (part as typeof Recurring)({ site: here, range, query: {}, filters: {}, editable: true, role: "admin" } as Parameters<typeof Recurring>[0])); };
  it("has the way there beside each of the latest payments", async () => {
    await paid(5); await paid(6, { source: "creem", props: { customer: "creem:cust_9", payment: "creem:tran_1" } }); await paid(7, { source: "server", props: {} }); const html = await show(Payments);
    expect(away(html)).toEqual([`${STRIPE}/customers/cus_1`]); expect(text(html)).toMatch(/Who paid .*Open in Stripe .*Creem cust_9/); expect(html).toContain('aria-label="Open in Stripe: customer cus_1"');
  });
  it("has no such column where a server sends the payments", async () => { await paid(7, { source: "server", props: { customer: "cus_1" } }); const html = await show(Payments); expect(text(html)).toContain("Latest payments"); expect(text(html)).not.toContain("Who paid"); });
  it("has it beside what comes next and what changed", async () => {
    const plan = { site_id: "s1", source: "stripe", status: "active", customer_id: "cus_1", plan: "Pro", monthly: 49, currency: "EUR", props: "{}" };
    await insert("subscriptions", { ...plan, id: "st:sub_1", started_at: ago(60 * 24 * 5), ends_at: new Date(Date.now() + 5 * 86_400_000) }); await insert("subscription_changes", { site_id: "s1", subscription_id: "st:sub_1", at: ago(60 * 24 * 5), monthly: 49, plan: "Pro", how: "start" });
    const html = await show(Recurring); expect(away(html)).toEqual([`${STRIPE}/customers/cus_1`, `${STRIPE}/customers/cus_1`]); expect(text(html).match(/Who pays/g)).toHaveLength(2);
  });
});

describe("a message", () => {
  const told = async (kind: string, config: object) => {
    const slack = chats.slack(); vi.stubEnv("PUBLIC_URL", "https://stats.example.com"); await sql("update frondsight.sites set slack_webhook_enc = $1 where id = 's1'", [encrypt(slack.url)]); const rule = parseRule({ name: "Rule", kind, config });
    await insert("alert_rules", { site_id: "s1", name: rule.name, kind, config: JSON.stringify(rule.config), awaits: awaitsOf(rule), created_at: ago(60) }); forgetSite("s1"); return slack;
  };
  const go = async () => { await tellWhatHappened(); await sendDue(async () => {}); }, queued = async (row: Promise<Record<string, unknown>>) => { const { id } = await row; await sql("insert into frondsight.alert_queue (site_id, event_id) values ('s1', $1) on conflict do nothing", [id]); };
  it("about a payment has a link to whoever paid, and tells a program who that is", async () => {
    const slack = await told("payment", { which: "all", from: null, only: [] }); await joined("acme", "cus_1"); await queued(paid(1, { account_id: "acme" })); await go();
    expect(slack.seen).toHaveLength(1); expect(slack.seen[0].text).toContain("Open in Stripe"); expect(JSON.stringify(slack.seen[0])).toContain(`${STRIPE}/customers/cus_1`);
    expect(await sql("select about -> 'facts' -> 'payer' as payer from frondsight.sent")).toEqual([{ payer: { provider: "Stripe", what: "customer", id: "cus_1", page: `${STRIPE}/customers/cus_1` } }]);
  });
  it("has the number where there is no page, and nothing for a payment that a server sent", async () => {
    const slack = await told("payment", { which: "all", from: null, only: [] }); await queued(paid(1, { source: "dodo", props: { customer: "dodo:cus_9", payment: "dodo:pay_1" } })); await go(); expect(slack.seen[0].text).toContain("Customer at Dodo Payments: cus_9");
    await sql("delete from frondsight.sent"); await queued(paid(1, { source: "server", props: { customer: "cus_1" } })); await go(); expect(slack.seen).toHaveLength(2); expect(JSON.stringify(slack.seen[1])).not.toMatch(/dashboard|cus_1/);
  });
});
