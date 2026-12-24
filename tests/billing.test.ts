import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { from, hostedOn, inDays, insert, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { alive, ends, FakeBilling, later, type Trouble } from "./fake-billing.ts";
import { POST } from "../app/api/billing/webhook/route.ts";
import { cancelPlan, changePlan, closeCheckout, endSubscription, keepPlan, openPortal, previewChange, refreshForPage, refreshSubscription, repairSubscriptions, startCheckout, type Change } from "../lib/billing/billing.ts";
import { changeInWords, paymentsOf, planBanner, planView, viewOf, type PlanView } from "../lib/billing/plan-view.ts";
import { plans, type Interval, type PlanId } from "../lib/billing/plans.ts";
import { checkBilling, setUpBilling } from "../lib/billing/setup.ts";
import { pool } from "../lib/core/db.ts";
import { date } from "../lib/format.ts";
import type { Usage } from "../lib/usage/meter.ts";
import { standing, WORKSPACE, type BillingRow, type WorkspaceRow } from "../lib/workspace/standing.ts";
import { closeWorkspace, removeClosed } from "../lib/workspace/close.ts";

let stripe: FakeBilling, off = () => {};
const JO = "jo@example.com", BUSY = /being changed right now/, SILENT = /Stripe does not answer right now/;
const DAY = 86_400, seconds = () => Math.floor(Date.now() / 1000), at = (time: number | null) => (time === null ? null : new Date(time * 1000));

beforeEach(async () => {
  await reset();
  vi.spyOn(console, "error").mockImplementation(() => {}); vi.spyOn(console, "warn").mockImplementation(() => {});
  stripe = new FakeBilling();
  off = hostedOn({ BILLING_STRIPE_ADDRESS: await stripe.start() });
  await setUpBilling(() => {});
  stripe.asked.length = 0;
  // The first one makes the database, and that has as long as a test.
}, 30_000);
afterEach(async () => { off(); await stripe.stop(); vi.restoreAllMocks(); });
afterAll(stop);

const row = async (workspace: string): Promise<BillingRow> => (await sql<BillingRow>("select * from frondsight.billing where workspace_id = $1", [workspace]))[0];
const now = async (workspace: string) => { const { state, plan, until, cancels } = await standing(workspace, true); return { state, plan, until, cancels }; };
const notes = async () => (await sql<{ text: string }>("select text from frondsight.operator_notes order by noted_at, key")).map(note => note.text);
/** Whoever buys, pays, and comes back to the page of the workspace. */
async function buy(workspace: string, plan: PlanId = "growth", interval: Interval = "month") {
  const sub = stripe.pay(await startCheckout(workspace, plan, interval, JO));
  await refreshSubscription(workspace);
  return sub;
}
/** An event reaches our address, as Stripe sends it. */
const deliver = (event: any, sent = stripe.sent(event)) => POST(new Request("https://stats.example.com/api/billing/webhook", { method: "POST", body: sent.body, headers: { ...Object.fromEntries(from()), ...sent.headers } }));
/** What is at Stripe now, without what is over. */
const lived = () => [...stripe.subscriptions.values()].filter(alive);
/** Something happens in the moment in which this request reaches Stripe, once. */
const meanwhile = (match: RegExp, act: () => unknown) => { stripe.before = async asked => { if (!match.test(`${asked.method} ${asked.path}`)) return; stripe.before = undefined; await act(); }; };
/** A request that ends in trouble, once or every time. With `after`, Stripe has done the work all the same. */
const fails = (match: RegExp, trouble: Trouble, { after = false, always = false } = {}) => { const name = after ? "after" : "before"; stripe[name] = asked => { if (!match.test(`${asked.method} ${asked.path}`)) return; if (!always) stripe[name] = undefined; return trouble; }; };
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
/** Until this is so. */
const until = async (fine: () => unknown) => { for (let i = 0; i < 1_000; i++) { if (await fine()) return; await pause(10); } throw new Error("That never happened."); };
/** Whoever comes to it waits until somebody opens it. So nothing here depends on how fast the computer is. */
const door = () => { let open = () => {}; const shut = new Promise<void>(resolve => { open = resolve; }); return { shut, open }; };
/** All at the same time. The first one waits at Stripe until the others have been turned away. */
async function together<T>(...presses: (() => Promise<T>)[]): Promise<PromiseSettledResult<T>[]> {
  const { shut, open } = door();
  let refused = 0;
  stripe.before = () => shut;
  const done = await Promise.allSettled(presses.map(press => press().catch(error => { if (++refused === presses.length - 1) open(); throw error; })));
  stripe.before = undefined;
  return done;
}
const invoices = (status?: string) => [...stripe.invoices.values()].filter(invoice => !status || invoice.status === status);
const priceOf = (plan: PlanId, interval: Interval = "month") => [...stripe.prices.values()].find(price => price.lookup_key === `frondsight_${plan}_${interval}`);

describe("buying", () => {
  it("leads to a checkout, and the plan runs as soon as somebody comes back", async () => {
    const workspace = await workspaceIn("ended"), address = await startCheckout(workspace, "growth", "month", JO);
    expect(address).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/pay\/cs_/);
    const [checkout] = stripe.sentTo(/^POST \/v1\/checkout\/sessions$/), { customer_id, checkout_id, status } = await row(workspace), back = `https://stats.example.com/workspace/${workspace}?tab=plan&from=stripe`;
    expect(checkout.params).toEqual({
      mode: "subscription", customer: customer_id, client_reference_id: workspace, metadata: { workspace }, line_items: { 0: { price: priceOf("growth").id, quantity: "1" } },
      subscription_data: { metadata: { workspace } }, managed_payments: { enabled: "true" }, success_url: back, cancel_url: back,
    });
    expect(stripe.customers.get(customer_id!)).toMatchObject({ email: JO, metadata: { workspace } });
    expect({ checkout_id, status, ...await now(workspace) }).toEqual({ checkout_id: address.split("/").at(-1), status: "none", state: "ended", plan: null, until: null, cancels: false });

    const sub = stripe.pay(address);
    await refreshSubscription(workspace);
    expect(await row(workspace)).toMatchObject({ subscription_id: sub.id, checkout_id: null, plan: "growth", interval: "month", events: 500_000, status: "active", cancel_at: null, past_due_since: null, period_end: at(sub.items.data[0].current_period_end) });
    expect(await now(workspace)).toEqual({ state: "active", plan: "growth", until: at(sub.items.data[0].current_period_end), cancels: false });
    expect(await sql("select ended_at from frondsight.workspaces")).toEqual([{ ended_at: null }]);
    expect([...stripe.invoices.values()].map(({ status, amount_paid }) => ({ status, amount_paid }))).toEqual([{ status: "paid", amount_paid: 1_500 }]);
  });

  it("takes for every plan what the pages say, and gives what they promise", async () => {
    for (const plan of plans) for (const interval of ["month", "year"] as const) {
      const workspace = await workspaceIn("new"), sub = await buy(workspace, plan.id, interval), [invoice] = invoices().filter(invoice => invoice.customer === sub.customer);
      expect({ net: invoice.subtotal, currency: invoice.currency, ...await row(workspace) }).toMatchObject({ net: plan[interval] * 100, currency: "eur", plan: plan.id, interval, events: plan.events, status: "active" });
      expect(ends(sub)).toBe(later(sub.created, interval));
    }
  });

  it("leaves tax to whom the operator says", async () => {
    const sent = async () => { await startCheckout(await workspaceIn("ended"), "starter", "year", JO); return stripe.asked.at(-1)!.params; };
    const plain = ["cancel_url", "client_reference_id", "customer", "line_items", "metadata", "mode", "subscription_data", "success_url"];
    process.env.BILLING_TAX = "off";
    expect(Object.keys(await sent()).sort()).toEqual(plain);
    process.env.BILLING_TAX = "automatic";
    const automatic = await sent();
    expect(Object.keys(automatic).sort()).toEqual([...plain, "automatic_tax", "billing_address_collection", "customer_update", "tax_id_collection"].sort());
    expect(automatic).toMatchObject({ automatic_tax: { enabled: "true" }, tax_id_collection: { enabled: "true" }, billing_address_collection: "required", customer_update: { name: "auto", address: "auto" } });
  });

  it("gives away no day of the trial", async () => {
    const trialEnd = inDays(10), workspace = await workspaceIn("trial", { trial_ends_at: trialEnd }), sub = await buy(workspace), end = at(Math.floor(trialEnd.getTime() / 1000));
    expect([sub.status, sub.trial_end]).toEqual(["trialing", end!.getTime() / 1000]);
    expect(await now(workspace)).toEqual({ state: "active", plan: "growth", until: end, cancels: false });
    expect(invoices().map(invoice => invoice.total)).toEqual([0]);
    stripe.pass(10.1);
    expect(invoices().map(invoice => invoice.total)).toEqual([0, 1_500]);
    await refreshSubscription(workspace);
    expect((await row(workspace)).status).toBe("active");
    // Less than two days are too little for Stripe, so it costs from now on.
    const late = await workspaceIn("trial", { trial_ends_at: inDays(1.9) });
    expect((await buy(late)).status).toBe("active");
  });

  it("starts after a gift that is as large, and at once when it is smaller", async () => {
    const end = Math.floor(inDays(30).getTime() / 1000), with_ = (gift_plan: string, gift_until: Date | null) => workspaceIn("ended", { gift_plan, gift_until }), until = new Date(end * 1000);
    expect((await buy(await with_("growth", until), "growth")).trial_end).toBe(end);
    expect((await buy(await with_("scale", until), "starter")).trial_end).toBe(end);
    expect((await buy(await with_("starter", until), "growth")).status).toBe("active");
    expect((await buy(await with_("starter", null), "growth")).status).toBe("active");
    expect((await buy(await with_("growth", inDays(-1)), "growth")).status).toBe("active");
    // Stripe lets nobody wait for longer than two years.
    expect((await buy(await with_("growth", inDays(699)), "growth")).status).toBe("trialing");
    for (const free of [null, inDays(701), inDays(4_000)]) await expect(startCheckout(await with_("growth", free), "growth", "month", JO)).rejects.toThrow("has as much as this plan for free");
  });

  it("never sells a second plan", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace), again = () => startCheckout(workspace, "scale", "month", JO);
    await expect(again()).rejects.toThrow("has a plan already");
    stripe.portalCancel(sub.id);
    await expect(again()).rejects.toThrow("has a plan already");
    stripe.portalKeep(sub.id); stripe.card(sub.customer, "declined"); stripe.pass(31);
    await expect(again()).rejects.toThrow("payment for the plan of this workspace is still open");
    expect((await row(workspace)).status).toBe("past_due");
    stripe.giveUp(sub.id);
    expect(await again()).toContain("/pay/");
    expect(stripe.sentTo(/^POST \/v1\/checkout\/sessions$/)).toHaveLength(2);
  });

  it("is not for everybody and everything", async () => {
    const refused = async (workspace: string, text: string, [plan, interval]: any[] = ["growth", "month"]) => { await expect(startCheckout(workspace, plan, interval, JO)).rejects.toThrow(text); expect(stripe.asked).toEqual([]); };
    await refused(await workspaceIn("suspended"), "suspended");
    await refused(await workspaceIn("closed"), "no longer exists");
    await refused("3f0a3c1e-6a0b-4c5e-9c55-3a1f0c1d2e3f", "no longer exists");
    await refused("nobody", "no longer exists");
    const workspace = await workspaceIn("ended");
    for (const plan of ["huge", "", undefined, null, { id: "growth" }, "__proto__"]) await refused(workspace, "Choose one of the plans", [plan, "month"]);
    for (const interval of ["week", undefined, 12]) await refused(workspace, "Choose one of the plans", ["growth", interval]);
    for (const name of ["BILLING_STRIPE_KEY", "BILLING_STRIPE_WEBHOOK_SECRET", "PUBLIC_URL"]) { const undo = hostedOn({ BILLING_STRIPE_ADDRESS: stripe.url, [name]: undefined }); await refused(workspace, "cannot be bought here yet"); undo(); }
  });

  it("asks nobody for another amount than the pages say", async () => {
    const workspace = await workspaceIn("ended"), price = priceOf("growth"), wrong = async (change: object) => {
      const before = structuredClone(price);
      Object.assign(price, change);
      await expect(startCheckout(workspace, "growth", "month", JO)).rejects.toThrow("The plan with 500,000 events cannot be chosen right now");
      Object.assign(price, before);
      return (await notes()).at(-1);
    };
    expect(await wrong({ unit_amount: 1_300 })).toContain("frondsight_growth_month at Stripe is not what is sold here: the amount is 1300 and not 1200");
    expect(await wrong({ currency: "usd" })).toContain("the currency is usd and not eur");
    expect(await wrong({ tax_behavior: "inclusive" })).toContain("the tax behavior is inclusive");
    expect(await wrong({ recurring: { interval: "year", interval_count: 1 } })).toContain("the interval is year and not month");
    expect(await wrong({ recurring: { interval: "month", interval_count: 3 } })).toContain("the interval is another one");
    expect(await wrong({ metadata: { plan: "growth", interval: "month", events: "5000000" } })).toContain("events in the metadata is 5000000 and not 500000");
    expect(await wrong({ active: false })).toContain("it is missing");
    expect(await wrong({ lookup_key: null })).toContain("it is missing");
    expect(stripe.sentTo()).toEqual([]);
    expect(await startCheckout(workspace, "growth", "month", JO)).toContain("/pay/");
  });

  it("ends the checkout before when somebody starts another", async () => {
    const workspace = await workspaceIn("ended"), first = await startCheckout(workspace, "starter", "month", JO), second = await startCheckout(workspace, "scale", "year", "kim@example.com");
    expect(() => stripe.pay(first)).toThrow("This checkout is expired");
    stripe.pay(second);
    await refreshSubscription(workspace);
    expect(await row(workspace)).toMatchObject({ plan: "scale", interval: "year" });
    // One customer, and the receipts go to whoever bought.
    expect([...stripe.customers.values()].map(customer => customer.email)).toEqual(["kim@example.com"]);
  });

  it("finds a payment that nobody has told us about", async () => {
    const workspace = await workspaceIn("ended"), sub = stripe.pay(await startCheckout(workspace, "growth", "month", JO));
    await expect(startCheckout(workspace, "growth", "month", JO)).rejects.toThrow("has a plan already");
    expect(await row(workspace)).toMatchObject({ subscription_id: sub.id, status: "active", checkout_id: null });
    expect(lived()).toHaveLength(1);
  });

  it("sees a payment that comes in while the checkout is ended", async () => {
    const workspace = await workspaceIn("ended"), first = await startCheckout(workspace, "growth", "month", JO);
    meanwhile(/expire$/, () => stripe.pay(first));
    await expect(startCheckout(workspace, "scale", "month", JO)).rejects.toThrow("has a plan already");
    expect([lived().length, (await now(workspace)).plan]).toEqual([1, "growth"]);
    // A bank that is still thinking: the checkout is open, and Stripe does not end it.
    const other = await workspaceIn("ended");
    await startCheckout(other, "growth", "month", JO);
    fails(/expire$/, { status: 400 });
    await expect(startCheckout(other, "scale", "month", JO)).rejects.toThrow("Somebody is paying for this workspace right now");
    expect((await row(other)).checkout_id).not.toBeNull();
  });

  it("gives one address to two admins who press at the same time", async () => {
    const workspace = await workspaceIn("ended");
    const results = await together(...["starter", "growth", "scale"].map(plan => () => startCheckout(workspace, plan as PlanId, "month", JO)));
    expect(results.map(result => result.status).sort()).toEqual(["fulfilled", "rejected", "rejected"]);
    for (const result of results) if (result.status === "rejected") expect(result.reason.message).toMatch(BUSY);
    expect([...stripe.sessions.values()].filter(session => session.status === "open")).toHaveLength(1);
    expect(stripe.customers.size).toBe(1);
    // It is over as soon as the first is done.
    expect(await startCheckout(workspace, "scale", "month", JO)).toContain("/pay/");
    expect([...stripe.sessions.values()].filter(session => session.status === "open")).toHaveLength(1);
  });

  it("makes a new customer for one who was deleted at Stripe, and for one it does not know", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace);
    stripe.deleteCustomer(sub.customer);
    const next = await buy(workspace, "scale");
    expect(next.customer).not.toBe(sub.customer);
    expect(await row(workspace)).toMatchObject({ customer_id: next.customer, subscription_id: next.id, plan: "scale", status: "active" });
    // Somebody whose data was deleted leaves no trace at all.
    const other = await workspaceIn("ended", {}, { customer_id: "cus_gone", status: "canceled", plan: "starter", events: 100_000 });
    expect((await buy(other)).customer).not.toBe("cus_gone");
    // Whoever is new has begun nothing yet, also when it stops right after that.
    const third = await workspaceIn("ended", {}, { customer_id: "cus_gone_too", status: "canceled", checkout_id: "cs_gone" });
    fails(/^POST \/v1\/checkout\/sessions$/, { status: 503 }, { always: true });
    await expect(startCheckout(third, "growth", "month", JO)).rejects.toThrow(SILENT);
    stripe.before = undefined;
    expect(await row(third)).toMatchObject({ customer_id: expect.not.stringContaining("gone"), checkout_id: null });
  });

  it("gives nobody an address for a workspace that is gone in the meantime", async () => {
    const workspace = await workspaceIn("ended");
    meanwhile(/^POST \/v1\/checkout\/sessions$/, () => sql("delete from frondsight.workspaces where id = $1", [workspace]));
    await expect(startCheckout(workspace, "growth", "month", JO)).rejects.toThrow("This workspace no longer exists.");
  });

  it("leaves nothing to pay for the plan before", async () => {
    const workspace = await workspaceIn("ended"), before = await buy(workspace, "starter");
    // Stripe gave up, and nobody has told us.
    stripe.card(before.customer, "declined"); stripe.pass(31); stripe.giveUp(before.id);
    expect(invoices("open")).toHaveLength(1);
    const address = await startCheckout(workspace, "growth", "month", JO);
    expect(invoices("open")).toEqual([]);
    stripe.card(before.customer, "ok"); stripe.pay(address);
    await refreshSubscription(workspace);
    expect(await now(workspace)).toMatchObject({ state: "active", plan: "growth" });
  });

  it("is stopped when somebody begins again and again", async () => {
    const workspace = await workspaceIn("ended"), other = await workspaceIn("ended");
    for (let i = 0; i < 10; i++) await startCheckout(workspace, "growth", "month", JO);
    await expect(startCheckout(workspace, "growth", "month", JO)).rejects.toThrow("A lot of purchases were begun");
    expect(await startCheckout(other, "growth", "month", JO)).toContain("/pay/");
  });

  it("has a sentence for whoever waits when Stripe does not answer, and nothing half done", async () => {
    const workspace = await workspaceIn("ended");
    for (const trouble of ["lost", { status: 500 }, { status: 503 }, { status: 429 }, { status: 409 }] satisfies Trouble[]) {
      fails(/sessions$/, trouble, { always: true });
      await expect(startCheckout(workspace, "growth", "month", JO)).rejects.toThrow(SILENT);
    }
    stripe.before = undefined;
    expect(await row(workspace)).toMatchObject({ status: "none", checkout_id: null });
    fails(/sessions$/, { status: 401 });
    await expect(startCheckout(workspace, "growth", "month", JO)).rejects.toThrow("Stripe did not accept this. We have been told and look into it. Write to support@example.com if it stays like this.");
    expect((await notes()).at(-1)).toContain("POST /v1/checkout/sessions was refused with 401");
    expect(await startCheckout(workspace, "growth", "month", JO)).toContain("/pay/");
  });
});

