import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { siteById } from "../lib/core/sites.ts";
import { recordBrowserHit } from "../lib/ingest/record.ts";
import { chooseProducts, readAgain } from "../lib/payments/again.ts";
import { MOST } from "../lib/payments/sold.ts";
import { NAMES_INVOICE, stripeClient } from "../lib/stripe/client.ts";
import { connectStripe, stripeState } from "../lib/stripe/connect.ts";
import { readDueStripe } from "../lib/stripe/due.ts";
import { recordStripe } from "../lib/stripe/record.ts";
import { readStripe, readStripeTold, stripeDue } from "../lib/stripe/run.ts";
import { brokenIn, charge, customer, dispute, event, FakeStripe, invoice, price, refund, seconds, session, shopAt, sold, subscription } from "./fake-stripe.ts";
import { from, hostedOn, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { expectCounted } from "./recount.ts";

/* "Only some products" at Stripe, where a payment does not say what it was for: its invoice does, or its checkout. */

const KEY = "rk_live_working1234567890", NOW = new Date("2026-12-22T12:00:00Z"), MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const quick = (key: string) => stripeClient(key, async () => {}), before = (days: number) => seconds(NOW.getTime() - days * DAY), iso = (at: number) => new Date(at * 1000).toISOString();
let shop: FakeStripe, shops: FakeStripe[], workspace: string, off: () => void;
beforeEach(async () => {
  await reset(); off = hostedOn(); shops = []; vi.useFakeTimers({ toFake: ["Date"], now: NOW }); await opened();
  workspace = await workspaceIn("active", { created_at: new Date(NOW.getTime() - 1_200 * DAY), trial_ends_at: new Date(NOW.getTime() - 1_180 * DAY) });
  for (const id of ["s1", "s2"]) await makeSite(id, { workspace_id: workspace });
  await makeMember("ann@example.com", "admin", workspace); for (const way of ["error", "warn", "log"] as const) vi.spyOn(console, way).mockImplementation(() => {});
});
afterEach(async () => { try { await expectCounted(workspace); } finally { vi.useRealTimers(); vi.restoreAllMocks(); off(); for (const one of shops) await one.stop(); delete process.env.STRIPE_API_URL; } });
afterAll(stop);

/** Another account at Stripe, and the one that is asked from now on. */
async function opened() { shop = new FakeStripe(); shops.push(shop); process.env.STRIPE_API_URL = await shop.start(); return shop; }
const read = async (id = "s1") => { for (let turns = 0; turns < 90; turns++) { const answer = await readStripe(id, { client: quick }); if (!answer.more && !answer.skipped) return answer; } throw new Error("It never ends"); };
const connect = async (id = "s1") => { await connectStripe(id, KEY, quick); expect(await read(id)).toEqual({ more: false }); shop.asked = []; };
const later = (ms: number) => vi.setSystemTime(new Date(Date.now() + ms));
const product = (id: string, name: string, more = {}) => shop.add("/v1/products", { id, object: "product", active: true, name, created: seconds("2025-01-01"), ...more });
const choice = async (id = "s1") => (await stripeState(id))!.choice!;
/** Everything that hangs on payments, without the numbers of the rows. */
const all = async (id = "s1") => ({
  lines: await sql("select dedupe_key as key, ts, name, source, account_id, user_id, revenue, currency, was, was_currency, props from frondsight.events where site_id = $1 and source <> 'browser' order by ts, dedupe_key", [id]),
  plans: await sql("select id, account_id, customer_id, plan, status, monthly, currency, started_at, trial_ends_at, canceled_at, ended_at, props, lasting from frondsight.subscriptions where site_id = $1 order by id", [id]),
  worth: await sql("select subscription_id, at, monthly, plan from frondsight.subscription_changes where site_id = $1 order by subscription_id, at", [id]), users: await sql("select id, account_id from frondsight.users where site_id = $1 order by 1", [id]),
  accounts: await sql("select id, created_at, channel, attributed_by from frondsight.accounts where site_id = $1 order by id", [id]), customers: await sql("select customer_id, account_id from frondsight.stripe_customers where site_id = $1 order by 1", [id]),
});
const paid = async (id = "s1") => (await sql("select dedupe_key as key from frondsight.events where site_id = $1 and source = 'stripe' and revenue is not null order by ts, 1", [id])).map(row => (row.key as string).slice(3));
/** Ticks the ones with these names, and nothing else. */
async function tick(names: string[], { nameless = true, id = "s1" } = {}) {
  const { products } = await choice(id); for (const name of names) expect(products.map(product => product.name)).toContain(name);
  await chooseProducts(id, "stripe", { shown: products.map(product => product.id), ticked: products.filter(({ name }) => names.includes(name!)).map(product => product.id), nameless });
}
const everything = async () => tick((await choice()).products.map(({ name }) => name!));

/** An account that sells two plans, a book and a course, and takes payments with a form of its own. What `rest` holds is not for Basic and not for the book. */
function filled() {
  const { plan, paid, billed, gave, chargeOf } = shopAt(shop), rest = new Set<any>(), person = (more = {}) => shop.add("/v1/customers", customer(iso(before(100)), more));
  const [basic, pro, book, course] = [["prod_basic", "Basic", 29900], ["prod_pro", "Pro", 59900], ["prod_book", "Handbook", 12000], ["prod_course", "Course", 50000]].map(([id, name, amount]) => { product(id as string, name as string); return price(amount as number, { product: id }); });
  const people = { both: person({ account_id: "org_both" }), pro: person({ account_id: "org_pro" }), guest: person(), course: person(), form: person({ account_id: "org_form" }) };
  const out = <T>(thing: T): T => { rest.add(thing); return thing; };
  /** One plan, with a bill each month. */
  const runs = (whose: any, of: any, days: number, months: number, more = {}) => { const made = plan(whose, of, before(days), more), bills = Array.from({ length: months }, (_, month) => billed(made, of.unit_amount, before(days - 30 * month), month ? "subscription_cycle" : "subscription_create")); return { made, bills }; };
  const buys = (whose: any, days: number, lines: [any, number][], more = {}) => { const total = lines.reduce((sum, [, amount]) => sum + amount, 0), by = paid(total, before(days), whose); return { by, form: shop.add("/v1/checkout/sessions", session(iso(before(days) - 60), { amount_total: total, customer: whose?.id ?? null, payment_intent: by.payment_intent, line_items: sold(...lines), ...more })) }; };
  const lost = (by: any, days: number) => shop.add("/v1/disputes", dispute(by, by.amount, iso(before(days)))), dropped = ({ made, bills }: ReturnType<typeof runs>) => { out(made); for (const bill of bills) { out(bill); out(chargeOf(bill)); } };
  const mine = runs(people.both, basic, 90, 3), second = runs(people.both, pro, 80, 3), other = runs(people.pro, pro, 70, 2), nobody = runs(people.guest, pro, 65, 1, { status: "canceled", canceled_at: before(40), ended_at: before(35) }); for (const one of [second, other, nobody]) dropped(one);
  gave(chargeOf(mine.bills[1]), 10000, before(55)); gave(chargeOf(second.bills[0]), 20000, before(54)); out(shop.lists.get("/v1/refunds")!.at(-1)); lost(chargeOf(mine.bills[0]), 50); out(lost(chargeOf(other.bills[0]), 49));
  const signup = shop.add("/v1/checkout/sessions", session(iso(before(90) - 60), { mode: "subscription", subscription: mine.made.id, customer: people.both.id, client_reference_id: "org_both", line_items: sold([basic, 29900]) }));
  out(shop.add("/v1/checkout/sessions", session(iso(before(70) - 60), { mode: "subscription", subscription: other.made.id, customer: people.pro.id, client_reference_id: "org_pro", line_items: sold([pro, 59900]) })));
  const first = buys(null, 30, [[book, 12000]]), set = buys(people.guest, 29, [[book, 12000], [course, 50000]]), courses = [buys(people.course, 28, [[course, 50000]]), buys(null, 27, [[course, 50000]], { client_reference_id: "org_class" })]; for (const { by, form } of courses) { out(by); out(form); }
  gave(courses[0].by, 50000, before(20)); out(shop.lists.get("/v1/refunds")!.at(-1)); gave(first.by, 2000, before(19)); out(lost(courses[1].by, 18));
  const form = out(paid(77700, before(10), people.form)); gave(form, 7700, before(9)); out(shop.lists.get("/v1/refunds")!.at(-1));
  return { people, basic, pro, book, course, mine, second, other, first, set, courses, form, signup, rest, runs, buys, paid, billed, gave, chargeOf };
}
/** The same account, had it never sold the rest. */
async function without(rest: Set<any>) { const whole = shop, less = await opened(); for (const [path, list] of whole.lists) less.lists.set(path, list.filter(item => !rest.has(item))); return less; }

it("takes out what is not ticked, with all that hangs on it, and brings it back to the cent", async () => {
  const { rest, form, set } = filled(), whole = shop; await connect(); const first = await all(); expect(first.lines.filter(line => line.name === "refund").length).toBe(8);
  expect(await choice()).toMatchObject({ all: true, nameless: true, crowded: false, due: null }); expect((await choice()).products.map(({ name, counts, fresh }) => [name, counts, fresh])).toEqual(["Basic", "Course", "Handbook", "Pro"].map(name => [name, true, false]));
  await tick(["Basic", "Handbook"], { nameless: false }); expect(await stripeState("s1")).toMatchObject({ waiting: true, stage: null, choice: { all: false, nameless: false, due: NOW } }); expect((await stripeState("s1"))!.counts).not.toHaveProperty("chose");
  await read(); const after = await all(); expect(await choice()).toMatchObject({ all: false, due: null }); expect(after.lines.length).toBeLessThan(first.lines.length); expect((await paid())).toContain(set.form.id);
  // It is as if the others had never been sold.
  await without(rest); await connect("s2"); expect(after).toEqual(await all("s2")); expect(first.accounts.map(row => row.id)).toEqual(expect.arrayContaining(["org_pro", "org_class", "org_form"])); for (const id of ["org_pro", "org_class", "org_form"]) expect(after.accounts.map(row => row.id)).not.toContain(id);
  // Nothing more goes with the next rounds, and nothing comes back.
  shop = whole; process.env.STRIPE_API_URL = `http://127.0.0.1:${port(whole)}`; later(2 * HOUR); await readAgain("s1", "stripe"); await read(); expect(await all()).toEqual(after);
  // A payment of its own form counts on its own.
  later(2 * HOUR); await tick(["Basic", "Handbook"]); await read(); expect((await paid()).filter(key => key === form.payment_intent)).toHaveLength(1); expect((await all()).lines.length).toBe(after.lines.length + 2);
  later(2 * HOUR); await everything(); await read(); expect(await all()).toEqual(first); expect(await choice()).toMatchObject({ all: true, due: null });
}, 60_000);
const port = (one: FakeStripe) => ((one as unknown as { server: { address(): { port: number } } }).server.address()).port;

it("asks the plain way when Stripe does not take the short one, and gets the same", async () => {
  filled(); await connect(); await tick(["Basic", "Handbook"]); await read(); const after = await all();
  later(2 * HOUR); await everything(); await read(); shop.forgotten.add(NAMES_INVOICE);
  // A list that cannot be asked for its lines at once.
  shop.before = path => { if (path === "/v1/checkout/sessions" && shop.asked.at(-1)!.includes("data.line_items")) shop.trouble.push({ status: 400, message: "This property cannot be expanded (data.line_items)." }); };
  later(2 * HOUR); await tick(["Basic", "Handbook"]); shop.asked = []; await read(); expect(await all()).toEqual(after); expect(shop.asked.some(path => path.startsWith("/v1/invoice_payments?"))).toBe(true); expect(shop.asked.some(path => path.endsWith("/line_items?limit=100"))).toBe(true);
}, 60_000);

it("asks little about many payments of a form of its own", async () => {
  const { form, buys, course } = filled(); for (let n = 0; n < 240; n++) shop.add("/v1/charges", charge(1000 + n, iso(before(5) - n * 3_000)));
  // One is paid at a bank days after its checkout, so that one is asked about by itself.
  const slow = buys(null, 9, [[course, 50000]]); slow.form.created -= 5 * 86_400; slow.by.payment_method_details = { type: "boleto" };
  await connect(); await tick(["Basic", "Handbook"]); shop.asked = []; await read(); expect(await paid()).toContain(form.payment_intent); expect(await paid()).not.toContain(slow.form.id); expect(await paid()).not.toContain(slow.by.payment_intent);
  expect((await paid()).filter(key => key.startsWith("pi_"))).toHaveLength(241); expect(shop.asked.filter(path => path.includes("payment_intent=")).length).toBe(1); expect(shop.asked.length).toBeLessThan(25);
}, 60_000);

describe("the list of products", () => {
  it("holds what can be bought and what a plan runs on, and names what is new since", async () => {
    const { people, pro } = filled(), old = price(9900, { product: product("prod_old", "Old plan", { active: false }).id }); product("prod_gone", "Never sold and gone", { active: false }); shopAt(shop).plan(people.pro, old, before(60)); await connect();
    expect((await choice()).products.map(({ name }) => name)).toEqual(["Basic", "Course", "Handbook", "Old plan", "Pro"]);
    await tick(["Basic", "Old plan"]); await read(); later(30 * MINUTE); shop.asked = [];
    // One round is still one question.
    await read(); expect(shop.asked).toHaveLength(1);
    const lamp = product("prod_lamp", "Lamp"), draft = product("prod_draft", "Draft", { active: false }), of = price(4900, { product: lamp.id }), { plan, billed } = shopAt(shop), at = seconds(Date.now()) - 60, made = plan(shop.add("/v1/customers", customer(iso(at), { account_id: "org_new" })), of, at), bill = billed(made, 4900, at, "subscription_create");
    later(30 * MINUTE); shop.add("/v1/events", event("product.created", lamp, (at - 5) * 1000), event("product.created", draft, (at - 4) * 1000), event("customer.subscription.created", made, at * 1000), event("invoice.paid", bill, at * 1000)); await read();
    expect((await choice()).products.filter(({ fresh }) => fresh)).toEqual([{ id: "prod_lamp", name: "Lamp", counts: false, fresh: true }]); expect(await paid()).not.toContain(bill.id); expect((await all()).plans.map(plan => plan.id)).not.toContain(`st:${made.id}`); expect((await all()).accounts.map(row => row.id)).not.toContain("org_new");
    // Who leaves it unticked has answered, and nothing is read again for that.
    await tick(["Basic", "Old plan"]); expect((await choice()).products.some(({ fresh }) => fresh)).toBe(false); expect(await choice()).toMatchObject({ due: null });
    later(2 * HOUR); await tick(["Basic", "Old plan", "Lamp"]); await read(); expect(await paid()).toContain(bill.id); expect((await all()).accounts.map(row => row.id)).toContain("org_new"); expect((await all()).plans.find(plan => plan.id === `st:${made.id}`)).toMatchObject({ plan: "Lamp", monthly: 49, account_id: "org_new" });
    // With all of them ticked the next one counts by itself.
    later(2 * HOUR); await everything(); await read(); const chair = price(7700, { product: product("prod_chair", "Chair").id }), next = shopAt(shop), late = seconds(Date.now()), one = next.plan(people.pro, chair, late), more = next.billed(one, 7700, late, "subscription_create"); shop.add("/v1/events", event("customer.subscription.created", one, late * 1000), event("invoice.paid", more, late * 1000)); later(30 * MINUTE); await read();
    expect(await paid()).toContain(more.id); expect((await choice()).products.find(({ name }) => name === "Chair")).toMatchObject({ counts: true, fresh: false }); expect(pro).toBeTruthy();
  }, 60_000);

  it("is there as soon as the key is, and a choice made at once is the one that is read by", async () => {
    filled(); await connectStripe("s1", KEY, quick); expect((await choice()).products.map(({ name }) => name)).toEqual(["Basic", "Course", "Handbook", "Pro"]);
    await tick(["Handbook"], { nameless: false }); expect(await choice()).toMatchObject({ due: null }); expect(await stripeState("s1")).toMatchObject({ stage: "customers" }); await read(); const lines = await all(); expect(lines.plans).toEqual([]); expect(lines.lines).toHaveLength(3); expect(lines.accounts.every(row => /^(cus_|buyer_)/.test(row.id as string))).toBe(true);
    expect(await sql("select again_at, stage, counts -> 'chose' as chose from frondsight.stripe_connections")).toEqual([{ again_at: null, stage: null, chose: null }]);
    // The same account with another key keeps what was chosen, and another account forgets it.
    await connectStripe("s1", "rk_live_another1234567890", quick); expect(await choice()).toMatchObject({ all: false }); const old = shop; await opened(); product("prod_tea", "Tea"); expect(await connectStripe("s1", KEY, quick, "drop")).toBeUndefined(); expect(old).not.toBe(shop);
    expect(await choice()).toMatchObject({ all: true, products: [{ name: "Tea" }] });
  }, 60_000);

  it("keeps the choice with the next key of the account, also where nobody has bought anything yet", async () => {
    product("prod_a", "Basic"); product("prod_b", "Pro"); product("tea", "Tea"); await connect(); await tick(["Basic"]); await read(); await connectStripe("s1", "rk_live_another1234567890", quick); expect(await choice()).toMatchObject({ all: false }); await read(); expect((await stripeState("s1"))!.error).toBeNull();
    // Two accounts can make up the same number for a product. One that Stripe gave is there only once.
    await opened(); product("tea", "Tea"); product("prod_c", "Cup"); await connectStripe("s1", KEY, quick); expect(await choice()).toMatchObject({ all: true, products: [{ name: "Cup" }, { name: "Tea" }] });
  }, 60_000);

  it("leaves out what was made for a single sale, and what cannot be told apart goes by its name", async () => {
    const { buys, book, people } = filled(), made = (id: string, name: string) => price(3000, { product: product(id, name, { active: false }).id }); await connect(); await tick(["Handbook"], { nameless: false }); await read();
    const single = buys(null, 8, [[made("prod_single", "Order 1234"), 3000]]), again = buys(null, 7, [[made("prod_book_2", "Handbook"), 3000]]), tea = buys(null, 6, [[made("prod_course_2", "Course"), 3000]]); expect(book && people).toBeTruthy();
    later(2 * HOUR); await readAgain("s1", "stripe"); await read(); expect(await paid()).toContain(again.form.id); for (const { form, by } of [single, tea]) { expect(await paid()).not.toContain(form.id); expect(await paid()).not.toContain(by.payment_intent); } expect((await choice()).products).toHaveLength(4);
    later(2 * HOUR); await tick(["Handbook"]); await read(); expect(await paid()).toContain(single.form.id); expect(await paid()).not.toContain(tea.form.id);
    // Two of the same name, and only one of them ticked: nobody can say which of them this was.
    product("prod_course_old", "Course"); later(2 * HOUR); await readAgain("s1", "stripe"); await read(); expect((await choice()).products.filter(({ name }) => name === "Course").map(({ fresh, counts }) => [fresh, counts])).toEqual([[false, false], [true, false]]);
    const { products } = await choice(); await chooseProducts("s1", "stripe", { shown: products.map(item => item.id), ticked: ["prod_book", "prod_course_old"], nameless: false }); later(2 * HOUR); await read(); expect(await paid()).not.toContain(tea.form.id);
  }, 60_000);

  it("ends at a number that nobody ticks one by one", async () => {
    for (let n = 0; n < MOST + 60; n++) product(`prod_${n}`, `Thing ${n}`); const of = price(5000, { product: `prod_${MOST + 30}` }), { plan, billed } = shopAt(shop), one = plan(shop.add("/v1/customers", customer(iso(before(50)))), of, before(40)), bill = billed(one, 5000, before(40), "subscription_create"); shop.lists.get("/v1/products")!.reverse();
    await connect(); expect(await choice()).toMatchObject({ crowded: true, all: true }); expect((await choice()).products).toHaveLength(MOST); expect(await paid()).toEqual([bill.id]);
    expect(shop.lists.get("/v1/products")!.length).toBe(MOST + 60);
  }, 60_000);
});

describe("what comes in", () => {
  const news = async () => { later(30 * MINUTE); await read(); };
  it("goes by the choice at once, and by a second one what came before it when the hour is over", async () => {
    const { buys, book, course, form } = filled(); await connect(); await tick(["Handbook"], { nameless: false }); await read(); const kept = await paid(); expect(kept).not.toContain(form.payment_intent); await expect(readAgain("s1", "stripe")).rejects.toThrow(/within the last hour/);
    await tick(["Course"], { nameless: false }); const { due } = await choice(); expect(due!.getTime()).toBeGreaterThan(Date.now() + 59 * MINUTE); expect(due!.getTime()).toBeLessThanOrEqual(Date.now() + 60 * MINUTE);
    const lately = 1 / 1_440, yes = buys(null, lately, [[course, 50000]]), no = buys(null, lately, [[book, 12000]]); for (const { form, by } of [yes, no]) shop.add("/v1/events", event("charge.succeeded", by, by.created * 1000), event("checkout.session.completed", form, by.created * 1000 + 1_000));
    later(MINUTE); await read(); expect((await paid()).filter(key => !kept.includes(key))).toEqual([yes.form.id]); expect(await choice()).toMatchObject({ due });
    // It begins by itself as soon as it may, and not only after half an hour more.
    const now = (when: string) => sql(`update frondsight.stripe_connections set asked_at = now(), again_at = now() ${when}`), rounds = async (at: Date) => { let turned = 0; await readDueStripe(at, async () => { turned++; }); return turned; };
    await now("+ interval '1 minute'"); expect(await stripeDue("s1")).toBe(false); await now("- interval '1 second'"); expect(await stripeDue("s1")).toBe(true); await sql("update frondsight.stripe_connections set asked_at = $1, again_at = $1", [due]);
    expect(await rounds(new Date(due!.getTime() - 1_000))).toBe(0); expect(await rounds(new Date(due!.getTime() + 1_000))).toBe(1); vi.setSystemTime(new Date(due!.getTime() + 1_000)); await read(); expect(await choice()).toMatchObject({ due: null }); expect((await paid()).filter(key => key.startsWith("cs_"))).toHaveLength(4); expect(await paid()).not.toContain(no.form.id);
  }, 60_000);

  it("is asked for when a webhook speaks of it, because a message does not say what was bought", async () => {
    const { buys, book, course, gave } = filled(), site = (await siteById("s1"))!; await connect(); await tick(["Handbook"]); await read(); const kept = await all(), yes = buys(null, 0, [[book, 12000]]), no = buys(null, 0, [[course, 50000]]), told = shopAt(shop); expect(await stripeDue("s1")).toBe(false);
    const { line_items: _, ...seen } = yes.form; expect(await recordStripe(site, event("checkout.session.completed", seen, Date.now()))).toBe("read"); expect(await recordStripe(site, event("payment_intent.succeeded", { id: no.by.payment_intent, object: "payment_intent", amount: 50000, amount_received: 50000, created: no.by.created, currency: "sek", customer: null, metadata: {}, status: "succeeded" }, Date.now()))).toBe("read"); expect(told).toBeTruthy();
    expect(await all()).toEqual(kept); expect(await stripeDue("s1")).toBe(true); for (const { form, by } of [yes, no]) shop.add("/v1/events", event("charge.succeeded", by, Date.now()), event("checkout.session.completed", form, Date.now())); later(MINUTE);
    // On a hosted install the scheduler does it, and otherwise the page that took the message, once for all that come together.
    shop.asked = []; await readStripeTold("s1", 0); expect(shop.asked).toEqual([]); await read(); expect((await paid()).filter(key => !kept.lines.some(line => line.key === `st:${key}`))).toEqual([yes.form.id]);
    // What goes back of something that does not count is not taken off.
    for (const { by } of [yes, no]) { gave(by, 1000, seconds(Date.now())); shop.add("/v1/events", event("charge.refunded", by, Date.now(), { amount_refunded: 0 })); } await news(); expect((await all()).lines.filter(line => line.name === "refund" && line.ts > NOW).map(line => (line.props as { payment: string }).payment)).toEqual([yes.by.payment_intent]);
  }, 60_000);

  it("waits for the next turn when somebody chooses while it is being read", async () => {
    const { rest } = filled(); await connect(); await everything(); later(HOUR); let done = false; await readAgain("s1", "stripe");
    shop.before = async path => { if (path === "/v1/invoices" && !done) { done = true; await tick(["Basic", "Handbook"], { nameless: false }); } }; expect(await readStripe("s1", { client: quick })).toEqual({ skipped: true }); expect(await choice()).toMatchObject({ all: false, due: expect.any(Date) });
    later(HOUR); await read(); await read(); expect(await choice()).toMatchObject({ due: null }); const after = await all(); await without(rest); await connect("s2"); expect(after).toEqual(await all("s2"));
  }, 60_000);

  it("follows a plan from one product to another", async () => {
    const { people, basic, pro, mine } = filled(), { made } = mine; await connect(); await tick(["Basic"], { nameless: false }); await read(); expect((await all()).plans.map(plan => plan.id)).toEqual([`st:${made.id}`]); const bills = await paid();
    // It goes to one that does not count here, and later to another one that does.
    const was = structuredClone(made); made.items.data[0].price = pro; shop.add("/v1/events", event("customer.subscription.updated", made, Date.now(), { items: was.items })); await news(); expect((await all()).plans).toEqual([]); expect(await paid()).toEqual(bills); expect((await all()).accounts.map(row => row.id)).toContain("org_both");
    const then = structuredClone(made); made.items.data[0].price = basic; shop.add("/v1/events", event("customer.subscription.updated", made, Date.now(), { items: then.items })); await news(); expect((await all()).plans).toMatchObject([{ id: `st:${made.id}`, account_id: "org_both", customer_id: people.both.id, plan: "Basic", monthly: 299 }]);
  }, 60_000);
});

describe("who had bought what does not count", () => {
  const look = async (key: string, at: number, ip: string) => recordBrowserHit((await siteById("s1"))!, { n: "$pageview", u: "https://shop.example/", k: key, us: "google", um: "cpc" }, from(ip), new Date(at * 1000));
  it("keeps the account that stands on the customer, and is found by it with the next purchase", async () => {
    const { people, buys, book } = filled(); await connect(); await tick(["Handbook"], { nameless: false }); await read(); expect((await all()).accounts.map(row => row.id)).not.toContain("org_pro"); expect((await all()).customers).toContainEqual({ customer_id: people.pro.id, account_id: "org_pro" });
    const { form, by } = buys(people.pro, 0, [[book, 12000]]); shop.add("/v1/events", event("charge.succeeded", by, Date.now()), event("checkout.session.completed", form, Date.now())); later(30 * MINUTE); await read(); expect((await all()).lines.find(line => line.key === `st:${form.id}`)).toMatchObject({ account_id: "org_pro", revenue: 120 });
  }, 60_000);
  it("is a stranger again when nothing else is known of them, and their visit stays", async () => {
    const { buys, course, book } = filled(), key = (n: number) => `${n}1d7e0a4-52c9-4f7e-8a36-0c9e4d2f7b00`, at = before(2); for (const n of [1, 2]) await look(key(n), at + n, `9.9.9.${n}`);
    buys(null, 2 - 1 / 24, [[course, 50000]], { client_reference_id: `fs_visit_${key(1)}` }); buys(null, 2 - 1 / 24, [[book, 12000]], { client_reference_id: `fs_visit_${key(2)}` }); await connect();
    const visits = async () => (await sql("select session_id, account_id from frondsight.events where site_id = 's1' and source = 'browser' order by ts")).map(row => row.account_id); expect(await visits()).toEqual([expect.stringMatching(/^buyer_/), expect.stringMatching(/^buyer_/)]);
    await tick(["Handbook"], { nameless: false }); await read(); expect(await visits()).toEqual([null, expect.stringMatching(/^buyer_/)]); expect((await all()).accounts.filter(row => row.channel === "Paid search")).toHaveLength(1);
    later(2 * HOUR); await everything(); await read(); expect(await visits()).toEqual([expect.stringMatching(/^buyer_/), expect.stringMatching(/^buyer_/)]);
  }, 60_000);
});

it("reads on when nothing in the answers is as it should be", async () => {
  const { people, basic, book } = filled(); await connect(); await tick(["Basic", "Handbook"]); await read(); const good = await paid(), sub = subscription(people.both, [[basic]], iso(before(20))), bill = invoice(sub, [{ amount: 100, from: iso(before(20)), to: iso(before(1)), price: basic }]), by = charge(200, iso(before(12))), form = session(iso(before(12)), { amount_total: 200, payment_intent: by.payment_intent, line_items: sold([book, 200]) }), thing = { id: "prod_x", object: "product", active: true, name: "Thing", created: 1 };
  for (const [path, whole] of [["/v1/products", thing], ["/v1/subscriptions", sub], ["/v1/checkout/sessions", form], ["/v1/invoices", bill], ["/v1/charges", by], ["/v1/refunds", refund(by, 50, iso(before(11)))]] as const) shop.add(path, ...brokenIn(whole, 4));
  later(2 * HOUR); await readAgain("s1", "stripe"); for (let turns = 0; turns < 60; turns++) { const answer = await readStripe("s1", { client: quick }); expect(answer.error).toBeUndefined(); if (!answer.more) break; } expect(await stripeState("s1")).toMatchObject({ stage: null, error: null }); expect(await paid()).toEqual(expect.arrayContaining(good));
  for (const { id, name } of (await choice()).products) { expect(id.length).toBeLessThanOrEqual(255); expect(name?.length ?? 0).toBeLessThanOrEqual(200); }
}, 120_000);
