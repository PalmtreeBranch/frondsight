import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signedIn } from "./signed-in.ts";
import { runChores } from "../lib/chores/run.ts";
import { payments } from "../lib/chores/payments.ts";
import { forgetKept } from "../lib/core/kept.ts";
import type { Outside } from "../lib/core/outside.ts";
import { siteById } from "../lib/core/sites.ts";
import { askProviderSoon, connectProvider } from "../lib/payments/connect.ts";
import { keyOf } from "../lib/payments/common.ts";
import { readProviders } from "../lib/payments/read.ts";
import { askPaymentsSoon } from "../lib/payments/soon.ts";
import type { Other } from "../lib/payments/types.ts";
import { stripeClient } from "../lib/stripe/client.ts";
import { connectStripe, stripeState } from "../lib/stripe/connect.ts";
import { readDueStripe } from "../lib/stripe/due.ts";
import { readStripe, stripeMinutes } from "../lib/stripe/run.ts";
import { GET as live } from "../app/api/app/[site]/live/route.ts";
import { FakeCreem, FAKES, type FakeProvider } from "./fake-providers.ts";
import { event, FakeStripe, seconds, session } from "./fake-stripe.ts";
import { hostedOn, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";

/* Somebody looks at the page Live, and hears of a payment within a minute, also without a webhook. */

const DAY = 86_400_000, KEY = "rk_live_working1234567890", HERE = "https://stats.example.com", quick = (key: string) => stripeClient(key, async () => {});
let off: () => void, workspace: string, member: Awaited<ReturnType<typeof makeMember>>, ann: string, shops: FakeProvider[] = [], stripe: FakeStripe | undefined;
beforeEach(async () => {
  await reset(); await sql("delete from frondsight.chores"); forgetKept("s1"); (globalThis as { __frondsightLines?: unknown }).__frondsightLines = undefined;
  (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = { instead: url => shops.map(shop => shop.instead(url)).find(Boolean) ?? "http://127.0.0.1:9", wait: async () => {} };
  for (const way of ["error", "warn"] as const) vi.spyOn(console, way).mockImplementation(() => {});
  off = hostedOn(); workspace = await workspaceIn("active", { created_at: new Date(Date.now() - 800 * DAY), trial_ends_at: new Date(Date.now() - 780 * DAY) }); await makeSite("s1", { workspace_id: workspace, currency: "EUR" }); member = await makeMember("ann@example.com", "admin", workspace); ann = member.id;
});
afterEach(async () => { off(); vi.restoreAllMocks(); await Promise.all(shops.map(shop => shop.stop())); shops = []; await stripe?.stop(); stripe = undefined; delete process.env.STRIPE_API_URL; });
afterAll(async () => { (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = undefined; await stop(); });

const own = () => { off(); off = () => {}; };
/** What the background does when it comes round. */
const round = () => runChores("outside", { chores: [payments] });
const readAll = async (now = new Date()) => { const site = (await siteById("s1"))!; for (let turn = 0; ; turn++) { const { again } = await readProviders(site, { signal: new AbortController().signal, now }); if (again || turn > 50) return; } };
async function sells(provider: Other) { const shop = await new FAKES[provider](false).start(); shops.push(shop); shop.sell(3, Date.now() - 20 * DAY, DAY); await connectProvider("s1", provider, shop.given, ann, HERE); await readAll(); shop.asked.length = 0; return shop; }
async function withStripe() { stripe = new FakeStripe(); process.env.STRIPE_API_URL = await stripe.start(); await connectStripe("s1", KEY, quick); await readStripe("s1", { client: quick }); stripe.asked = []; return stripe; }
/** Time goes by for everything that was asked and answered. */
const pass = async (minutes: number) => { forgetKept("s1"); for (const table of ["stripe_connections", "payment_connections"]) await sql(`update frondsight.${table} set asked_at = asked_at - $1 * interval '1 minute', ok_at = ok_at - $1 * interval '1 minute', heard_at = heard_at - $1 * interval '1 minute'`, [minutes]); await sql("update frondsight.payment_connections set counts = counts || jsonb_build_object('whole', (counts ->> 'whole')::float8 - $1 * 60000) where counts ? 'whole'", [minutes]); await sql("update frondsight.chores set next_at = next_at - $1 * interval '1 minute'", [minutes]); };
/** A turn whose time is over as soon as one question was asked. */
async function short() { const { asked } = shops[0], from = asked.length, clock = vi.spyOn(performance, "now").mockImplementation(() => (asked.length > from ? 1e12 : 0)); try { return await readProviders((await siteById("s1"))!, { signal: new AbortController().signal }); } finally { clock.mockRestore(); } }
const waits = () => sql<{ provider: string; waits: boolean }>("select 'stripe' as provider, asked_at is null as waits from frondsight.stripe_connections union all select provider, asked_at is null from frondsight.payment_connections order by 1").then(rows => rows.filter(row => row.waits).map(row => row.provider));
const ago = (at: string | null) => Math.round((Date.now() - Date.parse(at!)) / 60_000), soon = async () => { forgetKept("s1"); return askPaymentsSoon("s1"); };
const here = async (key: string) => (await sql("select 1 from frondsight.events where dedupe_key = $1", [key])).length === 1;

describe.each(Object.keys(FAKES) as Other[])("%s", provider => {
  it("is asked for its newest payments with one question, once a minute while somebody looks", async () => {
    own(); const shop = await sells(provider); expect(await soon()).toEqual({ at: expect.any(String), first: false }); expect(await waits()).toEqual([]);
    await pass(1); const until = await soon(); expect(ago(until!.at)).toBe(1); expect(await waits()).toEqual([provider]);
    // However many look, it is one turn, and the time stays what it is until there is an answer.
    for (let tab = 0; tab < 5; tab++) expect(ago((await soon())!.at)).toBe(1); expect(shop.asked).toEqual([]);
    const paid = shop.sold(900, Date.now() - 1_000); await runChores("outside", { chores: [payments], fresh: true }); expect(await here(keyOf(provider, paid))).toBe(true); expect(ago((await soon())!.at)).toBe(0);
    // The first time it was asked for everything. From then on only for what was just paid, and what is here already stays as it is.
    const before = await sql("select * from frondsight.events order by dedupe_key"); shop.asked.length = 0; await pass(1); await soon(); await round(); expect(shop.asked).toHaveLength(1); expect(await sql("select * from frondsight.events order by dedupe_key")).toEqual(before);
    // One that took its buyer half an hour is found as well. Shopify goes by the time at which an order changed.
    const slow = shop.sold(901, Date.now() - (provider === "shopify" ? 0 : 30 * 60_000)); shop.asked.length = 0; await pass(1); await soon(); await round(); expect(shop.asked).toHaveLength(1); expect(await here(keyOf(provider, slow))).toBe(true); expect(await waits()).toEqual([]);
    // Without anybody who looks, the usual time goes by.
    await pass(1); shop.asked.length = 0; await round(); expect(shop.asked).toEqual([]);
  }, 30_000);
});

describe("a look at the newest payments", () => {
  it("does not take the place of the round every half hour, however long somebody looks", async () => {
    own(); const shop = await sells("polar"), many: number[] = []; await pass(1); await soon(); await round();
    for (let minute = 1; minute <= 62; minute++) { await pass(1); await soon(); shop.asked.length = 0; await round(); many.push(shop.asked.length); }
    expect(many.filter(questions => questions === 1)).toHaveLength(60); expect(many.flatMap((questions, minute) => (questions > 1 ? minute + 1 : []))).toEqual([29, 58]);
  }, 60_000);
  it("fetches what waits at Creem, because only that names the visit, and has it confirmed", async () => {
    own(); const shop = new FakeCreem(false); shops.push(await shop.start()); await connectProvider("s1", "creem", shop.given, ann, "http://localhost:3000"); await readAll(); expect(shop.hooks[0].url).toBeNull(); await pass(1); await soon(); await round(); shop.asked.length = 0;
    const paid = shop.sold(900, Date.now() - 1_000), sale = shop.transactions.at(-1)!; shop.tell("checkout.completed", { id: "ch_1", mode: "prod", object: "checkout", metadata: { frondsight_visit: "fs_visit_visit-0001" }, customer: { id: sale.customer }, product: { id: "prod_1", name: "Handbook" }, order: { id: sale.order, transaction: paid, amount_paid: 1250, currency: "EUR", tax_amount: 250, created_at: new Date().toISOString() } });
    await pass(1); await soon(); await round(); expect(shop.asked.map(line => line.replace(/\?.*|evt_\w+/g, ""))).toEqual(["GET /v1/webhooks/wh_1example/events/pending", "POST /v1/webhooks/wh_1example/events//ack"]); expect(shop.hooks[0].waiting).toEqual([]); expect(await here(keyOf("creem", paid))).toBe(true);
    // Somebody deletes the queue over there. Then the list is asked, and the page of the connection says so after the next round.
    shop.hooks.length = 0; const next = shop.sold(901, Date.now() - 1_000); await pass(1); await soon(); await round(); expect(await here(keyOf("creem", next))).toBe(true);
  }, 30_000);
  it("asks for the time of what went back as well, where the order does not say it", async () => {
    own(); const shop = await sells("woocommerce"), paid = shop.sold(900, Date.now() - 60_000); shop.giveBack(paid, Date.now() - 1_000); await sql("update frondsight.payment_connections set counts = counts || $1", [JSON.stringify({ whole: Date.now() })]); await pass(1); await soon(); await round(); expect(shop.asked).toHaveLength(2);
    expect(await sql("select name, revenue::float8 from frondsight.events where props ->> 'payment' = $1 order by revenue desc", [keyOf("woocommerce", paid)])).toEqual([{ name: "checkout_paid", revenue: 12.5 }, { name: "refund", revenue: -5 }]);
  }, 30_000);
  it("waits like any other question when the provider has trouble, and everything is asked for after that", async () => {
    own(); const shop = await sells("polar"); await pass(1); await soon(); await round(); shop.asked.length = 0; await pass(1); await soon(); shop.trouble = Array(9).fill(503); await round(); const [{ counts, error }] = await sql("select counts, error from frondsight.payment_connections"); expect([counts.failed, error]).toEqual([1, null]);
    // The button asks at once, and for everything.
    shop.trouble = []; shop.asked.length = 0; await pass(1); await soon(); expect(await waits()).toEqual([]); await askProviderSoon("s1", "polar"); await round(); expect(shop.asked.length).toBeGreaterThan(1); expect((await sql("select counts from frondsight.payment_connections"))[0].counts).not.toHaveProperty("look");
  }, 30_000);
  it("does not stand in for a round that takes longer than one turn", async () => {
    own(); const shop = await sells("polar"); await pass(40); const paid = shop.sold(900, Date.now() - 1_000); expect((await short()).again).toBe(0); expect(await sql("select counts ->> 'more' as more from frondsight.payment_connections")).toEqual([{ more: "true" }]);
    // Until it is through, nobody says that the payments are known up to now.
    expect(ago((await soon())!.at)).toBe(40); await pass(1); await soon(); let turns = 1; while (!(await short()).again) turns++; expect(turns).toBeLessThan(5); expect(await here(keyOf("polar", paid))).toBe(true); expect(ago((await soon())!.at)).toBe(0); expect((await sql("select counts from frondsight.payment_connections"))[0].counts).not.toHaveProperty("more");
  }, 30_000);
});

describe("on a service", () => {
  it("leaves Paddle to its half hour, because it counts the questions of all customers together", async () => {
    await sells("polar"); await sells("paddle"); await pass(4); expect(ago((await soon())!.at)).toBe(4); expect(await waits()).toEqual(["polar"]); await readAll();
    // What is known goes only as far as the one that was asked longest ago, or that spoke up itself.
    expect(ago((await soon())!.at)).toBe(4); await sql("update frondsight.payment_connections set heard_at = now() where provider = 'paddle'"); expect(ago((await soon())!.at)).toBe(0);
    own(); await pass(1); await soon(); expect(await waits()).toEqual(["paddle", "polar"]);
  });
  it("asks Stripe in the background, where every customer has a turn", async () => {
    const shop = await withStripe(), later = vi.fn(); await pass(1); expect(ago((await askPaymentsSoon("s1", later))!.at)).toBe(1); expect(later).not.toHaveBeenCalled(); expect(await waits()).toEqual(["stripe"]);
    shop.add("/v1/events", event("checkout.session.completed", session(new Date().toISOString(), { id: "cs_live_new1", amount_total: 900, currency: "eur" }), new Date().toISOString()));
    await readDueStripe(new Date(), site => readStripe(site, { client: quick })); expect(await here("st:cs_live_new1")).toBe(true); expect(shop.asked).toHaveLength(1); expect(ago((await soon())!.at)).toBe(0); expect(await waits()).toEqual([]);
  });
  it("asks nobody for a workspace that takes nothing in, and says until when it knows", async () => {
    await withStripe(); await sells("polar"); await pass(3); await sql("update frondsight.workspaces set ended_at = $1", [new Date(Date.now() - 20 * DAY)]); await sql("update frondsight.billing set status = 'canceled'");
    (await import("../lib/workspace/standing.ts")).forgetStanding(workspace); expect(ago((await soon())!.at)).toBe(3); expect(await waits()).toEqual([]);
  });
});

describe("on an install of one's own", () => {
  it("asks Stripe after the page was answered, once for all who look", async () => {
    const shop = await withStripe(); own(); await pass(1); const work: (() => Promise<unknown>)[] = [], later = (one: () => Promise<unknown>) => { work.push(one); };
    const said = await Promise.all(Array.from({ length: 5 }, () => { forgetKept("s1"); return askPaymentsSoon("s1", later); })); expect(new Set(said.map(one => ago(one!.at)))).toEqual(new Set([1])); expect(work).toHaveLength(1); expect(shop.asked).toEqual([]);
    shop.add("/v1/events", event("checkout.session.completed", session(new Date().toISOString(), { id: "cs_live_new1", amount_total: 900, currency: "eur" }), new Date().toISOString())); await work[0](); expect(await here("st:cs_live_new1")).toBe(true); expect(ago((await soon())!.at)).toBe(0);
    // What goes wrong is told in the settings and in the log, and never to the page.
    shop.keys.clear(); await pass(1); work.length = 0; await askPaymentsSoon("s1", later); await work[0](); expect(await stripeState("s1")).toMatchObject({ error: expect.stringContaining("does not know this key") });
    await pass(5); work.length = 0; expect(ago((await askPaymentsSoon("s1", later))!.at)).toBe(6); expect(work).toEqual([]);
  });
  it("does not hurry what is being read anyway, and says that new ones come after it", async () => {
    const shop = await new FAKES.polar(false).start(); shops.push(shop); await connectProvider("s1", "polar", shop.given, ann, HERE); expect(await soon()).toEqual({ at: expect.any(String), first: true }); await sql("update frondsight.payment_connections set asked_at = now() - interval '5 minutes', ok_at = now()"); expect(await soon()).toEqual({ at: expect.any(String), first: true }); expect(await waits()).toEqual([]);
    // Everything is read once more, and what is new does not wait for that.
    await sql("update frondsight.payment_connections set counts = counts || '{\"again\": 1}'"); expect(await soon()).toMatchObject({ first: false });
  });
  it("has nothing to say where nobody is connected with a key", async () => { own(); expect(await soon()).toBeNull(); expect(await askPaymentsSoon("nobody")).toBeNull(); });
  it("goes by one setting for all of them, and by its former name", () => {
    vi.stubEnv("PAYMENTS_EVERY_MINUTES", ""); expect(stripeMinutes()).toBe(30); vi.stubEnv("STRIPE_EVERY_MINUTES", "10"); expect(stripeMinutes()).toBe(10); vi.stubEnv("PAYMENTS_EVERY_MINUTES", "5"); expect(stripeMinutes()).toBe(5);
    vi.stubEnv("PAYMENTS_EVERY_MINUTES", "0"); expect(stripeMinutes()).toBe(10); vi.unstubAllEnvs();
  });
});

describe("the page Live", () => {
  it("has the payments asked for, tells who may see money until when they are known, and never fails with that", async () => {
    const shop = await withStripe(); own(); await pass(2); const browser = await signedIn(member), ask = async (query = "") => { forgetKept("s1"); const answer = await browser.ask(live, `/api/app/s1/live${query}`, { site: "s1" }); expect(answer.status).toBe(200); return answer.json(); };
    browser.finishes = false; for (const small of ["?brief", "?history", "?today"]) expect(await ask(small)).not.toHaveProperty("paid"); expect(await waits()).toEqual([]);
    expect(ago((await ask()).paid.at)).toBe(2); expect(browser.later).toHaveLength(1); expect(shop.asked).toEqual([]);
    await sql("alter table frondsight.payment_connections rename to away"); try { expect(await ask()).toMatchObject({ visitors: 0, paid: null }); } finally { await sql("alter table frondsight.away rename to payment_connections"); }
  });
});