describe("asking Stripe", () => {
  /** A subscription at Stripe that nobody here has asked about yet. */
  async function bought(change: (sub: any) => void = () => {}, state: Parameters<typeof workspaceIn>[0] = "ended") {
    const workspace = await workspaceIn(state), sub = stripe.pay(await startCheckout(workspace, "growth", "month", JO));
    change(sub);
    return { workspace, sub };
  }
  /** One more for the same customer, as somebody can make it by hand in Stripe. */
  const another = (sub: any, over: object) => { const copy = { ...structuredClone(sub), id: `sub_more_${stripe.subscriptions.size}`, ...over }; stripe.subscriptions.set(copy.id, copy); return copy; };

  it("knows every word that Stripe has for a subscription", async () => {
    for (const [status, state] of [["active", "active"], ["trialing", "active"], ["past_due", "past_due"], ["unpaid", "past_due"], ["paused", "past_due"], ["canceled", "ended"]]) {
      const { workspace, sub } = await bought(sub => Object.assign(sub, { status, ended_at: status === "canceled" ? seconds() : null }));
      await refreshSubscription(workspace);
      expect([status, (await row(workspace)).status, (await row(workspace)).subscription_id, (await now(workspace)).state]).toEqual([status, status, sub.id, state]);
    }
    // A first payment that did not come through is no plan, and leaves what is stored as it is.
    for (const status of ["incomplete", "incomplete_expired"]) {
      const { workspace } = await bought(sub => Object.assign(sub, { status }));
      await refreshSubscription(workspace);
      expect(await row(workspace)).toMatchObject({ status: "none", subscription_id: null, plan: null, events: null });
    }
  });

  it("counts one that runs before one with an open payment, and that before one that is over", async () => {
    const { workspace, sub } = await bought(sub => Object.assign(sub, { status: "canceled", ended_at: seconds() - 50 })), counted = async () => { await refreshSubscription(workspace); return (await row(workspace)).subscription_id; };
    const later = another(sub, { status: "canceled", ended_at: seconds() - 10 });
    another(sub, { status: "canceled", ended_at: seconds() - 90 });
    another(sub, { status: "incomplete", created: seconds() - 900 });
    expect(await counted()).toBe(later.id);
    const open = another(sub, { status: "past_due", created: seconds() - 40 });
    expect(await counted()).toBe(open.id);
    expect(await notes()).toEqual([]);
    const unpaid = another(sub, { status: "unpaid" });
    expect(await counted()).toBe(open.id);
    const second = another(sub, { status: "active", created: seconds() - 20 });
    expect(await counted()).toBe(second.id);
    const first = another(sub, { status: "trialing", created: seconds() - 30 });
    expect(await counted()).toBe(first.id);
    expect(await notes()).toEqual([`Workspace ${workspace} has more than one subscription at Stripe. ${first.id} counts. Cancel and refund ${[open.id, unpaid.id, second.id].sort().join(" and ")}, customer ${sub.customer}.`]);
  });

  it("starts no time again for whoever has no plan that runs", async () => {
    const { workspace, sub } = await bought(), ended = async () => (await sql<{ ended_at: Date | null }>("select ended_at from frondsight.workspaces where id = $1", [workspace]))[0].ended_at, since = inDays(-5);
    await sql("update frondsight.workspaces set ended_at = $2 where id = $1", [workspace, since]);
    for (const status of ["incomplete", "past_due", "unpaid", "canceled"]) { Object.assign(sub, { status, ended_at: seconds() }); await refreshSubscription(workspace); expect([status, await ended()]).toEqual([status, since]); }
    sub.status = "active";
    await refreshSubscription(workspace);
    expect(await ended()).toBeNull();
  });

  it("reads all of them, however many there are", async () => {
    const { workspace, sub } = await bought();
    for (let i = 0; i < 230; i++) another(sub, { status: "canceled", ended_at: seconds() - 1_000 - i });
    await refreshSubscription(workspace);
    expect((await row(workspace)).subscription_id).toBe(sub.id);
    expect(stripe.sentTo(/^GET \/v1\/subscriptions$/).length).toBeGreaterThanOrEqual(3);
  });

  it("never lets a late answer replace a newer one", async () => {
    const { workspace, sub } = await bought();
    // The first one asks while the plan runs, and hears it only after the second one has heard that it is over.
    const { shut, open } = door();
    stripe.after = async ({ path }) => { if (path === "/v1/subscriptions") { stripe.after = undefined; await shut; } };
    const late = refreshSubscription(workspace);
    await until(() => !stripe.after);
    stripe.giveUp(sub.id);
    await refreshSubscription(workspace);
    expect((await row(workspace)).status).toBe("canceled");
    const { checked_at } = await row(workspace);
    open();
    await late;
    expect(await row(workspace)).toMatchObject({ status: "canceled", checked_at });
  });

  it("keeps no connection to the database while Stripe thinks", async () => {
    const all = await Promise.all(Array.from({ length: 25 }, () => bought())), { shut, open } = door();
    let there = 0;
    stripe.before = () => { there++; return shut; };
    const asked = Promise.all(all.map(({ workspace }) => refreshSubscription(workspace)));
    await until(() => there === 25);
    expect(pool().totalCount - pool().idleCount).toBe(0);
    open();
    await asked;
    expect((await sql("select 1 from frondsight.billing where status = 'active'")).length).toBe(25);
  });

  it("ends nothing because Stripe knows nobody", async () => {
    const workspace = await workspaceIn("active"), before = await row(workspace), text = `Stripe does not know customer ${before.customer_id} of workspace ${workspace}, whose plan is active here. Nothing was changed. Is BILLING_STRIPE_KEY the key of the account where it was bought?`;
    await refreshSubscription(workspace);
    expect(await row(workspace)).toEqual({ ...before, checked_at: expect.any(Date) });
    expect((await row(workspace)).checked_at.getTime()).toBeGreaterThan(before.checked_at.getTime());
    expect((await now(workspace)).state).toBe("active");
    expect(await notes()).toEqual([text]);
    // Nobody can buy a second one here, end what cannot be reached, or change it.
    for (const work of [() => startCheckout(workspace, "scale", "month", JO), () => cancelPlan(workspace), () => keepPlan(workspace), () => previewChange(workspace, "scale", "month")]) await expect(work()).rejects.toThrow("Stripe does not know the plan of this workspace");
    expect(stripe.sentTo()).toEqual([]);
  });

  it("believes an end that Stripe has signed, also of a customer without a trace", async () => {
    const { workspace, sub } = await bought();
    await refreshSubscription(workspace);
    stripe.deleteCustomer(sub.customer, false);
    // Another one of the same customer that nobody counts says nothing.
    await refreshSubscription(workspace, "sub_other");
    expect((await row(workspace)).status).toBe("active");
    // Nor does any other event about this one. With the keys of two accounts mixed up, everybody would lose their plan.
    expect((await deliver({ type: "customer.subscription.updated", data: { object: sub } })).status).toBe(200);
    expect((await row(workspace)).status).toBe("active");
    expect((await deliver(stripe.last("customer.subscription.deleted"))).status).toBe(200);
    expect(await row(workspace)).toMatchObject({ status: "canceled", plan: "growth", subscription_id: sub.id });
    expect((await now(workspace)).state).toBe("ended");
  });

  it("counts a customer who was deleted as ended, and one who has nothing any more", async () => {
    const { workspace, sub } = await bought();
    await refreshSubscription(workspace);
    stripe.deleteCustomer(sub.customer);
    await refreshSubscription(workspace);
    expect(await row(workspace)).toMatchObject({ status: "canceled", customer_id: sub.customer });
    const other = await bought();
    await refreshSubscription(other.workspace);
    const before = await row(other.workspace);
    stripe.subscriptions.delete(other.sub.id);
    await refreshSubscription(other.workspace);
    // What was bought stays as it was, only that it runs is over.
    expect(await row(other.workspace)).toEqual({ ...before, status: "canceled", checked_at: expect.any(Date) });
    expect(await notes()).toEqual([]);
  });

  it("never reads a price that says nothing as one without a limit", async () => {
    for (const metadata of [{}, { plan: "huge", events: "9000000" }, { plan: "growth" }, { plan: "growth", events: "" }, { plan: "growth", events: "many" }, { plan: "growth", events: "0" }, { plan: "growth", events: "-5" }, { plan: "growth", events: "1.5" }, { plan: "growth", events: "99999999999999" }]) {
      const { workspace } = await bought();
      Object.assign(priceOf("growth"), { metadata });
      await refreshSubscription(workspace);
      // Nothing was stored yet.
      expect(await row(workspace)).toMatchObject({ plan: "scale", events: 1_000_000, status: "active" });
      expect((await notes()).at(-1)).toContain(`Price ${priceOf("growth").id} at Stripe does not say what it is for`);
      await sql("update frondsight.billing set plan = 'starter', events = 123456 where workspace_id = $1", [workspace]);
      await refreshSubscription(workspace);
      expect(await row(workspace)).toMatchObject({ plan: "starter", events: 123_456 });
      Object.assign(priceOf("growth"), { metadata: { plan: "growth", interval: "month", events: "500000" } });
    }
  });

  it("gives what was bought, not what is sold today", async () => {
    const { workspace, sub } = await bought(), old = priceOf("growth");
    old.metadata.events = "750000"; old.unit_amount = 900;
    await setUpBilling(() => {});
    expect(priceOf("growth").id).not.toBe(old.id);
    await refreshSubscription(workspace);
    expect([sub.items.data[0].price, (await row(workspace)).events, (await standing(workspace, true)).limit]).toEqual([old.id, 750_000, 750_000]);
    // A price made by hand for somebody, with another rhythm than ours. Then nobody says "a month" about it.
    Object.assign(old, { recurring: { interval: "week", interval_count: 1, usage_type: "licensed" } });
    await refreshSubscription(workspace);
    expect(await row(workspace)).toMatchObject({ interval: null, status: "active", events: 750_000 });
  });

  it("remembers since when a payment is open", async () => {
    const { workspace, sub } = await bought(), since = async () => { await refreshSubscription(workspace); return (await row(workspace)).past_due_since; }, become = (status: string) => Object.assign(stripe.subscriptions.get(sub.id), { status });
    expect(await since()).toBeNull();
    become("past_due");
    const start = Date.now(), first = await since();
    expect(first!.getTime()).toBeGreaterThan(start - 5_000); expect(first!.getTime()).toBeLessThan(Date.now() + 5_000);
    for (const status of ["unpaid", "paused", "past_due"]) { become(status); expect(await since()).toEqual(first); }
    become("active");
    expect(await since()).toBeNull();
    become("past_due");
    expect((await since())!.getTime()).toBeGreaterThan(first!.getTime());
    become("canceled");
    expect(await since()).toBeNull();
  });

  it("forgets a checkout that nobody can pay any more", async () => {
    const workspace = await workspaceIn("ended"), address = await startCheckout(workspace, "growth", "month", JO), checkout = async () => { await refreshSubscription(workspace); return (await row(workspace)).checkout_id; };
    expect(await checkout()).toBe(address.split("/").at(-1));
    stripe.pass(1.1);
    expect(await checkout()).toBeNull();
    const asked = stripe.asked.length;
    await checkout();
    expect(stripe.asked.slice(asked).map(({ path }) => path).filter(path => path.includes("checkout"))).toEqual([]);
    // Paid, but the plan is not there yet: somebody has to look again.
    const sub = stripe.pay(await startCheckout(workspace, "growth", "month", JO)), { status } = sub;
    sub.status = "incomplete";
    expect(await checkout()).not.toBeNull();
    sub.status = status;
    expect(await checkout()).toBeNull();
    expect((await now(workspace)).state).toBe("active");
    // Its plan came and went before anybody here had heard of it.
    const { workspace: other, sub: gone } = await bought();
    stripe.giveUp(gone.id);
    await refreshSubscription(other);
    expect(await row(other)).toMatchObject({ checkout_id: null, status: "canceled", subscription_id: gone.id });
  });

  it("voids what is still open for a plan that is over", async () => {
    const { workspace, sub } = await bought();
    stripe.card(sub.customer, "declined"); stripe.pass(31); stripe.giveUp(sub.id);
    expect(invoices("open")).toHaveLength(1);
    // When it does not work, the next time makes up for it.
    fails(/void$/, { status: 500 }, { always: true });
    await refreshSubscription(workspace);
    expect([(await row(workspace)).status, invoices("open").length]).toEqual(["canceled", 1]);
    stripe.before = undefined;
    await refreshSubscription(workspace);
    expect([invoices("open").length, invoices("void").length]).toEqual([0, 1]);
    expect(await notes()).toEqual([]);
    // One that Stripe never voids is for a person, and nobody else waits for it.
    const other = await bought();
    stripe.card(other.sub.customer, "declined"); stripe.pass(31); stripe.giveUp(other.sub.id);
    fails(/void$/, { status: 400 }, { always: true });
    await refreshSubscription(other.workspace);
    expect((await row(other.workspace)).status).toBe("canceled");
    expect((await notes()).at(-1)).toMatch(/^Nobody has to pay invoice in_\d+ any more, but Stripe does not void it\. Do it by hand, or it can still be paid\./);
  });
  it("voids also what Stripe has written off, because it takes the money all the same", async () => {
    const gone = async () => { const { workspace, sub } = await bought(); stripe.card(sub.customer, "declined"); stripe.pass(31); stripe.giveUp(sub.id, "canceled", "uncollectible"); return { workspace, left: sub.latest_invoice as string }; };
    const { workspace, left } = await gone();
    await refreshSubscription(workspace);
    expect(() => stripe.payInvoice(left)).toThrow("This invoice is void");
    expect(await notes()).toEqual([]);
    // It is written off between the two questions about it.
    const other = await gone();
    stripe.invoices.get(other.left).status = "open";
    let asked = 0;
    stripe.after = ({ method, path }) => { if (`${method} ${path}` === "GET /v1/invoices" && !asked++) stripe.invoices.get(other.left).status = "uncollectible"; };
    await refreshSubscription(other.workspace);
    expect([asked, stripe.invoices.get(other.left).status]).toEqual([2, "void"]);
    // One that Stripe never voids is for a person here too.
    const last = await gone();
    fails(/void$/, { status: 400 }, { always: true });
    await refreshSubscription(last.workspace);
    expect(await notes()).toEqual([expect.stringMatching(new RegExp(`^Nobody has to pay invoice ${last.left} any more, but Stripe does not void it\\.`))]);
  });
  it("voids nothing else, also when several look at the same time", async () => {
    const { workspace, sub } = await bought();
    stripe.card(sub.customer, "declined"); stripe.pass(31); stripe.giveUp(sub.id);
    // Somebody buys again and the bank wants to know something. And the operator has sent an invoice for something else.
    const [open] = invoices("open"), begun = another(sub, { status: "incomplete" }), first = { ...structuredClone(open), id: "in_first" }, other = { ...structuredClone(open), id: "in_other", parent: null };
    first.parent.subscription_details.subscription = begun.id;
    for (const invoice of [first, other]) stripe.invoices.set(invoice.id, invoice);
    await Promise.all(Array.from({ length: 5 }, () => refreshSubscription(workspace)));
    expect(invoices("open").map(({ id }) => id)).toEqual([first.id, other.id]);
    expect([open.status, await notes()]).toEqual(["void", []]);
  });
  it("voids what is open for the plan before, also when a new one runs", async () => {
    const { workspace, sub } = await bought(), next = another(sub, {});
    stripe.card(sub.customer, "declined"); stripe.pass(31); stripe.giveUp(sub.id);
    Object.assign(next, { status: "active" });
    const [old] = invoices("open").filter(it => it.parent.subscription_details.subscription === sub.id);
    await refreshSubscription(workspace);
    expect([(await row(workspace)).subscription_id, (await row(workspace)).status, old.status]).toEqual([next.id, "active", "void"]);
  });
  it("asks one question about a plan that runs, and everybody knows the answer at once", async () => {
    const { workspace } = await bought(), known = async () => (await standing(workspace)).state;
    expect(await known()).toBe("ended");
    await refreshSubscription(workspace);
    expect(await known()).toBe("active");
    stripe.asked.length = 0;
    await refreshSubscription(workspace);
    expect(stripe.asked.map(({ method, path }) => `${method} ${path}`)).toEqual(["GET /v1/subscriptions"]);
  });

  it("follows nobody to another address, because the key would go along", async () => {
    const { workspace } = await bought(), there = createServer((request, response) => { response.writeHead(307, { location: `${stripe.url}${request.url}` }).end(); }).listen(0, "127.0.0.1");
    await once(there, "listening");
    process.env.BILLING_STRIPE_ADDRESS = `http://127.0.0.1:${(there.address() as AddressInfo).port}`;
    stripe.asked.length = 0;
    const said = await openPortal(workspace).catch(String);
    there.close();
    expect([said, stripe.asked]).toEqual([expect.stringMatching(SILENT), []]);
  });

  it("has nothing to ask about without a customer or a key", async () => {
    for (const workspace of [await workspaceIn("trial"), await workspaceIn("ended", {}, { status: "none" }), "nobody", "3f0a3c1e-6a0b-4c5e-9c55-3a1f0c1d2e3f"]) await refreshSubscription(workspace);
    const workspace = await workspaceIn("active");
    delete process.env.BILLING_STRIPE_KEY;
    await refreshSubscription(workspace);
    expect(stripe.asked).toEqual([]);
  });
});

