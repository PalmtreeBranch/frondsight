import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Outside } from "../lib/core/outside.ts";
import { providerBy } from "../lib/payments/all.ts";
import type { Link, Other, Told } from "../lib/payments/types.ts";
import { example, FakeCreem, FakeDodo, FakePaddle, FakePolar, FakeShopify, FakeWooCommerce, FAKES, type Ask, type FakeProvider, type Reply } from "./fake-providers.ts";

/*
 * How a provider is read, page after page and round after round. In between the shop goes on selling, and weeks can go by in which
 * nobody asks, because the plan had ended or the key. What all rounds told together has to be what stands over there.
 */

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, NOW = Date.parse("2026-12-23T12:00:00Z"), iso = (at: number) => new Date(at).toISOString(), gmt = (at: number) => iso(at).slice(0, 19), digits = (number: number, long: number) => String(number).padStart(long, "0"), sorted = (all: Iterable<string>) => [...all].sort();
let shop: FakeProvider | undefined;
const forget = () => { for (const name of ["__frondsightTurns", "__frondsightSizes"]) (globalThis as Record<string, unknown>)[name] = undefined; };
beforeEach(() => { forget(); (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = { instead: url => shop!.instead(url), wait: async () => {} }; });
afterEach(() => shop?.stop());
afterAll(() => { (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = undefined; });

type Payment = Told["payments"][number]; type Subscription = Told["subscriptions"][number];
/** Somebody who is told of everything, and remembers what was said last. A round answers with how many questions it took. */
async function reader(provider: Other, fake: FakeProvider) {
  shop = await fake.start(); const { asked } = shop;
  const { list, check } = providerBy(provider)!, { link } = await check(fake.given, {}), told = { payments: new Map<string, Payment>(), refunds: {} as Record<string, string>, subscriptions: new Map<string, Subscription>(), last: "", /** The most questions that one turn took. */ most: 0 }, at = { place: null as string | null };
  async function turn(now: number): Promise<boolean> {
    const before = asked.length, said = await list({ ...link, secret: null } as Link, at.place, { now: new Date(now) }), { payments, refunds, disputes, subscriptions } = said.told; at.place = said.place;
    for (const one of payments) told.payments.set(told.last = one.id, one); for (const one of [...refunds, ...disputes]) told.refunds[one.payment!] = `${one.amount} ${one.state}`; 
    // An amount that nobody looked up leaves the one that is known as it is.
    for (const one of subscriptions) told.subscriptions.set(one.id, one.rough ? { ...one, monthly: told.subscriptions.get(one.id)?.monthly ?? one.monthly } : one);
    told.most = Math.max(told.most, asked.length - before); return said.done;
  }
  const round = async (now: number, between?: () => void) => { const before = asked.length; for (let page = 0; !await turn(now); page++) { if (page > 300) throw new Error("It never ends."); between?.(); } return asked.length - before; };
  return { told, at, turn, round, monthly: () => [...new Set([...told.subscriptions.values()].map(one => one.monthly))] };
}
/** Something in the answers is not as it should be. */
const twist = (fake: FakeProvider, change: (ask: Ask, answer: (ask: Ask) => Reply) => Reply) => { const answer = fake.answer.bind(fake) as (ask: Ask) => Reply; fake.answer = ask => change(ask, answer); };

/** A subscription of each provider that began then and stands so now. Shopify has none. */
const SUBSCRIPTION: Record<Exclude<Other, "shopify">, (number: number, began: number, over?: number | null) => Record<string, any>> = {
  polar: (number, began, over = null) => ({ ...example("polar")["subscriptions-list"].items[0], id: `00000005-0000-4000-8000-${digits(number, 12)}`, created_at: iso(began), started_at: iso(began), modified_at: iso(over ?? began), trial_start: null, trial_end: null, status: over ? "canceled" : "active", ended_at: over && iso(over) }),
  paddle: (number, began, over = null) => ({ ...example("paddle")["subscriptions-list"].data[0], id: `sub_01${digits(number, 24)}`, created_at: iso(began), started_at: iso(began), updated_at: iso(over ?? began), status: over ? "canceled" : "active", canceled_at: over && iso(over), scheduled_change: null }),
  dodo: (number, began, over = null) => ({ ...example("dodo")["subscriptions-list-made-up"].items[0], subscription_id: `sub_${digits(number, 21)}`, created_at: iso(began), previous_billing_date: iso(began), trial_period_days: 0, status: over ? "cancelled" : "active", cancelled_at: over && iso(over) }),
  creem: (number, began, over = null) => ({ ...example("creem")["subscriptions-list-made-up"].items[0], id: `sub_${digits(number, 20)}`, created_at: iso(began), updated_at: iso(over ?? began), status: over ? "canceled" : "active", canceled_at: over && iso(over) }),
  woocommerce: (number, began, over = null) => ({ ...example("woocommerce").subscription, id: 90_000 + number, date_created_gmt: gmt(began), start_date_gmt: gmt(began), trial_end_date_gmt: "", date_modified_gmt: gmt(over ?? began), status: over ? "cancelled" : "active", cancelled_date_gmt: over ? gmt(over) : "", end_date_gmt: over ? gmt(over) : "" }),
};
const listOf = (fake: FakeProvider, name: string) => (fake as unknown as Record<string, Record<string, any>[]>)[name];
/** Where a payment says when it changed last, for the ones that are asked by that. */
const CHANGED: Partial<Record<Other, string>> = { paddle: "updated_at", woocommerce: "date_modified_gmt", shopify: "updatedAt" };
const change = (provider: Other, payment: Record<string, any>, at: number) => { const field = CHANGED[provider]; if (field) payment[field] = provider === "woocommerce" ? gmt(at) : provider === "paddle" ? `${gmt(at)}.000000000Z` : `${gmt(at)}Z`; };

/** Each of them, also as some of them were before or are on a small server, with how many questions a round takes in which nothing is new. */
const ALL: [name: string, provider: Other, more: object, quiet: number][] = [
  ["Polar", "polar", {}, 6], ["Polar, with a version that is not known any more", "polar", { version: "2027-04" }, 6], ["Paddle", "paddle", {}, 4], ["Dodo Payments", "dodo", {}, 5], ["Dodo Payments, as it was before it could sort", "dodo", { sorts: false }, 5], ["Dodo Payments, where nobody may ask for an order", "dodo", { sorts: "no" }, 5],
  ["Creem", "creem", {}, 1], ["WooCommerce", "woocommerce", {}, 2], ["WooCommerce before 9.0", "woocommerce", { version: 8.9 }, 2], ["WooCommerce on a small server", "woocommerce", { most: 40 }, 2], ["Shopify", "shopify", {}, 1], ["Shopify, where a hundred orders are too much at once", "shopify", { most: 40 }, 1],
];
it("leaves out none of them", () => { expect(new Set(ALL.map(([, provider]) => provider))).toEqual(new Set(Object.keys(FAKES))); });

describe.each(ALL)("%s", (_, provider, more, quiet) => {
  const start = async () => { const fake: FakeProvider = Object.assign(new FAKES[provider](false), more); return { fake, ...await reader(provider, fake) }; };
  it("is read to its end while it goes on selling, and asked little when nothing is new", async () => {
    const { fake, told, round } = await start();
    // One a day, then more than fit on a page at almost the same moment, and then as many at one and the same, which somebody brought over from elsewhere.
    const paid = [...fake.sell(150, NOW - 200 * DAY, DAY), ...fake.sell(240, NOW - 20 * DAY, 25, 151), ...fake.sell(230, NOW - 15 * DAY, 0, 391)], before = paid.length, back = paid.filter((_, index) => index % 3 === 0);
    for (const [index, payment] of back.entries()) fake.giveBack(payment, NOW - (back.length - index) * HOUR);
    if (provider !== "shopify") listOf(fake, "subscriptions").push(...Array.from({ length: 230 }, (_, number) => SUBSCRIPTION[provider](number, NOW - (400 - number) * DAY, number % 10 ? null : NOW - DAY)));
    // While a page is read, one more is sold, and the last one of the page before changes, so that it is the newest from then on. Where many have the same time, only their number says where the reading is, so those stay as they are.
    let at = NOW; await round(at, () => { at += 1_000; const last = paid.indexOf(told.last); if (last >= 0 && last < 150) change(provider, fake.money()[last], at); paid.push(fake.sold(paid.length + 1, at)); });
    // The oldest come first, wherever that can be asked for, because each payment has to find the ones before it.
    if (!CHANGED[provider] && !("sorts" in more)) expect([...told.payments.keys()].slice(0, before)).toEqual(paid.slice(0, before));
    await round(at += 30 * MINUTE); expect(sorted(told.payments.keys())).toEqual(sorted(paid)); expect(new Set([...told.payments.values()].map(one => one.amount))).toEqual(new Set([12.5])); expect(told.refunds).toEqual(Object.fromEntries(back.map(payment => [payment, "5 done"])));
    const now = () => [...told.subscriptions.values()].reduce<Record<string, number>>((all, { status }) => ({ ...all, [status]: (all[status] ?? 0) + 1 }), {});
    if (provider !== "shopify") {
      expect(now()).toEqual({ active: 207, ended: 23 });
      // One in the middle of them ends, and somebody new begins. Creem gives fewer at a time, so that many are read once a day there.
      const all = listOf(fake, "subscriptions"); all[121] = SUBSCRIPTION[provider](121, NOW - 279 * DAY, at); all.push(SUBSCRIPTION[provider](230, at)); await round(at += provider === "creem" ? DAY : 30 * MINUTE); expect(now()).toEqual({ active: 207, ended: 24 });
    }
    // The first round of a day looks further back. What came before it is not read again after that.
    paid.push(fake.sold(paid.length + 1, at += HOUR)); await round(at += 3 * DAY); await round(at += 30 * MINUTE); expect(await round(at += 30 * MINUTE)).toBe(quiet); expect(sorted(told.payments.keys())).toEqual(sorted(paid));
  });
  it("tells in the next round what was still on its way in the one before, or was written down late", async () => {
    const { fake, told, round } = await start(), first = fake.sold(1, NOW - 20 * HOUR), [slow] = fake.money().splice(-1), late = fake.sold(2, NOW - HOUR - 30_000), [later] = fake.money().splice(-1), known = fake.sold(3, NOW - HOUR);
    // The second round is the one of the day that looks further back, and the third is not.
    await round(NOW - DAY); await round(NOW); expect([...told.payments.keys()]).toEqual([known]);
    change(provider, slow, NOW + 10 * MINUTE); fake.money().push(slow, later); await round(NOW + 30 * MINUTE); expect(sorted(told.payments.keys())).toEqual(sorted([first, late, known]));
  });
  it("loses nothing of the weeks in which nobody asked", async () => {
    const { fake, told, round } = await start(), paid = fake.sell(6, NOW - 20 * DAY, DAY);
    // A bank takes five days for one of them. It is listed once it is paid, by the day on which it was begun or by its last change.
    paid.push(fake.sold(7, NOW - 3 * DAY)); const [slow] = fake.money().splice(-1); paid.push(fake.sold(8, NOW - HOUR));
    await round(NOW); await round(NOW + 30 * MINUTE); expect(sorted(told.payments.keys())).toEqual(sorted(paid.filter(id => id !== paid[6])));
    change(provider, slow, NOW + 2 * DAY); fake.money().push(slow); paid.push(...fake.sell(45, NOW + DAY, DAY, 9)); fake.giveBack(paid[2], NOW + 9 * DAY);
    await round(NOW + 50 * DAY); await round(NOW + 50 * DAY + 30 * MINUTE); expect(sorted(told.payments.keys())).toEqual(sorted(paid)); expect(told.refunds).toEqual({ [paid[2]]: "5 done" });
  });
});

describe.each<[string, Other, string, string, string]>([["Polar", "polar", "refunds", "pending", "succeeded"], ["Paddle", "paddle", "adjustments", "pending_approval", "approved"], ["Dodo Payments", "dodo", "refunds", "pending", "succeeded"]])("What goes back at %s", (_, provider, list, waits, done) => {
  /** One refund, and then more than fit on a page. Whoever reads them from the newest on would stop long before the first one. */
  const start = async () => { const fake: FakeProvider = new FAKES[provider](false), read = await reader(provider, fake), [slow, ...others] = fake.sell(130, NOW - 30 * DAY, HOUR); fake.giveBack(slow, NOW - 9 * DAY); for (const [index, payment] of others.entries()) fake.giveBack(payment, NOW - 6 * DAY + index * HOUR); return { ...read, slow, backs: listOf(fake, list), newest: others.at(-1)!, others: Object.fromEntries(others.map(payment => [payment, "5 done"])) }; };
  it("is asked for until it is decided, also when others went back after it", async () => {
    const { told, round, slow, backs, newest, others } = await start(), waiting = [backs[0], backs.at(-1)!]; for (const back of waiting) back.status = waits; await round(NOW); await round(NOW + 30 * MINUTE); expect(told.refunds).toEqual({ ...others, [slow]: "5 open", [newest]: "5 open" });
    for (const back of waiting) back.status = done; await round(NOW + HOUR); expect(told.refunds).toEqual({ ...others, [slow]: "5 done" });
  });
  if (provider !== "paddle") it("is no refund any more when the bank sends it back days later", async () => {
    const { told, round, slow, backs, others } = await start(); await round(NOW); await round(NOW + 30 * MINUTE); backs[0].status = "failed"; await round(NOW + HOUR); expect(told.refunds[slow]).toBe("5 done"); await round(NOW + DAY); expect(told.refunds).toEqual({ [slow]: "5 off", ...others });
  });
});

describe("What a price is worth that has the tax in it", () => {
  // Only the last bill says how much of it is tax, and an answer can be full of the bills of a few.
  it("is known at Polar for any number of subscriptions, and looked up again when it changes", async () => {
    const fake = new FakePolar(false), { told, round, monthly } = await reader("polar", fake), bill = (number: number, at: number, gross = 2900, net = 2417) => { fake.sold(number, at); Object.assign(fake.orders.at(-1), { subscription_id: SUBSCRIPTION.polar(number % 1000, 0).id, billing_reason: "subscription_cycle", subtotal_amount: gross, net_amount: net, tax_amount: gross - net, total_amount: gross }); };
    expect(example("polar")["subscriptions-list"].items[0].prices[0].tax_behavior).toBe("inclusive"); for (let number = 1; number <= 130; number++) { fake.subscriptions.push(SUBSCRIPTION.polar(number, NOW - 40 * DAY)); bill(number, NOW - 10 * DAY + number); }
    for (let hour = 1; hour <= 120; hour++) bill(1000 * hour + 1, NOW - 9 * DAY + hour * HOUR);
    await round(NOW); expect(told.subscriptions.size).toBe(130); expect(monthly()).toEqual([24.17]); expect(Math.max(...shop!.asked.map(line => line.length))).toBeLessThan(1_900);
    Object.assign(fake.subscriptions[76], { amount: 5800, modified_at: iso(NOW + 5 * DAY) }); bill(500_077, NOW + 5 * DAY, 5800, 5179); await round(NOW + 5 * DAY + HOUR); expect(monthly()).toEqual([24.17, 51.79]);
  });
  it("is known at Paddle as well", async () => {
    const fake = new FakePaddle(false), { told, round, monthly } = await reader("paddle", fake), price = (amount: string) => ({ id: "pri_01team", product_id: "pro_01team", billing_cycle: { interval: "month", frequency: 1 }, tax_mode: "internal", unit_price: { amount, currency_code: "EUR" }, unit_price_overrides: [] }), product = { id: "pro_01team", name: "Team" };
    const plan = (number: number, at: number, amount = "2900") => ({ ...SUBSCRIPTION.paddle(number, NOW - 90 * DAY), updated_at: iso(at), currency_code: "EUR", discount: null, items: [{ status: "active", quantity: 1, recurring: true, trial_dates: null, price: price(amount), product }] });
    const bill = (number: number, at: number, total = "2900", subtotal = "2417") => { fake.sold(number, at); const totals = { subtotal, tax: String(Number(total) - Number(subtotal)), discount: "0", total }; Object.assign(fake.transactions.at(-1), { subscription_id: SUBSCRIPTION.paddle(number % 1000, 0).id, origin: "subscription_recurring", items: [{ price: price(total), quantity: 1, proration: null }], billing_period: { starts_at: iso(at), ends_at: iso(at + 30 * DAY) }, details: { totals: { ...totals, grand_total: total, currency_code: "EUR" }, line_items: [{ price_id: "pri_01team", quantity: 1, totals, product, proration: null }] } }); };
    for (let number = 1; number <= 40; number++) { fake.subscriptions.push(plan(number, NOW - 90 * DAY)); bill(number + 1000, NOW - 25 * DAY - number * HOUR); }
    for (let week = 1; week <= 40; week++) bill(1000 * week + 1001, NOW - 20 * DAY + week * HOUR);
    await round(NOW); expect(told.subscriptions.size).toBe(40); expect(monthly()).toEqual([24.17]);
    fake.subscriptions[7] = plan(8, NOW + 5 * DAY, "5800"); bill(9008, NOW + 5 * DAY, "5800", "5179"); await round(NOW + 5 * DAY + HOUR); expect(monthly()).toEqual([24.17, 51.79]);
  });
  it("is known at Dodo Payments, where each of them takes two questions of its own, a handful in one turn", async () => {
    const fake = new FakeDodo(false), { told, round, monthly } = await reader("dodo", fake), plan = (number: number, at: number) => ({ ...SUBSCRIPTION.dodo(number, at), tax_inclusive: true, recurring_pre_tax_amount: 2900 }), bill = (number: number, at: number) => { const id = fake.sold(number, at), { subscription_id } = SUBSCRIPTION.dodo(number, 0); Object.assign(fake.payments.at(-1), { subscription_id, subscription_ids: [subscription_id], charge_type: "renewal", total_amount: 2900 }); fake.more.set(id, { tax: 483 }); };
    for (let number = 1; number <= 12; number++) { fake.subscriptions.push(plan(number, NOW - 40 * DAY + number)); bill(number, NOW - 10 * DAY + number); }
    await round(NOW); expect(told.subscriptions.size).toBe(12); expect(monthly()).toEqual([24.17]);
    for (let number = 13; number <= 30; number++) { fake.subscriptions.push(plan(number, NOW + HOUR)); bill(number, NOW + HOUR); }
    await round(NOW + 2 * HOUR); expect(told.subscriptions.size).toBe(30); expect(monthly()).toEqual([24.17]); expect(told.most).toBeLessThanOrEqual(11);
  });
});

describe("Dodo Payments", () => {
  it("is not read for ever when it pays no attention to the time it was asked for", async () => {
    const fake = new FakeDodo(false), { round } = await reader("dodo", fake); fake.sell(240, NOW - 20 * DAY, HOUR); twist(fake, (ask, answer) => { ask.query.delete("created_at_gte"); ask.query.delete("created_at_lte"); return answer(ask); });
    await expect(round(NOW)).rejects.toThrow("Dodo Payments answered with another time than the one that it was asked for.");
  });
  it("tells of new subscriptions at once where there are very many, and of what happened to the others once a day", async () => {
    const fake = new FakeDodo(false), { told, round } = await reader("dodo", fake); for (let number = 0; number < 2_050; number++) fake.subscriptions.push(SUBSCRIPTION.dodo(number, NOW - 400 * DAY + number * HOUR)); await round(NOW); await round(NOW + 30 * MINUTE); expect(told.subscriptions.size).toBe(2_050);
    fake.subscriptions[7] = SUBSCRIPTION.dodo(7, NOW - 400 * DAY + 7 * HOUR, NOW + HOUR); fake.subscriptions.push(SUBSCRIPTION.dodo(3_000, NOW + 25 * MINUTE)); expect(await round(NOW + 2 * HOUR)).toBe(3); expect([told.subscriptions.size, [...told.subscriptions.values()][7].status]).toEqual([2_051, "active"]);
    await round(NOW + DAY); expect([...told.subscriptions.values()][7].status).toBe("ended");
  });
});

describe("What a bank took back in the weeks in which nobody asked", () => {
  it("is taken off at Dodo Payments", async () => {
    const fake = new FakeDodo(false), { told, round } = await reader("dodo", fake), [paid] = fake.sell(1, NOW - DAY); await round(NOW); await round(NOW + 30 * MINUTE);
    fake.disputes.push({ amount: "1250", business_id: fake.account, created_at: iso(NOW + 5 * DAY), currency: "EUR", dispute_id: "dp_1", dispute_stage: "dispute", dispute_status: "dispute_lost", payment_id: paid }); await round(NOW + 200 * DAY); expect(told.refunds).toEqual({ [paid]: "12.5 lost" });
  });
  it("is taken off at Shopify, where an order does not move with it", async () => {
    const fake = new FakeShopify(false), { told, round } = await reader("shopify", fake), [paid] = fake.sell(2, NOW - 170 * DAY, DAY); await round(NOW); await round(NOW + 30 * MINUTE);
    fake.orders[0].disputes = [{ id: "gid://shopify/OrderDisputeSummary/1", initiatedAs: "CHARGEBACK", status: "LOST" }]; await round(NOW + 40 * DAY); await round(NOW + 40 * DAY + 30 * MINUTE); expect(told.refunds).toEqual({ [paid]: "12.5 lost" });
  });
  it("is taken off at Creem, where a payment that is gone in whole, in part or by the bank stands in a list of its own", async () => {
    const fake = new FakeCreem(false), { told, round } = await reader("creem", fake), paid = fake.sell(4, NOW - 100 * DAY, DAY); await round(NOW); await round(NOW + 30 * MINUTE); fake.giveBack(paid[0]); fake.transactions[1].status = "refunded"; fake.transactions[2].status = "chargeback";
    await round(NOW + 60 * DAY); expect(told.refunds).toEqual({ [paid[0]]: "5 done", [paid[1]]: "12.5 done", [paid[2]]: "12.5 done" });
  });
  it("is found at Polar however many there are", async () => {
    const fake = new FakePolar(false), { told, round } = await reader("polar", fake), paid = fake.sell(130, NOW - 90 * DAY, HOUR), lost = paid.map((order_id, index) => ({ id: order_id.replace(/^0{7}1/, "00000008"), created_at: iso(NOW - 40 * DAY + index * MINUTE), modified_at: null, status: "lost", amount: 1000, tax_amount: 250, currency: "eur", order_id, customer: null }));
    fake.disputes.push(...lost.slice(5)); await round(NOW); expect(Object.keys(told.refunds)).toHaveLength(125); fake.disputes.push(...lost.slice(0, 5)); await round(NOW + DAY); expect(new Set(Object.values(told.refunds))).toEqual(new Set(["12.5 lost"])); expect(sorted(Object.keys(told.refunds))).toEqual(sorted(paid));
  });
});

describe("Shopify", () => {
  it("is asked again for an order until it knows whether the customer is a new one, for a day at most", async () => {
    const fake = new FakeShopify(false), { told, round } = await reader("shopify", fake), unknown = { ready: false, customerOrderIndex: null }, [old] = fake.sell(1, NOW - 30 * DAY); fake.orders[0].customerJourneySummary = unknown; fake.sell(240, NOW - 25 * DAY, HOUR, 2); const fresh = fake.sold(300, NOW - 20 * MINUTE); fake.orders.at(-1).customerJourneySummary = unknown; fake.sold(301, NOW - 5 * MINUTE);
    await round(NOW); expect([told.payments.get(old)!.reason, told.payments.get(fresh)!.reason]).toEqual([null, null]); fake.orders.at(-2).customerJourneySummary = { ready: true, customerOrderIndex: 2 };
    expect(await round(NOW + 30 * MINUTE)).toBe(1); expect(told.payments.get(fresh)!.reason).toBe("renewal");
  });
  it("is asked anew from where it is before a question goes deeper than one may", async () => {
    const fake = new FakeShopify(false), { told, at, turn, round } = await reader("shopify", fake), paid = fake.sell(350, NOW - 20 * DAY, HOUR), asked: string[] = []; fake.before = ({ body }) => { const { variables } = JSON.parse(body.startsWith("{") ? body : "{}"); if (variables?.since) asked.push(`${variables.since}${variables.after ? " and on" : ""}`); };
    await turn(NOW); at.place = JSON.stringify({ ...JSON.parse(at.place!), read: 19_900 }); await round(NOW); const from = (time: string) => `updated_at:>='${time}'`, half = `${gmt(NOW - 20 * DAY + 199 * HOUR)}Z`;
    expect(asked).toEqual([from("2006-01-01T00:00:00Z"), `${from("2006-01-01T00:00:00Z")} and on`, from(half), `${from(half)} and on`]); expect(sorted(told.payments.keys())).toEqual(sorted(paid));
  });
});

describe("A shop with WooCommerce", () => {
  const asks = () => { const lists = shop!.asked.map(line => /v3\/(\w+)/.exec(line)![1]); shop!.asked.length = 0; return [...new Set(lists)]; };
  it.each([["there is no plugin for them", { subscriptions: null }], ["the key may not read them", { may: "orders" as const }]])("is asked for its subscriptions once a day where %s", async (_, without) => {
    const fake = new FakeWooCommerce(false), { told, round } = await reader("woocommerce", fake); Object.assign(fake, without); fake.sell(2, NOW - DAY); asks();
    await round(NOW); expect(asks()).toEqual(["subscriptions", "orders"]); for (let turn = 1; turn < 4; turn++) { await round(NOW + turn * 30 * MINUTE); expect(asks()).toEqual(["orders"]); }
    Object.assign(fake, { may: "read", subscriptions: [SUBSCRIPTION.woocommerce(1, NOW)] }); await round(NOW + DAY); await round(NOW + DAY + 30 * MINUTE); expect([told.payments.size, told.subscriptions.size]).toEqual([2, 1]);
  });
  it("is asked for them again in the next round when a firewall answered in its place", async () => {
    const fake = new FakeWooCommerce(false), { told, round } = await reader("woocommerce", fake); fake.subscriptions!.push(SUBSCRIPTION.woocommerce(1, NOW - 90 * DAY)); const [paid] = fake.sell(1, NOW - DAY); fake.trouble = ["html"];
    await round(NOW); expect([[...told.payments.keys()], told.subscriptions.size]).toEqual([[paid], 0]); await round(NOW + 30 * MINUTE); expect(told.subscriptions.size).toBe(1);
  });
  it("tells what happened to a subscription although its clock is three quarters of an hour behind", async () => {
    const fake = new FakeWooCommerce(false), { told, round } = await reader("woocommerce", fake); fake.subscriptions!.push(SUBSCRIPTION.woocommerce(1, NOW - 90 * DAY)); await round(NOW); await round(NOW + 30 * MINUTE);
    fake.subscriptions![0] = SUBSCRIPTION.woocommerce(1, NOW - 90 * DAY, NOW + 40 * MINUTE - 45 * MINUTE); await round(NOW + HOUR); expect([...told.subscriptions.values()][0].status).toBe("ended");
  });
  it.each<[string, (reply: Reply) => Reply, (id: string) => boolean]>([
    ["leaves out what the user of the key may not see", reply => ({ ...reply, body: (reply.body as { id: number }[]).filter(({ id }) => id % 7) }), id => Number(id) % 7 > 0],
    ["does not say how many pages there are", reply => ({ ...reply, headers: {} }), () => true],
  ])("is read to its end when it %s", async (_, change, shown) => {
    const fake = new FakeWooCommerce(false), { told, round } = await reader("woocommerce", fake), paid = [...fake.sell(230, NOW - 5 * DAY, 0), ...fake.sell(230, NOW - 4 * DAY, MINUTE, 231)]; twist(fake, (ask, answer) => change(answer(ask)));
    await round(NOW); expect(sorted(told.payments.keys())).toEqual(sorted(paid.filter(shown)));
  });
  it("is asked page by page from the beginning again when it can give more at once than before", async () => {
    const fake = new FakeWooCommerce(false), { told, turn, round } = await reader("woocommerce", fake), paid = fake.sell(330, NOW - 5 * DAY, 0); fake.most = 30; for (let page = 0; page < 5; page++) await turn(NOW);
    // How much it can give is only kept in memory, and a program starts anew.
    forget(); fake.most = Infinity; await round(NOW); expect(sorted(told.payments.keys())).toEqual(sorted(paid));
  });
  it("is asked for the list of refunds once, and after that by order, before 9.0", async () => {
    const fake = Object.assign(new FakeWooCommerce(false), { version: 8.9 }), { told, round } = await reader("woocommerce", fake), paid = fake.sell(130, NOW - 5 * DAY, MINUTE); for (const payment of paid) fake.giveBack(payment, NOW - 2 * DAY + Number(payment) * 1_000);
    await round(NOW); expect(Object.keys(told.refunds)).toHaveLength(130); expect(shop!.asked.filter(line => line.includes("/v3/refunds"))).toHaveLength(1);
  });
});
