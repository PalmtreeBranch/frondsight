import { describe, expect, it } from "vitest";
import { price } from "./fake-stripe.ts";
import { billedBy, fromMinor, intervalOf, monthsBetween, monthsIn, monthsOf, priced, soldIn, toMinor, worthOf } from "../lib/stripe/amounts.ts";
import { settled, timeline, toldBy, type Fact, type Subscription } from "../lib/ingest/subscriptions.ts";

const day = (text: string) => new Date(`${text}T00:00:00Z`), unix = (text: string) => day(text).getTime() / 1000;

describe("what a subscription in Stripe is worth a month", () => {
  const worth = (items: [any, number?, any?][], more: any = {}) => worthOf({ currency: "sek", items: { data: items.map(([price, quantity = 1, item = {}]) => ({ price, quantity, ...item })) }, ...more }, day("2026-12-22").getTime());
  const forever = (coupon: any, end: number | null = null) => ({ id: "di_1", end, source: { type: "coupon", coupon: { duration: "forever", percent_off: null, amount_off: null, currency: null, ...coupon } } });

  it("turns every period into a month", () => {
    const every = (interval: string, interval_count = 1) => worth([[price(120000, { recurring: { interval, interval_count } })]]).monthly;
    expect(every("month")).toBe(1200);
    expect(every("year")).toBe(100);
    expect(every("month", 3)).toBe(400);
    expect(every("year", 2)).toBe(50);
    expect(every("week")).toBeCloseTo(1200 * 30.4375 / 7, 6);
    expect(["month", "3 months", "year", "2 weeks"].map(monthsIn)).toEqual([1, 3, 12, 14 / 30.4375]);
    expect(intervalOf({ interval: "month", interval_count: 3 })).toBe("3 months");
    expect(monthsOf(undefined)).toBe(1);
  });

  it("knows seats, packages and prices in steps", () => {
    expect(worth([[price(5000), 7]])).toMatchObject({ monthly: 350, quantity: 7 });
    const packs = (round: string) => price(1000, { transform_quantity: { divide_by: 10, round } });
    expect([priced(packs("up"), 11), priced(packs("down"), 19)]).toEqual([2000, 1000]);
    const tiers = [{ up_to: 10, unit_amount: 1000, flat_amount: null }, { up_to: 20, unit_amount: 800, flat_amount: 500 }, { up_to: null, unit_amount: 500, flat_amount: null }], steps = (tiers_mode: string) => price(null, { billing_scheme: "tiered", tiers_mode, tiers });
    // Volume: all of them at the price of the step they reach. Graduated: each at the price of its own step.
    expect([5, 15, 30].map(quantity => priced(steps("volume"), quantity))).toEqual([5000, 12500, 15000]);
    expect([5, 15, 30].map(quantity => priced(steps("graduated"), quantity))).toEqual([5000, 14500, 23500]);
    expect(priced(price(null, { unit_amount_decimal: "0.5" }), 1000)).toBe(500);
  });

  it("leaves out usage and what is still on trial, and names the product that costs most", () => {
    const metered = price(99900, { recurring: { usage_type: "metered" }, product: "prod_usage" }), main = price(20000, { product: "prod_main" }), extra = price(5000, { product: "prod_extra" });
    expect(worth([[metered], [extra], [main]])).toEqual({ monthly: 250, product: "prod_main", interval: "month", quantity: 1 });
    expect(worth([[metered]])).toMatchObject({ monthly: 0, product: "prod_usage", quantity: null });
    expect(worth([[main], [extra, 1, { current_trial: { end_date: unix("2026-12-30") } }]]).monthly).toBe(200);
    expect(worth([[main], [extra, 1, { current_trial: { end_date: unix("2026-12-01") } }]]).monthly).toBe(250);
  });

  it("takes off a discount that lasts, and no other", () => {
    const plan = price(100000);
    expect(worth([[plan]], { discounts: [forever({ percent_off: 25 })] }).monthly).toBe(750);
    expect(worth([[plan]], { discounts: [forever({ amount_off: 30000, currency: "sek" })] }).monthly).toBe(700);
    expect(worth([[plan]], { discounts: [forever({ percent_off: 25, duration: "once" })] }).monthly).toBe(1000);
    expect(worth([[plan]], { discounts: [forever({ percent_off: 25 }, unix("2027-01-01"))] }).monthly).toBe(1000);
    // A fixed sum comes off each bill, so off a yearly one it is a twelfth a month.
    expect(worth([[price(1200000, { recurring: { interval: "year" } })]], { discounts: [forever({ amount_off: 120000, currency: "sek" })] }).monthly).toBe(900);
    expect(worth([[plan]], { discounts: [forever({ amount_off: 1000, currency: "eur", currency_options: { sek: { amount_off: 10000 } } })] }).monthly).toBe(900);
    // One the customer has counts when the subscription has none. Before September 2025 the coupon stood somewhere else.
    expect(worth([[plan]], { customer: { discount: { id: "di_2", end: null, coupon: { duration: "forever", percent_off: 10 } } } }).monthly).toBe(900);
    expect(worth([[plan]], { discounts: [forever({ percent_off: 50 })], customer: { discount: forever({ percent_off: 10 }) } }).monthly).toBe(500);
    expect(worth([[plan, 1, { discounts: [forever({ amount_off: 500000, currency: "sek" })] }]]).monthly).toBe(0);
  });

  it("takes out tax that is part of the price", () => {
    const bill = (tax_behavior: string) => ({ latest_invoice: { lines: { data: [{ amount: 125000, taxes: [{ amount: 25000, tax_behavior }] }] } } });
    expect(worth([[price(125000)]], bill("inclusive")).monthly).toBeCloseTo(1000, 6);
    expect(worth([[price(125000)]], bill("exclusive")).monthly).toBe(1250);
  });

  it("counts in whole units of any currency", () => {
    expect([fromMinor(500, "JPY"), fromMinor(500, "UGX"), fromMinor(5000, "KWD"), fromMinor(500, "EUR")]).toEqual([500, 5, 5, 5]);
    expect([toMinor(19.99, "EUR"), toMinor(5, "JPY")]).toEqual([1999, 5]);
  });

  it("sees a new plan or another number of seats, and not a plain renewal", () => {
    const sold = (list: [string, number][]) => soldIn({ items: { data: list.map(([id, quantity]) => ({ price: { id }, quantity, current_period_end: Math.random() })) } });
    expect(sold([["a", 1], ["b", 2]])).toBe(sold([["b", 2], ["a", 1]]));
    expect(sold([["a", 1]])).not.toBe(sold([["a", 2]]));
  });
});

