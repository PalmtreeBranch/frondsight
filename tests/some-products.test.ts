import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Outside } from "../lib/core/outside.ts";
import { siteById } from "../lib/core/sites.ts";
import { recordBrowserHit, recordServerEvents } from "../lib/ingest/record.ts";
import { chooseProducts, readAgain } from "../lib/payments/again.ts";
import { providerBy } from "../lib/payments/all.ts";
import { keyOf, nameFor } from "../lib/payments/common.ts";
import { connection, connectProvider, linkOf, providerStates } from "../lib/payments/connect.ts";
import { hear, readProviders } from "../lib/payments/read.ts";
import { choiceOf, chosenFrom, MOST, newlySold, undecided, type Chosen } from "../lib/payments/sold.ts";
import type { Other } from "../lib/payments/types.ts";
import { freshWords } from "../lib/payments/words.ts";
import { FAKES, FakePolar, type FakeProvider } from "./fake-providers.ts";
import { from, hostedOn, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { asItIs, expectCounted } from "./recount.ts";

/* "Only some products": one account sells for several sites, and each of them counts its own. */

const HOUR = 3_600_000, DAY = 24 * HOUR, /** Somebody who is in for every site. */ ADMIN = { id: "", all: true };
let shop: FakeProvider, shops: FakeProvider[], workspace: string, ann: string, off: () => void;
beforeEach(async () => {
  await reset(); off = hostedOn(); shops = []; workspace = await workspaceIn("active", { created_at: new Date(Date.now() - 1_200 * DAY), trial_ends_at: new Date(Date.now() - 1_180 * DAY) });
  for (const id of ["s1", "s2"]) await makeSite(id, { workspace_id: workspace, currency: "USD" });
  ann = (await makeMember("ann@example.com", "admin", workspace)).id;
  (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = { instead: url => shop.instead(url) ?? "http://127.0.0.1:9", wait: async () => {} };
  for (const way of ["error", "warn", "log"] as const) vi.spyOn(console, way).mockImplementation(() => {});
});
afterEach(async () => { try { await expectCounted(workspace); } finally { vi.useRealTimers(); vi.restoreAllMocks(); off(); for (const one of shops) await one.stop(); } });
afterAll(async () => { (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = undefined; await stop(); });

const open = async (provider: Other, filled = true) => { shop = await new FAKES[provider](filled).start(); shops.push(shop); return shop; };
const turn = async (id = "s1", now = new Date()) => readProviders((await siteById(id))!, { signal: new AbortController().signal, now });
async function read(id = "s1", now = new Date()) { for (let turns = 0; ; turns++) { const answer = await turn(id, now); if (answer.again || turns > 60) return answer; } }
const connect = async (provider: Other, id = "s1") => { await connectProvider(id, provider, shop.given, ann, "http://localhost:3000"); await read(id); };
const state = async (id = "s1") => (await providerStates((await siteById(id))!))[0];
/** Everything that hangs on payments, without the numbers of the rows. */
const all = async (id = "s1") => ({
  lines: await sql("select dedupe_key as key, ts, name, source, account_id, user_id, revenue, currency, was, was_currency, props from frondsight.events where site_id = $1 and source <> 'browser' order by ts, dedupe_key", [id]),
  plans: await sql("select id, account_id, customer_id, plan, status, monthly, currency, started_at, trial_ends_at, canceled_at, ended_at, props, lasting from frondsight.subscriptions where site_id = $1 order by id", [id]),
  worth: await sql("select subscription_id, at, monthly, plan from frondsight.subscription_changes where site_id = $1 order by subscription_id, at", [id]),
  accounts: await sql("select id, created_at, channel, attributed_by from frondsight.accounts where site_id = $1 order by id", [id]), customers: await sql("select customer_id, account_id from frondsight.stripe_customers where site_id = $1 order by 1", [id]),
});
/** Ticks the ones with these names, and nothing else. */
async function tick(names: string[], { nameless = true, now, id = "s1" }: { nameless?: boolean; now?: Date; id?: string } = {}) {
  const { choice, provider } = await state(id), products = choice!.products; for (const name of names) expect(products.map(product => product.name)).toContain(name);
  await chooseProducts(id, provider, { shown: products.map(product => product.id), ticked: products.filter(({ name }) => names.includes(name!)).map(product => product.id), nameless }, ADMIN, now);
}
const everything = async (now?: Date) => tick((await state()).choice!.products.map(({ name }) => name!), { now });

/** What each of the two sells: the one that is ticked, what it brings beside it, and who had paid for something else only. */
const CASES = {
  polar: {
    keep: ["Solo Plan", "Handbook"], names: ["Handbook", "Lifetime Licence", "Pro Plan", "Solo Plan"], gone: ["acct_42", "acct_77"],
    without: (one: any) => { const mine = (item: any) => ["Solo Plan", "Handbook"].includes(item.product.name); one.orders = one.orders.filter(mine); one.subscriptions = one.subscriptions.filter(mine); one.refunds = one.refunds.filter((item: any) => one.orders.some((order: any) => order.id === item.order_id)); },
    dispute: (one: any, payment: string, at: number) => one.disputes.push({ created_at: new Date(at).toISOString(), modified_at: new Date(at).toISOString(), id: "00000008-0000-4000-8000-000000000001", status: "lost", resolved: true, closed: true, amount: 1250, currency: "eur", order_id: payment, payment_id: "00000007-0000-4000-8000-000000000001" }),
  },
  paddle: {
    keep: ["Handbook", "Acme Edit for learner pilots"], names: ["Acme Edit Enterprise", "Acme Edit for learner pilots", "Acme Edit Pro", "Analytics addon", "Custom domains", "Handbook", "VIP support"], gone: ["paddle:ctm_01hv6y1jedq4p1n0yqn5ba3ky4"],
    without: (one: any) => { const mine = (names: any[]) => names.some(name => ["Handbook", "Acme Edit for learner pilots"].includes(name)); one.transactions = one.transactions.filter((item: any) => mine(item.details.line_items.map((line: any) => line.product.name))); one.subscriptions = one.subscriptions.filter((item: any) => mine(item.items.map((line: any) => line.product.name))); one.adjustments = one.adjustments.filter((item: any) => one.transactions.some((paid: any) => paid.id === item.transaction_id)); },
    dispute: (one: any, payment: string, at: number) => { const paid = one.transactions.find((item: any) => item.id === payment), time = new Date(at).toISOString(); one.adjustments.push({ id: payment.replace("txn", "adj_d"), action: "chargeback", type: "full", transaction_id: payment, subscription_id: null, customer_id: paid.customer_id, reason: "error", currency_code: paid.currency_code, status: "approved", items: [], totals: { subtotal: "1000", tax: "250", total: "1250", currency_code: paid.currency_code }, created_at: time, updated_at: time }); paid.updated_at = time; },
  },
} as const;
/** Another product of the shop, sold once. */
function other(provider: Other, one: FakeProvider, number: number, at: number, name: string | null, id = "x1"): string {
  const payment = one.sold(number, at), item = one.money().at(-1);
  if (provider === "polar") Object.assign(item, name === null ? { product_id: null, product: null } : { product_id: `00000003-0000-4000-8000-0000000000${id}`, product: { id: `00000003-0000-4000-8000-0000000000${id}`, name, metadata: {} } });
  else { const product = name === null ? null : { id: `pro_01${id}`, name }; item.items[0].price.product_id = product?.id ?? null; item.details.line_items[0].product = product; }
  return payment;
}

describe.each(["polar", "paddle"] as const)("%s", provider => {
  const { keep, names, gone, without, dispute } = CASES[provider];

  it("takes out what is not ticked, with all that hangs on it, and brings it back to the cent", async () => {
    const fill = async () => { const one = await open(provider), at = Date.parse("2026-11-20T08:00:00Z"), sold = one.sell(4, at, DAY); one.giveBack(sold[1], at + 5 * DAY); dispute(one, sold[2], at + 6 * DAY); return one; };
    const mine = await fill(); await connect(provider); const before = await all(); expect(before.lines.length).toBeGreaterThan(7);
    expect((await state()).choice).toMatchObject({ all: true, nameless: true, crowded: false, due: null }); expect((await state()).choice!.products.map(({ name, counts, fresh }) => [name, counts, fresh])).toEqual(names.map(name => [name, true, false]));
    await tick([...keep]); expect(await state()).toMatchObject({ waiting: true, choice: { all: false, nameless: true, due: expect.any(Date) } }); expect((await state()).choice!.due!.getTime()).toBeLessThanOrEqual(Date.now());
    await read(); const after = await all(); expect((await state()).choice).toMatchObject({ all: false, due: null }); expect((await state()).choice!.products.filter(({ counts }) => counts).map(({ name }) => name)).toEqual([...keep].sort());
    // It is as if the others had never been sold.
    const less = await fill(); without(less); await connect(provider, "s2"); expect(after).toEqual(await all("s2")); expect(after.lines.length).toBeLessThan(before.lines.length);
    expect(before.accounts.map(row => row.id)).toEqual(expect.arrayContaining([...gone])); for (const id of gone) expect(after.accounts.map(row => row.id)).not.toContain(id);
    // Nothing more goes with the next rounds, and nothing comes back.
    shop = mine; await readAgain("s1", provider, new Date(Date.now() + 2 * HOUR)); await read("s1", new Date(Date.now() + 2 * HOUR)); expect(await all()).toEqual(after);
    await everything(new Date(Date.now() + 4 * HOUR)); await read("s1", new Date(Date.now() + 4 * HOUR)); expect(await all()).toEqual(before); expect((await state()).choice).toMatchObject({ all: true, due: null });
  });

  it.each([["a table of yours holds it", "made_by = gen_random_uuid()"], ["something is known about it", `props = '{"seats": 3}'`], ["it is known when they signed up", "created_at = now() - interval '1 year'"]])("leaves an account here that is known from elsewhere: %s", async (_, known) => {
    (await open(provider)).sell(4, Date.parse("2026-11-20T08:00:00Z"), DAY); await connect(provider); await sql(`update frondsight.accounts set ${known} where id = any($1)`, [gone]); await asItIs(workspace); await tick([...keep]); await read();
    const { accounts, lines } = await all(); expect(accounts.map(({ id }) => id)).toEqual(expect.arrayContaining([...gone])); expect(lines.filter(({ account_id }) => (gone as readonly string[]).includes(account_id))).toEqual([]);
  });

  it("puts a second change right when the hour is over, and what comes in goes by it at once", async () => {
    const one = await open(provider, false), at = Date.now() - 20 * DAY, first = one.sold(1, at), pen = other(provider, one, 2, at + DAY, "Pen"), second = one.sold(5, at + 2 * DAY); await connect(provider); expect((await all()).lines).toHaveLength(3);
    await tick(["Handbook"]); await read(); expect((await all()).lines.map(line => line.key)).toEqual([first, second].map(id => keyOf(provider, id))); await expect(readAgain("s1", provider)).rejects.toThrow(/within the last hour/);
    // A second change is kept. What was paid before waits, and says until when.
    await tick(["Pen"]); const { due } = (await state()).choice!; expect(due!.getTime()).toBeGreaterThan(Date.now() + 59 * 60_000); expect(due!.getTime()).toBeLessThanOrEqual(Date.now() + 60 * 60_000);
    const late = other(provider, one, 3, Date.now() - 2_000, "Pen"), not = one.sold(4, Date.now() - 1_000); await sql("update frondsight.payment_connections set asked_at = null"); await read();
    expect((await all()).lines.map(line => line.key)).toEqual([first, late].map(id => keyOf(provider, id))); expect(await state()).toMatchObject({ again: false, choice: { due } });
    // It begins by itself, and the answer said when to come again.
    expect((await turn("s1", new Date(due!.getTime() - 10 * 60_000))).again).toBeLessThanOrEqual(10); await read("s1", new Date(due!.getTime() + 1_000));
    expect((await all()).lines.map(line => line.key)).toEqual([pen, late].map(id => keyOf(provider, id))); expect((await state()).choice).toMatchObject({ due: null }); expect((await all()).lines.map(line => line.key)).not.toContain(keyOf(provider, not));
  });

  it("names what is new since, and counts it only when somebody ticks it", async () => {
    const one = await open(provider, false), at = Date.now() - 20 * DAY; one.sold(1, at); other(provider, one, 2, at + DAY, "Pen"); await connect(provider); await tick(["Handbook"]); await read();
    const late = other(provider, one, 3, Date.now() - 1_000, "Lamp", "x2"); await sql("update frondsight.payment_connections set asked_at = null"); await read();
    expect((await all()).lines).toHaveLength(1); expect((await state()).choice!.products.map(({ name, counts, fresh }) => [name, counts, fresh])).toEqual([["Handbook", true, false], ["Lamp", false, true], ["Pen", false, false]]);
    // Who leaves it unticked has answered. Nothing is read again for that.
    await tick(["Handbook"]); expect((await state()).choice).toMatchObject({ due: null }); expect((await state()).choice!.products.some(({ fresh }) => fresh)).toBe(false);
    await tick(["Handbook", "Lamp"], { now: new Date(Date.now() + 2 * HOUR) }); await read("s1", new Date(Date.now() + 2 * HOUR)); expect((await all()).lines.map(line => line.key)).toContain(keyOf(provider, late)); expect((await all()).lines).toHaveLength(2);
    // With all of them ticked the next one counts by itself.
    await everything(new Date(Date.now() + 4 * HOUR)); await read("s1", new Date(Date.now() + 4 * HOUR)); other(provider, one, 5, Date.now(), "Chair", "x3"); await sql("update frondsight.payment_connections set asked_at = null"); await read("s1", new Date(Date.now() + 5 * HOUR));
    expect((await all()).lines).toHaveLength(4); expect((await state()).choice!.products.find(({ name }) => name === "Chair")).toMatchObject({ counts: true, fresh: false });
  });

  it("knows payments that name no product", async () => {
    const one = await open(provider, false), at = Date.now() - 20 * DAY, first = one.sold(1, at), pen = other(provider, one, 2, at + DAY, "Pen"), bare = other(provider, one, 3, at + 2 * DAY, null); await connect(provider); expect((await all()).lines).toHaveLength(3);
    await tick(["Handbook", "Pen"], { nameless: false }); await read(); expect((await all()).lines.map(line => line.key)).toEqual([first, pen].map(id => keyOf(provider, id))); expect((await state()).choice).toMatchObject({ all: false, nameless: false });
    await tick([], { nameless: true, now: new Date(Date.now() + 2 * HOUR) }); await read("s1", new Date(Date.now() + 2 * HOUR)); expect((await all()).lines.map(line => line.key)).toEqual([keyOf(provider, bare)]);
    await expect(tick([], { nameless: false })).rejects.toThrow(/^Tick at least one, or nothing from (Polar|Paddle) counts here\. To take in nothing at all, disconnect it\.$/);
  });

  it("reads by the choice from the beginning when somebody makes it at once", async () => {
    const one = await open(provider, false), at = Date.now() - 20 * DAY, first = one.sold(1, at); other(provider, one, 2, at + DAY, "Pen"); await connectProvider("s1", provider, shop.given, ann, "http://localhost:3000");
    expect((await state()).choice!.products.map(({ name }) => name)).toEqual(["Handbook", "Pen"]); await tick(["Handbook"]); expect(await state()).toMatchObject({ reading: true, choice: { due: null } });
    await read(); expect((await all()).lines.map(line => line.key)).toEqual([keyOf(provider, first)]); expect(await sql("select again_at, stage, counts -> 'chose' as chose from frondsight.payment_connections")).toEqual([{ again_at: null, stage: null, chose: null }]);
    // The same account with another key keeps what was chosen, and a disconnected one forgets it.
    await connect(provider); expect((await state()).choice).toMatchObject({ all: false }); expect((await all()).lines).toHaveLength(1);
  });

  it("drops what a page read by an older choice, and reads it by the new one", async () => {
    const one = await open(provider, false), at = Date.now() - 20 * DAY, first = one.sold(1, at); other(provider, one, 2, at + DAY, "Pen"); await connect(provider); await everything();
    // Somebody saves while a page is on its way.
    let done = false; one.before = async () => { if (!done) { done = true; await tick(["Handbook"]); } }; other(provider, one, 3, Date.now() - 1_000, "Pen"); await sql("update frondsight.payment_connections set asked_at = null");
    expect((await turn()).again).toBe(1); expect((await all()).lines).toHaveLength(2); await read(); expect((await all()).lines.map(line => line.key)).toEqual([keyOf(provider, first)]); expect((await state()).choice).toMatchObject({ all: false, due: null });
  });
});

describe("messages", () => {
  const tell = async (id: string, type: string, data: unknown) => { const provider = providerBy("polar")!, row = (await connection(id, "polar"))!, link = linkOf(row)!; await hear((await siteById(id))!, provider, row, link, { headers: new Headers(), body: JSON.stringify({ type, timestamp: new Date().toISOString(), data }) }, { id: `msg_${Math.random()}`, timed: true }); };
  it("go by the choice, and name what is new", async () => {
    const one = await open("polar", false) as FakePolar, at = Date.now() - 20 * DAY; one.sold(1, at); other("polar", one, 2, at + DAY, "Pen"); await connect("polar"); await tick(["Handbook"]); await read();
    const yes = one.sold(3, Date.now() - 3_000), no = other("polar", one, 4, Date.now() - 2_000, "Pen"), fresh = other("polar", one, 5, Date.now() - 1_000, "Lamp", "x2"), order = (id: string) => one.orders.find(item => item.id === id);
    for (const id of [yes, no, fresh]) await tell("s1", "order.paid", order(id)); expect((await all()).lines.map(line => line.key)).toEqual([keyOf("polar", (await one.orders)[0].id), keyOf("polar", yes)]); expect((await state()).choice!.products.find(({ name }) => name === "Lamp")).toMatchObject({ fresh: true, counts: false });
    // What goes back of something that does not count is not taken off.
    one.giveBack(no, Date.now()); one.giveBack(yes, Date.now()); for (const refund of one.refunds) await tell("s1", "refund.updated", refund); await tell("s1", "order.refunded", order(no)); expect((await all()).lines.filter(line => line.name === "refund").map(line => line.props.payment)).toEqual([keyOf("polar", yes)]);
    expect((await sql("select count(*)::int as n from frondsight.accounts where site_id = 's1'"))[0].n).toBe(2);
  });
});

describe("a subscription that went from one product to another", () => {
  it("begins with its first payment that counts", async () => {
    const one = await open("polar", false) as FakePolar, at = Date.now() - 80 * DAY, id = "00000005-0000-4000-8000-000000000001", said = async () => (await all()).lines.map(line => [line.name, line.props.plan, line.props.reason]);
    for (const [n, product, why] of [[1, "Pen", "create"], [2, "Pen", "cycle"], [3, "Handbook", "update"], [4, "Handbook", "cycle"]] as const) { if (product === "Pen") other("polar", one, n, at + n * 15 * DAY, "Pen"); else one.sold(n, at + n * 15 * DAY); Object.assign(one.orders.at(-1), { customer_id: one.orders[0].customer_id, customer: one.orders[0].customer, subscription_id: id, subscription: { metadata: {} }, billing_reason: `subscription_${why}` }); }
    one.giveBack(one.orders[2].id, at + 50 * DAY); await connect("polar"); expect(await said()).toEqual([["invoice_paid", "Pen", "new"], ["invoice_paid", "Pen", "renewal"], ["invoice_paid", "Handbook", "change"], ["refund", "Handbook", "change"], ["invoice_paid", "Handbook", "renewal"]]);
    // What is not counted any more says nothing about the others either, from the very turn that takes it out.
    await tick(["Handbook"]); await read(); expect(await said()).toEqual([["invoice_paid", "Handbook", "new"], ["refund", "Handbook", "new"], ["invoice_paid", "Handbook", "renewal"]]);
    await everything(new Date(Date.now() + 2 * HOUR)); await read("s1", new Date(Date.now() + 2 * HOUR)); expect((await said()).map(([,, reason]) => reason)).toEqual(["new", "renewal", "change", "change", "renewal"]);
  });
});

describe("who had bought what does not count", () => {
  /** A visit whose number the checkout carried. */
  const look = async (key: string, at: number, ip: string) => recordBrowserHit((await siteById("s1"))!, { n: "$pageview", u: "https://shop.example/", k: key, us: "google", um: "cpc" }, from(ip), new Date(at));
  it("stays when anything else is known of them, and is a stranger again when not", async () => {
    const one = await open("polar", false) as FakePolar, at = Date.now() - 2 * HOUR, key = (n: number) => `b1d7e0a4-52c9-4f7e-8a36-0c9e4d2f7b0${n}`;
    for (const n of [1, 2, 3]) { await look(key(n), at + n * 60_000, `9.9.9.${n}`); other("polar", one, n, at + n * 60_000 + 30_000, "Pen"); one.orders.at(-1).metadata = { reference_id: `fs_visit_${key(n)}` }; }
    // The second one buys something that counts as well. The third signed up. The fourth is only named by the payment, and the fifth by your server too.
    one.sold(4, at + 10 * 60_000); Object.assign(one.orders.at(-1), { customer_id: one.orders[1].customer_id, customer: one.orders[1].customer }); await recordServerEvents((await siteById("s1"))!, [{ event: "signup", accountId: "acme", userId: "u1", visit: `fs_visit_${key(3)}`, timestamp: new Date(at + 3 * 60_000 + 10_000).toISOString() }]);
    for (const [n, external] of [[5, "org_5"], [6, "org_6"]] as const) { other("polar", one, n, at + n * 60_000, "Pen"); one.orders.at(-1).customer.external_id = external; } await recordServerEvents((await siteById("s1"))!, [{ event: "report_made", accountId: "org_6" }]);
    await connect("polar"); const ids = async () => (await sql("select id from frondsight.accounts where site_id = 's1' order by id")).map(row => row.id as string), before = await ids(); expect(before).toEqual(expect.arrayContaining(["acme", "org_5", "org_6"])); expect(before).toHaveLength(5);
    const visits = () => sql("select account_id is null as nobody from frondsight.sessions where site_id = 's1' order by started_at"); expect(await visits()).toEqual([{ nobody: false }, { nobody: false }, { nobody: false }]);
    await tick(["Handbook"]); await read(); const after = await ids(); expect(after).toHaveLength(3); expect(after).toEqual(expect.arrayContaining(["acme", "org_6"])); expect(after).not.toContain("org_5"); expect(await visits()).toEqual([{ nobody: true }, { nobody: false }, { nobody: false }]);
    await everything(new Date(Date.now() + 2 * HOUR)); await read("s1", new Date(Date.now() + 2 * HOUR)); expect(await ids()).toEqual(before); expect(await visits()).toEqual([{ nobody: false }, { nobody: false }, { nobody: false }]);
  });
});

describe("what somebody ticked", () => {
  it("holds for what stood in the form, and only for that", () => {
    const sold = { a: "Pro", b: "Team", c: null };
    expect(chosenFrom(sold, ["a", "b", "c"], ["a", "b", "c"], true)).toBeNull(); expect(chosenFrom(sold, ["a", "b", "c"], ["a"], true)).toEqual({ products: ["a"], not: ["b", "c"], nameless: true }); expect(chosenFrom(sold, ["a", "b", "c"], ["a", "b", "c"], false)).toEqual({ products: ["a", "b", "c"], not: [], nameless: false });
    // Something that came in while the form was open was not decided, and what nobody sells is nothing.
    const chosen = chosenFrom(sold, ["a", "b", "zz"], ["a", "zz"], true)!; expect(chosen).toEqual({ products: ["a"], not: ["b"], nameless: true }); expect(undecided(sold, chosen)).toEqual(["c"]); expect(undecided(sold, null)).toEqual([]);
  });
  it("is chosen from a list that has an end", () => {
    expect(newlySold({}, [{ id: "a", name: "Pro" }, { id: null, name: "Nothing" }, { id: "a", name: null }])).toEqual({ a: "Pro" }); expect(newlySold({ a: "Pro" }, [{ id: "a", name: "Pro" }, { id: "a", name: null }])).toBeNull(); expect(newlySold({ a: "Pro" }, [{ id: "a", name: "Pro 2" }])).toEqual({ a: "Pro 2" });
    const many = Object.fromEntries(Array.from({ length: MOST - 1 }, (_, index) => [`p${index}`, `Product ${index}`])); expect(newlySold(many, [{ id: "x", name: "X" }, { id: "y", name: "Y" }])).toEqual({ x: "X" }); expect(newlySold({ ...many, x: "X" }, [{ id: "y", name: "Y" }])).toBeNull();
    // An id that is a word of the language itself is a name like any other.
    expect(newlySold({}, [{ id: "constructor", name: "C" }])).toEqual({ constructor: "C" });
  });
  it("is a name that somebody knows again, however long it is", () => {
    const long = `Annual subscription ${"to everything ".repeat(40)}`;
    expect(nameFor(long, true)).toBe(long.slice(0, 200).trim()); expect(nameFor("  Pro\u202e ", true)).toBe("Pro"); expect(nameFor("Course of jane.doe@example.com", true)).toBeNull();
    expect(freshWords("Stripe", ["Pro", long]).title).toBe("New at Stripe: Pro and Annual subscription to everything to everything to everythi…"); expect(freshWords("Polar", ["A", "B", "C", "D", "E"]).title).toBe("New at Polar: A, B, C and 2 more");
  });
  it("is offered only where there is something to choose between", () => {
    const none: Chosen | null = null, row = (sold: Record<string, string | null>, chosen: Chosen | null = none) => ({ sold, chosen, again_at: null, counts: {} });
    expect(choiceOf(row({}), false)).toBeNull(); expect(choiceOf(row({ a: "Pro" }), false)).toBeNull(); expect(choiceOf(row({ a: "Pro" }), true)).toMatchObject({ products: [{ id: "a" }] }); expect(choiceOf(row({}), true)).toBeNull(); expect(choiceOf(row({ a: "Pro", b: null }), false)!.products.map(({ id }) => id)).toEqual(["a", "b"]);
    // Whoever chose can always change it, also when one product is left.
    expect(choiceOf(row({ a: "Pro" }, { products: ["a"], not: [], nameless: false }), false)).toMatchObject({ all: false, nameless: false });
  });
  it("is refused where the provider does not say what was paid for, and for what is not connected", async () => {
    await open("creem", false); await connect("creem"); expect((await state()).choice).toBeNull(); await expect(chooseProducts("s1", "creem", { shown: [], ticked: [], nameless: true }, ADMIN)).rejects.toThrow("Creem does not say for every payment what it was for, so its products cannot be chosen here.");
    await expect(chooseProducts("s1", "polar", { shown: [], ticked: [], nameless: true }, ADMIN)).rejects.toThrow("Polar is not connected."); await expect(chooseProducts("s1", "stripe", { shown: [], ticked: [], nameless: true }, ADMIN)).rejects.toThrow("Stripe is not connected.");
    await expect(chooseProducts("s1", "__proto__", { shown: [], ticked: [], nameless: true }, ADMIN)).rejects.toThrow("There is no payment provider by that name."); await expect(chooseProducts("nobody", "polar", { shown: [], ticked: [], nameless: true }, ADMIN)).rejects.toThrow("This site no longer exists.");
  });
});