describe("changing", () => {
  /** What Stripe took for a change, by hand: what is left of the old price goes back, and the new one costs as much of itself, or all of it for a new period. With a quarter on top as tax. */
  const settled = (sub: any, from: PlanId, to: PlanId, how: { old?: Interval; next?: Interval } = {}, day = seconds()) => {
    const { old = "month", next = "month" } = how, item = sub.items.data[0], left = (item.current_period_end - day) / (item.current_period_end - item.current_period_start), cents = (id: PlanId, interval: Interval) => plans.find(plan => plan.id === id)![interval] * 100;
    const net = -Math.round(cents(from, old) * left) + (old === next ? Math.round(cents(to, next) * left) : cents(to, next));
    return net + Math.round(net * .25);
  };

  it("costs what the preview said, to the cent", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace, "starter");
    stripe.pass(12);
    const seen = await previewChange(workspace, "growth", "month"), end = ends(sub);
    expect(seen).toEqual({ price: priceOf("growth").id, due: settled(sub, "starter", "growth", {}, seen.prorationDate), then: 1_500, from: at(end), prorationDate: expect.any(Number), dueTax: expect.any(Number), thenTax: 300, currency: "EUR", credit: 0, warning: undefined, converted: undefined });
    expect(seen.due).toBeGreaterThan(300);
    expect(seen.dueTax).toBe(seen.due - Math.round(seen.due / 1.25));
    // A preview changes nothing, neither here nor there.
    expect([sub.items.data[0].price, invoices().length, (await row(workspace)).plan]).toEqual([priceOf("starter").id, 1, "starter"]);
    // Some time passes before somebody presses the button. The amount stays the one they saw.
    await pause(1_100);
    expect(await changePlan(workspace, "growth", "month", seen)).toBeUndefined();
    expect(invoices("paid").map(invoice => invoice.amount_paid)).toEqual([625, seen.due]);
    expect(await row(workspace)).toMatchObject({ plan: "growth", events: 500_000, subscription_id: sub.id, period_end: at(end) });
    stripe.pass(20);
    expect(invoices("paid").at(-1).amount_paid).toBe(seen.then);
    expect(stripe.sentTo(/^POST \/v1\/subscriptions/)[0].params).toEqual({ items: { 0: { id: sub.items.data[0].id, price: seen.price } }, proration_behavior: "always_invoice", proration_date: String(seen.prorationDate), payment_behavior: "pending_if_incomplete", expand: { 0: "latest_invoice" } });
  });

  it("gives credit for a smaller plan, and uses it up", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace, "scale");
    stripe.pass(3);
    const seen = await previewChange(workspace, "starter", "month");
    expect(seen).toMatchObject({ due: settled(sub, "scale", "starter", {}, seen.prorationDate), then: 625, from: at(ends(sub)) });
    expect(seen.due).toBeLessThan(-1_400);
    expect(await changePlan(workspace, "starter", "month", seen)).toBeUndefined();
    expect(stripe.customers.get(sub.customer).balance).toBe(seen.due);
    // The next payments are smaller. Nothing is paid back.
    expect(invoices().map(invoice => invoice.amount_paid)).toEqual([2_375, 0]);
    stripe.pass(28.5);
    expect([invoices().at(-1).amount_paid, stripe.customers.get(sub.customer).balance]).toEqual([0, seen.due + 625]);
  });

  it("starts a new period when somebody goes from months to years, and back", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace, "growth");
    stripe.pass(15);
    const seen = await previewChange(workspace, "growth", "year"), year = later(seconds(), "year");
    expect(seen).toMatchObject({ due: settled(sub, "growth", "growth", { next: "year" }, seen.prorationDate), then: 15_000, price: priceOf("growth", "year").id });
    expect(Math.abs(seen.from!.getTime() / 1000 - year)).toBeLessThan(60);
    expect(await changePlan(workspace, "growth", "year", seen)).toBeUndefined();
    expect(stripe.sentTo(/^POST \/v1\/subscriptions/)[0].params).toMatchObject({ billing_cycle_anchor: { type: "now" } });
    expect(invoices("paid").at(-1).amount_paid).toBe(seen.due);
    expect(await row(workspace)).toMatchObject({ plan: "growth", interval: "year", period_end: at(ends(sub)) });
    expect(Math.abs(ends(sub) - year)).toBeLessThan(60);
    stripe.pass(100);
    const back = await previewChange(workspace, "starter", "month");
    expect(back).toMatchObject({ due: settled(sub, "growth", "starter", { old: "year", next: "month" }, back.prorationDate), then: 625 });
    expect(back.due).toBeLessThan(-9_000);
    expect(Math.abs(back.from!.getTime() / 1000 - later(seconds(), "month"))).toBeLessThan(60);
    await changePlan(workspace, "starter", "month", back);
    expect([(await row(workspace)).interval, stripe.customers.get(sub.customer).balance]).toEqual(["month", back.due]);
  });

  it("costs nothing in the trial, whatever somebody chooses", async () => {
    const workspace = await workspaceIn("trial", { trial_ends_at: inDays(9) }), sub = await buy(workspace, "starter"), end = ends(sub);
    for (const [plan, interval, then] of [["scale", "month", 2_375], ["growth", "year", 15_000], ["starter", "month", 625]] as const) {
      const seen = await previewChange(workspace, plan, interval);
      expect(seen).toMatchObject({ due: 0, dueTax: 0, then, from: at(end) });
      expect(await changePlan(workspace, plan, interval, seen)).toBeUndefined();
      expect(Object.keys(stripe.sentTo(/^POST \/v1\/subscriptions/).at(-1)!.params).sort()).toEqual(["expand", "items", "proration_behavior"]);
      expect(await row(workspace)).toMatchObject({ plan, interval, status: "trialing", period_end: at(end) });
    }
    expect(invoices("paid").map(invoice => invoice.amount_paid)).toEqual([0]);
    stripe.pass(9.1);
    expect(invoices("paid").at(-1).amount_paid).toBe(625);
  });

  it("waits for the bank, and changes nothing until it is paid", async () => {
    for (const card of ["confirm", "declined"] as const) {
      const workspace = await workspaceIn("ended"), sub = await buy(workspace, "starter");
      stripe.card(sub.customer, card);
      const seen = await previewChange(workspace, "scale", "month"), address = await changePlan(workspace, "scale", "month", seen);
      expect(address).toMatch(/\/invoice\/in_\d+$/);
      expect([await row(workspace), sub.status]).toMatchObject([{ plan: "starter", status: "active", past_due_since: null }, "active"]);
      stripe.payInvoice(address!);
      await deliver(stripe.last("customer.subscription.updated"));
      expect(await row(workspace)).toMatchObject({ plan: "scale", events: 1_000_000, status: "active" });
      expect(invoices("paid").at(-1).amount_paid).toBe(seen.due);
    }
  });

  it("drops a change that nobody paid, and one that another change replaces", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace, "starter"), change = async (plan: PlanId) => changePlan(workspace, plan, "month", await previewChange(workspace, plan, "month"));
    stripe.card(sub.customer, "confirm");
    const first = await change("growth"), second = await change("scale");
    expect(() => stripe.payInvoice(first!)).toThrow("This invoice is void");
    stripe.payInvoice(second!);
    await refreshSubscription(workspace);
    expect((await row(workspace)).plan).toBe("scale");
    stripe.card(sub.customer, "confirm");
    const third = await changePlan(workspace, "growth", "year", await previewChange(workspace, "growth", "year"));
    stripe.pass(1);
    expect(() => stripe.payInvoice(third!)).toThrow("This invoice is void");
    await refreshSubscription(workspace);
    expect([(await row(workspace)).plan, stripe.customers.get(sub.customer).balance]).toEqual(["scale", 0]);
  });

  it("gives back the credit that a waiting change holds, when another one takes its place", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace, "scale"), customer = stripe.customers.get(sub.customer), change = async (plan: PlanId, interval: Interval) => { const seen = await previewChange(workspace, plan, interval); return { seen, address: await changePlan(workspace, plan, interval, seen) }; };
    await change("starter", "month");
    const credit = -customer.balance;
    expect(credit).toBeGreaterThan(1_000);
    stripe.card(sub.customer, "confirm");
    const first = await change("scale", "year");
    expect([first.seen.credit, customer.balance]).toEqual([credit, 0]);
    // The first one is dropped after a day when nobody pays it, so the next payment has the credit again.
    expect((await paymentsOf(workspace))!.next).toMatch(/^The next payment is EUR 0 on .*, after EUR 6\.25 of credit\.$/);
    const second = await change("growth", "year"), [open, ...more] = invoices("open");
    expect([second.seen.credit, second.address, open.starting_balance, open.amount_remaining, more]).toEqual([credit, open.hosted_invoice_url, -credit, second.seen.due, []]);
    expect(() => stripe.payInvoice(first.address!)).toThrow("This invoice is void");
    // What somebody saw a while ago, with another amount, drops nothing.
    await expect(changePlan(workspace, "scale", "year", { ...second.seen, price: priceOf("scale", "year").id })).rejects.toThrow("The amounts have changed");
    expect(invoices("open")).toEqual([open]);
    // And when the one that waits is paid in this very moment, that is what counts.
    const third = await previewChange(workspace, "scale", "month");
    meanwhile(/void$/, () => stripe.payInvoice(second.address!));
    await expect(changePlan(workspace, "scale", "month", third)).rejects.toThrow("The amounts have changed since you looked at them. Look at the change once more.");
    await refreshSubscription(workspace);
    expect([await row(workspace), customer.balance, invoices("open")]).toMatchObject([{ plan: "growth", interval: "year" }, 0, []]);
  });

  it("counts what somebody saw, and nothing else", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace, "scale");
    stripe.pass(20);
    const seen = await previewChange(workspace, "starter", "month"), old = "The amounts have changed since you looked at them", start = sub.items.data[0].current_period_start;
    // Whoever sends the first day of the period would get the whole month back that they have used.
    for (const change of [{ prorationDate: start }, { prorationDate: start - 1 }, { prorationDate: seconds() - 3_700 }, { prorationDate: seconds() + 3_700 }, { prorationDate: NaN }, { prorationDate: undefined }, { prorationDate: `${seen.prorationDate}` }, { prorationDate: seconds() - 3_700, due: undefined }, { prorationDate: start, due: undefined }, { price: priceOf("growth").id }, { price: undefined }, { due: seen.due - 1 }, { due: "0" }])
      await expect(changePlan(workspace, "starter", "month", { ...seen, ...change } as any)).rejects.toThrow(old);
    for (const nothing of [undefined, null, {}]) await expect(changePlan(workspace, "starter", "month", nothing as any)).rejects.toThrow(old);
    // Nor a moment outside of the period, when it is nearly over, or when the next one began while the dialog was open.
    const [item] = sub.items.data, whole = { current_period_start: item.current_period_start, current_period_end: item.current_period_end };
    for (const [period, prorationDate] of [[{ current_period_end: seconds() + 600 }, seconds() + 1_200], [{ current_period_start: seconds() - 600 }, seconds() - 1_200]] as const) {
      Object.assign(item, period);
      await expect(changePlan(workspace, "starter", "month", { ...seen, prorationDate })).rejects.toThrow(old);
      Object.assign(item, whole);
    }
    // The operator changed the price a moment ago.
    priceOf("starter").unit_amount = 400;
    await setUpBilling(() => {});
    await expect(changePlan(workspace, "starter", "month", seen)).rejects.toThrow(old);
    expect(sub.items.data[0].price).toBe(priceOf("scale").id);
    // Without the amount only the price and the day count, as the contract says.
    const { price, prorationDate } = await previewChange(workspace, "starter", "month");
    expect(await changePlan(workspace, "starter", "month", { price, prorationDate })).toBeUndefined();
    expect((await row(workspace)).plan).toBe("starter");
  });

  it("does not change from another plan than the one somebody saw", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace, "starter"), seen = await previewChange(workspace, "growth", "month");
    await changePlan(workspace, "scale", "month", await previewChange(workspace, "scale", "month"));
    // From the smallest it cost something, and from the largest there would be credit.
    await expect(changePlan(workspace, "growth", "month", seen)).rejects.toThrow("The amounts have changed since you looked at them");
    expect([sub.items.data[0].price, invoices().length]).toEqual([priceOf("scale").id, 2]);
  });

  it("is done once when somebody presses twice, and when two admins press at the same time", async () => {
    const workspace = await workspaceIn("ended");
    await buy(workspace, "starter");
    const seen = await previewChange(workspace, "growth", "month"), press = () => changePlan(workspace, "growth", "month", seen);
    const results = await together(press, press, press);
    expect(results.map(result => result.status).sort()).toEqual(["fulfilled", "rejected", "rejected"]);
    for (const result of results) if (result.status === "rejected") expect(result.reason.message).toMatch(BUSY);
    expect(await press()).toBeUndefined();
    expect(invoices("paid").map(invoice => invoice.amount_paid)).toEqual([625, seen.due]);
    await expect(previewChange(workspace, "growth", "month")).rejects.toThrow("That is the plan you have already");
  });

  it("is paid once when the answer gets lost, and when Stripe takes too long", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace, "starter"), press = async (plan: PlanId) => changePlan(workspace, plan, "month", await previewChange(workspace, plan, "month")), change = /^POST \/v1\/subscriptions/;
    fails(change, "lost", { after: true });
    expect(await press("growth")).toBeUndefined();
    const [first, second] = stripe.sentTo(change);
    expect(second).toEqual(first);
    expect(first.key).toMatch(/^[0-9a-f-]{36}$/);
    // Both answers are lost, but it was changed, and that is what counts.
    fails(change, "lost", { after: true, always: true });
    expect(await press("scale")).toBeUndefined();
    stripe.after = undefined;
    expect([(await row(workspace)).plan, invoices("paid").length]).toEqual(["scale", 3]);
    // It never got there. Then it says so, and pressing once more does it.
    fails(change, "lost", { always: true });
    await expect(press("growth")).rejects.toThrow(SILENT);
    stripe.before = undefined;
    expect([(await row(workspace)).plan, sub.items.data[0].price]).toEqual(["scale", priceOf("scale").id]);
    expect(await press("growth")).toBeUndefined();
    expect(invoices("paid")).toHaveLength(4);
    // Stripe has changed it, and its answer takes longer than we wait. Nobody waits as long a second time.
    const { shut, open } = door(), limits: AbortController[] = [], clock = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => limits[limits.push(new AbortController()) - 1].signal);
    stripe.after = async ({ method, path }) => { if (change.test(`${method} ${path}`)) { limits.at(-1)!.abort(new DOMException("It took too long.", "TimeoutError")); await shut; } };
    stripe.asked.length = 0;
    expect(await press("starter")).toBeUndefined();
    open(); clock.mockRestore();
    expect([stripe.sentTo(change).length, (await row(workspace)).plan]).toEqual([1, "starter"]);
  });

  it("is not for a plan that ends, that is not paid, or that is not there", async () => {
    const workspace = await workspaceIn("ended"), both = async (text: string) => { for (const work of [() => previewChange(workspace, "scale", "month"), () => changePlan(workspace, "scale", "month", { price: priceOf("scale").id, prorationDate: seconds() })]) await expect(work()).rejects.toThrow(text); };
    await both("has no plan to change. Choose one and buy it.");
    const sub = await buy(workspace, "growth"), day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(at(ends(sub))!);
    stripe.portalCancel(sub.id);
    await both(`This plan ends on ${day}. Keep it first, then you can change it.`);
    stripe.portalKeep(sub.id);
    await sql("update frondsight.workspaces set suspended_at = now()");
    await both("This workspace is suspended, so its plan stays as it is. Write to support@example.com to sort it out.");
    await sql("update frondsight.workspaces set suspended_at = null");
    stripe.card(sub.customer, "declined"); stripe.pass(31);
    await both("A payment for this plan is still open. Pay it first, then you can change the plan.");
    stripe.giveUp(sub.id);
    await both("has no plan to change");
    expect(stripe.sentTo(/^POST \/v1\/subscriptions/)).toEqual([]);
  });

  it("is made when Stripe has made it, also when nobody can look afterwards", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace, "growth"), seen = await previewChange(workspace, "scale", "month");
    for (const press of [() => changePlan(workspace, "scale", "month", seen), () => cancelPlan(workspace), () => keepPlan(workspace)]) {
      let made = false;
      stripe.before = ({ method, path }) => { if (made) return { status: 500 }; made = method === "POST" && path.startsWith("/v1/subscriptions/"); };
      await press();
      expect(made).toBe(true);
      stripe.before = undefined;
    }
    await refreshSubscription(workspace);
    expect(await now(workspace)).toEqual({ state: "active", plan: "scale", until: at(ends(sub)), cancels: false });
  });

  it("survives a cancellation in the portal while it runs", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace, "starter"), seen = await previewChange(workspace, "growth", "month");
    meanwhile(/^POST \/v1\/subscriptions/, () => stripe.portalCancel(sub.id));
    expect(await changePlan(workspace, "growth", "month", seen)).toBeUndefined();
    expect(await now(workspace)).toEqual({ state: "active", plan: "growth", until: at(ends(sub)), cancels: true });
    stripe.pass(31);
    await deliver(stripe.last("customer.subscription.deleted"));
    expect((await now(workspace)).state).toBe("ended");
    expect(invoices("paid")).toHaveLength(2);
  });

  it("warns when this month has too much for the plan", async () => {
    const workspace = await workspaceIn("ended"), next = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1)));
    await buy(workspace, "growth");
    const warning = async (events: number, plan: PlanId = "starter", bytes = 0) => {
      await sql("insert into frondsight.usage as u (workspace_id, day, events, bytes) values ($1, (now() at time zone 'UTC')::date, $2, $3) on conflict (workspace_id, day) do update set events = excluded.events, bytes = excluded.bytes", [workspace, events, bytes]);
      return (await previewChange(workspace, plan, "month")).warning;
    };
    expect(await warning(100_000)).toBeUndefined();
    expect(await warning(212_345)).toBe("212,345 events this month, and the plan holds 100,000. Up to 300,000 are taken in, and nothing costs extra.");
    expect(await warning(300_000)).toBe(`300,000 events this month, and the plan holds 100,000. Nothing more is taken in until ${next}.`);
    expect(await warning(300_000, "scale")).toBeUndefined();
    // Few of them can take up a lot of room.
    expect(await warning(50_000, "starter", 700_000_000)).toBe(`What came in this month takes up 700 MB, and the plan has room for 200 MB. Nothing more is taken in until ${next}.`);
    // Lifted, or with a gift that holds more, it fits.
    await sql("update frondsight.workspaces set lifted_until = now() + interval '1 day'");
    expect(await warning(300_000)).toContain("Up to 1,000,000 are taken in");
    await sql("update frondsight.workspaces set gift_plan = 'scale'");
    expect(await warning(300_000)).toBeUndefined();
  });
});