describe("what an old bill tells", () => {
  const plan = price(30000, { id: "price_a", product: "prod_a" }), yearly = price(1200000, { id: "price_y", product: "prod_y", recurring: { interval: "year" } }), prices: Record<string, any> = { price_a: plan, price_y: yearly, price_m: price(100, { id: "price_m", recurring: { usage_type: "metered" } }) };
  const line = (amount: number, from: string, to: string, more: any = {}) => ({ amount, period: { start: unix(from), end: unix(to) }, pricing: { price_details: { price: more.price ?? "price_a", product: prices[more.price ?? "price_a"]?.product } }, discount_amounts: more.off ?? [], taxes: more.taxes ?? [],
    parent: more.kind === "rest" ? { invoice_item_details: { proration: true, subscription: "sub_1" } } : more.kind === "fee" ? { invoice_item_details: { proration: false, subscription: "sub_1" } } : { subscription_item_details: { proration: false, subscription: "sub_1" } } });
  const read = (lines: any[], lasting: string[] = []) => billedBy({ currency: "sek" }, lines, id => prices[id], () => lasting).map(bill => [bill.at.toISOString().slice(0, 10), bill.monthly && Math.round(bill.monthly * 100) / 100, bill.product]);

  it("has the amount in a line for a whole period, and the day of a change in a line for the rest of one", () => {
    expect(read([line(30000, "2026-02-01", "2026-03-01")])).toEqual([["2026-02-01", 300, "prod_a"]]);
    expect(read([line(1200000, "2026-02-01", "2027-02-01", { price: "price_y" })])).toEqual([["2026-02-01", 1000, "prod_y"]]);
    expect(read([line(-10000, "2026-02-14", "2026-03-01", { kind: "rest" }), line(20000, "2026-02-14", "2026-03-01", { kind: "rest" }), line(60000, "2026-03-01", "2026-04-01")])).toEqual([["2026-02-14", null, "prod_a"], ["2026-03-01", 600, "prod_a"]]);
  });

  it("leaves out fees, usage and money given back", () => {
    expect(read([line(50000, "2026-02-01", "2026-03-01", { kind: "fee" }), line(7700, "2026-01-01", "2026-02-01", { price: "price_m" }), line(-3000, "2026-02-01", "2026-03-01"), line(30000, "2026-02-01", "2026-03-01")])).toEqual([["2026-02-01", 300, "prod_a"]]);
  });

  it("subtracts a discount only when it lasts, and tax only when it is inside the price", () => {
    const off = [{ amount: 6000, discount: "di_1" }, { amount: 3000, discount: "di_2" }];
    expect(read([line(30000, "2026-02-01", "2026-03-01", { off })])[0][1]).toBe(300);
    expect(read([line(30000, "2026-02-01", "2026-03-01", { off })], ["di_1"])[0][1]).toBe(240);
    expect(read([line(30000, "2026-02-01", "2026-03-01", { off })], ["di_other"])[0][1]).toBe(210);
    expect(read([line(30000, "2026-02-01", "2026-03-01", { taxes: [{ amount: 6000, tax_behavior: "inclusive" }, { amount: 7500, tax_behavior: "exclusive" }] })])[0][1]).toBe(240);
  });

  it("takes February and a month of 31 days as one month", () => {
    const months = (from: string, to: string, expected?: number) => monthsBetween(unix(from), unix(to), expected);
    expect([months("2026-02-01", "2026-03-01"), months("2026-07-01", "2026-08-01"), months("2026-01-01", "2026-04-01"), months("2026-01-01", "2027-01-01")]).toEqual([1, 1, 3, 12]);
    expect(months("2026-01-01", "2026-01-15")).toBeCloseTo(14 / 30.4375, 6);
    expect(months("2026-01-01", "2026-01-08", 7 / 30.4375)).toBe(7 / 30.4375);
  });
});

