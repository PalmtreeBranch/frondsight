/** The plan of a workspace as its people see and change it: every action, the tab and the banner in every state, and the ways to Stripe and back. */
import { signedIn, type Browser } from "./signed-in.ts";
import { hostedOn, inDays, makeMember, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeBilling } from "./fake-billing.ts";
import { askChange, goToCheckout, goToPortal, resumePlan, stopPlan, switchPlan } from "../app/actions/plan.ts";
import { refreshForPage } from "../lib/billing/billing.ts";
import { planView } from "../lib/billing/plan-view.ts";
import { setUpBilling } from "../lib/billing/setup.ts";

let stripe: FakeBilling, off = () => {};
beforeAll(async () => { stripe = new FakeBilling(); off = hostedOn({ BILLING_STRIPE_ADDRESS: await stripe.start() }); await reset(); await setUpBilling(() => {}); });
beforeEach(reset);
afterAll(async () => { off(); await stripe.stop(); await stop(); });

describe("the actions", () => {
  it("go the whole way of a plan, beginning while the reports are closed", async () => {
    const id = await workspaceIn("ended"), ann = await signedIn(await makeMember("ann@example.com", "admin", id)), steps = async () => (await planView(id, "admin")).steps.map(step => step.does);
    const { ok, address } = await ann.run(() => goToCheckout(id.toUpperCase(), "growth", "month")); expect(ok).toBe(true); expect(address).toMatch(/\/pay\/cs_/);
    // Whoever pays is the one who pressed.
    expect(stripe.sentTo(/POST \/v1\/customers/).at(-1)!.params.email ?? stripe.sentTo(/POST \/v1\/checkout/).at(-1)!.params.customer_email).toBe("ann@example.com");
    const sub = stripe.pay(address); await refreshForPage(id, "stripe"); expect((await planView(id, "admin")).title).toBe("Growth");

    const { change, lines } = await ann.run(() => askChange(id, "scale", "month")); expect(lines).toHaveLength(2); expect(lines[0]).toMatch(/^EUR [\d.]+ is charged now/); expect(lines[1]).toMatch(/^Scale starts/);
    // It comes back from a browser. With another amount it is no longer what was seen.
    expect(await ann.run(() => switchPlan(id, "scale", "month", { ...change, due: 1 }))).toEqual({ ok: false, error: "The amounts have changed since you looked at them. Look at the change once more." });
    expect(await ann.run(() => switchPlan(id, "scale", "month", structuredClone(change)))).toEqual({ ok: true, address: undefined }); expect((await planView(id, "admin")).title).toBe("Scale");

    expect(await steps()).toEqual(["cancel", "portal"]); expect(await ann.run(() => stopPlan(id))).toEqual({ ok: true }); expect(await steps()).toEqual(["keep", "portal"]);
    expect(await ann.run(() => resumePlan(id))).toEqual({ ok: true }); expect(await steps()).toEqual(["cancel", "portal"]); expect(sub.status).toBe("active");
    expect((await ann.run(() => goToPortal(id))).address).toMatch(/\/portal\/cus_/);
  });
  it("lead to the bank when a payment needs that, and change nothing before it is paid", async () => {
    const id = await workspaceIn("ended"), ann = await signedIn(await makeMember("ann@example.com", "admin", id)), { customer } = stripe.pay((await ann.run(() => goToCheckout(id, "starter", "month"))).address); await refreshForPage(id, "stripe");
    stripe.card(customer, "confirm"); const { change } = await ann.run(() => askChange(id, "scale", "year")), { ok, address } = await ann.run(() => switchPlan(id, "scale", "year", change));
    expect(ok).toBe(true); expect(address).toMatch(/\/invoice\/in_/); expect((await planView(id, "admin")).title).toBe("Starter");
    stripe.payInvoice(address); await refreshForPage(id, "stripe"); expect((await planView(id, "admin")).title).toBe("Scale");
  });
  it("answer nonsense in a sentence", async () => {
    const id = await workspaceIn("active"), ann = await signedIn(await makeMember("ann@example.com", "admin", id)), junk = [null, undefined, "", "x", 7, {}, []] as any[];
    for (const plan of junk) for (const act of [goToCheckout, askChange, switchPlan] as ((...given: any[]) => unknown)[]) for (const given of [[plan, "month"], ["growth", plan]]) expect(await ann.run(() => act(id, ...given, plan))).toEqual({ ok: false, error: "Choose one of the plans, by month or by year." });
  });
});