describe("cancelling and keeping", () => {
  it("runs to the end of what is paid, and can be taken back until then", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace), end = at(ends(sub));
    await cancelPlan(workspace);
    expect([sub.cancel_at_period_end, await now(workspace)]).toEqual([true, { state: "active", plan: "growth", until: end, cancels: true }]);
    await cancelPlan(workspace);
    expect(stripe.sentTo(/^POST \/v1\/subscriptions/)).toHaveLength(1);
    await keepPlan(workspace);
    expect([sub.cancel_at_period_end, sub.cancel_at, await now(workspace)]).toEqual([false, null, { state: "active", plan: "growth", until: end, cancels: false }]);
    await keepPlan(workspace);
    expect(stripe.sentTo(/^POST \/v1\/subscriptions/).map(({ params }) => params)).toEqual([{ cancel_at_period_end: "true" }, { cancel_at_period_end: "false" }]);
    await cancelPlan(workspace);
    stripe.pass(31);
    await deliver(stripe.last("customer.subscription.deleted"));
    expect([await now(workspace), invoices().length]).toMatchObject([{ state: "ended", plan: "growth" }, 1]);
    await expect(keepPlan(workspace)).rejects.toThrow("This plan is over already. Choose one to go on.");
  });

  it("takes back what was cancelled in the portal", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace);
    stripe.portalCancel(sub.id);
    await deliver(stripe.last("customer.subscription.updated"));
    expect([sub.cancel_at_period_end, await now(workspace)]).toMatchObject([false, { cancels: true, until: at(ends(sub)) }]);
    // It is cancelled already, so nothing is sent.
    await cancelPlan(workspace);
    await keepPlan(workspace);
    expect(stripe.sentTo(/^POST \/v1\/subscriptions/).map(({ params }) => params)).toEqual([{ cancel_at: "" }]);
    expect(await now(workspace)).toMatchObject({ cancels: false });
    // Either of the two that Stripe has for it is enough, whatever the other one says.
    Object.assign(sub, { cancel_at_period_end: true, cancel_at: null });
    await cancelPlan(workspace);
    expect(await now(workspace)).toMatchObject({ cancels: true, until: at(ends(sub)) });
    await expect(previewChange(workspace, "scale", "month")).rejects.toThrow("Keep it first, then you can change it.");
    await keepPlan(workspace);
    expect(stripe.sentTo(/^POST \/v1\/subscriptions/).slice(1).map(({ params }) => params)).toEqual([{ cancel_at_period_end: "false" }]);
  });

  it("costs nothing when somebody cancels in the trial", async () => {
    const workspace = await workspaceIn("trial"), sub = await buy(workspace);
    await cancelPlan(workspace);
    expect(await now(workspace)).toMatchObject({ state: "active", cancels: true, until: at(sub.trial_end) });
    stripe.pass(11);
    await refreshSubscription(workspace);
    expect([(await row(workspace)).status, invoices().map(invoice => invoice.total)]).toEqual(["canceled", [0]]);
  });

  it("ends at once what is not paid, and nobody can pay it afterwards", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace);
    stripe.card(sub.customer, "declined"); stripe.pass(31);
    const [open] = invoices("open");
    await cancelPlan(workspace);
    expect([sub.status, open.status, (await row(workspace)).status, (await now(workspace)).state]).toEqual(["canceled", "void", "canceled", "ended"]);
    // The invoice goes first, so there is no moment in which somebody pays for a plan that is over.
    expect(stripe.sentTo().slice(-2).map(({ method, path }) => `${method} ${path}`)).toEqual([`POST /v1/invoices/${open.id}/void`, `DELETE /v1/subscriptions/${sub.id}`]);
    // Stripe has given up before, and nobody told us. What is open is not charged any more then either.
    const other = await workspaceIn("ended"), second = await buy(other);
    stripe.card(second.customer, "declined"); stripe.pass(31); stripe.giveUp(second.id);
    await cancelPlan(other);
    expect([(await row(other)).status, invoices("open")]).toEqual(["canceled", []]);
  });
  it("ends at once also what Stripe has written off, and not when it is paid just then", async () => {
    const written = async () => { const workspace = await workspaceIn("ended"), sub = await buy(workspace); stripe.card(sub.customer, "declined"); stripe.pass(31); stripe.giveUp(sub.id, "unpaid", "uncollectible"); return { workspace, sub, left: sub.latest_invoice as string }; };
    const { workspace, sub, left } = await written();
    await cancelPlan(workspace);
    expect([sub.status, stripe.sentTo().slice(-2).map(({ method, path }) => `${method} ${path}`)]).toEqual(["canceled", [`POST /v1/invoices/${left}/void`, `DELETE /v1/subscriptions/${sub.id}`]]);
    const paid = await written();
    meanwhile(/void$/, () => stripe.payInvoice(paid.left));
    await cancelPlan(paid.workspace);
    expect([paid.sub.status, await now(paid.workspace)]).toMatchObject(["active", { state: "active", cancels: true }]);
  });

  it("cancels for the end when the open payment comes in just then", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace);
    stripe.card(sub.customer, "declined"); stripe.pass(31);
    meanwhile(/void$/, () => stripe.payInvoice(sub.latest_invoice));
    await cancelPlan(workspace);
    expect(await now(workspace)).toEqual({ state: "active", plan: "growth", until: at(ends(sub)), cancels: true });
    expect([sub.status, invoices("paid").length]).toEqual(["active", 2]);
  });

  it("cancels everything that somebody pays, if there is more than one", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace), other = { ...structuredClone(sub), id: "sub_other", created: sub.created + 1 };
    stripe.subscriptions.set(other.id, other);
    await cancelPlan(workspace);
    expect([sub.cancel_at_period_end, other.cancel_at_period_end]).toEqual([true, true]);
  });

  it("is fine without a plan", async () => {
    for (const workspace of [await workspaceIn("trial"), await workspaceIn("ended", {}, { status: "none" }), await workspaceIn("open"), "nobody"]) for (const work of [cancelPlan, endSubscription, closeCheckout]) await work(workspace);
    expect(stripe.asked).toEqual([]);
    const workspace = await workspaceIn("ended"), sub = await buy(workspace);
    stripe.giveUp(sub.id);
    for (const work of [cancelPlan, endSubscription, closeCheckout]) await work(workspace);
    expect(stripe.sentTo(/^DELETE|cancel/)).toEqual([]);
    await expect(keepPlan(await workspaceIn("ended"))).rejects.toThrow("This plan is over already");
  });

  it("is still there for somebody who is suspended, but not taking it back", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace);
    await sql("update frondsight.workspaces set suspended_at = now()");
    await cancelPlan(workspace);
    expect(await now(workspace)).toMatchObject({ state: "suspended", cancels: true });
    await expect(keepPlan(workspace)).rejects.toThrow("This workspace is suspended");
    expect(sub.cancel_at_period_end).toBe(true);
    expect(await openPortal(workspace)).toContain(`/portal/${sub.customer}`);
  });

  it("leads to the invoices with our own settings, or says why not", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace), [ours] = stripe.portals.values();
    // The account has other settings too, and ours are not the first ones.
    stripe.portals.set("bpc_theirs", { ...structuredClone(ours), id: "bpc_theirs", metadata: {}, created: ours.created + 1 });
    await openPortal(workspace);
    expect(stripe.sentTo(/billing_portal\/sessions/).map(({ params }) => params)).toEqual([{ customer: sub.customer, configuration: ours.id, return_url: `https://stats.example.com/workspace/${workspace}?tab=plan&from=stripe` }]);
    await expect(openPortal(await workspaceIn("trial"))).rejects.toThrow("Nothing was bought for this workspace yet, so there are no invoices.");
    stripe.portals.delete(ours.id);
    await expect(openPortal(workspace)).rejects.toThrow("The invoices cannot be opened right now. We have been told and look into it. Write to support@example.com if it stays like this.");
    expect(await notes()).toEqual(["The settings of the customer portal are missing at Stripe, so nobody gets to their invoices. Run `billing setup`."]);
    stripe.portals.set(ours.id, ours); stripe.deleteCustomer(sub.customer);
    await expect(openPortal(workspace)).rejects.toThrow("Stripe has no invoices of this workspace any more. Write to support@example.com if it stays like this.");
  });
});

describe("ending", () => {
  /** A plan whose payment is open for so many days. */
  async function unpaid(days = 14) {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace);
    stripe.card(sub.customer, "declined"); stripe.pass(31);
    await refreshSubscription(workspace);
    await sql("update frondsight.billing set past_due_since = now() - $2::float8 * interval '1 day' where workspace_id = $1", [workspace, days]);
    return { workspace, sub };
  }

  it("is at once, and leaves nothing to pay", async () => {
    const { workspace, sub } = await unpaid();
    await endSubscription(workspace);
    expect([sub.status, invoices("open"), (await row(workspace)).status, (await row(workspace)).past_due_since]).toEqual(["canceled", [], "canceled", null]);
    expect(() => stripe.payInvoice(sub.latest_invoice)).toThrow("This invoice is void");
    await endSubscription(workspace);
    expect(stripe.sentTo(/^DELETE/)).toHaveLength(1);
  });

  it("leaves a plan alone whose payment comes in on the last day", async () => {
    // Before anybody asks, before the open invoices are listed, before the state is asked once more, and in the very moment in which the invoice is voided.
    for (const moment of [/^GET \/v1\/subscriptions$/, /^GET \/v1\/invoices$/, /^GET \/v1\/subscriptions\/sub/, /void$/]) {
      const { workspace, sub } = await unpaid(13.99);
      meanwhile(moment, () => stripe.payInvoice(sub.latest_invoice));
      await expect(endSubscription(workspace)).rejects.toThrow("The payment has come through, so this plan runs. You can still cancel it for the end of its period.");
      expect([String(moment), sub.status, await now(workspace)]).toMatchObject([String(moment), "active", { state: "active", cancels: false }]);
      expect(stripe.sentTo(/^DELETE/)).toEqual([]);
    }
  });

  it("is not half done without somebody who knows", async () => {
    const { workspace, sub } = await unpaid();
    fails(/^DELETE/, { status: 500 }, { always: true });
    await expect(endSubscription(workspace)).rejects.toThrow(SILENT);
    expect([sub.status, invoices("open").length]).toEqual(["active", 0]);
    expect(await notes()).toEqual([`Subscription ${sub.id} of customer ${sub.customer} should end, and what was open for it is void, but Stripe did not end it. If it still runs, end it there by hand.`]);
    // When the answer got lost and it was done, nobody has to do anything.
    stripe.before = undefined;
    const other = await unpaid();
    fails(/^DELETE/, "lost", { after: true });
    await endSubscription(other.workspace);
    expect([other.sub.status, (await notes()).length]).toEqual(["canceled", 1]);
  });

  it("ends everything of a workspace that is closed, also what is paid", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace), more = { ...structuredClone(sub), id: "sub_more" }, begun = { ...structuredClone(sub), id: "sub_begun", status: "incomplete" }, never = { ...structuredClone(sub), id: "sub_never", status: "incomplete_expired" };
    for (const other of [more, begun, never]) stripe.subscriptions.set(other.id, other);
    await expect(endSubscription(workspace)).rejects.toThrow("The payment has come through");
    await sql("update frondsight.workspaces set closed_at = now()");
    await endSubscription(workspace);
    expect([sub, more, begun, never].map(({ status }) => status)).toEqual(["canceled", "canceled", "canceled", "incomplete_expired"]);
    await endSubscription(workspace);
    expect(stripe.sentTo(/^DELETE/)).toHaveLength(3);
    // Nor does it go on because somebody pays what is open in this very moment.
    const late = await unpaid();
    await sql("update frondsight.workspaces set closed_at = now() where id = $1", [late.workspace]);
    meanwhile(/void$/, () => stripe.payInvoice(late.sub.latest_invoice));
    await endSubscription(late.workspace);
    expect(late.sub.status).toBe("canceled");
  });

  it("closes the way to pay when a workspace is closed", async () => {
    const workspace = await workspaceIn("ended"), address = await startCheckout(workspace, "growth", "month", JO);
    await closeWorkspace(workspace);
    expect(() => stripe.pay(address)).toThrow("This checkout is expired");
    expect((await row(workspace)).checkout_id).toBeNull();
    // Somebody pays in the moment in which it is closed. Then nobody pays a second time.
    const other = await workspaceIn("ended"), second = await startCheckout(other, "growth", "month", JO);
    meanwhile(/expire$/, () => stripe.pay(second));
    await closeWorkspace(other);
    expect([lived().map(sub => sub.cancel_at_period_end), (await row(other)).status]).toEqual([[true], "active"]);
    stripe.pass(31);
    expect([lived(), invoices().length]).toEqual([[], 1]);
    // Before a workspace is deleted only this is asked for, and the page of a checkout can still be open in a browser.
    const last = await workspaceIn("ended"), late = await startCheckout(last, "growth", "month", JO);
    await sql("update frondsight.workspaces set closed_at = now() where id = $1", [last]);
    await endSubscription(last);
    expect(() => stripe.pay(late)).toThrow("This checkout is expired");
    // What Stripe left open for a plan that is over cannot be paid any more either.
    const { workspace: third, sub } = await unpaid();
    stripe.giveUp(sub.id);
    expect([sub.status, invoices("open").length]).toEqual(["canceled", 1]);
    await closeCheckout(third);
    expect([(await row(third)).status, invoices("open")]).toEqual(["canceled", []]);
  });

  it("leaves nothing that is paid when a workspace is deleted for good", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace);
    await sql("update frondsight.workspaces set closed_at = now(), delete_after = now() - interval '1 minute' where id = $1", [workspace]);
    // Stripe is silent, so it stays: a plan that nobody knows any more would be paid for ever.
    fails(/^(DELETE|GET)/, "lost", { always: true });
    await removeClosed(new Date()).catch(() => {});
    expect(await sql("select 1 from frondsight.workspaces where id = $1", [workspace])).toHaveLength(1);
    stripe.before = undefined;
    await removeClosed(new Date());
    expect([sub.status, await sql("select 1 from frondsight.workspaces where id = $1", [workspace])]).toEqual(["canceled", []]);
  });

  it("says so when there is no key to end anything with", async () => {
    const workspace = await workspaceIn("active"), over = await workspaceIn("ended", {}, { customer_id: "cus_over", status: "canceled" });
    delete process.env.BILLING_STRIPE_KEY;
    for (const work of [cancelPlan, endSubscription, closeCheckout]) { await expect(work(workspace)).rejects.toThrow("The plan of this workspace cannot be ended right now. We have been told and look into it."); await work(over); }
    expect((await notes())[0]).toContain("BILLING_STRIPE_KEY is not set. End it at Stripe by hand, or set the key.");
    // An account that does not know the customer: it is not ended, so a person has to look, and nothing stays for ever because of it.
    process.env.BILLING_STRIPE_KEY = "sk_test_fake";
    await expect(cancelPlan(workspace)).rejects.toThrow("Stripe does not know the plan of this workspace.");
    await sql("update frondsight.workspaces set closed_at = now() where id = $1", [workspace]);
    await endSubscription(workspace);
    expect((await notes()).at(-1)).toMatch(/^Subscription sub_\w+ of customer cus_\w+ should end, but Stripe does not know the customer\. If it is in another account, end it there by hand\./);
  });
});

describe("what Stripe tells us", () => {
  const asked = () => stripe.asked.filter(({ path }) => path === "/v1/subscriptions").length;

  it("is believed with the right signature only", async () => {
    const workspace = await workspaceIn("ended"), sub = stripe.pay(await startCheckout(workspace, "growth", "month", JO)), event = stripe.last("customer.subscription.created"), before = stripe.asked.length;
    const answer = async (sent: { body: string; headers: Record<string, string> }) => { const response = await deliver(event, sent); return [response.status, await response.json()]; };
    const wrong = [400, { error: "The signature does not match. Is BILLING_STRIPE_WEBHOOK_SECRET the secret of this endpoint?" }], right = stripe.sent(event);
    for (const sent of [stripe.sent(event, "whsec_other"), stripe.sent(event, stripe.secret, seconds() - 400), { ...right, body: right.body.replace("growth", "scale") }, { ...right, headers: {} as Record<string, string> }, { ...right, headers: { "stripe-signature": "nonsense" } }, { ...right, body: "" }, { ...right, body: `${right.body}${" ".repeat(1_100_000)}` }]) expect(await answer(sent)).toEqual(wrong);
    expect([stripe.asked.length, (await row(workspace)).status]).toEqual([before, "none"]);
    expect(await answer(right)).toEqual([200, { received: true }]);
    expect(await row(workspace)).toMatchObject({ subscription_id: sub.id, status: "active" });
    // Somebody who tries again and again is held up, and Stripe is not.
    const guess = () => POST(new Request("https://stats.example.com/api/billing/webhook", { method: "POST", body: "{}", headers: { ...Object.fromEntries(from("198.51.100.7")), "stripe-signature": "t=1,v1=00" } }));
    const answers = []; for (let i = 0; i < 200; i++) answers.push((await guess()).status);
    expect(new Set(answers)).toEqual(new Set([400, 429]));
    expect((await deliver(event)).status).toBe(200);
  });

  it("is not there where nothing is sold", async () => {
    const event = { type: "customer.subscription.updated", data: { object: { customer: "cus_x" } } };
    for (const name of ["BILLING_STRIPE_KEY", "BILLING_STRIPE_WEBHOOK_SECRET", "HOSTED"]) { const undo = hostedOn({ BILLING_STRIPE_ADDRESS: stripe.url, [name]: undefined }), response = await deliver(event); undo(); expect([name, response.status]).toEqual([name, 404]); }
  });

  it("may come late, twice and in the wrong order", async () => {
    const workspace = await workspaceIn("ended"), sub = stripe.pay(await startCheckout(workspace, "growth", "month", JO)), first = stripe.events.filter(event => ["checkout.session.completed", "customer.subscription.created", "invoice.paid"].includes(event.type));
    stripe.portalCancel(sub.id); stripe.pass(31);
    const all = [...first, ...stripe.events.filter(event => !first.includes(event))];
    expect(all.length).toBeGreaterThanOrEqual(5);
    // The end first, and everything that was true before it afterwards, each one twice.
    for (const event of all.reverse()) for (let i = 0; i < 2; i++) { expect((await deliver(event)).status).toBe(200); expect(await row(workspace)).toMatchObject({ status: "canceled", subscription_id: sub.id }); }
    expect((await now(workspace)).state).toBe("ended");
  });

  it("gives the plan before somebody comes back, and after", async () => {
    // The event is quicker than the browser.
    const workspace = await workspaceIn("ended"), address = await startCheckout(workspace, "growth", "month", JO);
    stripe.pay(address);
    await deliver(stripe.last("checkout.session.completed"));
    expect(await row(workspace)).toMatchObject({ status: "active", checkout_id: null });
    await refreshSubscription(workspace);
    // The browser is quicker. And both at the same moment.
    const other = await workspaceIn("ended"); await buy(other);
    await deliver(stripe.last("checkout.session.completed"));
    const third = await workspaceIn("ended"); stripe.pay(await startCheckout(third, "growth", "month", JO));
    await Promise.all([refreshSubscription(third), deliver(stripe.last("customer.subscription.created")), deliver(stripe.last("checkout.session.completed")), deliver(stripe.last("invoice.paid")), refreshSubscription(third)]);
    for (const id of [workspace, other, third]) expect(await now(id)).toMatchObject({ state: "active", plan: "growth" });
    expect([lived().length, await notes()]).toEqual([3, []]);
  });

  it("does not wait for somebody who changes the plan right now, and nobody waits for it", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace, "starter"), seen = await previewChange(workspace, "growth", "month");
    // Stripe sends the event while it still works on the answer, and that one takes long.
    stripe.after = async ({ method, path }) => { if (method === "POST" && path === `/v1/subscriptions/${sub.id}`) { stripe.after = undefined; expect((await deliver(stripe.last("customer.subscription.updated"))).status).toBe(200); expect((await row(workspace)).plan).toBe("growth"); } };
    expect(await changePlan(workspace, "growth", "month", seen)).toBeUndefined();
    expect(await row(workspace)).toMatchObject({ plan: "growth", events: 500_000 });
    // An event that takes ten seconds or more: Stripe answers late, and the plan can be changed in the meantime.
    const { shut, open } = door();
    stripe.before = async ({ method, path }) => { if (method === "GET" && path === "/v1/subscriptions") { stripe.before = undefined; await shut; } };
    const event = deliver(stripe.last("customer.subscription.updated"));
    await until(() => !stripe.before);
    expect(await changePlan(workspace, "scale", "month", await previewChange(workspace, "scale", "month"))).toBeUndefined();
    open();
    expect((await event).status).toBe(200);
    expect(await row(workspace)).toMatchObject({ plan: "scale", events: 1_000_000 });
  });

  it("comes back when we could not take it", async () => {
    const workspace = await workspaceIn("ended"), sub = stripe.pay(await startCheckout(workspace, "growth", "month", JO)), event = stripe.last("customer.subscription.created");
    fails(/^GET/, { status: 500 }, { always: true });
    expect((await deliver(event)).status).toBe(500);
    expect((await row(workspace)).status).toBe("none");
    stripe.before = undefined;
    // Our database is gone for a moment.
    await sql("alter table frondsight.billing rename to billing_away");
    try { expect((await deliver(event)).status).toBe(500); } finally { await sql("alter table frondsight.billing_away rename to billing"); }
    expect((await deliver(event)).status).toBe(200);
    expect(await row(workspace)).toMatchObject({ status: "active", subscription_id: sub.id });
  });

  it("is not about the other customers of the account", async () => {
    await deliver({ type: "customer.subscription.created", data: { object: { id: "sub_theirs", customer: "cus_theirs", metadata: {} } } });
    for (const event of [{ type: "customer.created", data: { object: { id: "cus_theirs" } } }, { type: "invoice.paid", data: { object: { customer: "cus_theirs" } } }, { type: "customer.subscription.updated" }, {}, [], "text", null, 7]) expect((await deliver(event, stripe.sent(JSON.stringify(event)))).status).toBe(200);
    expect(asked()).toBe(0);
    expect((await deliver({ id: "evt_x", object: "v2.core.event", type: "v1.customer.subscription.updated", related_object: { id: "sub_x" } })).status).toBe(400);
    // Nor about anything else of ours, when somebody has switched on every event in the Dashboard.
    const sub = await buy(await workspaceIn("ended")), { customer } = sub, theirs = { ...structuredClone(sub), id: "sub_theirs", customer: "cus_theirs", metadata: {} };
    stripe.asked.length = 0;
    // What runs there for something else that is sold is not looked at, and nobody hears about it, also when its price uses the same words.
    stripe.prices.set("price_theirs", { ...structuredClone(priceOf("growth")), id: "price_theirs", product: "prod_theirs", lookup_key: null });
    theirs.items.data[0].price = "price_theirs"; stripe.subscriptions.set(theirs.id, theirs); stripe.portalKeep(theirs.id);
    await deliver(stripe.last("customer.subscription.updated"));
    for (const type of ["invoice.created", "charge.succeeded", "customer.tax_id.created", undefined]) expect((await deliver({ type, data: { object: { customer, metadata: { workspace: "x" } } } })).status).toBe(200);
    expect(stripe.asked).toEqual([]);
    expect(await notes()).toEqual([]);
  });

  it("finds who has paid when our row is missing, as after a backup from before was put back", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace);
    await sql("delete from frondsight.billing");
    await deliver(stripe.last("customer.subscription.created"));
    expect(await row(workspace)).toMatchObject({ customer_id: sub.customer, subscription_id: sub.id, plan: "growth", status: "active" });
    expect((await now(workspace)).state).toBe("active");
    // They began to buy again, with a new customer, and paid nothing there.
    await sql("delete from frondsight.billing");
    await startCheckout(workspace, "growth", "month", JO);
    await deliver(stripe.last("customer.subscription.created"));
    expect(await row(workspace)).toMatchObject({ customer_id: sub.customer, status: "active" });
    // Somebody else's plan stays, and one for a workspace that is gone is for a person.
    const other = await workspaceIn("ended"), theirs = await buy(other);
    const stray = { ...structuredClone(theirs), id: "sub_stray", customer: "cus_stray" };
    stripe.subscriptions.set(stray.id, stray); stripe.customers.set("cus_stray", { id: "cus_stray", balance: 0 });
    const event = { type: "customer.subscription.updated", data: { object: stray } };
    await deliver(event);
    expect(await row(other)).toMatchObject({ customer_id: theirs.customer, subscription_id: theirs.id });
    stray.metadata = { workspace: "3f0a3c1e-6a0b-4c5e-9c55-3a1f0c1d2e3f" };
    await deliver(event);
    stray.metadata = { workspace: "'; drop table frondsight.billing; --" };
    await deliver(event);
    expect((await notes()).map(text => text.replace(/\. .*/, ""))).toEqual([`Subscription sub_stray of customer cus_stray runs at Stripe for workspace '; drop table frondsight.billing; --, which is not here or pays for another one`]);
    // It is over by the time we ask.
    stray.status = "canceled"; stray.metadata = { workspace: await workspaceIn("ended") };
    await deliver(event);
    expect(await row(stray.metadata.workspace)).toBeUndefined();
  });

  it("says so when somebody pays for a plan and nobody knows for which workspace", async () => {
    // The operator has made it by hand, for a customer who never bought anything here.
    const sub = await buy(await workspaceIn("ended")), workspace = await workspaceIn("ended"), made = { ...structuredClone(sub), id: "sub_made", customer: "cus_made", metadata: {} as { workspace?: string } };
    stripe.subscriptions.set(made.id, made); stripe.customers.set("cus_made", { id: "cus_made", balance: 0 });
    const changed = async () => { stripe.portalKeep(made.id); expect((await deliver(stripe.last("customer.subscription.updated"))).status).toBe(200); };
    await changed();
    const text = "Subscription sub_made of customer cus_made runs at Stripe and does not say for which workspace, so nobody gets anything for it. Write `workspace` and the id of the workspace into its metadata, or cancel and refund it.";
    expect(await notes()).toEqual([text]);
    // Done as it says, the plan is there.
    made.metadata.workspace = workspace;
    await changed();
    expect([await now(workspace), await notes()]).toMatchObject([{ state: "active", plan: "growth" }, [text]]);
  });

  it("is about one workspace, and says nothing about another", async () => {
    const mine = await workspaceIn("ended"), theirs = await workspaceIn("ended"), sub = await buy(mine), before = await row(theirs);
    // An event that names somebody else's workspace, for a customer that we know: the customer counts.
    const event = structuredClone(stripe.last("customer.subscription.created"));
    event.data.object.metadata.workspace = theirs;
    stripe.giveUp(sub.id);
    await deliver(event);
    expect([await row(theirs), (await row(mine)).status]).toEqual([before, "canceled"]);
  });
});

