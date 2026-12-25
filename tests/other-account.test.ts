import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { form, signedIn } from "./signed-in.ts";
import { linkProvider, linkStripe } from "../app/actions/payments.ts";
import { sendDue } from "../lib/alerts/due.ts";
import type { Outside } from "../lib/core/outside.ts";
import { siteById, type Site } from "../lib/core/sites.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";
import { connectProvider, disconnectProvider, providerStates } from "../lib/payments/connect.ts";
import type { Old } from "../lib/payments/held.ts";
import { save } from "../lib/payments/keep.ts";
import { readProviders } from "../lib/payments/read.ts";
import { countOnce, lookTwice, twiceOf } from "../lib/payments/twice.ts";
import type { Other, Payment, Told } from "../lib/payments/types.ts";
import { stripeClient } from "../lib/stripe/client.ts";
import { connectStripe, disconnectStripe, stripeState } from "../lib/stripe/connect.ts";
import { recordStripe } from "../lib/stripe/record.ts";
import { readStripe } from "../lib/stripe/run.ts";
import { FAKES, FakePolar, FakeShopify, FakeWooCommerce, type FakeProvider } from "./fake-providers.ts";
import { charge, customer, event, FakeStripe, invoice, price, session, subscription } from "./fake-stripe.ts";
import { openMailbox } from "./mailbox.ts";
import { from, hostedOn, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { expectCounted } from "./recount.ts";

/* A key is pasted where payments are already. The same account goes on. Of another one, a person says what becomes of the payments before. */

const HERE = "https://stats.example.com", DAY = 86_400_000, before = (days: number) => new Date(Date.now() - days * DAY);
const box = await openMailbox();
let fakes: FakeProvider[] = [], off: () => void, workspace: string, ann: string, site: Site, said: string[];
beforeEach(async () => {
  await reset(); (globalThis as { __frondsightLines?: unknown }).__frondsightLines = undefined; said = [];
  (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = { instead: url => fakes.map(fake => fake.instead(url)).find(Boolean) ?? "http://127.0.0.1:9", wait: async () => {} };
  for (const way of ["error", "warn", "log"] as const) vi.spyOn(console, way).mockImplementation((...given) => { said.push(given.map(String).join(" ")); });
  off = hostedOn(); workspace = await workspaceIn("active", { created_at: before(800), trial_ends_at: before(780) }); await makeSite("s1", { workspace_id: workspace, currency: "EUR" }); site = (await siteById("s1"))!; ann = (await makeMember("ann@example.com", "admin", workspace)).id;
});
afterEach(async () => { off(); for (const name of ["SMTP_URL", "MAIL_FROM", "PUBLIC_URL"]) delete process.env[name]; box.letters.length = 0; vi.restoreAllMocks(); await Promise.all(fakes.map(fake => fake.stop())); fakes = []; });
afterAll(async () => { (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = undefined; await box.close(); await stop(); });

/** From here on this is who answers. Two accounts at one provider are asked at the same address. */
const only = async <T extends FakeProvider>(fake: T): Promise<T> => { await Promise.all(fakes.map(one => one.stop())); fakes = [await fake.start()]; return fake; };
const connect = (provider: Other, given: Record<string, string>, old?: Old) => connectProvider("s1", provider, given, ann, HERE, old);
async function read() { for (let turn = 0; ; turn++) { const { again } = await readProviders(site, { signal: new AbortController().signal }); if (again || turn > 50) return; } }
const state = async (provider: Other) => (await providerStates(site)).find(item => item.provider === provider);
const total = async () => (await sql<{ n: number; sum: number }>("select count(*)::int as n, coalesce(sum(revenue), 0)::float8 as sum from frondsight.events where site_id = 's1' and revenue is not null"))[0];
const accounts = async () => (await sql("select id from frondsight.accounts where site_id = 's1' order by id")).map(row => row.id as string);
/** The question whether an account knows a payment. */
const ABOUT: Record<Other, RegExp> = { polar: /^\/v1\/orders\/[\w-]+/, paddle: /^\/transactions\/txn_/, dodo: /^\/payments\/pay_/, creem: /transactions\/search.*created_after/, woocommerce: /orders\?include=/, shopify: /node\(/ };
/** Everything about the connection that a question must leave alone. */
const asItStands = () => sql("select to_jsonb(c) as c from frondsight.payment_connections c");

const another = (provider: Other) => (provider === "shopify" ? new FakeShopify(false, "globex.myshopify.com") : provider === "woocommerce" ? new FakeWooCommerce(false, "https://globex.example.com") : Object.assign(new FAKES[provider](false), { account: "another_01" }));

describe.each(Object.keys(FAKES) as Other[])("%s", provider => {
  it("goes on with another key for the same account, also after it was disconnected", async () => {
    const shop = await only(new FAKES[provider](false)); shop.sell(5, Date.now() - 40 * DAY, DAY); expect(await connect(provider, shop.given)).toBeUndefined(); await read(); const was = await total(); expect(was).toEqual({ n: 5, sum: 62.5 });
    // Nothing is read again, and nobody is asked anything.
    expect(await connect(provider, shop.given)).toBeUndefined(); expect(await state(provider)).toMatchObject({ reading: false, waiting: true, payments: 5 }); shop.sold(6, Date.now() - 60_000); await read(); expect(await total()).toEqual({ n: 6, sum: 75 });
    await disconnectProvider("s1", provider); expect(await connect(provider, shop.given)).toBeUndefined(); expect(await state(provider)).toMatchObject({ reading: true, payments: 6 }); await read(); expect(await total()).toEqual({ n: 6, sum: 75 }); await expectCounted(workspace);
  });

  it("is known by its payments, also when nothing but refunds has come since", async () => {
    const shop = await only(new FAKES[provider](false)), paid = [1, 2, 3, 4].map(number => shop.sold(number, Date.now() - (40 - number) * DAY)); for (const one of paid.slice(1)) shop.giveBack(one, Date.now() - 2 * DAY); await connect(provider, shop.given); await read(); expect(await total()).toEqual({ n: 7, sum: 35 });
    await disconnectProvider("s1", provider); expect(await connect(provider, shop.given)).toBeUndefined(); expect(await state(provider)).toMatchObject({ payments: 4, refunds: 3 });
  });

  it("has those tables of yours read from the start that can name its subscriptions and customers, when it comes and when it goes", async () => {
    const line = (name: string, more = {}) => ({ name, table: name, id: "id", account: "id", ...more }), mapping = { accounts: [line("orgs", { stripe_customer: "payer" }), line("people")], subscriptions: [line("subs")], events: [line("orders")] };
    const id = (await sql("insert into frondsight.sources (site_id, name, url_env, mapping) values ('s1', 'Own', 'SOURCE_OWN_URL', $1) returning id", [JSON.stringify(mapping)]))[0].id as string; await sql("insert into frondsight.source_cursors (source_id, stream) select $1, unnest($2::text[])", [id, ["orgs", "people", "subs", "orders"]]);
    /** What is read from its start next time, and whether a read that is running ends. */
    let version = 0; const begins = async () => {
      const lines = (await sql("select stream from frondsight.source_cursors where cursor_ts is null order by stream")).map(row => row.stream), now = (await sql("select version from frondsight.sources"))[0].version as number, ends = now > version;
      await sql("update frondsight.source_cursors set cursor_ts = now(), cursor_id = null"); version = now; return [ends, lines];
    };
    await begins(); const shop = await only(new FAKES[provider](false)); shop.sell(1, Date.now() - 40 * DAY, DAY); await connect(provider, shop.given); expect(await begins()).toEqual([true, ["orgs", "subs"]]);
    await read(); await connect(provider, shop.given); expect(await begins()).toEqual([false, []]); await disconnectProvider("s1", provider); expect(await begins()).toEqual([true, ["orgs", "subs"]]); await disconnectProvider("s1", provider); expect(await begins()).toEqual([false, []]);
  });

  /** Four payments of an account that somebody has left, and the one that takes its place with two. In every shop the first order has the number one, and it is another order all the same. */
  const mixes = provider === "woocommerce";
  async function moved() {
    const old = await only(new FAKES[provider](false)); old.sell(4, Date.now() - 40 * DAY, DAY); await connect(provider, old.given); await read(); expect(await total()).toEqual({ n: 4, sum: 50 });
    const next = await only(another(provider)); next.sell(2, Date.now() - 20 * DAY, DAY, mixes ? 1 : 101); return next;
  }
  it("asks about the payments of another account, and changes nothing before there is an answer", async () => {
    const next = await moved(), row = await asItStands(); for (let tries = 0; tries < 2; tries++) expect(await connect(provider, next.given)).toEqual({ others: 4, mixes });
    if (mixes) await expect(connect(provider, next.given, "keep")).rejects.toThrow("Every shop with WooCommerce counts its orders from one, so the payments of two shops cannot stand side by side here. Take the old ones out, or add another site for this shop.");
    // An answer that never comes is not a no.
    let hurt = 0; next.before = ({ path, query, body }) => { if (ABOUT[provider].test(`${path}?${query} ${body}`)) { hurt++; throw new Error("away"); } };
    await expect(connect(provider, next.given, "drop")).rejects.toThrow(/ has trouble of its own at the moment \(500\)\. Try again in a few minutes\.$/); expect(hurt).toBeGreaterThan(0); next.before = undefined;
    expect(await total()).toEqual({ n: 4, sum: 50 }); expect(await asItStands()).toEqual(row); expect(next.asked.some(line => /POST|DELETE/.test(line) && /webhook/.test(line))).toBe(false); await expectCounted(workspace);
    // Disconnecting does not make them its own, and asking goes without a connection as well.
    await disconnectProvider("s1", provider); expect(await connect(provider, next.given)).toEqual({ others: 4, mixes }); expect(await state(provider)).toBeUndefined();
  });
  if (!mixes) it("keeps them beside those of the new account", async () => {
    const next = await moved(); expect(await connect(provider, next.given, "keep")).toBeUndefined(); expect(await state(provider)).toMatchObject({ reading: true, payments: 4 }); await read(); expect(await total()).toEqual({ n: 6, sum: 75 }); await expectCounted(workspace);
    // The newest are its own now, so nobody is asked a second time.
    expect(await connect(provider, next.given)).toBeUndefined(); expect(await state(provider)).toMatchObject({ reading: false, payments: 6 });
  });
  it("takes them out, with those who only stood here because they had paid", async () => {
    const next = await moved(); expect((await accounts()).length).toBeGreaterThan(0); expect(await connect(provider, next.given, "drop")).toBeUndefined(); expect(await total()).toEqual({ n: 0, sum: 0 }); expect(await accounts()).toEqual([]); await expectCounted(workspace);
    await read(); expect(await total()).toEqual({ n: 2, sum: 25 }); expect(await state(provider)).toMatchObject({ reading: false, payments: 2 }); await expectCounted(workspace);
  });
});

describe("Stripe", () => {
  const KEY = "rk_live_working1234567890", OTHER = "rk_live_another1234567890", TEST = "rk_test_working1234567890", iso = (days: number) => before(days).toISOString();
  const quick = (key: string) => stripeClient(key, async () => {}), read = () => readStripe("s1", { client: quick }), link = (key = KEY, old?: Old) => connectStripe("s1", key, quick, old);
  let shops: FakeStripe[] = [];
  const at = async (shop = new FakeStripe()) => { shops.push(shop); process.env.STRIPE_API_URL = await shop.start(); return shop; };
  afterEach(async () => { await Promise.all(shops.map(shop => shop.stop())); shops = []; delete process.env.STRIPE_API_URL; expect(said.join("\n")).not.toMatch(/working|another1/); });

  const WAYS: Record<string, (shop: FakeStripe, days: number) => void> = {
    "bills of a subscription": (shop, days) => { const who = shop.add("/v1/customers", customer(iso(days))), plan = price(900, { currency: "eur" }), sub = shop.add("/v1/subscriptions", subscription(who, [[plan]], iso(days), { currency: "eur" })); shop.add("/v1/invoices", invoice(sub, [{ amount: 900, from: iso(days), to: iso(days - 30), price: plan }])); },
    "checkouts": (shop, days) => { shop.add("/v1/checkout/sessions", session(iso(days), { amount_total: 900, currency: "eur", mode: "payment", payment_intent: `pi_checkout${days}` })); },
    "a form of one's own": (shop, days) => { shop.add("/v1/charges", charge(900, iso(days), { currency: "eur", payment_intent: `pi_form${days}` })); },
    "payments of the old kind": (shop, days) => { shop.add("/v1/charges", charge(900, iso(days), { currency: "eur" })); },
  };
  it.each(Object.keys(WAYS))("goes on with another key for the same account, by %s", async way => {
    const shop = await at(); WAYS[way](shop, 30); WAYS[way](shop, 20); expect(await link()).toBeUndefined(); expect(await read()).toEqual({ more: false }); expect(await total()).toEqual({ n: 2, sum: 18 });
    expect(await link(OTHER)).toBeUndefined(); expect(await stripeState("s1")).toMatchObject({ stage: null, waiting: true }); shop.asked = []; expect(await read()).toEqual({ more: false }); expect(shop.asked).toHaveLength(1);
    // Without a connection nobody knows how far it got, so everything is read again, and nothing counts twice.
    await disconnectStripe("s1"); expect(await link()).toBeUndefined(); expect(await stripeState("s1")).toMatchObject({ stage: "customers", payments: 2 }); await read(); expect(await total()).toEqual({ n: 2, sum: 18 });
    // The last payment can be deleted over there, and one of the last three is enough.
    await sql("insert into frondsight.events (site_id, ts, name, source, revenue, currency, dedupe_key) values ('s1', now(), 'invoice_paid', 'stripe', 1, 'EUR', 'st:in_gone')"); expect(await link()).toBeUndefined(); expect(await stripeState("s1")).toMatchObject({ stage: null });
  });
  it("takes the first key after a webhook without a question, when it is for the same account", async () => {
    const shop = await at(); WAYS["bills of a subscription"](shop, 30); await recordStripe(site, event("invoice.paid", shop.lists.get("/v1/invoices")![0], iso(30))); expect(await total()).toEqual({ n: 1, sum: 9 });
    expect(await link()).toBeUndefined(); expect(await stripeState("s1")).toMatchObject({ stage: "customers" }); await read(); expect(await total()).toEqual({ n: 1, sum: 9 }); await expectCounted(workspace);
  });
  it("asks about another account, changes nothing before there is an answer, and keeps what is to stay", async () => {
    for (const [way, days] of [["bills of a subscription", 60], ["checkouts", 50], ["a form of one's own", 40], ["payments of the old kind", 30]] as const) { if (!shops.length) await at(); WAYS[way](shops[0], days); }
    await link(); await read(); expect(await total()).toEqual({ n: 4, sum: 36 }); expect(await stripeState("s1")).toMatchObject({ subscriptions: 1 });
    const next = await at(); WAYS.checkouts(next, 10); const row = await sql("select to_jsonb(c) as c from frondsight.stripe_connections c");
    for (let tries = 0; tries < 2; tries++) expect(await link(OTHER)).toEqual({ others: 4, mixes: false });
    let hurt = 0; next.before = path => { if (/charges$/.test(path) && ++hurt > 1) next.trouble.push(...Array.from({ length: 5 }, () => 500)); }; await expect(link(OTHER, "drop")).rejects.toThrow("Try again in a moment."); next.before = undefined; next.trouble.length = 0;
    expect(await sql("select to_jsonb(c) as c from frondsight.stripe_connections c")).toEqual(row); expect(await total()).toEqual({ n: 4, sum: 36 }); expect(await stripeState("s1")).toMatchObject({ subscriptions: 1 });
    // Nobody would say any more when a subscription of the account before ends.
    expect(await link(OTHER, "keep")).toBeUndefined(); expect(await stripeState("s1")).toMatchObject({ stage: "customers", payments: 4, subscriptions: 0 }); await read(); expect(await total()).toEqual({ n: 5, sum: 45 }); await expectCounted(workspace);
    expect(await link()).toBeUndefined(); expect(await stripeState("s1")).toMatchObject({ stage: null });
  });
  it("tells the team once that a key is not taken any more, on both kinds of install, and again when that happens to the next one", async () => {
    Object.assign(process.env, { SMTP_URL: box.url, MAIL_FROM: "stats@example.com", PUBLIC_URL: HERE }); await sql("update frondsight.sites set alert_emails = '{ann@example.com}'"); const letters = async () => { await sendDue(async () => {}); return box.letters.splice(0).map(letter => `${letter.to}: ${letter.headers.subject}\n${letter.text}`); };
    for (const service of [true, false]) {
      if (!service) { off(); off = () => {}; Object.assign(process.env, { SMTP_URL: box.url, MAIL_FROM: "stats@example.com", PUBLIC_URL: HERE }); }
      const shop = await at(); WAYS.checkouts(shop, 3); await link(KEY, "drop"); await read(); shop.keys.delete(KEY);
      // Once can be a slip over there.
      expect((await read()).error).toContain("Stripe does not know this key any more."); expect(await letters()).toEqual([]); await read(); const [letter, ...more] = await letters(); expect(more).toEqual([]);
      expect(letter).toContain("Stripe can no longer be read"); expect(letter).toContain("Stripe does not take this key any more. Nothing new comes in until you paste another one."); expect(letter).toContain("/s1/settings?tab=payments&open=stripe"); expect(letter).not.toMatch(/rk_live|working/);
      for (let turn = 0; turn < 3; turn++) await read(); expect(await letters()).toEqual([]); expect(await stripeState("s1")).toMatchObject({ counts: { checkouts: 1 }, error: expect.stringContaining("does not know this key") }); expect((await stripeState("s1"))!.counts).not.toHaveProperty("told");
      // A right that was taken away needs somebody as well, and what Stripe cannot help does not.
      await link(OTHER); expect(await read()).toEqual({ more: false }); shop.denied.add("event_read"); await read(); expect(await letters()).toEqual([]); await read(); expect(await letters()).toEqual([expect.stringContaining("Payments and subscriptions from Stripe no longer come in. The key may not read Events.")]);
      shop.denied.clear(); expect(await read()).toEqual({ more: false }); for (let turn = 0; turn < 3; turn++) { shop.trouble.push(500, 500, 500, 500, 500); expect(await read()).toHaveProperty("error"); } expect(await letters()).toEqual([]); await read();
    }
  });
  it("says whether whoever pasted the key may take the payments before out, here as with the others", async () => {
    const people = [[await signedIn(await makeMember("ed@example.com", "editor", workspace)), true], [await signedIn(await makeMember("al@example.com", "admin", workspace)), false]] as const, shop = await at(); WAYS.checkouts(shop, 20); await link(); await read(); WAYS.checkouts(await at(), 10);
    for (const [who, keeps] of people) expect(await who.run(() => linkStripe("s1", form({ key: OTHER })))).toEqual({ ok: true, others: 1, mixes: false, keeps });
    const old = await only(new FakePolar(false)); old.sell(2, Date.now() - 20 * DAY, DAY); await connect("polar", old.given); for (let turn = 0; turn < 5; turn++) await readProviders(site, { signal: new AbortController().signal }); const next = await only(new FakePolar(false)); next.sell(1, Date.now() - 5 * DAY, DAY, 101);
    for (const [who, keeps] of people) expect(await who.run(() => linkProvider("s1", "polar", form(next.given)))).toEqual({ ok: true, others: 2, mixes: false, keeps });
  });
  it("asks nobody about a sandbox, whose payments go with it", async () => {
    const shop = await at(); shop.keys.add(TEST); WAYS.checkouts(shop, 20); await link(TEST); await read(); expect(await total()).toEqual({ n: 1, sum: 9 });
    const next = await at(); WAYS.checkouts(next, 10); WAYS.checkouts(next, 9); expect(await link()).toBeUndefined(); expect(await total()).toEqual({ n: 0, sum: 0 }); await read(); expect(await total()).toEqual({ n: 2, sum: 18 }); await expectCounted(workspace);
  });
  it("takes out who only stood here for a payment, and leaves whoever is known from elsewhere", async () => {
    const shop = await at(), look = (key: string, ip: string, days: number) => recordBrowserHit(site, { n: "$pageview", u: "https://shop.example/", k: key, us: "google", um: "cpc" }, from(ip), before(days));
    await look("visit-0001", "9.9.9.1", 0); await look("visit-0002", "9.9.9.2", 0); await look("visit-0003", "9.9.9.3", 0);
    await recordIdentify(site, { accountId: "acme", userId: "u1", accountCreatedAt: iso(0), visit: "fs_visit_visit-0002" }); await recordServerEvents(site, [{ event: "order", id: "o1", revenue: 5, currency: "EUR", accountId: "globex" }]);
    const buy = (visit: string | null, more: object = {}) => shop.add("/v1/checkout/sessions", session(iso(0), { amount_total: 900, currency: "eur", mode: "payment", client_reference_id: visit && `fs_visit_${visit}`, ...more }));
    const known = shop.add("/v1/customers", customer(iso(0), { account_id: "globex" })), loose = shop.add("/v1/customers", customer(iso(0)));
    buy("visit-0001"); buy("visit-0002"); buy("visit-0003", { customer: loose.id }); buy(null, { customer: known.id }); await link(); await read(); expect(await total()).toEqual({ n: 5, sum: 41 });
    const guests = (await accounts()).filter(id => !["acme", "globex"].includes(id)); expect(guests).toHaveLength(2); expect(guests).toContain(loose.id);
    const visits = () => sql("select s.account_id as visit, e.account_id as view from frondsight.sessions s join frondsight.events e on e.session_id = s.id and e.source = 'browser' order by e.dedupe_key"); expect((await visits()).map(row => row.visit)).toEqual([guests.find(id => id !== loose.id), "acme", loose.id]);
    const next = await at(); WAYS.checkouts(next, 0); expect(await link(OTHER)).toEqual({ others: 4, mixes: false }); await link(OTHER, "drop");
    expect(await accounts()).toEqual(["acme", "globex"]); expect(await visits()).toEqual([{ visit: null, view: null }, { visit: "acme", view: "acme" }, { visit: null, view: null }]); expect(await sql("select customer_id from frondsight.stripe_customers")).toEqual([]); expect(await total()).toEqual({ n: 1, sum: 5 }); await expectCounted(workspace);
    await read(); expect(await total()).toEqual({ n: 2, sum: 14 }); await expectCounted(workspace);
  });
  it("counts one's own payments again when those that stood for them are taken out", async () => {
    const shop = await at(); WAYS["bills of a subscription"](shop, 5); const bill = shop.lists.get("/v1/invoices")![0]; await sql("update frondsight.sites set created_at = now() - interval '90 days'"); site = (await siteById("s1", true))!;
    await recordServerEvents(site, [{ event: "order", id: bill.id, revenue: 9, currency: "EUR", timestamp: iso(5), accountId: "acme" }]); await link(); await read(); expect(await total()).toEqual({ n: 2, sum: 18 });
    await countOnce(site, true); expect(await total()).toEqual({ n: 1, sum: 9 }); expect(await twiceOf("s1")).toMatchObject({ once: true, out: 1, working: null });
    // The new account has a payment that one's own server tells of as well.
    const next = await at(); WAYS["bills of a subscription"](next, 4); const newer = next.lists.get("/v1/invoices")![0]; newer.id = "in_newer1234567890"; await recordServerEvents(site, [{ event: "order", id: newer.id, revenue: 9, currency: "EUR", timestamp: iso(4), accountId: "acme" }]); expect(await total()).toEqual({ n: 1, sum: 9 });
    await link(OTHER, "drop"); expect(await twiceOf("s1")).toMatchObject({ once: true, out: 2, working: "off" }); expect((await lookTwice(site)).again).not.toBe(0); expect(await total()).toEqual({ n: 2, sum: 18 });
    await read(); for (let turn = 0; turn < 5; turn++) await lookTwice(site); expect(await total()).toEqual({ n: 2, sum: 18 }); expect(await sql("select source, sum(revenue)::float8 as sum from frondsight.events where was is not null or revenue is not null group by 1 order by 1")).toEqual([{ source: "server", sum: 9 }, { source: "stripe", sum: 9 }]);
    expect(await twiceOf("s1")).toMatchObject({ once: true, out: 1, working: null, found: { payments: 0 } }); await expectCounted(workspace);
  });
});

it("tells the team two weeks before a key ends, once, and what to do about it", async () => {
  Object.assign(process.env, { SMTP_URL: box.url, MAIL_FROM: "stats@example.com", PUBLIC_URL: HERE }); await sql("update frondsight.sites set alert_emails = '{ann@example.com}'"); const shop = await only(new FakePolar(false)); shop.sell(1, Date.now() - DAY); await connect("polar", shop.given); await read();
  let told: Record<string, string> = {}; const until = async (days: number) => { await sql("update frondsight.payment_connections set key_until = $1", [before(-days)]); }, letters = async (days: number) => { ({ told } = await readProviders((await siteById("s1", true))!, { signal: new AbortController().signal, now: before(-days), told })); await sendDue(async () => {}); return box.letters.splice(0).map(letter => `${letter.to}: ${letter.headers.subject}\n${letter.text}`); };
  await until(20); expect(await letters(5)).toEqual([]); const [letter, ...more] = await letters(7); expect(more).toEqual([]); expect(letter).toContain("The key for Polar ends soon"); expect(letter).toMatch(/The key ends on .+\. Make a new one, and paste it under Use another key\./); expect(letter).toContain("/s1/settings?tab=payments&open=polar"); expect(letter).not.toMatch(/polar_oat/);
  expect(await letters(8)).toEqual([]); await until(60); expect(await letters(9)).toEqual([]); expect(await letters(50)).toEqual([expect.stringContaining("The key for Polar ends soon")]);
});
/** Two people paste a key at the same moment, and one of them is wrong. */
it("ends with one of two keys that come at once, and with the payments of that one", async () => {
  const shop = await only(new FakePolar(false)), second = `polar_oat_${"d".repeat(43)}`; shop.sell(3, Date.now() - 10 * DAY, DAY); shop.keys.set(second, { rights: ["orders:read", "subscriptions:read", "refunds:read", "disputes:read"] });
  const both = await Promise.allSettled([connect("polar", shop.given), connect("polar", { key: second })]); expect(both.some(({ status }) => status === "fulfilled")).toBe(true); await read(); expect(await total()).toEqual({ n: 3, sum: 37.5 }); expect(await sql("select count(*)::int as n from frondsight.payment_connections")).toEqual([{ n: 1 }]); await expectCounted(workspace);
});

it("leaves the payments of other providers alone when those of one are taken out", async () => {
  const nobody = { customer: null, account: null, user: null, external: null, hints: [], visit: null, datafast: null }, told = (payments: Partial<Payment>[]): Told => ({ payments: payments.map((one, index) => ({ ...nobody, id: `txn_${index}`, at: before(3), amount: 10, currency: "EUR", reason: null, subscription: null, products: [], checkout: null, test: false, ...one })), refunds: [], disputes: [], subscriptions: [], bills: [], people: [], unread: [] });
  await save(site, "paddle", told([{ customer: "ctm_1" }]), { sure: true, past: true }); const old = await only(new FakePolar(false)); old.sell(2, Date.now() - 20 * DAY, DAY); await connect("polar", old.given); await read(); expect(await total()).toEqual({ n: 3, sum: 35 });
  const next = await only(new FakePolar(false)); next.sell(1, Date.now() - 5 * DAY, DAY, 101); await connect("polar", next.given, "drop"); expect(await total()).toEqual({ n: 1, sum: 10 }); expect(await accounts()).toEqual(["paddle:ctm_1"]); await read(); expect(await total()).toEqual({ n: 2, sum: 22.5 }); await expectCounted(workspace);
});
