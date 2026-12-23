import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { from, hostedOn, inDays, insert, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { alive, ends, FakeBilling, later, type Trouble } from "./fake-billing.ts";
import { POST } from "../app/api/billing/webhook/route.ts";
import { cancelPlan, changePlan, closeCheckout, endSubscription, keepPlan, openPortal, previewChange, refreshSubscription, repairSubscriptions, startCheckout } from "../lib/billing/billing.ts";
import { plans, type Interval, type PlanId } from "../lib/billing/plans.ts";
import { checkBilling, setUpBilling } from "../lib/billing/setup.ts";
import { standing, type BillingRow } from "../lib/workspace/standing.ts";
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
});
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
const until = async (fine: () => unknown) => { for (let i = 0; i < 200; i++) { if (await fine()) return; await pause(10); } throw new Error("That never happened."); };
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
    await expect(startCheckout(await with_("growth", null), "growth", "month", JO)).rejects.toThrow("has as much as this plan for free");
    expect((await buy(await with_("growth", inDays(-1)), "growth")).status).toBe("active");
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
      await expect(startCheckout(workspace, "growth", "month", JO)).rejects.toThrow("Growth cannot be chosen right now");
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
    // Stripe takes its time, so the others come while the first one is still at it.
    stripe.before = () => pause(150);
    const results = await Promise.allSettled(["starter", "growth", "scale"].map(plan => startCheckout(workspace, plan as PlanId, "month", JO)));
    expect(results.map(result => result.status).sort()).toEqual(["fulfilled", "rejected", "rejected"]);
    for (const result of results) if (result.status === "rejected") expect(result.reason.message).toMatch(BUSY);
    expect([...stripe.sessions.values()].filter(session => session.status === "open")).toHaveLength(1);
    expect(stripe.customers.size).toBe(1);
    // It is over as soon as the first is done.
    stripe.before = undefined;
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
    const open = another(sub, { status: "past_due" });
    expect(await counted()).toBe(open.id);
    expect(await notes()).toEqual([]);
    const second = another(sub, { status: "active", created: seconds() - 20 });
    expect(await counted()).toBe(second.id);
    const first = another(sub, { status: "trialing", created: seconds() - 30 });
    expect(await counted()).toBe(first.id);
    expect(await notes()).toEqual([`Workspace ${workspace} has more than one subscription at Stripe. ${first.id} counts. Cancel and refund ${[open.id, second.id].sort().join(" and ")}, customer ${sub.customer}.`]);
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
    let first = true;
    stripe.after = async ({ path }) => { if (path === "/v1/subscriptions" && first) { first = false; await pause(400); } };
    const late = refreshSubscription(workspace);
    await until(() => !first);
    stripe.giveUp(sub.id);
    await refreshSubscription(workspace);
    expect((await row(workspace)).status).toBe("canceled");
    const { checked_at } = await row(workspace);
    await late;
    expect(await row(workspace)).toMatchObject({ status: "canceled", checked_at });
  });

  it("keeps no connection to the database while Stripe thinks", async () => {
    const all = await Promise.all(Array.from({ length: 25 }, () => bought()));
    stripe.before = () => pause(500);
    const asked = Promise.all(all.map(({ workspace }) => refreshSubscription(workspace)));
    await pause(150);
    const start = Date.now();
    await Promise.all(Array.from({ length: 20 }, () => sql("select 1")));
    expect(Date.now() - start).toBeLessThan(200);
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
    stripe.subscriptions.delete(other.sub.id);
    await refreshSubscription(other.workspace);
    expect(await row(other.workspace)).toMatchObject({ status: "canceled", subscription_id: other.sub.id, plan: "growth", events: 500_000 });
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
    const first = await since();
    expect(Math.abs(first!.getTime() - Date.now())).toBeLessThan(5_000);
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
    expect((await notes()).at(-1)).toMatch(/^The plan of invoice in_\d+ is over, but Stripe does not void it\. Do it by hand, or it can still be paid\./);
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
    expect(seen).toEqual({ price: priceOf("growth").id, due: settled(sub, "starter", "growth", {}, seen.prorationDate), then: 1_500, from: at(end), prorationDate: expect.any(Number), dueTax: expect.any(Number), thenTax: 300, warning: undefined });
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
    expect(Math.abs(seen.from!.getTime() / 1000 - year)).toBeLessThan(5);
    expect(await changePlan(workspace, "growth", "year", seen)).toBeUndefined();
    expect(stripe.sentTo(/^POST \/v1\/subscriptions/)[0].params).toMatchObject({ billing_cycle_anchor: { type: "now" } });
    expect(invoices("paid").at(-1).amount_paid).toBe(seen.due);
    expect(await row(workspace)).toMatchObject({ plan: "growth", interval: "year", period_end: at(ends(sub)) });
    expect(Math.abs(ends(sub) - year)).toBeLessThan(5);
    stripe.pass(100);
    const back = await previewChange(workspace, "starter", "month");
    expect(back).toMatchObject({ due: settled(sub, "growth", "starter", { old: "year", next: "month" }, back.prorationDate), then: 625 });
    expect(back.due).toBeLessThan(-9_000);
    expect(Math.abs(back.from!.getTime() / 1000 - later(seconds(), "month"))).toBeLessThan(5);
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

  it("counts what somebody saw, and nothing else", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace, "scale");
    stripe.pass(20);
    const seen = await previewChange(workspace, "starter", "month"), old = "The amounts have changed since you looked at them", start = sub.items.data[0].current_period_start;
    // Whoever sends the first day of the period would get the whole month back that they have used.
    for (const change of [{ prorationDate: start }, { prorationDate: start - 1 }, { prorationDate: seconds() - 3_700 }, { prorationDate: seconds() + 3_700 }, { prorationDate: NaN }, { prorationDate: undefined }, { prorationDate: `${seen.prorationDate}` }, { price: priceOf("growth").id }, { price: undefined }, { due: seen.due - 1 }, { due: "0" }])
      await expect(changePlan(workspace, "starter", "month", { ...seen, ...change } as any)).rejects.toThrow(old);
    for (const nothing of [undefined, null, {}]) await expect(changePlan(workspace, "starter", "month", nothing as any)).rejects.toThrow(old);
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
    // From Starter it cost something, and from Scale there would be credit.
    await expect(changePlan(workspace, "growth", "month", seen)).rejects.toThrow("The amounts have changed since you looked at them");
    expect([sub.items.data[0].price, invoices().length]).toEqual([priceOf("scale").id, 2]);
  });

  it("is done once when somebody presses twice, and when two admins press at the same time", async () => {
    const workspace = await workspaceIn("ended");
    await buy(workspace, "starter");
    const seen = await previewChange(workspace, "growth", "month"), press = () => changePlan(workspace, "growth", "month", seen);
    stripe.before = () => pause(80);
    const results = await Promise.allSettled([press(), press(), press()]);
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

  it("warns when the events of this month do not fit", async () => {
    const workspace = await workspaceIn("ended"), today = new Date().toISOString().slice(0, 10), next = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1)));
    await buy(workspace, "growth");
    const warning = async (events: number, plan: PlanId = "starter") => { await sql("insert into frondsight.usage as u (workspace_id, day, events) values ($1, $2, $3) on conflict (workspace_id, day) do update set events = excluded.events", [workspace, today, events]); return (await previewChange(workspace, plan, "month")).warning; };
    expect(await warning(100_000)).toBeUndefined();
    expect(await warning(212_345)).toBe(`This month has 212,345 events so far, and Starter includes 100,000. Events are taken in up to 300,000, and then again from ${next}.`);
    expect(await warning(300_000)).toBe(`This month has 300,000 events so far, and Starter includes 100,000. Nothing more is taken in until ${next}.`);
    expect(await warning(300_000, "scale")).toBeUndefined();
    // Lifted, or with a gift that holds more, it fits.
    await sql("update frondsight.workspaces set lifted_until = now() + interval '1 day'");
    expect(await warning(300_000)).toContain("up to 1,000,000");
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
    const workspace = await workspaceIn("ended"), sub = await buy(workspace), more = { ...structuredClone(sub), id: "sub_more" }, begun = { ...structuredClone(sub), id: "sub_begun", status: "incomplete" };
    for (const other of [more, begun]) stripe.subscriptions.set(other.id, other);
    await expect(endSubscription(workspace)).rejects.toThrow("The payment has come through");
    await sql("update frondsight.workspaces set closed_at = now()");
    await endSubscription(workspace);
    expect([sub, more, begun].map(({ status }) => status)).toEqual(["canceled", "canceled", "canceled"]);
    await endSubscription(workspace);
    expect(stripe.sentTo(/^DELETE/)).toHaveLength(3);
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
    stripe.after = async ({ method, path }) => { if (method === "POST" && path === `/v1/subscriptions/${sub.id}`) { stripe.after = undefined; expect((await deliver(stripe.last("customer.subscription.updated"))).status).toBe(200); expect((await row(workspace)).plan).toBe("growth"); await pause(300); } };
    expect(await changePlan(workspace, "growth", "month", seen)).toBeUndefined();
    expect(await row(workspace)).toMatchObject({ plan: "growth", events: 500_000 });
    // An event that takes ten seconds: Stripe answers late, and the plan can be changed in the meantime.
    let slow = true;
    stripe.before = async ({ method, path }) => { if (slow && method === "GET" && path === "/v1/subscriptions") { slow = false; await pause(1_500); } };
    const event = deliver(stripe.last("customer.subscription.updated"));
    await until(() => !slow);
    const start = Date.now();
    expect(await changePlan(workspace, "scale", "month", await previewChange(workspace, "scale", "month"))).toBeUndefined();
    expect(Date.now() - start).toBeLessThan(1_000);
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
  });

  it("does not stop at one customer who makes trouble, and not start over when nothing works", async () => {
    const all = []; for (let i = 0; i < 12; i++) all.push(await workspaceIn("active", {}, { customer_id: `cus_old_${i}`, subscription_id: null, checked_at: inDays(-3 + i / 100) }));
    for (let i = 0; i < 12; i++) stripe.customers.set(`cus_old_${i}`, { id: `cus_old_${i}`, balance: 0 });
    stripe.before = ({ params }) => (params.customer === "cus_old_0" ? { status: 500 } : undefined);
    await repairSubscriptions(new Date());
    expect((await sql("select 1 from frondsight.billing where status = 'active'")).length).toBe(1);
    expect((await row(all[0])).status).toBe("active");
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
    ...plans.flatMap(plan => [`Product FrondSight ${plan.name}: right.`, `Price frondsight_${plan.id}_month: right.`, `Price frondsight_${plan.id}_year: right.`]),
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
    expect(made[0].map(({ id, name, tax_code }: any) => [id, name, tax_code])).toEqual(plans.map(plan => [`frondsight_${plan.id}`, `FrondSight ${plan.name}`, "txcd_10103001"]));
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
      [() => { product.name = "Big"; product.tax_code = null; }, "Product FrondSight Scale: name is Big and not FrondSight Scale, tax_code is missing and not txcd_10103001."],
      [() => { product.active = false; }, "Product FrondSight Scale: active is false and not true."],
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
    expect((await run(setUpBilling)).error).toBe("BILLING_STRIPE_KEY is not set.");
  });

  it("shows whether anybody could buy", async () => {
    stripe.managed = false;
    const { said, error } = await run(checkBilling);
    expect([wrongLines(said)[0], error]).toEqual(["Checkout with BILLING_TAX=managed: nobody can buy anything. POST /v1/checkout/sessions was refused with 400: Managed Payments is not enabled for this account.", expect.stringContaining("1 thing is not right")]);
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
    expect(found.said.join()).not.toContain("whsec_");
    process.env.BILLING_STRIPE_WEBHOOK_SECRET = "whsec_fake";
    stripe.endpoints.set("we_second", { ...structuredClone([...stripe.endpoints.values()][0]), id: "we_second" });
    expect(wrongLines((await run(checkBilling)).said)[0]).toContain("there are 2 with this address, and each has a secret of its own");
    for (const url of ["http://localhost:3000", "https://localhost", "https://127.0.0.1:4150", "https://stats.localhost", "http://stats.example.com"]) {
      process.env.PUBLIC_URL = url;
      expect((await run(setUpBilling)).said).toContain(`Webhook endpoint: Stripe cannot reach ${url}. To try it on your own computer, run \`stripe listen --forward-to ${url}/api/billing/webhook\` and set BILLING_STRIPE_WEBHOOK_SECRET to the secret it shows.`);
    }
    delete process.env.PUBLIC_URL;
    expect((await run(setUpBilling)).error).toBe("Set PUBLIC_URL first. Stripe has to know where this service is.");
  });

  it("asks about every plan, and finds who is missing here", async () => {
    const workspace = await workspaceIn("ended"), sub = await buy(workspace), lost = await workspaceIn("ended"), paid = await buy(lost, "scale"), unknown = await workspaceIn("active");
    stripe.giveUp(sub.id);
    await sql("delete from frondsight.billing where workspace_id = $1", [lost]);
    const stray = { ...structuredClone(paid), id: "sub_stray", customer: "cus_stray", metadata: { workspace: "3f0a3c1e-6a0b-4c5e-9c55-3a1f0c1d2e3f" } }, begun = { ...structuredClone(stray), id: "sub_begun", status: "incomplete" }, theirs = { ...structuredClone(stray), id: "sub_theirs", metadata: {} };
    for (const other of [stray, begun, theirs]) stripe.subscriptions.set(other.id, other);
    const { said, error } = await run(checkBilling);
    expect(wrongLines(said)).toEqual([
      "Plans: asked about 2 workspaces.",
      "Subscription sub_stray of customer cus_stray runs for workspace 3f0a3c1e-6a0b-4c5e-9c55-3a1f0c1d2e3f, which is not here or pays for another one. Cancel and refund it, or find out whose it is.",
      `Subscription ${paid.id} of customer ${paid.customer} was missing here. It belongs to workspace ${lost} again.`,
    ]);
    expect(error).toContain("1 thing is not right");
    expect([(await row(workspace)).status, (await row(lost)).plan, (await row(unknown)).status]).toEqual(["canceled", "scale", "active"]);
    // One that cannot be asked about does not keep the others from it.
    stripe.before = ({ params }) => (params.customer === paid.customer ? { status: 500 } : undefined);
    const again = await run(checkBilling);
    expect([again.said.filter(line => line.includes("could not be checked")).length, again.said.filter(line => line === "Plans: asked about 2 workspaces.").length]).toEqual([1, 1]);
  });

  it("stops when Stripe is silent, and says that", async () => {
    stripe.before = () => "lost";
    expect((await run(checkBilling)).error).toMatch(/^POST \/v1\/.* got no answer: /);
  });
});