describe("repairing", () => {
  const old = (hours: number, where = "true") => sql(`update frondsight.billing set checked_at = now() - $1::float8 * interval '1 hour' where ${where}`, [hours]);

  it("asks once a day about everybody, and every hour while somebody may be paying", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace), begun = await workspaceIn("ended"), address = await startCheckout(begun, "growth", "month", JO);
    stripe.giveUp(sub.id); stripe.pay(address);
    await repairSubscriptions(new Date());
    await old(2);
    await repairSubscriptions(new Date());
    expect([(await row(workspace)).status, (await row(begun)).status]).toEqual(["active", "active"]);
    await old(25);
    await repairSubscriptions(new Date());
    expect((await row(workspace)).status).toBe("canceled");
    const asked = stripe.asked.length;
    await repairSubscriptions(new Date());
    expect(stripe.asked.length).toBe(asked);
    // A round has an end, so whoever has waited longest comes first.
    await old(30); await old(50, `workspace_id = '${begun}'`);
    await repairSubscriptions(new Date());
    expect(stripe.asked.slice(asked).filter(({ path }) => path === "/v1/subscriptions").map(({ params }) => params.customer)).toEqual([(await row(begun)).customer_id, sub.customer]);
  });

  it("does not stop at one customer who makes trouble, and not start over when nothing works", async () => {
    const all = []; for (let i = 0; i < 12; i++) all.push(await workspaceIn("active", {}, { customer_id: `cus_old_${i}`, subscription_id: null, checked_at: inDays(-3 + i / 100) }));
    for (let i = 0; i < 12; i++) stripe.customers.set(`cus_old_${i}`, { id: `cus_old_${i}`, balance: 0 });
    stripe.before = ({ params }) => (params.customer === "cus_old_0" ? { status: 500 } : undefined);
    await repairSubscriptions(new Date());
    expect((await sql("select 1 from frondsight.billing where status = 'active'")).length).toBe(1);
    expect((await row(all[0])).status).toBe("active");
    // Nor at one here and one there.
    await sql("update frondsight.billing set status = 'active', checked_at = checked_at - interval '3 days'");
    stripe.before = ({ params }) => (/^cus_old_(0|2|4|6|8|10)$/.test(String(params.customer)) ? { status: 500 } : undefined);
    await repairSubscriptions(new Date());
    expect((await sql("select 1 from frondsight.billing where status = 'active'")).length).toBe(6);
    // Stripe is down: five are enough to know, and after two days a person hears about it.
    await sql("update frondsight.billing set checked_at = now() - interval '30 hours'");
    stripe.asked.length = 0; stripe.before = () => ({ status: 503 });
    await repairSubscriptions(new Date());
    expect([new Set(stripe.asked.map(({ params }) => params.customer)).size, await notes()]).toEqual([5, []]);
    await sql("update frondsight.billing set checked_at = now() - interval '50 hours'");
    await repairSubscriptions(new Date());
    expect(await notes()).toEqual(["Stripe has not answered for two days, so nobody knows whether the plans here are still right. The log has the errors."]);
  }, 60_000);

  it("stops at a key that Stripe refuses, and says what is wrong with it", async () => {
    for (let i = 0; i < 3; i++) await workspaceIn("active", {}, { checked_at: inDays(-2) });
    stripe.denied.add("subscription_read");
    await repairSubscriptions(new Date());
    expect([stripe.asked.length, await notes()]).toEqual([1, ["Stripe refuses BILLING_STRIPE_KEY, so nobody can buy or change a plan. It lacks the right subscription_read. Run `billing check` once it is right."]]);
    expect((await sql("select 1 from frondsight.billing where status = 'active'")).length).toBe(3);
    await sql("delete from frondsight.operator_notes");
    stripe.key = "sk_test_new";
    await repairSubscriptions(new Date());
    expect((await notes())[0]).toContain("Was it replaced?");
    // Stripe repeats a part of the key, and that stays out of the log.
    const logged = vi.mocked(console.error).mock.calls.flat().join(" ");
    expect(logged).toContain("Invalid API Key provided: the key"); expect(logged).not.toContain("sk_test");
    delete process.env.HOSTED;
    stripe.asked.length = 0;
    await repairSubscriptions(new Date());
    expect(stripe.asked).toEqual([]);
  });
});

describe("after a restart in the middle", () => {
  it("starts again where nothing was stored", async () => {
    const workspace = await workspaceIn("ended"), stripeAt = stripe.url;
    // The process ends after Stripe has made the checkout, and before we have stored it. Nobody has seen its address, so nobody can pay there.
    stripe.after = ({ path }) => { if (path === "/v1/checkout/sessions") throw new Error("gone"); };
    await expect(startCheckout(workspace, "growth", "month", JO)).rejects.toThrow(SILENT);
    stripe.after = undefined;
    expect([(await row(workspace)).checkout_id, stripeAt]).toEqual([null, stripe.url]);
    expect((await buy(workspace)).status).toBe("active");
    // It ended while a plan was being changed: whoever held the lease is gone, and it runs out by itself.
    await sql("insert into frondsight.leases (name, until, holder) values ($1, now() + interval '30 seconds', gen_random_uuid()) on conflict (name) do update set until = excluded.until, holder = excluded.holder", [`billing:${workspace}`]);
    await expect(cancelPlan(workspace)).rejects.toThrow(BUSY);
    await sql("update frondsight.leases set until = now() - interval '1 second'");
    await cancelPlan(workspace);
    expect(await now(workspace)).toMatchObject({ cancels: true });
  });
});

describe("the operator's commands", () => {
  const run = async (command: typeof setUpBilling) => { const said: string[] = [], error = await command(line => said.push(line)).then(() => undefined, (error: Error) => error.message); return { said, error }; };
  /** Everything that stands at Stripe for the shop. */
  const shop = () => structuredClone([stripe.products, stripe.prices, stripe.portals, stripe.endpoints].map(map => [...map.values()]));
  const right = [
    ...plans.flatMap(plan => [`Product FrondSight, ${plan.events.toLocaleString("en")} events a month: right.`, `Price frondsight_${plan.id}_month: right.`, `Price frondsight_${plan.id}_year: right.`]),
    "Customer portal: right.", "Webhook endpoint https://stats.example.com/api/billing/webhook: right.", "Checkout with BILLING_TAX=managed: right.",
  ];
  /** Afterwards everything is as it was, only `made` is new. */
  const wrongLines = (said: string[]) => said.filter(line => !right.includes(line));

  it("makes everything once, however often it runs", async () => {
    await stripe.stop(); stripe = new FakeBilling(); process.env.BILLING_STRIPE_ADDRESS = await stripe.start();
    const first = await run(setUpBilling);
    expect(first).toEqual({ error: undefined, said: [
      ...right.slice(0, 11).map(line => line.replace("right.", "made.")), "Put this into .env and start the service again. Stripe shows it only in its Dashboard from now on:", expect.stringMatching(/^BILLING_STRIPE_WEBHOOK_SECRET=whsec_\w+$/), right[11],
    ] });
    const made = shop();
    expect(made.map(part => part.length)).toEqual([3, 6, 1, 1]);
    expect(made[0].map(({ id, name, tax_code }: any) => [id, name, tax_code])).toEqual(plans.map(plan => [`frondsight_${plan.id}`, `FrondSight, ${plan.events.toLocaleString("en")} events a month`, "txcd_10103001"]));
    expect(made[1].map(({ lookup_key, unit_amount, currency, tax_behavior, metadata, recurring }: any) => [lookup_key, unit_amount, currency, tax_behavior, metadata, recurring.interval])).toEqual(plans.flatMap(plan => (["month", "year"] as const).map(interval => [`frondsight_${plan.id}_${interval}`, plan[interval] * 100, "eur", "exclusive", { plan: plan.id, interval, events: String(plan.events) }, interval])));
    expect(made[2][0]).toMatchObject({ metadata: { frondsight: "portal" }, default_return_url: "https://stats.example.com", business_profile: { privacy_policy_url: "https://stats.example.com/privacy", terms_of_service_url: "https://stats.example.com/terms" }, features: { invoice_history: { enabled: true }, payment_method_update: { enabled: true }, customer_update: { enabled: true, allowed_updates: ["email"] }, subscription_cancel: { enabled: true, mode: "at_period_end" }, subscription_update: { enabled: false }, subscription_pause: { enabled: false } } });
    expect(made[3][0]).toMatchObject({ url: "https://stats.example.com/api/billing/webhook", api_version: "2026-09-30.endive", status: "enabled" });
    for (const command of [setUpBilling, checkBilling, setUpBilling]) expect(await run(command)).toEqual({ said: command === checkBilling ? [...right, "Plans: asked about 0 workspaces."] : right, error: undefined });
    expect(shop()).toEqual(made);
    // What it tried out is over, and nobody is a customer because of it.
    expect([[...stripe.sessions.values()].map(session => session.status), stripe.customers.size]).toEqual([["expired", "expired", "expired", "expired"], 0]);
  });

  it("finds what somebody changed by hand, and puts it right", async () => {
    const [price] = [priceOf("growth")], [portal] = stripe.portals.values(), [endpoint] = stripe.endpoints.values(), product = stripe.products.get("frondsight_scale");
    const cases: [change: () => void, said: string | RegExp][] = [
      [() => { product.name = "Big"; product.tax_code = null; }, "Product FrondSight, 1,000,000 events a month: name is Big and not FrondSight, 1,000,000 events a month, tax_code is missing and not txcd_10103001."],
      [() => { product.active = false; }, "Product FrondSight, 1,000,000 events a month: active is false and not true."],
      [() => { priceOf("scale", "year").active = false; }, "Price frondsight_scale_year: it is not active."],
      [() => { priceOf("starter").lookup_key = null; }, "Price frondsight_starter_month: missing."],
      [() => { price.metadata = {}; }, "Price frondsight_growth_month: plan in the metadata is missing and not growth, interval in the metadata is missing and not month, events in the metadata is missing and not 500000."],
      [() => { priceOf("growth", "year").product = "prod_other"; }, "Price frondsight_growth_year: product is prod_other and not frondsight_growth."],
      [() => { portal.features.subscription_update.enabled = true; portal.features.subscription_cancel.mode = "immediately"; portal.features.customer_update.allowed_updates.push("name"); }, "Customer portal: features.customer_update.allowed_updates is email, name and not email, features.subscription_cancel.mode is immediately and not at_period_end, features.subscription_update.enabled is true and not false."],
      [() => { portal.active = false; }, "Customer portal: missing."],
      [() => { endpoint.status = "disabled"; endpoint.enabled_events = ["invoice.paid"]; }, /^Webhook endpoint https:\/\/stats\.example\.com\/api\/billing\/webhook: enabled_events is invoice\.paid and not checkout\.session\.async_payment_failed, .*, status is disabled and not enabled\.$/],
      [() => { stripe.endpoints.delete(endpoint.id); }, "Webhook endpoint https://stats.example.com/api/billing/webhook: missing."],
    ];
    for (const [change, text] of cases) {
      change();
      const before = shop(), checked = await run(checkBilling);
      expect(shop()).toEqual(before);
      expect(wrongLines(checked.said)).toEqual([expect.stringMatching(text instanceof RegExp ? text : /./), "Plans: asked about 0 workspaces."]);
      if (typeof text === "string") expect(wrongLines(checked.said)[0]).toBe(text);
      expect(checked.error).toBe("1 thing is not right. `billing setup` repairs what stands at Stripe, and the lines above say the rest.");
      const repaired = await run(setUpBilling), [line] = wrongLines(repaired.said);
      expect([line.endsWith(" Put right.") || line.endsWith(": made."), repaired.error]).toEqual([true, undefined]);
      expect((await run(checkBilling)).error).toBeUndefined();
    }
    // Prices are never changed: whoever pays the old one goes on with it.
    expect([price.lookup_key, price.active, price.unit_amount]).toEqual([null, true, 1_200]);
  });

  it("leaves alone what the account has for something else", async () => {
    const [portal] = stripe.portals.values(), [endpoint] = stripe.endpoints.values();
    stripe.portals.set("bpc_theirs", { ...structuredClone(portal), id: "bpc_theirs", name: "Shop", metadata: {}, default_return_url: "https://shop.example.com", created: portal.created + 1 });
    stripe.endpoints.set("we_theirs", { ...structuredClone(endpoint), id: "we_theirs", url: "https://shop.example.com/api/billing/webhook", enabled_events: ["charge.succeeded"], created: endpoint.created + 1 });
    const theirs = () => structuredClone([stripe.portals.get("bpc_theirs"), stripe.endpoints.get("we_theirs")]), before = theirs();
    expect((await run(checkBilling)).said).toEqual([...right, "Plans: asked about 0 workspaces."]);
    stripe.portals.delete(portal.id); stripe.endpoints.delete(endpoint.id);
    expect(wrongLines((await run(checkBilling)).said)).toEqual(["Customer portal: missing.", "Webhook endpoint https://stats.example.com/api/billing/webhook: missing.", "Plans: asked about 0 workspaces."]);
    expect(wrongLines((await run(setUpBilling)).said).slice(0, 2)).toEqual(["Customer portal: made.", "Webhook endpoint https://stats.example.com/api/billing/webhook: made."]);
    expect([theirs(), stripe.portals.size, stripe.endpoints.size]).toEqual([before, 2, 2]);
  });

  it("makes a new price for a new amount, and nobody who has bought pays another one", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace), old = priceOf("growth");
    old.unit_amount = 900;
    const { said } = await run(setUpBilling);
    expect(wrongLines(said)).toEqual(["Price frondsight_growth_month: the amount is 900 and not 1200. Put right."]);
    expect([priceOf("growth").unit_amount, priceOf("growth").id === old.id, sub.items.data[0].price]).toEqual([1_200, false, old.id]);
    stripe.pass(31);
    expect(invoices("paid").at(-1).amount_paid).toBe(1_125);
    // They can go to another plan, and to the new price of the same one.
    expect(await previewChange(workspace, "growth", "month")).toMatchObject({ then: 1_500 });
  });

  it("says what a restricted key lacks, all of it, and changes nothing before", async () => {
    await stripe.stop(); stripe = new FakeBilling(); process.env.BILLING_STRIPE_ADDRESS = await stripe.start();
    for (const right of ["plan_write", "invoice_write", "webhook_write"]) stripe.denied.add(right);
    expect(await run(setUpBilling)).toEqual({ said: [], error: "The key in BILLING_STRIPE_KEY may not do everything it has to. Set this in Stripe, on the page of the key: Invoices to Write, Prices to Write, Webhook Endpoints to Write." });
    expect(shop()).toEqual([[], [], [], []]);
    stripe.denied.clear();
    await setUpBilling(() => {});
    // What only the setup changes, the service itself may read and not write.
    for (const right of ["product_write", "plan_write", "webhook_write"]) stripe.denied.add(right);
    expect((await run(checkBilling)).error).toBeUndefined();
    const workspace = await workspaceIn("ended"); await buy(workspace, "starter");
    await changePlan(workspace, "growth", "month", await previewChange(workspace, "growth", "month")); await cancelPlan(workspace); await keepPlan(workspace); await openPortal(workspace);
    for (const right of ["product_read", "customer_write"]) stripe.denied.add(right);
    expect((await run(checkBilling)).error).toBe("The key in BILLING_STRIPE_KEY may not do everything it has to. Set this in Stripe, on the page of the key: Customers to Write, Products to Read.");
    stripe.key = "sk_test_new";
    expect((await run(setUpBilling)).error).toBe("Stripe does not know the key in BILLING_STRIPE_KEY. Was it deleted or replaced there?");
    delete process.env.BILLING_STRIPE_KEY;
    expect((await run(setUpBilling)).error).toBe("Set BILLING_STRIPE_KEY first, to the secret key of your Stripe account or to a restricted one.");
  });

  it("shows whether anybody could buy", async () => {
    stripe.managed = false;
    const text = "Checkout with BILLING_TAX=managed: nobody can buy anything. POST /v1/checkout/sessions was refused with 400: Managed Payments is not enabled for this account.", { said, error } = await run(checkBilling), after = await run(setUpBilling);
    expect([wrongLines(said)[0], error]).toEqual([text, expect.stringContaining("1 thing is not right")]);
    // The setup has done all it can, and must not look finished either.
    expect([wrongLines(after.said), after.error]).toEqual([[text], "1 thing is left to do by hand. The lines above say what."]);
    for (const tax of ["automatic", "off"]) {
      process.env.BILLING_TAX = tax;
      expect((await run(setUpBilling)).said).toContain(`Checkout with BILLING_TAX=${tax}: right.`);
      expect([...stripe.portals.values()][0].features.customer_update.allowed_updates).toEqual(["address", "email", "name", "tax_id"]);
      expect((await run(checkBilling)).error).toBeUndefined();
    }
  });

  it("knows where the secret of the endpoint is, and what to do on one's own computer", async () => {
    delete process.env.BILLING_STRIPE_WEBHOOK_SECRET;
    const found = await run(setUpBilling);
    expect(wrongLines(found.said)).toEqual(["BILLING_STRIPE_WEBHOOK_SECRET is not set. In Stripe's Dashboard, open Webhooks and this endpoint, reveal the signing secret and put it into .env."]);
    expect([found.said.join().includes("whsec_"), found.error]).toEqual([false, "1 thing is left to do by hand. The lines above say what."]);
    stripe.managed = false;
    expect((await run(setUpBilling)).error).toBe("2 things are left to do by hand. The lines above say what.");
    stripe.managed = true;
    process.env.BILLING_STRIPE_WEBHOOK_SECRET = "whsec_fake";
    stripe.endpoints.set("we_second", { ...structuredClone([...stripe.endpoints.values()][0]), id: "we_second" });
    const twice = [await run(checkBilling), await run(setUpBilling)];
    for (const { said } of twice) expect(wrongLines(said)[0]).toContain("there are 2 with this address, and each has a secret of its own");
    expect(twice.map(({ error }) => error)).toEqual([expect.stringContaining("1 thing is not right."), "1 thing is left to do by hand. The lines above say what."]);
    for (const url of ["http://localhost:3000", "https://localhost", "https://127.0.0.1:4150", "https://stats.localhost", "http://stats.example.com"]) {
      process.env.PUBLIC_URL = url;
      const { said, error } = await run(setUpBilling);
      expect(error).toBeUndefined();
      expect(said).toContain(`Webhook endpoint: Stripe cannot reach ${url}. To try it on your own computer, run \`stripe listen --forward-to ${url}/api/billing/webhook\` and set BILLING_STRIPE_WEBHOOK_SECRET to the secret it shows.`);
    }
    delete process.env.PUBLIC_URL;
    expect((await run(setUpBilling)).error).toBe("Set PUBLIC_URL first. Stripe has to know where this service is.");
  });

  it("asks about every plan, and finds who is missing here", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace), lost = await workspaceIn("ended"), paid = await buy(lost, "scale"), unknown = await workspaceIn("active");
    stripe.giveUp(sub.id);
    await sql("delete from frondsight.billing where workspace_id = $1", [lost]);
    const stray = { ...structuredClone(paid), id: "sub_stray", customer: "cus_stray", metadata: { workspace: "3f0a3c1e-6a0b-4c5e-9c55-3a1f0c1d2e3f" } }, begun = { ...structuredClone(stray), id: "sub_begun", status: "incomplete" }, made = { ...structuredClone(stray), id: "sub_made", metadata: {} }, theirs = { ...structuredClone(made), id: "sub_theirs" };
    stripe.prices.set("price_theirs", { ...structuredClone(priceOf("growth")), id: "price_theirs", product: "prod_theirs", lookup_key: null }); theirs.items.data[0].price = "price_theirs";
    for (const other of [stray, begun, made, theirs]) stripe.subscriptions.set(other.id, other);
    const { said, error } = await run(checkBilling);
    expect(wrongLines(said)).toEqual([
      "Plans: asked about 2 workspaces.",
      "Subscription sub_made of customer cus_stray runs at Stripe and does not say for which workspace, so nobody gets anything for it. Write `workspace` and the id of the workspace into its metadata, or cancel and refund it.",
      "Subscription sub_stray of customer cus_stray runs at Stripe for workspace 3f0a3c1e-6a0b-4c5e-9c55-3a1f0c1d2e3f, which is not here or pays for another one. Cancel and refund it, or find out whose it is.",
      `Subscription ${paid.id} of customer ${paid.customer} was missing here. It belongs to workspace ${lost} again.`,
    ]);
    expect(error).toContain("2 things are not right");
    expect([(await row(workspace)).status, (await row(lost)).plan, (await row(unknown)).status]).toEqual(["canceled", "scale", "active"]);
    // One that cannot be asked about does not keep the others from it.
    stripe.before = ({ params }) => (params.customer === paid.customer ? { status: 500 } : undefined);
    const again = await run(checkBilling);
    expect([again.said.filter(line => line.includes("could not be checked")).length, again.said.filter(line => line === "Plans: asked about 2 workspaces.").length]).toEqual([1, 1]);
  });

  it("stops when Stripe is silent, and says that", async () => {
    stripe.before = () => "lost";
    expect((await run(checkBilling)).error).toMatch(/^(GET|POST) \/v1\/.* got no answer: /);
  });
});

