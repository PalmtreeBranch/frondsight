import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Outside } from "../lib/core/outside.ts";
import { sha256 } from "../lib/core/secret.ts";
import { sign } from "../lib/core/signature.ts";
import { PaymentProblem } from "../lib/payments/ask.ts";
import { creem } from "../lib/payments/creem.ts";
import { dodo } from "../lib/payments/dodo.ts";
import { paddle } from "../lib/payments/paddle.ts";
import { polar } from "../lib/payments/polar.ts";
import { readShopOrder } from "../lib/payments/shopify.ts";
import { nothing, type Link, type PaymentProvider, type Told, type Whose } from "../lib/payments/types.ts";
import { readSubscription, woocommerce } from "../lib/payments/woocommerce.ts";
import { toMinor } from "../lib/stripe/amounts.ts";
import { example, FakeDodo, FakePaddle, FakePolar, type FakeProvider } from "./fake-providers.ts";

const NOW = new Date("2026-12-23T12:00:00Z"), expected = example("expected");
let fakes: FakeProvider[] = [], waited: number[] = [];
beforeEach(() => {
  waited = [];
  (globalThis as { __frondsightTurns?: unknown }).__frondsightTurns = undefined;
  (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = { instead: url => fakes.map(fake => fake.instead(url)).find(Boolean) ?? "http://127.0.0.1:9", wait: async ms => { waited.push(ms); } };
});
afterEach(async () => { await Promise.all(fakes.map(fake => fake.stop())); fakes = []; });
afterAll(() => { (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = undefined; });
const start = async <T extends FakeProvider>(fake: T): Promise<T> => { fakes.push(await fake.start()); return fake; };
const link = (key: string, more: Partial<Link> = {}): Link => ({ key, secret: null, settings: {}, test: false, ...more });
const message = (data: unknown, headers: Record<string, string> = {}) => ({ headers: new Headers(headers), body: typeof data === "string" ? data : JSON.stringify(data) });
/** Everything a provider has, page after page until it says that there is no more. */
async function all(provider: PaymentProvider, to: Link, place: string | null = null, options: { since?: Date; now?: Date } = {}) {
  const told = nothing(), places: string[] = [];
  for (let page = 0; page < 500; page++) {
    const said = await provider.list(to, place, { now: NOW, ...options });
    for (const name of Object.keys(told) as (keyof Told)[]) (told[name] as unknown[]).push(...said.told[name]);
    places.push(place = said.place); await said.stored?.();
    if (said.done) return { told, place, places };
  }
  throw new Error("It never ends.");
}
const problem = async (run: Promise<unknown>) => { try { await run; } catch (error) { if (error instanceof PaymentProblem) return error; throw error; } throw new Error("Nothing went wrong."); };

const minor = (amount: number, currency: string) => toMinor(amount, currency), iso = (value: unknown) => (typeof value === "string" && /^\d{4}-.*Z$/.test(value) ? new Date(value).toISOString() : value);
/** What our reader makes of an example, in the words of the sheet that the example came with. */
function inWords(told: Told) {
  const [payment] = told.payments, [refund] = told.refunds, [sub] = told.subscriptions, account = ({ external, hints }: Whose) => [external, ...hints].find(id => id?.startsWith("acct_")) ?? null;
  if (payment) return { id: payment.id, minor: minor(payment.amount, payment.currency), currency: payment.currency, at: payment.at.toISOString(), customer: payment.customer, subscription: payment.subscription, visit: payment.visit, externalId: account(payment) };
  if (refund?.state === "done") return { id: refund.id, minor: -minor(refund.amount, refund.currency!), currency: refund.currency, at: refund.at.toISOString(), payment: refund.payment, customer: refund.customer };
  if (sub) return { id: sub.id, status: sub.status, currency: sub.currency, monthlyMinor: minor(sub.monthly, sub.currency), plan: sub.products[0].name, startedAt: sub.startedAt.toISOString(), trialEndsAt: sub.trialEndsAt?.toISOString() ?? null, endsAt: sub.endsAt?.toISOString() ?? null, endedAt: sub.endedAt?.toISOString() ?? null, customer: sub.customer, visit: sub.visit, externalId: account(sub) };
  return {};
}
const asSheet = ({ kind, why, reason, billed, externalId, movedFrom, importedFrom, canceledAt, visit, ...entry }: any) => (kind === "nothing" ? {} : { ...Object.fromEntries(Object.entries(entry).map(([key, value]) => [key, iso(value)])), ...(kind === "refund" ? {} : { visit: visit?.slice(9) ?? null, externalId: externalId ?? null }) });
const billsOf = (told: Told) => told.bills.map(bill => ({ at: bill.at.toISOString(), monthlyMinor: bill.monthly === null ? null : minor(bill.monthly, bill.currency) }));
const namesFor = (provider: string) => Object.keys(expected).filter(name => name.startsWith(`${provider}-`) && !name.endsWith("-list") && !/key|error/.test(name)).map(name => name.slice(provider.length + 1));
const signed = example("signatures").cases as { provider: string; note: string; secret: string[]; headers: Record<string, string>; body?: string; file?: string }[];
/** The bytes that were signed: the example the way the sheet wrote it down. */
const bodyOf = ({ provider, body, file }: (typeof signed)[number]) => body ?? `${JSON.stringify(example(provider)[file!], null, 2)}\n`;
const timeOfCase = (headers: Record<string, string>) => Number(headers["webhook-timestamp"] ?? /ts=(\d+)/.exec(headers["paddle-signature"])![1]) * 1000;
describe.each([polar, paddle].map(provider => [provider.name, provider] as const))("signatures of %s", (_, provider) => {
  const cases = signed.filter(item => item.provider === provider.id);
  it("knows its own messages, and none that somebody changed, kept or made up", () => {
    expect(cases.length).toBeGreaterThan(3);
    for (const item of cases) {
      const body = bodyOf(item), at = timeOfCase(item.headers), to = link("x", { secret: item.secret.join("") }), verify = (over: { body?: string; headers?: Record<string, string>; now?: number; to?: Link } = {}) => provider.verify(message(over.body ?? body, over.headers ?? item.headers), over.to ?? to, over.now ?? at);
      expect(verify(), item.note).toMatchObject({ timed: true });
      expect(verify({ now: at + 299_000 }), item.note).not.toBeNull();
      expect(verify({ now: at + 301_000 }), item.note).toBeNull();
      expect(verify({ now: at - 301_000 }), item.note).toBeNull();
      expect(verify({ body: `${body} ` }), item.note).toBeNull();
      expect(verify({ headers: {} }), item.note).toBeNull();
      expect(verify({ to: link("x", { secret: item.secret.join("").replace(/.{12}$/, "aaaaaaaaaaaa") }) }), item.note).toBeNull();
      for (const secret of [null, "", "whsec_"]) expect(verify({ to: link("x", { secret }) }), item.note).toBeNull();
    }
  });
  it("does not take an empty key for a secret, nor a signature without one", () => {
    const at = Math.floor(NOW.getTime() / 1000), body = "{}", id = "m1", polarHeaders = { "webhook-id": id, "webhook-timestamp": String(at), "webhook-signature": `v1,${sign("", `${id}.${at}.${body}`, "base64")}` }, paddleHeaders = { "paddle-signature": `ts=${at};h1=${sign("", `${at}:${body}`)}` };
    for (const secret of [null, "", "whsec_", " "]) for (const headers of [polarHeaders, paddleHeaders]) expect(provider.verify(message(body, headers), link("x", { secret }), NOW.getTime())).toBeNull();
  });
});

describe("Polar", () => {
  const files = example("polar"), read = (name: string) => polar.read(message(files[name]), link("x"));
  it.each(namesFor("polar"))("reads %s as the sheet does", name => {
    const told = read(name);
    expect(told.unread).toEqual([]);
    if (name === "order.refunded-partial") return expect([told.payments.length, told.refunds.length]).toEqual([1, 0]);
    expect(inWords(told)).toEqual(asSheet(expected[`polar-${name}`]));
    expect(billsOf(told)).toEqual((expected[`polar-${name}`].billed ?? []).map((bill: any) => ({ ...bill, at: iso(bill.at) })));
  });
});

describe("Polar, beside what the sheet says", () => {
  const files = example("polar"), changed = (name: string, over: object) => polar.read(message({ ...files[name], data: { ...files[name].data, ...over } }), link("x"));
  it("says of each payment whether it is new, a renewal or a change, and which one goes on from elsewhere", () => {
    const kind = (name: string, over: object = {}) => { const { payments: [paid] } = changed(name, over); return [paid.reason, paid.goesOn ?? false, paid.products[0].name]; }, { subscription } = files["order.paid-first-of-migrated"].data;
    expect(["order.paid-first", "order.paid-renewal", "order.paid-upgrade", "order.paid-purchase"].map(name => kind(name))).toEqual([["new", false, "Pro Plan"], ["renewal", false, "Pro Plan"], ["change", false, "Team Plan"], [null, false, "Lifetime Licence"]]);
    // Who moved here paid before. Who was still on trial then pays for the first time.
    expect(kind("order.paid-first-of-migrated")).toEqual(["renewal", true, "Pro Plan"]); expect(kind("order.paid-first-of-migrated", { subscription: { ...subscription, trial_start: "2026-12-10T08:00:00Z" } })).toEqual(["renewal", false, "Pro Plan"]);
    const { subscriptions: [moved] } = changed("subscription.migrated", {}); expect(moved.before).toEqual({ id: "sub_1Sabc2Def3Ghi", at: new Date("2026-12-10T08:00:00Z") });
  });
  it("reads in a renewal on which day the plan changed before it, and what a whole month is worth", () => {
    const { items } = files["order.paid-renewal"].data, told = changed("order.paid-renewal", { items: [...files["order.paid-upgrade"].data.items, ...items] });
    expect(billsOf(told)).toEqual([{ at: "2026-12-17T21:15:31.000Z", monthlyMinor: null }, { at: "2026-12-02T09:15:31.000Z", monthlyMinor: 9_000 }]);
  });
  it("puts back on what a discount that ends takes off, and spreads a price over its months", () => {
    const worth = (over: object) => { const { subscriptions: [sub] } = changed("subscription.updated-seats-discount-once", over); return [sub.monthly, sub.quantity]; }, half = { duration: "repeating", type: "percentage", basis_points: 5_000 };
    expect(worth({ amount: 3_000, discount: half })).toEqual([60, 5]); expect(worth({ amount: 3_000, discount: { ...half, duration: "forever" } })).toEqual([30, 5]); expect(worth({ amount: 6_000, discount: null, seats: null, units: 3 })).toEqual([60, 3]);
    expect(worth({ amount: 6_000, discount: null, recurring_interval: "year" })).toEqual([5, 5]); expect(worth({ amount: 6_000, discount: null, recurring_interval_count: 3 })).toEqual([20, 5]);
  });
  it("knows what was never paid: a beginning, a trial, and the last bill", () => {
    const stands = (over: object) => { const told = changed("subscription.created-trial", over); return [...told.subscriptions.map(sub => [sub.status, sub.why, sub.pausedAt?.toISOString() ?? null]), ...told.unread.map(one => [one.why])]; }, trial = files["subscription.created-trial"].data.trial_end;
    for (const status of ["incomplete", "incomplete_expired"]) expect(stands({ status }), status).toEqual([]);
    expect(stands({ status: "trial_ended" })).toEqual([["paused", null, iso(trial)]]); expect(stands({ status: "unpaid" })).toEqual([["ended", "payment_failed", null]]); expect(stands({ status: "unpaid", customer_cancellation_reason: "unused" })).toEqual([["ended", "unused", null]]);
  });
  it("takes off only what really went back, to the buyer or to the bank", () => {
    for (const [status, state] of [["succeeded", "done"], ["pending", "open"], ["failed", "off"], ["canceled", "off"]]) expect(changed("refund.updated", { status }).refunds.map(refund => refund.state), status).toEqual([state]);
    const { customer_id, ...refund } = files["refund.updated"].data, disputed = (status: string) => { const told = polar.read(message({ type: "dispute.updated", data: { ...refund, status, customer: { id: customer_id } } }), link("x")); return [told.disputes.map(one => [one.state, one.amount]), told.unread.length]; };
    expect([["lost"], ["won"], ["needs_response"], ["under_review"]].map(([status]) => disputed(status))).toEqual([[[["lost", 20]], 0], [[["won", 20]], 0], [[["open", 20]], 0], [[["open", 20]], 0]]);
    // A prevented one stands among the refunds as well, and a warning is only a warning.
    for (const status of ["prevented", "early_warning"]) expect(disputed(status), status).toEqual([[], 0]);
  });
});

describe("Paddle", () => {
  const files = example("paddle"), read = (name: string) => paddle.read(message(files[name]), link("x"));
  it.each(namesFor("paddle"))("reads %s as the sheet does", name => {
    // The answer to a question about one subscription is no message.
    const told = name.startsWith("subscription-get") ? paddle.read(message({ event_type: "subscription.updated", data: files[name].data }), link("x")) : read(name), sheet = asSheet(expected[`paddle-${name}`]);
    expect(told.unread).toEqual([]);
    expect(inWords(told)).toEqual(sheet);
    expect(billsOf(told)).toEqual((expected[`paddle-${name}`].billed ?? []).map((bill: any) => ({ ...bill, at: iso(bill.at) })));
  });
});

describe("Paddle, beside what the sheet says", () => {
  const files = example("paddle"), changed = (name: string, over: object) => paddle.read(message({ ...files[name], data: { ...files[name].data, ...over } }), link("x")), bought = files["transaction.completed"].data, [seats, addon] = bought.details.line_items;
  it("counts no import as money, and says of each payment what it was for", () => {
    for (const [origin, reason] of [["web", "new"], ["api", "new"], ["subscription_recurring", "renewal"], ["subscription_update", "change"], ["subscription_charge", "manual"]]) expect(changed("transaction.completed", { origin }).payments.map(paid => paid.reason), origin).toEqual([reason]);
    const told = changed("transaction.completed", { origin: "subscription_import" }); expect([told.payments, told.people, told.bills, told.unread]).toEqual([[], [], [], []]);
  });
  it("reads in a bill what a whole month is worth, on which day something changed, and what a discount took off", () => {
    const bills = (over: object, line_items: object[] = [seats, addon]) => changed("transaction.completed", { ...over, details: { ...bought.details, line_items } }).bills.map(({ at, monthly, cut }) => [at.toISOString(), monthly, cut ?? null]), from = iso(bought.billing_period.starts_at);
    const part = { ...addon, proration: { rate: "0.5", billing_period: { starts_at: "2024-04-27T10:00:00Z", ends_at: bought.billing_period.ends_at } } };
    expect(bills({})).toEqual([[from, 400, null]]); expect(bills({ origin: "subscription_update" })).toEqual([[iso(bought.billed_at), null, null]]); expect(bills({}, [part, seats])).toEqual([["2024-04-27T10:00:00.000Z", null, null], [from, 300, null]]);
    expect(bills({ discount_id: "dsc_1" }, [{ ...seats, totals: { ...seats.totals, discount: "3000" } }, addon])).toEqual([[from, 400, { discount: "dsc_1", monthly: 30 }]]);
  });
  it("counts what is paid again and again and is switched on, and says who only plans to leave", () => {
    const { items, updated_at } = files["subscription.updated"].data, worth = (over: (item: any, index: number) => object) => changed("subscription.updated", { items: items.map((item: any, index: number) => ({ ...item, ...over(item, index) })) }).subscriptions[0].monthly;
    expect([worth(() => ({})), worth((_, index) => (index === 1 ? { status: "inactive" } : {})), worth(() => ({ status: "inactive" })), worth((_, index) => (index === 1 ? { recurring: false } : {}))]).toEqual([950, 850, 950, 850]);
    const plans = (action: string) => { const { subscriptions: [sub] } = changed("subscription.updated", { scheduled_change: { action, effective_at: "2024-05-12T10:18:47.635628Z", resume_at: null } }); return [sub.status, sub.canceledAt?.toISOString() ?? null, sub.endsAt?.toISOString() ?? null]; };
    expect(plans("cancel")).toEqual(["active", iso(updated_at), "2024-05-12T10:18:47.635Z"]); for (const action of ["pause", "resume"]) expect(plans(action), action).toEqual(["active", null, null]);
    const { import_meta, created_at } = files["subscription.imported"].data; expect(changed("subscription.imported", {}).subscriptions[0].before).toEqual({ id: import_meta.external_id, at: new Date(created_at) });
  });
  it("takes off only what really went back, to the buyer or to the bank", () => {
    const back = (over: object) => { const told = changed("adjustment.updated-approved-built", over); return [...[...told.refunds, ...told.disputes].map(({ state, amount }) => [state, amount]), ...told.unread.map(one => [one.why])]; };
    for (const [status, state] of [["approved", "done"], ["pending_approval", "open"], ["rejected", "off"], ["reversed", "off"]]) expect(back({ status }), status).toEqual([[state, 1]]);
    for (const [action, state] of [["chargeback", "lost"], ["chargeback_warning", "lost"], ["chargeback_reverse", "won"], ["chargeback_warning_reverse", "won"]]) expect(back({ action }), action).toEqual([[state, 1]]);
    // The first entry changes when Paddle wins the money back. A credit moves none: the next bill is smaller.
    expect(back({ action: "chargeback", status: "reversed" })).toEqual([["won", 1]]); expect(back({ action: "chargeback", status: "pending_approval" })).toEqual([["open", 1]]); for (const action of ["credit", "credit_reverse"]) expect(back({ action }), action).toEqual([]);
  });
  it("takes the price without tax out of a bill about the same things, or asks what the next one comes to", async () => {
    const shop = await start(new FakePaddle(false)), sub = files["subscription.created"].data, inside = [{ ...seats, totals: { ...seats.totals, subtotal: "25210" } }, { ...addon, totals: { ...addon.totals, subtotal: "8403" } }], bill = (line_items: object[]) => ({ ...bought, subscription_id: sub.id, details: { ...bought.details, line_items } });
    const worth = async (over: object, bills: object[], next?: string) => { shop.subscriptions = [{ ...sub, ...over }]; shop.transactions = bills; shop.next.clear(); if (next) shop.next.set(sub.id, { totals: { subtotal: next, discount: "0" } }); const { told } = await all(paddle, link(shop.key)); return [told.subscriptions[0].monthly, told.subscriptions[0].rough ?? false]; };
    // 400 with the tax in it, and 336.13 without. Twice the seats were bought after that bill.
    expect(await worth({}, [bill(inside)])).toEqual([336.13, false]); const [first, second] = sub.items, twice = { items: [{ ...first, quantity: 20 }, second] };
    expect(await worth(twice, [bill(inside)], "58824")).toEqual([588.24, false]); expect(await worth(twice, [bill(inside)])).toEqual([700, true]);
    // The first bill of a trial is about the same things, and over nothing.
    const free = inside.map(line => ({ ...line, totals: { ...line.totals, subtotal: "0" } })), trial = { status: "trialing" }; expect(await worth(trial, [bill(free)], "33613")).toEqual([336.13, false]); expect(await worth(trial, [bill(free)])).toEqual([400, true]);
    // Nobody works out a next bill for somebody who leaves.
    const asks = () => shop.asked.splice(0).filter(question => question.includes(`/subscriptions/${sub.id}`)).length; expect(asks()).toBe(4); expect(await worth({ ...twice, scheduled_change: { action: "cancel", effective_at: "2027-01-12T10:18:47.635628Z", resume_at: null } }, [bill(inside)], "58824")).toEqual([700, true]); expect(asks()).toBe(0);
  });
});

describe("Shopify", () => {
  const { nodes } = example("shopify")["orders-answer-made-up"].data.orders, [first, second, renewed] = nodes, read = (...orders: any[]) => { const told = nothing(); for (const order of orders) readShopOrder(told, order); return told; }, id = (what: string, number: number) => `gid://shopify/${what}/${number}`;
  const move = (number: number, kind: string, amount: string, more: object = {}) => ({ id: id("OrderTransaction", number), kind, status: "SUCCESS", test: false, createdAt: "2026-12-22T10:00:00Z", processedAt: "2026-12-22T09:00:00Z", gateway: "shopify_payments", amountSet: { shopMoney: { amount, currencyCode: "EUR" } }, ...more });
  it("counts the money that moved, and neither gift cards, nor a card that was only checked, nor a transfer that is on its way", () => {
    expect(read(...nodes).payments.map(({ id, amount, currency, at, customer, reason, visit, test }) => [id, amount, currency, at.toISOString(), customer, reason, visit, test])).toEqual([
      ["6901", 118.99, "EUR", "2026-12-20T09:14:02.000Z", "7601314889798", "new", "0f8fad5b-d9cb-469f-a165-70867728950e", false], ["6960", 40, "EUR", "2026-12-21T09:29:58.000Z", "7601314889799", "renewal", null, false], ["6970", 29, "EUR", "2026-12-21T10:00:00.000Z", "7601314889798", "renewal", null, false], ["6990", 12, "EUR", "2026-12-21T12:00:00.000Z", null, null, null, true],
    ]);
    // Nobody said yet when it went through, so the time at which it was written down has to do.
    expect(read(...nodes).refunds).toMatchObject([{ id: "6955", payment: "6901", amount: 20, currency: "EUR", at: new Date("2026-12-21T08:00:11Z"), customer: "7601314889798", state: "done" }]); expect(read({ ...first, transactions: [move(1, "SALE", "10.0")] }).payments[0].at).toEqual(new Date("2026-12-22T09:00:00Z"));
    for (const status of ["FAILURE", "PENDING", "ERROR", "AWAITING_RESPONSE"]) expect(read({ ...first, transactions: [move(1, "SALE", "10.0", { status }), move(2, "REFUND", "10.0", { status })] }), status).toEqual(nothing());
    expect(read({ ...first, transactions: [move(1, "SALE", "10.0", { gateway: "shopify_store_credit" }), move(2, "VOID", "10.0"), move(3, "CHANGE", "10.0")] })).toEqual(nothing());
  });
  it("tells the first order of somebody from a renewal, and says nothing while Shopify does not know it", () => {
    const reason = (over: object) => read({ ...first, ...over }).payments[0].reason, plan = { lineItems: { nodes: [{ sellingPlan: { sellingPlanId: id("SellingPlan", 1) } }] } };
    // The first order of a subscription has the plan as well.
    expect([reason({}), reason(plan), reason({ ...plan, sourceName: "pos" })]).toEqual(["new", "new", "new"]); expect(reason({ customerJourneySummary: { ready: false, customerOrderIndex: 1 } })).toBeNull(); expect(reason({ customerJourneySummary: null })).toBeNull();
    expect(read({ ...renewed, customerJourneySummary: null }).payments[0].reason).toBe("renewal");
  });
  it("keeps the visit and the number of the checkout, and none of the texts that a buyer wrote", () => {
    const text = "Leave it with the neighbour", told = read({ ...first, customAttributes: [{ key: "Gift text", value: text }, { key: "frondsight_visit", value: "fs_visit_3f0c1b52-6a0e-4d3c-9b0a-8f7d2c1e5a64" }], lineItems: { nodes: [{ title: "Blue scarf", sellingPlan: null }] } });
    expect(told.payments[0]).toMatchObject({ visit: "3f0c1b52-6a0e-4d3c-9b0a-8f7d2c1e5a64", checkout: sha256("b1946ac92492d2347c6235b4d2611184"), products: [{ id: null, name: "Blue scarf" }] }); expect(JSON.stringify(told)).not.toContain(text);
    expect(read({ ...first, customAttributes: [{ key: "__frondsight_visit", value: text }] }).payments[0].visit).toBeNull();
  });
  it("takes off what is left when the bank took the money back, and nothing for a question or a warning", () => {
    const bank = (status: string, initiatedAs = "CHARGEBACK", order = first) => read({ ...order, disputes: [{ id: id("ShopifyPaymentsDispute", 5), initiatedAs, status }] }).disputes.map(({ state, amount, payment }) => [state, amount, payment]);
    for (const [status, state] of [["LOST", "lost"], ["ACCEPTED", "lost"], ["WON", "won"], ["PREVENTED", "won"], ["NEEDS_RESPONSE", "open"], ["UNDER_REVIEW", "open"]]) expect(bank(status), status).toEqual([[state, 98.99, "6901"]]);
    expect(bank("LOST", "INQUIRY")).toEqual([]); expect(bank("LOST", "CHARGEBACK", { ...first, transactions: [move(1, "SALE", "10.0"), move(2, "REFUND", "10.0")] })).toEqual([["won", 0, "1"]]);
  });
  it("says when the shop's own Stripe took the money, and since when a card was held", () => {
    const stripe = (...transactions: object[]) => read({ ...second, transactions }).payments.map(paid => paid.stripe);
    expect(stripe(move(1, "SALE", "40.0"))).toEqual([undefined]); expect(stripe(move(1, "SALE", "40.0", { gateway: "Stripe" }))).toEqual([{ ids: [] }]);
    expect(stripe(move(1, "AUTHORIZATION", "40.0", { gateway: "stripe", processedAt: "2026-12-20T10:00:00Z" }), move(2, "CAPTURE", "40.0", { gateway: "stripe" }))).toEqual([{ ids: [], held: new Date("2026-12-20T10:00:00Z") }]);
  });
});

/** What is told, in a line for each: whose it is, how much, since when and until when. */
function lines({ payments, refunds, disputes, subscriptions, unread }: Told): string[] {
  const day = (at: Date) => at.toISOString().slice(0, 10), money = ({ amount, currency }: { amount: number; currency: string | null }) => `${amount} ${currency}`;
  return [
    ...payments.map(one => `${one.customer ?? "somebody"} paid ${money(one)} on ${day(one.at)} for ${one.subscription ?? one.products[0]?.name ?? one.products[0]?.id}`), ...refunds.map(one => `${money(one)} of ${one.payment} went back on ${day(one.at)}: ${one.state}`), ...disputes.map(one => `${money(one)} of ${one.payment} is asked for by a bank since ${day(one.at)}: ${one.state}`),
    ...subscriptions.map(one => [`${one.id} of ${one.customer} is ${one.status}: ${one.monthly} ${one.currency} a month since ${day(one.startedAt)} for ${one.products[0].name ?? one.products[0].id}`, ...(["trialEndsAt", "canceledAt", "endsAt", "endedAt", "pausedAt"] as const).flatMap(name => (one[name] ? [`${name} ${day(one[name])}`] : []))].join(", ")), ...unread.map(one => one.why),
  ];
}
const PAID = "cust_1OcIK1GEuVvXZwD19tjq2z paid 12.1 EUR on 2024-10-12 for sub_6pC2lNB6joCRQIZ1aMrTpi", MONTHLY = (status: string) => `sub_6pC2lNB6joCRQIZ1aMrTpi of cust_1OcIK1GEuVvXZwD19tjq2z is ${status}: 10 EUR a month since 2024-10-12 for Monthly`, TEST = (status: string) => `sub_test of cus_test is ${status}: 4 USD a month since 2026-12-20 for pdt_test`;
describe.each([
  // The amounts of Creem are in cents, and the tax comes on top of the price. What the buyer paid is what counts as money.
  ["Creem", creem, {}, {
    "docs-checkout.completed": [PAID], "docs-refund.created": [PAID, "12.1 EUR of tran_5yMaWzAl3jxuGJMCOrYWwk went back on 2024-10-12: done"], "docs-dispute.created": ["cust_OJPZd2GMxgo1MGPNXXBSN paid 13.31 EUR on 2025-06-26 for sub_5sD6zM482uwOaEoyEUDDJs", "13.31 EUR of tran_4Dk8CxWFdceRUQgMFhCCXX went back on 2025-06-26: done"],
    "docs-subscription.paid": [PAID, MONTHLY("active")], "docs-subscription.past_due": [MONTHLY("late")], "docs-subscription.scheduled_cancel": [`${MONTHLY("active")}, canceledAt 2024-10-12, endsAt 2024-11-12`], "docs-subscription.canceled": [`${MONTHLY("ended")}, canceledAt 2024-10-12, endedAt 2024-10-12`],
    "docs-subscription.active": ["sub_21lfZb67szyvMiXnm6SVi0 of cust_3biFPNt4Cz5YRDSdIqs7kc is active: 100 EUR a month since 2024-09-16 for My Product - Product 01"], "docs-subscription.update": ["sub_2qAuJgWmXhXHAuef9k4Kur of cust_2fQZKKUZqtNhH2oDWevQkW is active: 10 EUR a month since 2025-01-26 for Monthly Sub"],
    // Twelve euros a year, and the period is over without a payment. Only a cancellation ends it over there.
    "docs-subscription.expired": ["sub_7FgHvrOMC28tG5DEemoCli of cust_3y4k2CELGsw7n9Eeeiw2hm is active: 1 EUR a month since 2023-12-16 for Subs"],
    "docs-subscription.trialing": ["sub_dxiauR8zZOwULx5QM70wJ of cust_4fpU8kYkQmI1XKBwU2qeME is trial: 11 EUR a month since 2025-02-19 for trail, trialEndsAt 2025-02-26"],
    "docs-subscription.unpaid": ["sub_3xx35QzxsnpFiJ3vRB9YKt of cust_ubD9UtnJpafXNKQ5UaV0H is paused: 29.99 USD a month since 2026-01-28 for Pro Plan, pausedAt 2026-02-28"], "docs-subscription.paused": ["sub_3ZT1iYMeDBpiUpRTqq4veE of cust_4fpU8kYkQmI1XKBwU2qeME is paused: 20 EUR a month since 2025-08-01 for Prod, pausedAt 2025-08-01"],
    "checkout.completed-once-other-currency-made-up": ["cust_C1exampleCleo paid 46.7 PLN on 2026-12-18 for Template"],
  }],
  ["Dodo Payments", dodo, {}, {
    "cli-payment.succeeded": ["cus_test paid 4 USD on 2026-12-20 for pdt_test"], "cli-refund.succeeded": ["4 USD of pay_test went back on 2026-12-20: done"], "cli-dispute.opened": ["4 USD of pay_test is asked for by a bank since 2026-12-20: open"],
    "cli-subscription.active": [TEST("active")], "cli-subscription.renewed": [TEST("active")], "cli-subscription.plan_changed": [TEST("active")], "cli-subscription.cancelled": [`${TEST("ended")}, canceledAt 2026-12-20, endedAt 2026-12-20`],
    "payment.succeeded-made-up": ["cus_8VbC6JDZzPEqfBPUdpj0K paid 35.7 EUR on 2026-10-01 for sub_7EeHq2ewQuadeGyZ5Uw3P"],
  }],
  // 27.91 a week without the tax, with the shipping that is charged every week as well. The name of what cost the most stands for the order.
  ["WooCommerce", woocommerce, { shop: "https://shop.example.com" }, {
    order: ["somebody paid 29.35 USD on 2017-03-22 for Ship Your Idea \u2013 Color: Black, Size: M Test"], subscription: ["1300 of 1 is active: 121.3587 USD a month since 2021-04-22 for Weekly"],
  }],
] as const)("%s", (_, provider, settings, sheet) => {
  const files = example(provider.id);
  it.each(Object.entries(sheet))("reads %s as its documentation means it", (name, told) => {
    expect(lines(provider.read(message(files[name], provider.id === "woocommerce" ? { "x-wc-webhook-topic": `${name}.updated` } : {}), link("x", { settings })))).toEqual(told);
  });
});

describe("Creem, once somebody has called a subscription off", () => {
  // Nothing says then that it is still a trial, but the period that runs does.
  const says = (over: object, days: number) => {
    const { object, ...event } = example("creem")["docs-subscription.scheduled_cancel"], { last_transaction_id: _, last_transaction: __, ...sub } = object, { subscriptions: [told] } = creem.read(message({ ...event, object: { ...sub, product: { ...sub.product, trial_period_days: days }, ...over } }), link("x"));
    return [told.status, told.trialEndsAt?.toISOString().slice(0, 10) ?? null];
  };
  const month = { current_period_start_date: "2024-10-12T11:58:38.000Z", current_period_end_date: "2024-11-12T11:58:38.000Z" }, fortnight = { ...month, current_period_end_date: "2024-10-26T11:58:38.000Z" }, paid = { last_transaction_id: "tran_5yMaWzAl3jxuGJMCOrYWwk" };
  it("knows a trial by a period that ends with it", () => {
    expect(says(fortnight, 14)).toEqual(["trial", "2024-10-26"]);
    expect(says(month, 31)).toEqual(["trial", "2024-11-12"]);
    // No month is that short, so what was paid was for the trial itself.
    expect(says({ ...fortnight, ...paid }, 14)).toEqual(["trial", "2024-10-26"]);
  });
  it("takes a month that was paid for no trial, however long the product lets others try it", () => {
    expect(says({ ...month, ...paid }, 31)).toEqual(["active", null]);
    expect(says({ ...month, last_transaction: { id: "tran_5yMaWzAl3jxuGJMCOrYWwk" } }, 31)).toEqual(["active", null]);
    expect(says(month, 14)).toEqual(["active", null]);
    expect(says({ ...fortnight, status: "active" }, 14)).toEqual(["active", null]);
  });
});

describe("Creem, beside what its documentation shows", () => {
  const files = example("creem"), changed = (name: string, change: (object: any) => object) => { const { object, ...event } = files[name]; return creem.read(message({ ...event, object: { ...object, ...change(object) } }), link("x")); };
  it("says of each payment whether it was a test, whatever the key was for", () => {
    for (const [mode, test] of [["prod", false], ["test", true]] as const) for (const mine of [true, false]) {
      const { payments: [paid], subscriptions: [sub] } = creem.read(message({ ...files["docs-subscription.paid"], object: { ...files["docs-subscription.paid"].object, mode, last_transaction: { ...files["docs-subscription.paid"].object.last_transaction, mode } } }), link("x", { test: mine }));
      expect([mode, paid.test, sub.test]).toEqual([mode, test, test]);
    }
  });
  it("counts what went back in parts as one sum, and nothing that did not go through", () => {
    const { refunds } = changed("docs-refund.created", ({ transaction }) => ({ refund_amount: 300, transaction: { ...transaction, refunded_amount: 500 } }));
    expect(refunds).toMatchObject([{ id: "tran_5yMaWzAl3jxuGJMCOrYWwk:back:500", amount: 5, sum: true }]);
    for (const status of ["pending", "failed", "canceled"]) { const told = changed("docs-refund.created", () => ({ status })); expect([told.refunds, told.payments.length, told.unread], status).toEqual([[], 1, []]); }
  });
  it("notes who came with a free purchase, and no payment", () => {
    const told = changed("docs-checkout.completed", ({ order }) => ({ order: { ...order, amount_paid: 0, transaction: null }, metadata: { frondsight_visit: `fs_visit_${"a".repeat(8)}-aaaa-4aaa-8aaa-${"a".repeat(12)}` } }));
    expect([told.payments, told.unread]).toEqual([[], []]); expect(told.people).toMatchObject([{ customer: "cust_1OcIK1GEuVvXZwD19tjq2z" }]); expect(Object.values(told.people[0]).join()).toContain("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  });
  it("takes the tax out of a price that has it inside, and counts the units and a discount that stays", () => {
    const worth = (product: object, more: object = {}) => { const { subscriptions: [sub] } = changed("docs-subscription.paid", object => ({ product: { ...object.product, ...product }, ...more })); return [sub.monthly, sub.rough ?? false, sub.lasting]; };
    // 2.10 of the 12.10 that were paid is tax, so of a price of 10 with the tax inside 8.26 are left.
    expect(worth({ tax_mode: "inclusive" })).toEqual([8.2645, false, []]); expect(worth({ tax_mode: "inclusive" }, { last_transaction: null })).toEqual([10, true, []]);
    expect(worth({ recurring_interval: "year" }, { items: [{ units: 3 }] })).toEqual([2.5, false, []]);
    expect(worth({}, { discount: { type: "percentage", amount: 20, duration: "forever" } })).toEqual([8, false, ["discount"]]); expect(worth({}, { discount: { type: "fixed", amount: 250, duration: "forever" } })).toEqual([7.5, false, ["discount"]]);
    expect(worth({}, { discount: { type: "percentage", amount: 20, duration: "once" } })).toEqual([10, false, []]);
  });
  it("remembers that there was a trial, by the day from which the months are counted", () => {
    const tried = (from: string, days: number) => { const { subscriptions: [sub] } = changed("docs-subscription.active", ({ product }) => ({ created_at: "2026-01-05T10:00:00.000Z", updated_at: "2026-02-20T10:00:00.000Z", current_period_start_date: from, product: { ...product, trial_period_days: days } })); return [sub.status, sub.trialEndsAt?.toISOString().slice(0, 10) ?? null]; };
    expect(tried("2026-02-19T10:00:00.000Z", 14)).toEqual(["active", "2026-01-19"]); expect(tried("2026-02-05T10:00:00.000Z", 14)).toEqual(["active", null]); expect(tried("2026-02-19T10:00:00.000Z", 0)).toEqual(["active", null]);
  });
});

describe("Dodo Payments, beside what its documentation shows", () => {
  const files = example("dodo"), changed = (name: string, over: object) => dodo.read(message({ ...files[name], data: { ...files[name].data, ...over } }), link("x"));
  it("knows how fine each currency is, for payments, refunds and disputes", () => {
    for (const [currency, amount] of [["EUR", 50], ["JPY", 5000], ["KWD", 5]] as const) expect([changed("cli-payment.succeeded", { currency, total_amount: 5000 }).payments[0].amount, changed("cli-refund.succeeded", { currency, amount: 5000 }).refunds[0].amount, changed("cli-dispute.opened", { currency, amount: "5000" }).disputes[0].amount, changed("cli-subscription.active", { currency, recurring_pre_tax_amount: 5000 }).subscriptions[0].monthly], currency).toEqual(Array(4).fill(amount));
  });
  it("counts only what came through, and names every subscription that a payment was for", () => {
    for (const status of ["failed", "cancelled", "processing", "requires_customer_action", null]) expect(lines(changed("cli-payment.succeeded", { status })), String(status)).toEqual([]);
    expect(changed("cli-payment.succeeded", { subscription_id: "sub_a", subscription_ids: ["sub_a", "sub_b"], charge_type: "renewal" }).payments).toMatchObject([{ subscription: "sub_a", others: ["sub_b"], reason: "renewal" }]);
    for (const [status, state] of [["succeeded", "done"], ["pending", "open"], ["review", "open"], ["failed", "off"]]) expect(changed("cli-refund.succeeded", { status }).refunds[0].state, status).toBe(state);
    for (const [status, state] of [["dispute_lost", "lost"], ["dispute_accepted", "lost"], ["dispute_expired", "lost"], ["dispute_won", "won"], ["dispute_cancelled", "won"], ["dispute_challenged", "open"]]) expect(changed("cli-dispute.opened", { dispute_status: status }).disputes[0].state, status).toBe(state);
  });
  it("follows a subscription through its trial, a bill that nobody pays, and its end", () => {
    const stands = (over: object, timestamp = "2027-01-21T10:00:00.000Z") => { const { subscriptions: [sub] } = dodo.read(message({ ...files["cli-subscription.active"], timestamp, data: { ...files["cli-subscription.active"].data, ...over } }), link("x")); return [sub.status, ...[sub.trialEndsAt, sub.endsAt, sub.pausedAt].map(at => at?.toISOString().slice(0, 10) ?? null)]; };
    const trial = { trial_period_days: 14, next_billing_date: "2027-01-03T10:00:00.000Z" };
    expect(stands(trial, "2026-12-28T10:00:00.000Z")).toEqual(["trial", "2027-01-03", null, null]); expect(stands({ ...trial, previous_billing_date: "2027-01-03T10:00:00.000Z", next_billing_date: "2027-02-03T10:00:00.000Z" })).toEqual(["active", "2027-01-03", null, null]);
    // Nobody ever paid for the first one. The second had a month, and has thirty days to pay for the next.
    expect(stands({ ...trial, status: "on_hold" })).toEqual(["paused", "2027-01-03", null, "2027-01-03"]); expect(stands({ status: "on_hold" })).toEqual(["late", null, null, null]); expect(stands({ status: "on_hold" }, "2027-02-20T10:00:00.000Z")).toEqual(["paused", null, null, "2027-02-19"]);
    expect(stands({ cancel_at_next_billing_date: true })).toEqual(["active", null, "2027-01-20", null]);
  });
  it("puts back on what a discount that ends takes off, and leaves off one that stays", () => {
    const worth = (discounts: object[]) => { const { subscriptions: [sub] } = changed("cli-subscription.active", { discounts }); return [sub.monthly, sub.rough ?? false]; };
    expect(worth([{ type: "percentage", amount: 5000, cycles_remaining: 2, position: 0 }])).toEqual([8, false]); expect(worth([{ type: "percentage", amount: 5000, cycles_remaining: null, position: 0 }])).toEqual([4, false]); expect(worth([{ type: "flat", amount: 100, cycles_remaining: 2, position: 0 }])).toEqual([4, true]);
  });
});

describe("Dodo Payments, after a change of plan", () => {
  it("says what the plan before was worth without tax, out of what was paid for it", async () => {
    const shop = await start(new FakeDodo());
    // The tax stands only on the answer to a question about one payment.
    shop.more.set("pay_A1first0000000000000", { tax: 570 }); shop.more.set("pay_A2renewal00000000000", { tax: 570 }); shop.more.set("pay_A3planchange00000000", { tax: 1235 });
    const { told } = await all(dodo, link(shop.key));
    expect(told.unread).toEqual([]);
    expect(told.bills.map(({ subscription, at, monthly, currency }) => [subscription, at.toISOString().slice(0, 10), monthly, currency])).toEqual([["sub_7EeHq2ewQuadeGyZ5Uw3P", "2026-10-01", 30, "EUR"], ["sub_7EeHq2ewQuadeGyZ5Uw3P", "2026-11-16", null, "EUR"]]);
    expect(told.subscriptions.find(({ id }) => id === "sub_7EeHq2ewQuadeGyZ5Uw3P")).toMatchObject({ monthly: 80 });
  });
  it("does not take the difference, or a part of a month, for the price of a plan", async () => {
    const shop = await start(new FakeDodo()), change = shop.payments.find(({ payment_id }) => payment_id === "pay_A3planchange00000000"), more = (payment_id: string, charge_type: string, from: string, total_amount: number, proration_factor: string) => { shop.payments.push({ ...change, payment_id, charge_type, created_at: from, total_amount, service_periods: [{ ...change.service_periods[0], starts_at: from, ends_at: "2027-01-16T09:00:00Z", proration_factor }] }); shop.more.set(payment_id, { tax: 0 }); };
    const middle = async () => (await all(dodo, link(shop.key))).told.bills.filter(({ at }) => at.toISOString().startsWith("2026-11-16")).map(({ monthly }) => monthly).at(-1); shop.more.set("pay_A1first0000000000000", { tax: 0 }); shop.more.set("pay_A2renewal00000000000", { tax: 0 }); shop.more.set("pay_A3planchange00000000", { tax: 0 });
    // Between two changes there was no whole month here, so nobody knows what that plan cost.
    more("pay_A5change000000000000", "plan_change", "2026-12-20T09:00:00Z", 5_000, "1"); expect(await middle()).toBeNull();
    more("pay_A4half00000000000000", "renewal", "2026-12-10T09:00:00Z", 4_760, "0.5"); expect(await middle()).toBeNull();
    more("pay_A4whole0000000000000", "renewal", "2026-12-16T09:00:00Z", 9_000, "1"); expect(await middle()).toBe(90);
  });
});

describe("WooCommerce", () => {
  const { order, subscription } = example("woocommerce"), orderWith = (over: object) => woocommerce.read(message({ ...order, ...over }, { "x-wc-webhook-topic": "order.updated" }), link("x", { settings: { shop: "https://shop.example.com" } })), meta = (key: string, value: string) => ({ meta_data: [{ id: 1, key, value }] });
  it("counts an order from the moment it was paid, and says what it was for", () => {
    // A transfer and cash on delivery have no such moment before the shop sees the money.
    for (const status of ["pending", "on-hold", "processing"]) expect(lines(orderWith({ status, date_paid_gmt: null })), status).toEqual([]);
    expect(orderWith({ total: "0.00", customer_id: 26 })).toMatchObject({ payments: [], people: [{ customer: "26" }] });
    expect([{}, meta("_subscription_renewal", "1300"), meta("_subscription_switch", "1300")].map(over => { const { payments: [{ reason, subscription }] } = orderWith(over); return [reason, subscription]; })).toEqual([[null, null], ["renewal", "1300"], ["change", "1300"]]);
  });
  it("takes off what went back, and says that the day is not known where the order alone tells of it", () => {
    const { refunds, payments } = orderWith({ date_modified_gmt: "2017-03-25T08:00:00", refunds: [{ id: 726, reason: "", total: "-10.00" }] });
    expect(refunds).toMatchObject([{ id: "727:refund:726", payment: "727", amount: 10, currency: "USD", rough: true, state: "done", at: new Date("2017-03-25T08:00:00Z") }]); expect(payments[0]).toMatchObject({ amount: 29.35, back: ["727:refund:726"] });
  });
  it("follows a subscription through its trial, a bill that nobody pays, and its end", () => {
    const stands = (over: object, now = "2021-05-01T00:00:00Z") => { const told = nothing(); readSubscription(told, { ...subscription, ...over }, new Date(now)); return told.subscriptions.map(sub => [sub.status, ...[sub.trialEndsAt, sub.canceledAt, sub.endsAt, sub.endedAt, sub.pausedAt].map(at => at?.toISOString().slice(0, 10) ?? null)].join()); }, trial = { trial_end_date_gmt: "2021-05-06T10:44:41" };
    expect(stands({ status: "pending" })).toEqual([]); expect(stands(trial)).toEqual(["trial,2021-05-06,,,,"]); expect(stands(trial, "2021-05-07T00:00:00Z")).toEqual(["active,2021-05-06,,,,"]);
    // It runs until what was paid for is over, so it is worth its money until then.
    expect(stands({ status: "pending-cancel", cancelled_date_gmt: "2021-04-24T10:00:00", end_date_gmt: "2021-04-29T10:44:41" }, "2021-04-25T00:00:00Z")).toEqual(["active,,2021-04-24,2021-04-29,,"]); expect(stands({ status: "cancelled", cancelled_date_gmt: "2021-04-24T10:00:00", end_date_gmt: "2021-04-29T10:44:41" })).toEqual(["ended,,2021-04-24,,2021-04-29,"]);
    expect(stands({ status: "on-hold" })).toEqual(["late,,,,,"]); expect(stands({ status: "on-hold" }, "2021-06-01T00:00:00Z")).toEqual(["paused,,,,,2021-05-22"]);
  });
  it("writes a name the way the shop shows it", () => {
    const order = example("woocommerce").order, name = (name: string) => woocommerce.read(message({ ...order, line_items: [{ ...order.line_items[0], name }] }, { "x-wc-webhook-topic": "order.updated" }), link("x", { settings: { shop: "https://shop.example.com" } })).payments[0].products[0].name;
    expect(["Tea &amp; Coffee", "Shirt &#8211; Large", "12&quot; pan", "<em>New</em> shoe", "R&D kit", "Size < 10"].map(name)).toEqual(["Tea & Coffee", "Shirt \u2013 Large", "12\" pan", "New shoe", "R&D kit", "Size < 10"]);
  });
});