describe("what a subscription was worth over time", () => {
  const sub = (more: Partial<Subscription> = {}): Subscription => ({ id: "y:1", source: "sync", accountId: "org_a", plan: "Basic", status: "active", currency: "SEK", monthly: 300, startedAt: day("2026-03-01"), byDates: true, ...more });
  const written = (facts: Fact[]) => facts.map(fact => `${fact.at.toISOString().slice(0, 10)} ${fact.monthly} ${fact.plan} ${fact.how}`);

  it("begins when it is paid for, and ends when it ends", () => {
    expect(written(timeline([], sub(), day("2026-06-01")))).toEqual(["2026-03-01 300 Basic start"]);
    expect(written(timeline([], sub({ trialEndsAt: day("2026-03-15") }), day("2026-06-01")))).toEqual(["2026-03-01 0 Basic start", "2026-03-15 300 Basic start"]);
    expect(written(timeline([], sub({ status: "ended", endedAt: day("2026-05-01") }), day("2026-06-01")))).toEqual(["2026-03-01 300 Basic start", "2026-05-01 0 Basic seen"]);
    // Gone before the trial was over, so nobody paid.
    expect(written(timeline([], sub({ status: "ended", trialEndsAt: day("2026-03-15"), endedAt: day("2026-03-10") }), day("2026-06-01")))).toEqual(["2026-03-01 0 Basic start"]);
  });

  it("follows a trial, a new price, a pause and the way back", () => {
    let known = timeline([], sub({ status: "trial", trialEndsAt: day("2026-03-15") }), day("2026-03-02"));
    expect(written(known)).toEqual(["2026-03-01 0 Basic start", "2026-03-15 300 Basic planned"]);
    // It was looked at a day late, and became paid when the trial ended.
    known = timeline(known, sub({ trialEndsAt: day("2026-03-15") }), day("2026-03-16"));
    expect(written(known)).toEqual(["2026-03-01 0 Basic start", "2026-03-15 300 Basic seen"]);
    known = timeline(known, sub({ trialEndsAt: day("2026-03-15"), monthly: 600, plan: "Pro" }), day("2026-05-02"));
    known = timeline(known, sub({ trialEndsAt: day("2026-03-15"), monthly: 600, plan: "Pro", status: "paused" }), day("2026-06-02"));
    known = timeline(known, sub({ trialEndsAt: day("2026-03-15"), monthly: 600, plan: "Pro" }), day("2026-07-02"));
    expect(written(known).slice(2)).toEqual(["2026-05-02 600 Pro seen", "2026-06-02 0 Pro seen", "2026-07-02 600 Pro seen"]);
    expect(toldBy(sub({ trialEndsAt: day("2026-03-15") }), known, day("2026-08-01")).map(event => event.name)).toEqual(["trial_started", "subscription_started", "subscription_upgraded", "subscription_ended", "subscription_resumed"]);
  });

  it("knows an end that was announced, and forgets it when they change their mind", () => {
    const leaving = timeline(timeline([], sub(), day("2026-04-01")), sub({ canceledAt: day("2026-04-10"), endsAt: day("2026-05-01") }), day("2026-04-10"));
    expect(written(leaving)).toEqual(["2026-03-01 300 Basic start", "2026-05-01 0 Basic planned"]);
    // Another plan does not change what it was called before.
    const moved = timeline(timeline([], sub(), day("2026-03-02")), sub({ monthly: 600, plan: "Pro" }), day("2026-05-02"));
    expect(written(moved)).toEqual(["2026-03-01 300 Basic start", "2026-05-02 600 Pro seen"]);
    expect(toldBy(sub({ canceledAt: day("2026-04-10"), endsAt: day("2026-05-01") }), leaving, day("2026-04-11")).map(event => event.name)).toEqual(["subscription_canceled", "subscription_started"]);
    expect(written(timeline(leaving, sub(), day("2026-04-20")))).toEqual(["2026-03-01 300 Basic start"]);
  });

  it("moves the start when somebody corrects the date, and says nothing twice", () => {
    const known = timeline([], sub(), day("2026-04-01"));
    expect(written(timeline(known, sub({ startedAt: day("2026-02-01") }), day("2026-04-02")))).toEqual(["2026-02-01 300 Basic start"]);
    expect(timeline(known, sub(), day("2026-04-03"))).toEqual(known);
  });

  it("puts old bills and today together", () => {
    const bill = (at: string, monthly: number | null, plan = "Basic"): Fact => ({ at: day(at), monthly, plan, how: "bill" }), start: Fact = { at: day("2026-03-01"), monthly: 900, plan: "Pro", how: "start" };
    // A day without an amount takes the one of the next bill.
    expect(written(settled([start, bill("2026-03-01", 300), bill("2026-04-01", 300), bill("2026-04-12", null, "Pro"), bill("2026-05-01", 900, "Pro")], sub({ monthly: 900, plan: "Pro" }), day("2026-06-01")))).toEqual(["2026-03-01 300 Basic bill", "2026-04-12 900 Pro bill"]);
    // Changed after the last bill: on the day Stripe spoke of, or on that bill when nobody knows.
    expect(written(settled([bill("2026-05-01", 300)], sub({ monthly: 900, plan: "Pro" }), day("2026-06-01"), day("2026-05-20")))).toEqual(["2026-05-01 300 Basic bill", "2026-05-20 900 Pro seen"]);
    expect(written(settled([bill("2026-05-01", 300)], sub({ monthly: 900, plan: "Pro" }), day("2026-06-01")))).toEqual(["2026-05-01 900 Pro bill"]);
    expect(written(settled([bill("2026-05-01", 300)], sub({ status: "ended", endedAt: day("2026-05-20") }), day("2026-06-01")))).toEqual(["2026-05-01 300 Basic bill", "2026-05-20 0 Basic seen"]);
    // Without a single bill, its own dates are all there is.
    expect(written(settled([start], sub({ monthly: 900, plan: "Pro" }), day("2026-06-01")))).toEqual(["2026-03-01 900 Pro start"]);
  });
});