/** Everything that a page would show, a line for each thing. */
const read = ({ state, title, facts, month, offers, steps, banner }: PlanView): string[] => {
  // The sizes that nobody can buy yet are the same everywhere, and have a test of their own.
  const alike = Object.groupBy(offers.filter(({ does }) => does !== "write"), ({ does, note }) => [does ?? "not", ...(note ? [note] : [])].join(": "));
  return [
    `${state}: ${title}`, ...facts, ...(month ? [`${month.share === null ? "" : `${Math.round(month.share * 100)}%, `}${month.text}`] : []),
    ...Object.entries(alike).map(([how, some]) => `(${some!.length === 6 ? "all" : some!.map(({ plan, interval }) => `${plan} ${interval}`).join(", ")}) ${how}`),
    ...steps.map(({ does, label, asks }) => `[${label}] ${does}${asks ? `: ${asks}` : ""}`), ...(banner ? [`${banner.urgent ? "!" : "~"} ${banner.text}${banner.step ? ` [${banner.step.label}] ${banner.step.href}` : ""}`] : []),
  ];
};

describe("what a page says", () => {
  const today = new Date("2026-12-22T12:00:00Z"), days = (n: number) => new Date(today.getTime() + n * DAY * 1000), M = 1_000_000;
  // Made in January with a trial that is over, as in standing.test.ts. In a row without a purchase everything about it is empty.
  const made = { id: "w", name: "Acme", created_at: new Date("2026-01-01T00:00:00Z"), trial_ends_at: new Date("2026-01-15T00:00:00Z"), gift_plan: null, gift_until: null, lifted_until: null, self_lifted_at: null, suspended_at: null, suspended_for: null, ended_at: null, closed_at: null, delete_after: null };
  const bare = { workspace_id: null, customer_id: null, subscription_id: null, checkout_id: null, plan: null, interval: null, events: null, status: null, period_end: null, cancel_at: null, past_due_since: null, checked_at: null };
  const growth = { workspace_id: "w", customer_id: "cus_1", subscription_id: "sub_1", checkout_id: null, plan: "growth", interval: "month", events: 500_000, status: "active", period_end: days(20), cancel_at: null, past_due_since: null, checked_at: today };
  const begun = { ...bare, workspace_id: "w", customer_id: "cus_1", checkout_id: "cs_1", status: "none", checked_at: today };
  const rowOf = (workspace: object, bought?: object) => ({ ...(bought === begun ? begun : bought ? { ...growth, ...bought } : bare), ...made, ...workspace }) as unknown as WorkspaceRow;
  const used = (events: number, more: Partial<Usage> = {}): Usage => ({ month: "2026-12", events, browser: 0, bytes: 0, browserBytes: 0, refused: 0, past: 0, pastBytes: 0, ...more });
  const see = (workspace: object, bought?: object, events = 0, sells = true) => viewOf(rowOf(workspace, bought), used(events), Math.max(90_000, events), sells, today);
  // A trial ends at any moment, and what Stripe says about it is a whole second, which is up to one earlier.
  const inTrial = { trial_ends_at: new Date(days(9).getTime() + 999) }, never = { trial_ends_at: null }, noTrial = { trial_ends_at: made.created_at }, suspended = { suspended_at: days(-1) };

  const portal = "[Invoices and payment] portal", has = "This is the plan you have.", tab = "/workspace/w?tab=plan", closes = "After that the reports close until an admin chooses a plan. Events are taken in until";
  const BEGUN = "A purchase was begun, and no payment has arrived yet. If somebody has paid, look again in a minute. Choosing a plan again starts over.";
  const others = (how: string) => [`(starter month, starter year, growth year, scale month, scale year) ${how}`, `(growth month) not: ${has}`];
  const cases: [name: string, workspace: object, bought: object | undefined, events: number, ...expected: string[]][] = [
    ["no plans for sale", {}, {}, -1, "open: No limit", "Everything is open here, and there is nothing to pay.", "12,345 events this month."],

    ["closed", { closed_at: days(-1), ...suspended }, {}, 0, "closed: This workspace no longer exists."],

    ["suspended in the trial", { ...suspended, ...inTrial }, undefined, 0, "suspended: Suspended", "The reports are closed, and nothing is taken in.", "[Write to support@example.com] write",
      "! This workspace is suspended. Its reports are closed, and nothing is taken in. [Write to support@example.com] mailto:support@example.com"],
    ["suspended with a plan", suspended, {}, 0, "suspended: Suspended", "The reports are closed, and nothing is taken in.", "The plan with 500,000 events is paid by the month. It renews on 11 Jan 2027.", "[Write to support@example.com] write",
      "[Cancel the plan] cancel: The plan with 500,000 events is not renewed and ends on 11 Jan 2027. What is stored is kept until 12 Mar 2027, and then deleted.", portal,
      "! This workspace is suspended. Its reports are closed, and nothing is taken in. [Write to support@example.com] mailto:support@example.com"],
    ["suspended with a plan that was cancelled", suspended, { cancel_at: days(20) }, 0, "suspended: Suspended", "The reports are closed, and nothing is taken in.", "The plan with 500,000 events was cancelled and ends on 11 Jan 2027.", "[Write to support@example.com] write", portal,
      "! This workspace is suspended. Its reports are closed, and nothing is taken in. [Write to support@example.com] mailto:support@example.com"],
    ["suspended with an open payment", suspended, { status: "past_due", past_due_since: days(-1) }, 0, "suspended: Suspended", "The reports are closed, and nothing is taken in.", "A payment for the plan with 500,000 events is still open.", "[Write to support@example.com] write", portal,
      "[End the plan now] end: The plan with 500,000 events ends right away, and what is open is not charged any more. What is stored is kept until 20 Feb 2027, and then deleted.",
      "! This workspace is suspended. Its reports are closed, and nothing is taken in. [Write to support@example.com] mailto:support@example.com"],
    ["suspended after its plan has ended", { ...suspended, ended_at: days(-5) }, { status: "canceled" }, 0, "suspended: Suspended", "The reports are closed, and nothing is taken in.", "What is stored is kept until 15 Feb 2027, and then deleted.", "[Write to support@example.com] write", portal,
      "! This workspace is suspended. Its reports are closed, and nothing is taken in. [Write to support@example.com] mailto:support@example.com"],

    ["a plan by the month", {}, {}, 212_345, "active: 500,000 events a month", "The plan with 500,000 events is paid by the month. It renews on 11 Jan 2027.", "42%, 212,345 of 500,000 events this month.", ...others("change"),
      `[Cancel the plan] cancel: The plan with 500,000 events is not renewed and ends on 11 Jan 2027. Until then it can be taken back. ${closes} 25 Jan 2027, and what is stored is deleted on 12 Mar 2027.`, portal],
    ["a plan by the year", {}, { interval: "year", period_end: days(300) }, 0, "active: 500,000 events a month", "The plan with 500,000 events is paid by the year. It renews on 18 Oct 2027.", "0%, 0 of 500,000 events this month.",
      "(starter month, starter year, growth month, scale month, scale year) change", `(growth year) not: ${has}`,
      `[Cancel the plan] cancel: The plan with 500,000 events is not renewed and ends on 18 Oct 2027. Until then it can be taken back. ${closes} 1 Nov 2027, and what is stored is deleted on 17 Dec 2027.`, portal],
    ["a plan bought in the trial", inTrial, { status: "trialing", period_end: days(9) }, 0, "active: 500,000 events a month", "The plan with 500,000 events is paid by the month. The first payment is on 31 Dec 2026, and nothing is charged before.", "0%, 0 of 500,000 events this month.", ...others("change: Nothing is charged before 31 Dec 2026."),
      `[Cancel the plan] cancel: The plan with 500,000 events is not renewed and ends on 31 Dec 2026, before anything is charged. Until then it can be taken back. ${closes} 14 Jan 2027, and what is stored is deleted on 1 Mar 2027.`, portal],
    ["a plan that was cancelled", {}, { cancel_at: days(20) }, 0, "active: 500,000 events a month", `The plan with 500,000 events was cancelled and ends on 11 Jan 2027. Until then everything stays as it is. ${closes} 25 Jan 2027, and what is stored is deleted on 12 Mar 2027.`, "0%, 0 of 500,000 events this month.",
      ...others("not: Keep your plan first, then you can change it."), "[Keep the plan] keep: The plan with 500,000 events goes on. It renews on 11 Jan 2027.", portal],
    ["a plan that was cancelled in the trial", inTrial, { status: "trialing", period_end: days(9), cancel_at: days(9) }, 0, "active: 500,000 events a month",
      `The plan with 500,000 events was cancelled and ends on 31 Dec 2026, before anything is charged. Until then everything stays as it is. ${closes} 14 Jan 2027, and what is stored is deleted on 1 Mar 2027.`, "0%, 0 of 500,000 events this month.",
      ...others("not: Keep your plan first, then you can change it."), "[Keep the plan] keep: The plan with 500,000 events goes on. The first payment is on 31 Dec 2026.", portal],
    ["a month over the plan", {}, {}, 612_345, "active: 500,000 events a month", "The plan with 500,000 events is paid by the month. It renews on 11 Jan 2027.", "100%, 612,345 events this month, and the plan holds 500,000. Up to 1,500,000 are taken in, and nothing costs extra.", ...others("change"),
      `[Cancel the plan] cancel: The plan with 500,000 events is not renewed and ends on 11 Jan 2027. Until then it can be taken back. ${closes} 25 Jan 2027, and what is stored is deleted on 12 Mar 2027.`, portal,
      `~ 612,345 events this month, and the plan holds 500,000. Up to 1,500,000 are taken in, and nothing costs extra. [Choose a larger plan] ${tab}`],
    ["a month that is full, with the largest plan", {}, { plan: "scale", events: M }, 3 * M, "active: 1,000,000 events a month", "The plan with 1,000,000 events is paid by the month. It renews on 11 Jan 2027.", "100%, 3,000,000 events this month, and the plan holds 1,000,000. Nothing more is taken in until 1 Jan 2027.",
      "(starter month, starter year, growth month, growth year, scale year) change", `(scale month) not: ${has}`,
      `[Cancel the plan] cancel: The plan with 1,000,000 events is not renewed and ends on 11 Jan 2027. Until then it can be taken back. ${closes} 25 Jan 2027, and what is stored is deleted on 12 Mar 2027.`, portal,
      "! 3,000,000 events this month, and the plan holds 1,000,000. Nothing more is taken in until 1 Jan 2027. [Write to support@example.com] mailto:support@example.com"],
    ["a plan of its own size, by the quarter", {}, { plan: "scale", events: 5 * M, interval: null }, 2 * M, "active: 5,000,000 events a month", "The plan with 5,000,000 events is paid at Stripe. It renews on 11 Jan 2027.", "40%, 2,000,000 of 5,000,000 events this month.", "(all) change",
      `[Cancel the plan] cancel: The plan with 5,000,000 events is not renewed and ends on 11 Jan 2027. Until then it can be taken back. ${closes} 25 Jan 2027, and what is stored is deleted on 12 Mar 2027.`, portal],
    ["a plan that is no longer sold", {}, { plan: "pro", events: 50_000 }, 60_000, "active: 50,000 events a month", "The plan with 50,000 events is paid by the month. It renews on 11 Jan 2027.", "100%, 60,000 events this month, and the plan holds 50,000. Up to 150,000 are taken in, and nothing costs extra.", "(all) change",
      `[Cancel the plan] cancel: The plan with 50,000 events is not renewed and ends on 11 Jan 2027. Until then it can be taken back. ${closes} 25 Jan 2027, and what is stored is deleted on 12 Mar 2027.`, portal,
      `~ 60,000 events this month, and the plan holds 50,000. Up to 150,000 are taken in, and nothing costs extra. [Choose a larger plan] ${tab}`],

    ["a gift without an end", { gift_plan: "growth" }, undefined, 0, "active: 500,000 events a month, free of charge", "It is free, and it has no end.", "0%, 0 of 500,000 events this month.",
      "(starter month, starter year, growth month, growth year) not: You have as much for free.", "(scale month, scale year) buy: The first payment is due at once."],
    ["a gift with an end", { gift_plan: "growth", gift_until: days(9) }, undefined, 0, "active: 500,000 events a month, free of charge", `It is free until 31 Dec 2026. ${closes} 14 Jan 2027, and what is stored is deleted on 1 Mar 2027.`, "0%, 0 of 500,000 events this month.",
      "(starter month, starter year, growth month, growth year) buy: Nothing is charged before 31 Dec 2026.", "(scale month, scale year) buy: The first payment is due at once."],
    ["a gift in the trial", { ...inTrial, gift_plan: "starter", gift_until: days(5) }, undefined, 0, "active: 100,000 events a month, free of charge", "It is free until 27 Dec 2026. After that the trial goes on until 31 Dec 2026.", "0%, 0 of 100,000 events this month.",
      "(all) buy: Nothing is charged before 31 Dec 2026."],
    ["a gift that is larger than the plan", { gift_plan: "scale", gift_until: days(30) }, {}, 0, "active: 1,000,000 events a month, free of charge", "It is free until 21 Jan 2027. After that the plan with 500,000 events a month counts.", "The plan with 500,000 events is paid by the month. It renews on 11 Jan 2027.",
      "0%, 0 of 1,000,000 events this month.", ...others("change"), "[Cancel the plan] cancel: The plan with 500,000 events is not renewed and ends on 11 Jan 2027. Until then it can be taken back. After that the plan with 1,000,000 events a month counts.", portal],
    ["a gift that is smaller than the plan", { gift_plan: "starter" }, {}, 0, "active: 500,000 events a month", "The plan with 500,000 events is paid by the month. It renews on 11 Jan 2027.", "0%, 0 of 500,000 events this month.", ...others("change"),
      "[Cancel the plan] cancel: The plan with 500,000 events is not renewed and ends on 11 Jan 2027. Until then it can be taken back. After that the plan with 100,000 events a month counts.", portal],
    ["a gift, and a plan behind it that was cancelled", { gift_plan: "scale" }, { cancel_at: days(20) }, 0, "active: 1,000,000 events a month, free of charge", "It is free, and it has no end.", "The plan with 500,000 events was cancelled and ends on 11 Jan 2027.", "0%, 0 of 1,000,000 events this month.",
      ...others("not: Keep your plan first, then you can change it."), "[Keep the plan] keep: The plan with 500,000 events goes on. It renews on 11 Jan 2027.", portal],
    ["a gift, and an open payment behind it", { gift_plan: "starter" }, { status: "past_due", past_due_since: days(-1) }, 0, "active: 100,000 events a month, free of charge", "It is free, and it has no end.", "A payment for the plan with 500,000 events is still open. When it is paid, the plan goes on.", "0%, 0 of 100,000 events this month.",
      "[Pay or change the card] portal", "[End the plan now] end: The plan with 500,000 events ends right away, and what is open is not charged any more. After that the plan with 100,000 events a month counts.", `! A payment for the plan with 500,000 events is still open. [Pay] ${tab}`],

    ["an open payment", {}, { status: "past_due", past_due_since: days(-3) }, 600_000, "past_due: 500,000 events a month", `The last payment did not come through. The plan ends on 2 Jan 2027 unless it is paid by then. ${closes} 16 Jan 2027, and what is stored is deleted on 3 Mar 2027.`,
      "100%, 600,000 events this month, and the plan holds 500,000. Up to 1,500,000 are taken in, and nothing costs extra.", "[Pay or change the card] portal",
      `[End the plan now] end: The plan with 500,000 events ends right away, and what is open is not charged any more. ${closes} 5 Jan 2027, and what is stored is deleted on 20 Feb 2027.`,
      `! The last payment did not come through. The plan with 500,000 events ends on 2 Jan 2027 unless it is paid by then. [Pay] ${tab}`],

    ["nobody's customer", never, undefined, 0, "open: No limit", "Everything is open here, and there is nothing to pay.", "0 events this month."],
    ["nobody's customer, after a plan", never, { status: "canceled" }, 0, "open: No limit", "Everything is open here, and there is nothing to pay.", "0 events this month.", portal],
    ["nobody's customer, with a payment that never came", never, { status: "unpaid", past_due_since: days(-20) }, 0, "open: No limit", "Everything is open here.", "A payment for the plan with 500,000 events is still open. When it is paid, the plan goes on.", "0 events this month.",
      "[Pay or change the card] portal", "[End the plan now] end: The plan with 500,000 events ends right away, and what is open is not charged any more. After that everything stays open, without a limit.", `! A payment for the plan with 500,000 events is still open. [Pay] ${tab}`],

    ["the trial", inTrial, undefined, 400_000, "trial: Trial", `The trial runs until 31 Dec 2026, with 1,000,000 events a month. ${closes} 14 Jan 2027, and what is stored is deleted on 1 Mar 2027.`, "40%, 400,000 of 1,000,000 events this month.",
      "(all) buy: Nothing is charged before 31 Dec 2026.", `~ The trial runs until 31 Dec 2026. After that the reports close until an admin chooses a plan. [Choose a plan] ${tab}`],
    ["the last days of the trial", { trial_ends_at: days(1.9) }, undefined, 0, "trial: Trial", `The trial runs until 24 Dec 2026, with 1,000,000 events a month. ${closes} 7 Jan 2027, and what is stored is deleted on 22 Feb 2027.`, "0%, 0 of 1,000,000 events this month.",
      "(all) buy: The first payment is due at once.", `! The trial runs until 24 Dec 2026. After that the reports close until an admin chooses a plan. [Choose a plan] ${tab}`],
    ["the trial with a month that is full", inTrial, undefined, M, "trial: Trial", `The trial runs until 31 Dec 2026, with 1,000,000 events a month. ${closes} 14 Jan 2027, and what is stored is deleted on 1 Mar 2027.`,
      "100%, 1,000,000 events this month, and the trial holds 1,000,000. Nothing more is taken in until 1 Jan 2027.", "(all) buy: Nothing is charged before 31 Dec 2026.", `! 1,000,000 events this month, and the trial holds 1,000,000. Nothing more is taken in until 1 Jan 2027. [Choose a plan] ${tab}`],
    ["the trial, and a purchase that was begun", inTrial, begun, 0, "trial: Trial", `The trial runs until 31 Dec 2026, with 1,000,000 events a month. ${closes} 14 Jan 2027, and what is stored is deleted on 1 Mar 2027.`, BEGUN,
      "0%, 0 of 1,000,000 events this month.", "(all) buy: Nothing is charged before 31 Dec 2026.", `~ The trial runs until 31 Dec 2026. After that the reports close until an admin chooses a plan. [Choose a plan] ${tab}`],

    ["no trial, and nothing bought", { ...noTrial, ended_at: days(-5) }, undefined, 0, "new: No plan yet", "Reports and events wait until an admin chooses a plan.", "Without one the workspace is deleted on 15 Feb 2027.", "(all) buy: The first payment is due at once.",
      `! This workspace has no plan yet, so its reports are closed and nothing is taken in. [Choose a plan] ${tab}`],
    ["no trial, for a long time", { ...noTrial, ended_at: days(-61) }, begun, 0, "new: No plan yet", "Reports and events wait until an admin chooses a plan.", BEGUN, "Without one the workspace can be deleted any day now.", "(all) buy: The first payment is due at once.",
      `! This workspace has no plan yet, so its reports are closed and nothing is taken in. [Choose a plan] ${tab}`],

    ["after the trial", {}, undefined, 0, "ended: The trial has ended", "The reports are closed until an admin chooses a plan.", "Events are taken in until 5 Jan 2027.", "What is stored is kept until 20 Feb 2027, and then deleted.", "0%, 0 of 1,000,000 events this month.", "(all) buy: The first payment is due at once.",
      `! The trial has ended, so the reports are closed. Events are taken in until 5 Jan 2027. [Choose a plan] ${tab}`],
    ["after a plan", { ended_at: days(-5) }, { status: "canceled" }, 0, "ended: The plan with 500,000 events has ended", "The reports are closed until an admin chooses a plan.", "Events are taken in until 31 Dec 2026.", "What is stored is kept until 15 Feb 2027, and then deleted.", "0%, 0 of 500,000 events this month.", "(all) buy: The first payment is due at once.",
      portal, `! The plan with 500,000 events has ended, so the reports are closed. Events are taken in until 31 Dec 2026. [Choose a plan] ${tab}`],
    ["after a plan that is no longer sold", { ended_at: days(-5) }, { status: "canceled", plan: "pro", events: 50_000 }, 0, "ended: The plan has ended", "The reports are closed until an admin chooses a plan.", "Events are taken in until 31 Dec 2026.", "What is stored is kept until 15 Feb 2027, and then deleted.", "0%, 0 of 50,000 events this month.", "(all) buy: The first payment is due at once.",
      portal, `! The plan has ended, so the reports are closed. Events are taken in until 31 Dec 2026. [Choose a plan] ${tab}`],
    ["after a gift", { gift_plan: "starter", gift_until: days(-3), ended_at: days(-3) }, undefined, 0, "ended: The plan with 100,000 events has ended", "The reports are closed until an admin chooses a plan.", "Events are taken in until 2 Jan 2027.", "What is stored is kept until 17 Feb 2027, and then deleted.",
      "0%, 0 of 100,000 events this month.", "(all) buy: The first payment is due at once.", `! The plan with 100,000 events has ended, so the reports are closed. Events are taken in until 2 Jan 2027. [Choose a plan] ${tab}`],
    ["when nothing is taken in any more", { ended_at: days(-20) }, { status: "canceled" }, 0, "ended: The plan with 500,000 events has ended", "The reports are closed until an admin chooses a plan.", "No events have been taken in since 16 Dec 2026.", "What is stored is kept until 31 Jan 2027, and then deleted.", "(all) buy: The first payment is due at once.",
      portal, `! The plan with 500,000 events has ended, so the reports are closed. What is stored is kept until 31 Jan 2027, and then deleted. [Choose a plan] ${tab}`],
    ["when the time is over", { ended_at: days(-61) }, undefined, 0, "ended: The trial has ended", "The reports are closed until an admin chooses a plan.", "No events have been taken in since 5 Nov 2026.", "What is stored can be deleted any day now.", "(all) buy: The first payment is due at once.",
      `! The trial has ended, so the reports are closed. What is stored can be deleted any day now. [Choose a plan] ${tab}`],
    ["after a payment that never came", {}, { status: "past_due", past_due_since: days(-15) }, 0, "ended: The plan with 500,000 events has ended", "The reports are closed.", "A payment for the plan with 500,000 events is still open. When it is paid, the plan goes on.", "Events are taken in until 5 Jan 2027.",
      "What is stored is kept until 20 Feb 2027, and then deleted.", "0%, 0 of 500,000 events this month.", "[Pay or change the card] portal",
      "[End the plan now] end: The plan with 500,000 events ends right away, and what is open is not charged any more. After that the reports stay closed until an admin chooses a plan. Events are taken in until 5 Jan 2027, and what is stored is deleted on 20 Feb 2027.",
      `! The plan with 500,000 events has ended, so the reports are closed. Events are taken in until 5 Jan 2027. [Pay] ${tab}`],
  ];
  it.each(cases)("%s", (_, workspace, bought, events, ...expected) => { expect(read(events < 0 ? see(workspace, bought, 12_345, false) : see(workspace, bought, events))).toEqual(expected); });

  it("puts everything into a line that somebody needs to choose", () => {
    expect(see(inTrial, undefined, 120_000).offers.slice(1, 3)).toEqual([
      { plan: "starter", interval: "year", events: 100_000, price: 50, current: false, does: "buy", note: "Nothing is charged before 31 Dec 2026.", small: "Too small for this month." },
      { plan: "growth", interval: "month", events: 500_000, price: 12, current: false, does: "buy", note: "Nothing is charged before 31 Dec 2026.", small: null },
    ]);
    // Whoever bought it when it had another size does not have this one.
    expect(see({}, { events: 750_000 }).offers.filter(({ does }) => does !== "write").map(({ current, does }) => [current, does])).toEqual(plans.flatMap(() => [[false, "change"], [false, "change"]]));
    // A month that has just begun says little, so the ones before count too.
    const small = (now: Usage, busiest: number) => viewOf(rowOf({}, {}), now, busiest, true, today).offers.filter(({ interval, does }) => interval === "month" && does !== "write").map(({ current, small }) => [current, small]);
    expect(small(used(700_000), 700_000)).toEqual([[false, "Too small for this month."], [true, "Too small for this month."], [false, null]]);
    expect(small(used(10), 700_000)).toEqual([[false, "Your busiest month had 700,000 events."], [true, "Your busiest month had 700,000 events."], [false, null]]);
    expect(small(used(10, { bytes: 1_100 * M }), 10)).toEqual([[false, "What came in this month takes up 1,100 MB, and this plan has room for 200 MB."], [true, "What came in this month takes up 1,100 MB, and this plan has room for 1,000 MB."], [false, null]]);
    // What fits to the last event and the last byte fits.
    expect(small(used(10, { bytes: 1_000 * M }), 500_000).map(([, why]) => why === null)).toEqual([false, true, true]);
  });

  it("says what fills a month, and what is still taken in", async () => {
    const says = (events: number, more: Partial<Usage>) => { const { month, banner } = viewOf(rowOf({}, {}), used(events, more), events, true, today); return [month!.text, month!.share, month!.over, month!.full, banner?.text === month!.text ? banner!.urgent : banner]; };
    // This plan holds 500,000 events with 2 kB each, and stops at three times as much.
    expect(says(100_000, { bytes: 200 * M })).toEqual(["100,000 of 500,000 events this month.", .2, false, false, null]);
    expect(says(10, { bytes: 90 * M })).toEqual(["10 of 500,000 events this month.", .00002, false, false, null]);
    expect(says(100_000, { bytes: 900 * M })).toEqual(["100,000 of 500,000 events this month, and 900 MB of 1,000 MB.", .9, false, false, null]);
    expect(says(500_000, { bytes: 1_000 * M })).toEqual(["500,000 of 500,000 events this month.", 1, false, false, null]);
    const takes = (size: string) => `What came in this month takes up ${size} MB, and the plan has room for 1,000 MB.`;
    expect(says(100_000, { bytes: 1_200 * M })).toEqual([`${takes("1,200")} Up to 3,000 MB are taken in, and nothing costs extra.`, 1, true, false, false]);
    expect(says(100_000, { bytes: 3_000 * M, browserBytes: 2 })).toEqual([`${takes("3,000")} Visits are turned away until 1 Jan 2027.`, 1, true, true, true]);
    expect(says(100_000, { bytes: 3_000 * M })).toEqual([`${takes("3,000")} Nothing more is taken in until 1 Jan 2027.`, 1, true, true, true]);
    // What comes from servers goes on until it is that much by itself, by number and by size.
    const many = "1,600,000 events this month, and the plan holds 500,000.";
    expect(says(1_600_000, { browser: 100_001 })).toEqual([`${many} Visits are turned away until 1 Jan 2027.`, 1, true, true, true]);
    expect(says(1_600_000, { browser: 100_000 })).toEqual([`${many} Nothing more is taken in until 1 Jan 2027.`, 1, true, true, true]);
    expect(says(1_600_000, { browser: 1_600_000, bytes: 3_100 * M, browserBytes: 100 * M })).toEqual([`${many} Nothing more is taken in until 1 Jan 2027.`, 1, true, true, true]);
    // The same for a workspace that is there.
    const workspace = await workspaceIn("active");
    await sql("insert into frondsight.usage (workspace_id, day, events, bytes) values ($1, (now() at time zone 'UTC')::date, 7, $2)", [workspace, 1_200 * M]);
    const view = await planView(workspace, "admin"), text = `${takes("1,200")} Up to 3,000 MB are taken in, and nothing costs extra.`;
    expect([view.month!.events, view.month!.text, view.banner!.text]).toEqual([7, text, text]);
    expect(await planBanner(workspace, "admin")).toEqual(view.banner);
  });

  it("speaks of a purchase that was begun only as long as there is no plan", () => {
    for (const [workspace, bought] of [[{ gift_plan: "scale" }, {}], [{}, { status: "past_due", past_due_since: days(-3) }], [suspended, begun]] as const) expect(see(workspace, { ...bought, checkout_id: "cs_1" }).facts).toEqual(see(workspace, { ...bought, checkout_id: null }).facts);
    expect(see({ gift_plan: "scale" }, begun).facts).toEqual(["It is free, and it has no end.", BEGUN]);
  });

  it("does not depend on an address to write to", () => {
    delete process.env.SUPPORT_EMAIL;
    expect(see(suspended).steps).toEqual([]);
    expect(see(suspended).banner).toEqual({ text: "This workspace is suspended. Its reports are closed, and nothing is taken in.", urgent: true, step: null });
  });

  it("tells viewers what is so, and gives them nothing to press", async () => {
    const workspace = await workspaceIn("past_due"), admin = await planView(workspace, "admin"), viewer = await planView(workspace, "viewer");
    expect([admin.steps.length, admin.banner!.step!.label]).toEqual([2, "Pay"]);
    expect(viewer).toEqual({ ...admin, steps: [], banner: { text: `${admin.banner!.text} An admin can pay.`, urgent: true, step: null } });
    expect([await planBanner(workspace, "admin"), await planBanner(workspace, "viewer")]).toEqual([admin.banner, viewer.banner]);
    expect((await planView(await workspaceIn("trial"), "viewer")).offers).toEqual([]);
    // Everybody reads who can do something, once.
    const ends = async (...state: Parameters<typeof workspaceIn>) => (await planBanner(await workspaceIn(...state), "viewer"))?.text.split(". ").at(-1);
    expect([await ends("trial"), await ends("new"), await ends("ended"), await ends("suspended"), await ends("active")]).toEqual(["After that the reports close until an admin chooses a plan.", "An admin can choose a plan.", "An admin can choose a plan.", "An admin can write to support@example.com.", undefined]);
  });

  it("knows nothing about a workspace that is not there", async () => {
    for (const nobody of ["nobody", "3f0a3c1e-6a0b-4c5e-9c55-3a1f0c1d2e3f", await workspaceIn("closed")]) {
      expect(read(await planView(nobody, "admin"))).toEqual(["closed: This workspace no longer exists."]);
      expect([await planBanner(nobody, "admin"), await paymentsOf(nobody)]).toEqual([null, undefined]);
    }
  });

  it("is quiet on an install that somebody runs for themselves, and asks nobody", async () => {
    const workspace = await workspaceIn("active");
    process.env.HOSTED = "off";
    const query = vi.spyOn(pool(), "query"), connect = vi.spyOn(pool(), "connect");
    expect(read(await planView(workspace, "admin"))).toEqual(["open: No limit", "Everything is open here, and there is nothing to pay."]);
    expect([await planBanner(workspace, "admin"), await paymentsOf(workspace), await refreshForPage(workspace, "stripe")]).toEqual([null, undefined, undefined]);
    expect([query.mock.calls, connect.mock.calls, stripe.asked]).toEqual([[], [], []]);
  });

  const on = (time: number) => date(time * 1000, "UTC");
  const paid = async (state: "ended" | "trial" = "ended") => { const workspace = await workspaceIn(state); return { workspace, sub: await buy(workspace) }; };
  const ways: [name: string, make: () => Promise<string>][] = [
    ["the trial", () => workspaceIn("trial")], ["the last day of the trial", () => workspaceIn("trial", { trial_ends_at: inDays(1) })], ["no trial", () => workspaceIn("new")], ["a trial that is over", () => workspaceIn("ended")],
    ["a gift without an end", () => workspaceIn("ended", { gift_plan: "growth" })], ["a gift with an end", () => workspaceIn("ended", { gift_plan: "growth", gift_until: inDays(40) })],
    ["a plan", async () => (await paid()).workspace], ["a plan bought in the trial", async () => (await paid("trial")).workspace],
    ["a plan that was cancelled", async () => { const { workspace } = await paid(); await cancelPlan(workspace); return workspace; }],
    ["a plan that was cancelled in the portal", async () => { const { workspace, sub } = await paid("trial"); stripe.portalCancel(sub.id); await refreshSubscription(workspace); return workspace; }],
    ["a gift that is larger than the plan", async () => { const { workspace } = await paid(); await sql("update frondsight.workspaces set gift_plan = 'scale' where id = $1", [workspace]); return workspace; }],
    ["an open payment", async () => { const { workspace, sub } = await paid(); stripe.card(sub.customer, "declined"); stripe.pass(32); await refreshSubscription(workspace); return workspace; }],
    ["a payment that never came", async () => { const { workspace, sub } = await paid(); stripe.card(sub.customer, "declined"); stripe.pass(32); await refreshSubscription(workspace); await sql("update frondsight.billing set past_due_since = now() - interval '15 days' where workspace_id = $1", [workspace]); return workspace; }],
    ["a plan that is over", async () => { const { workspace } = await paid(); await cancelPlan(workspace); stripe.pass(32); await refreshSubscription(workspace); return workspace; }],
    ["a suspension", async () => { const { workspace } = await paid(); await sql("update frondsight.workspaces set suspended_at = now() where id = $1", [workspace]); return workspace; }],
    ["a suspension, and an open payment", async () => { const { workspace, sub } = await paid(); stripe.card(sub.customer, "declined"); stripe.pass(32); await refreshSubscription(workspace); await sql("update frondsight.workspaces set suspended_at = now() where id = $1", [workspace]); return workspace; }],
  ];
  it.each(ways)("offers what works, and nothing else: %s", async (_, make) => {
    const workspace = await make(), { offers, steps } = await planView(workspace, "admin");
    for (const plan of plans) for (const interval of ["month", "year"] as const) {
      const offer = offers.find(offer => offer.plan === plan.id && offer.interval === interval), buys = await startCheckout(workspace, plan.id, interval, JO).then(() => true, () => false), changes = await previewChange(workspace, plan.id, interval).then(() => true, () => false);
      expect([plan.id, interval, buys ? "buy" : changes ? "change" : null]).toEqual([plan.id, interval, offer?.does ?? null]);
      // What stands on the card is what Stripe is told.
      const first = buys && stripe.sentTo(/^POST \/v1\/checkout\/sessions$/).at(-1)!.params.subscription_data.trial_end;
      if (buys) expect(offer!.note).toBe(first ? `Nothing is charged before ${on(Number(first))}.` : "The first payment is due at once.");
    }

    const subOf = async (id: string) => stripe.subscriptions.get((await row(id)).subscription_id!), said = async (id: string) => (await planView(id, "admin")).facts.join(" ");
    for (const { does } of steps) {
      if (does === "write") continue;
      const other = await make(), { asks } = (await planView(other, "admin")).steps.find(step => step.does === does)!, sub = await subOf(other);
      if (does === "portal") { expect(await openPortal(other)).toContain(`/portal/${sub.customer}`); expect(asks).toBeUndefined(); }
      if (does === "cancel") { await cancelPlan(other); expect(asks).toContain(`ends on ${on(sub.cancel_at)}`); expect(await said(other)).toContain(`The plan with 500,000 events was cancelled and ends on ${on(sub.cancel_at)}`); expect(sub.status).not.toBe("canceled"); }
      if (does === "keep") { await keepPlan(other); expect(sub.cancel_at).toBeNull(); expect(await said(other)).toMatch(new RegExp(`(renews|first payment is) on ${on(ends(sub))}`)); expect(asks).toContain(`on ${on(ends(sub))}.`); }
      if (does === "end") { await cancelPlan(other); expect(sub.status).toBe("canceled"); expect(invoices("open").filter(invoice => invoice.customer === sub.customer)).toEqual([]); expect(await said(other)).not.toMatch(/still open|did not come through/); }
    }
    // What is not offered does nothing, or is refused.
    const sub = await subOf(workspace), before = structuredClone(sub), can = steps.map(step => step.does);
    if (!can.includes("cancel") && !can.includes("end")) await cancelPlan(workspace);
    if (!can.includes("keep")) await keepPlan(workspace).catch(() => {});
    if (!can.includes("end")) await endSubscription(workspace).catch(() => {});
    if (!can.includes("portal")) await expect(openPortal(await make())).rejects.toThrow("Nothing was bought");
    expect(stripe.subscriptions.get(sub?.id)).toEqual(before);
  });
});

describe("what is paid, in words", () => {
  const on = (time: number) => date(time * 1000, "UTC"), euros = (cents: number) => `EUR ${cents % 100 ? (cents / 100).toFixed(2) : cents / 100}`;

  it("says what the plan costs, and what is paid next", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace);
    expect(await paymentsOf(workspace)).toEqual({ costs: "EUR 12 a month, without tax", next: `The next payment is EUR 15 on ${on(ends(sub))}, including EUR 3 of tax.`, waits: null });
    const early = await workspaceIn("trial"), other = await buy(early, "scale", "year");
    expect(await paymentsOf(early)).toEqual({ costs: "EUR 190 a year, without tax", next: `The first payment is EUR 237.50 on ${on(other.trial_end)}, including EUR 47.50 of tax.`, waits: null });
    // That is what is charged then.
    stripe.pass(15);
    expect(invoices("paid").at(-1)).toMatchObject({ customer: other.customer, amount_paid: 23_750 });
    // It asked, and changed nothing.
    expect(stripe.sentTo(/^(POST|DELETE)/).slice(-1)[0].path).toBe("/v1/invoices/create_preview");
  });

  it("says what was bought, and not what is sold today", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace), price = priceOf("growth");
    stripe.tax = 0;
    Object.assign(price, { unit_amount: 999, recurring: { ...price.recurring, interval_count: 3 } });
    expect(await paymentsOf(workspace)).toMatchObject({ costs: "EUR 9.99 every 3 months, without tax", next: `The next payment is EUR 9.99 on ${on(ends(sub))}.` });
    // Some currencies have no cents, and some have a thousand.
    for (const [currency, costs] of [["jpy", "JPY 999 every 3 months, without tax"], ["kwd", "KWD 0.999 every 3 months, without tax"]]) { price.currency = currency; expect((await paymentsOf(workspace))!.costs).toBe(costs); }
    // Whoever makes one in the Dashboard can put the tax into it, or leave that open.
    for (const [behavior, costs] of [["inclusive", "EUR 9.99 every 3 months, including tax"], ["unspecified", "EUR 9.99 every 3 months"]]) { Object.assign(price, { currency: "eur", tax_behavior: behavior }); expect((await paymentsOf(workspace))!.costs).toBe(costs); }
    price.unit_amount = null;
    expect((await paymentsOf(workspace))!.costs).toBeNull();
  });

  it("speaks of the currency that somebody pays in", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace, "starter");
    sub.presentment_details = { presentment_currency: "eur" };
    expect((await paymentsOf(workspace))!.next).toBe(`The next payment is EUR 6.25 on ${on(ends(sub))}, including EUR 1.25 of tax.`);
    sub.presentment_details = { presentment_currency: "usd" };
    expect((await paymentsOf(workspace))!.next).toBe(`The next payment is EUR 6.25 on ${on(ends(sub))}, including EUR 1.25 of tax. You pay in USD, and Stripe converts the amount when it charges you.`);
    expect(changeInWords(await previewChange(workspace, "growth", "month"), "growth", "month").at(-1)).toBe("You pay in USD, and Stripe converts the amount when it charges you.");
  });

  it("knows what is left over when a plan has ended, and that the next one uses it up", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace, "scale", "year");
    await changePlan(workspace, "starter", "month", await previewChange(workspace, "starter", "month"));
    await cancelPlan(workspace); stripe.pass(32); await refreshSubscription(workspace);
    const { balance } = stripe.customers.get(sub.customer);
    expect([sub.status, balance < -20_000]).toEqual(["canceled", true]);
    expect(await paymentsOf(workspace)).toEqual({ costs: null, next: `EUR ${(-balance / 100).toFixed(2)} of credit is left over. It counts towards your next plan.`, waits: null });
    const next = await buy(workspace);
    expect(stripe.invoices.get(next.latest_invoice)).toMatchObject({ status: "paid", total: 1_500, amount_due: 0, ending_balance: balance + 1_500 });
    // Somebody who began to buy and never did has nothing left, and neither has one who is gone at Stripe.
    const other = await workspaceIn("ended"); await startCheckout(other, "growth", "month", JO);
    expect(await paymentsOf(other)).toBeUndefined();
    // Above zero it is no credit: an amount that was too small to charge, for the next invoice.
    Object.assign(stripe.customers.get((await row(other)).customer_id!), { balance: 40, currency: "eur" });
    expect(await paymentsOf(other)).toBeUndefined();
    for (const traces of [true, false]) { stripe.deleteCustomer((await row(other)).customer_id!, traces); expect(await paymentsOf(other)).toBeUndefined(); }
  });

  it("names a payment that is open, and where to pay it", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace);
    await cancelPlan(workspace);
    expect(await paymentsOf(workspace)).toEqual({ costs: "EUR 12 a month, without tax", next: null, waits: null });
    await keepPlan(workspace);
    stripe.card(sub.customer, "declined"); stripe.pass(32);
    await refreshSubscription(workspace);
    const [open] = invoices("open");
    expect(await paymentsOf(workspace)).toEqual({ costs: "EUR 12 a month, without tax", next: null, waits: { text: "EUR 15 is still open.", address: open.hosted_invoice_url } });
    stripe.payInvoice(open.hosted_invoice_url);
    expect((await paymentsOf(workspace))!.waits).toBeNull();
    // Every invoice is open for a while before Stripe charges the card by itself. Nobody has to do anything about it.
    invoices().find(invoice => invoice.id === sub.latest_invoice).status = "open";
    expect([sub.status, (await paymentsOf(workspace))!.waits]).toEqual(["active", null]);
  });

  it("names a change that waits for its payment", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace, "starter");
    stripe.card(sub.customer, "confirm");
    const seen = await previewChange(workspace, "scale", "month"), address = await changePlan(workspace, "scale", "month", seen);
    expect(await paymentsOf(workspace)).toEqual({
      costs: "EUR 5 a month, without tax", next: `The next payment is EUR 6.25 on ${on(ends(sub))}, including EUR 1.25 of tax.`,
      waits: { address, text: `The change to 1,000,000 events a month waits for a payment of ${euros(seen.due)}. Until it is paid nothing changes, and after ${on(sub.pending_update.expires_at)} it is dropped.` },
    });
    stripe.payInvoice(address!);
    expect(await paymentsOf(workspace)).toMatchObject({ costs: "EUR 19 a month, without tax", waits: null });
  });

  it("tells the operator when the key is gone, and nobody else about it", async () => {
    const workspace = await workspaceIn("ended");
    await buy(workspace);
    await cancelPlan(workspace);
    delete process.env.BILLING_STRIPE_KEY;
    for (const press of [openPortal, keepPlan]) await expect(press(workspace)).rejects.toThrow("Stripe did not accept this. We have been told and look into it. Write to support@example.com if it stays like this.");
    expect(await notes()).toEqual(["Stripe refuses what a customer wants to do. BILLING_STRIPE_KEY is not set."]);
  });

  it("goes without it when Stripe is silent, and asks for nothing where nothing is paid", async () => {
    const workspace = await workspaceIn("ended");
    expect([await paymentsOf(workspace), await paymentsOf("nobody")]).toEqual([undefined, undefined]);
    const { id } = await buy(workspace);
    // A plan that is over costs nothing any more.
    stripe.giveUp(id);
    await refreshSubscription(workspace);
    expect(await paymentsOf(workspace)).toBeUndefined();
    await buy(workspace);
    fails(/create_preview/, { status: 500 }, { always: true });
    expect(await paymentsOf(workspace)).toBeUndefined();
    stripe.before = undefined; stripe.asked.length = 0;
    delete process.env.BILLING_STRIPE_KEY;
    expect(await paymentsOf(workspace)).toBeUndefined();
    expect(stripe.asked).toEqual([]);
  });

  it("says before a change what is charged now, and what it costs later", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace, "starter");
    stripe.pass(12);
    const larger = await previewChange(workspace, "scale", "month"), end = on(ends(sub));
    expect(changeInWords(larger, "scale", "month")).toEqual([`${euros(larger.due)} is charged now, including ${euros(larger.dueTax)} of tax. The unused part of your current plan is already taken off.`, `The plan with 1,000,000 events a month starts as soon as that is paid. From ${end} it costs EUR 23.75 a month, including EUR 4.75 of tax.`]);
    await changePlan(workspace, "scale", "month", larger);
    expect(invoices("paid").at(-1).amount_paid).toBe(larger.due);

    // Down again, which leaves credit, and that pays for a part of the year after.
    const smaller = await previewChange(workspace, "starter", "month"), credit = -smaller.due;
    expect(changeInWords(smaller, "starter", "month")).toEqual([`Nothing is charged now. ${euros(credit)} of what you have paid is left over, and the next payments use it up.`, `The plan with 100,000 events a month starts right away. From ${end} it costs EUR 6.25 a month, including EUR 1.25 of tax.`]);
    await changePlan(workspace, "starter", "month", smaller);
    expect((await paymentsOf(workspace))!.next).toBe(`The next payment is EUR 0 on ${end}, after EUR 6.25 of credit.`);
    const year = await previewChange(workspace, "starter", "year");
    expect(year.credit).toBe(credit);
    expect(changeInWords(year, "starter", "year")).toEqual([`${euros(year.due)} is charged now, after ${euros(credit)} of credit. The unused part of your current plan is already taken off.`, `The plan with 100,000 events a month starts as soon as that is paid. From ${on(later(seconds(), "year"))} it costs EUR 62.50 a year, including EUR 12.50 of tax.`]);
    await changePlan(workspace, "starter", "year", year);
    expect(invoices("paid").at(-1).amount_paid).toBe(year.due);
  });

  it("knows a change that costs nothing now", async () => {
    const early = await workspaceIn("trial"), sub = await buy(early, "starter");
    expect(changeInWords(await previewChange(early, "growth", "year"), "growth", "year")).toEqual(["Nothing is charged now.", `The plan with 500,000 events a month starts right away. From ${on(sub.trial_end)} it costs EUR 150 a year, including EUR 30 of tax.`]);
    // Credit from somewhere else, as when the operator was kind.
    const workspace = await workspaceIn("ended"), other = await buy(workspace, "starter");
    stripe.customers.get(other.customer).balance = -100_000;
    const seen = await previewChange(workspace, "growth", "month");
    expect(changeInWords(seen, "growth", "month")[0]).toBe(`Nothing is charged now, because ${euros(seen.credit)} of credit pays for it.`);
    await changePlan(workspace, "growth", "month", seen);
    expect(invoices("paid").at(-1)).toMatchObject({ total: seen.credit, amount_paid: 0 });
  });

  it("passes the warning on", async () => {
    const change: Change = { currency: "EUR", price: "price_1", due: 0, then: 500, from: null, prorationDate: 1, dueTax: 0, thenTax: 0, credit: 0, warning: "This month has a lot of events." };
    expect(changeInWords(change, "starter", "month")).toEqual(["Nothing is charged now.", "The plan with 100,000 events a month starts right away. After that it costs EUR 5 a month.", "This month has a lot of events."]);
  });
});

describe("coming back to the page", () => {
  it("asks Stripe when something may be new, and not otherwise", async () => {
    const workspace = await workspaceIn("ended"), asks = async (from?: unknown, id = workspace) => { stripe.asked.length = 0; await refreshForPage(id, from); return stripe.asked.length > 0; };
    expect([await asks(), await asks("stripe"), await asks("stripe", "nobody"), await asks("stripe", "3f0a3c1e-6a0b-4c5e-9c55-3a1f0c1d2e3f")]).toEqual([false, false, false, false]);
    const address = await startCheckout(workspace, "growth", "month", JO);
    expect(await asks()).toBe(true);
    const sub = stripe.pay(address);
    expect(await asks()).toBe(true);
    expect(await now(workspace)).toMatchObject({ state: "active", plan: "growth" });
    // Nothing is begun any more. Whatever else stands in the address of the page says nothing.
    expect([await asks(), await asks("email"), await asks(["stripe", "stripe"]), await asks("stripe")]).toEqual([false, false, false, true]);
    // The event about the next period got lost, or the one about the end, for which the operator has set a day by hand.
    for (const [period, cancel] of [["-1 hour", null], ["-1 hour", "40 days"], ["10 days", "-1 hour"]]) {
      await sql("update frondsight.billing set period_end = now() + $1::interval, cancel_at = now() + $2::interval", [period, cancel]);
      expect([await asks(), await asks()]).toEqual([true, false]);
      expect(await row(workspace)).toMatchObject({ period_end: at(ends(sub)), cancel_at: null });
    }
    // Nor is there anything new about a plan that is over, however often somebody looks.
    stripe.giveUp(sub.id); stripe.pass(40);
    await refreshSubscription(workspace);
    expect([(await row(workspace)).status, (await row(workspace)).period_end! < new Date(), await asks()]).toEqual(["canceled", true, false]);
  });

  it("opens whatever Stripe does, and takes the answer when it comes", async () => {
    const workspace = await workspaceIn("ended"), sub = stripe.pay(await startCheckout(workspace, "growth", "month", JO));
    fails(/subscriptions/, { status: 500 }, { always: true });
    await refreshForPage(workspace, "stripe");
    expect(await now(workspace)).toMatchObject({ state: "ended" });
    let answer = () => {};
    stripe.before = () => new Promise<void>(resolve => { answer = resolve; });
    const start = Date.now();
    await refreshForPage(workspace, "stripe");
    // It waits for five seconds, and never for as long as the question itself may take.
    expect(Date.now() - start).toBeGreaterThan(4_900); expect(Date.now() - start).toBeLessThan(15_000);
    expect(await now(workspace)).toMatchObject({ state: "ended" });
    stripe.before = undefined; answer();
    await until(async () => (await row(workspace)).status === "active");
    expect((await row(workspace)).subscription_id).toBe(sub.id);
  });

  it("does not let one member make us ask without end, or keep an admin from the invoices", async () => {
    const workspace = await workspaceIn("ended");
    await buy(workspace);
    stripe.asked.length = 0;
    const start = Date.now();
    for (let i = 0; i < 80; i++) await refreshForPage(workspace, "stripe");
    // Sixty at once, and then one more every two seconds.
    expect(stripe.asked.length).toBeGreaterThanOrEqual(60); expect(stripe.asked.length).toBeLessThanOrEqual(61 + (Date.now() - start) / 2_000);
    expect(await openPortal(workspace)).toContain("/portal/");
    // Admins have a limit too, and read about it.
    for (const press of [() => openPortal(workspace), () => previewChange(workspace, "scale", "month")]) {
      const refused = (await Promise.allSettled(Array.from({ length: 80 }, (): Promise<unknown> => press()))).filter(one => one.status === "rejected");
      expect(refused.length).toBeGreaterThan(15);
      expect(refused[0].reason.message).toBe("That was asked a lot of times just now. Wait a minute, then try again.");
    }
    // The page goes without the amounts then.
    expect((await Promise.all(Array.from({ length: 80 }, () => paymentsOf(workspace)))).filter(found => !found).length).toBeGreaterThan(15);
    // The next workspace has its own.
    const other = await workspaceIn("ended");
    await buy(other);
    expect(await openPortal(other)).toContain("/portal/");
  });
});
