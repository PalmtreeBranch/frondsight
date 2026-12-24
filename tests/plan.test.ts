/** The plan of a workspace as its people see and change it: every action, the tab and the banner in every state, and the ways to Stripe and back. */
import { signedIn, type Browser } from "./signed-in.ts";
import { hostedOn, makeMember, makeSite, reset, stop, workspaceIn } from "./helpers.ts";
import { createElement, type ComponentType, type ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeBilling } from "./fake-billing.ts";
import { askChange, goToCheckout, goToPortal, resumePlan, stopPlan, switchPlan } from "../app/actions/plan.ts";
import SiteLayout from "../app/[site]/layout.tsx";
import WorkspacePage from "../app/workspace/[id]/page.tsx";
import { Providers } from "../components/app/providers.tsx";
import { refreshForPage, refreshSubscription, startCheckout } from "../lib/billing/billing.ts";
import { planBanner, planView } from "../lib/billing/plan-view.ts";
import type { Interval, PlanId } from "../lib/billing/plans.ts";
import { setUpBilling } from "../lib/billing/setup.ts";
import { supportEmail } from "../lib/operator.ts";

// The frame has menus of its own. Here only the page counts that stands in it.
vi.mock("@/components/arc-pro/screen-shell/screen-shell", () => ({ ScreenShell: ({ children }: { children: ReactNode }) => children, useScreenShell: () => ({ collapsed: false, compact: false, closeSidebar() {} }) }));

let stripe: FakeBilling, off = () => {};
beforeAll(async () => { stripe = new FakeBilling(); off = hostedOn({ BILLING_STRIPE_ADDRESS: await stripe.start() }); await reset(); await setUpBilling(() => {}); });
beforeEach(reset);
afterEach(() => { stripe.before = undefined; vi.restoreAllMocks(); });
afterAll(async () => { off(); await stripe.stop(); await stop(); });

describe("the actions", () => {
  it("go the whole way of a plan, beginning while the reports are closed", async () => {
    const id = await workspaceIn("ended"), ann = await signedIn(await makeMember("ann@example.com", "admin", id)), steps = async () => (await planView(id, "admin")).steps.map(step => step.does);
    const { ok, address } = await ann.run(() => goToCheckout(id.toUpperCase(), "growth", "month")); expect(ok).toBe(true); expect(address).toMatch(/\/pay\/cs_/);
    // Whoever pays is the one who pressed.
    expect(stripe.sentTo(/POST \/v1\/customers/).at(-1)!.params.email ?? stripe.sentTo(/POST \/v1\/checkout/).at(-1)!.params.customer_email).toBe("ann@example.com");
    const sub = stripe.pay(address); await refreshForPage(id, "stripe"); expect((await planView(id, "admin")).title).toBe("500,000 events a month");

    const { change, lines } = await ann.run(() => askChange(id, "scale", "month")); expect(lines).toHaveLength(2); expect(lines[0]).toMatch(/^EUR [\d.]+ is charged now/); expect(lines[1]).toMatch(/^The plan with 1,000,000 events a month starts/);
    // It comes back from a browser. With another amount it is no longer what was seen.
    expect(await ann.run(() => switchPlan(id, "scale", "month", { ...change, due: 1 }))).toEqual({ ok: false, error: "The amounts have changed since you looked at them. Look at the change once more." });
    expect(await ann.run(() => switchPlan(id, "scale", "month", structuredClone(change)))).toEqual({ ok: true, address: undefined }); expect((await planView(id, "admin")).title).toBe("1,000,000 events a month");

    expect(await steps()).toEqual(["cancel", "portal"]); expect(await ann.run(() => stopPlan(id))).toEqual({ ok: true }); expect(await steps()).toEqual(["keep", "portal"]);
    expect(await ann.run(() => resumePlan(id))).toEqual({ ok: true }); expect(await steps()).toEqual(["cancel", "portal"]); expect(sub.status).toBe("active");
    expect((await ann.run(() => goToPortal(id))).address).toMatch(/\/portal\/cus_/);
  });
  it("lead to the bank when a payment needs that, and change nothing before it is paid", async () => {
    const id = await workspaceIn("ended"), ann = await signedIn(await makeMember("ann@example.com", "admin", id)), { customer } = stripe.pay((await ann.run(() => goToCheckout(id, "starter", "month"))).address); await refreshForPage(id, "stripe");
    stripe.card(customer, "confirm"); const { change } = await ann.run(() => askChange(id, "scale", "year")), { ok, address } = await ann.run(() => switchPlan(id, "scale", "year", change));
    expect(ok).toBe(true); expect(address).toMatch(/\/invoice\/in_/); expect((await planView(id, "admin")).title).toBe("100,000 events a month");
    stripe.payInvoice(address); await refreshForPage(id, "stripe"); expect((await planView(id, "admin")).title).toBe("1,000,000 events a month");
  });
  it("answer nonsense in a sentence", async () => {
    const id = await workspaceIn("active"), ann = await signedIn(await makeMember("ann@example.com", "admin", id)), junk = [null, undefined, "", "x", 7, {}, []] as any[];
    for (const plan of junk) for (const act of [goToCheckout, askChange, switchPlan] as ((...given: any[]) => unknown)[]) for (const given of [[plan, "month"], ["growth", plan]]) expect(await ann.run(() => act(id, ...given, plan))).toEqual({ ok: false, error: "Choose one of the plans, by month or by year." });
  });
});

/** A page as it stands in the root layout. */
const show = (who: Browser, Page: unknown, params: Record<string, string>, query: Record<string, string> = {}): Promise<string> =>
  who.show(props => createElement(Providers, { service: { hosted: true, support: supportEmail()! }, children: createElement(Page as ComponentType<any>, props) }), params, query);
/** The tab without the tabs above it and the line below it. */
const tab = async (who: Browser, id: string, query: Record<string, string> = {}) => (await show(who, WorkspacePage, { id }, { tab: "plan", ...query })).split(/data-value="people".*?<\/button>(?:<button[^>]*data-value="(?:keys|data)".*?<\/button>)*|<p[^>]*>Something does not work/s)[1];
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/ ([.,])/g, "$1").trim();
/** Everything that can be pressed or followed. */
const pressable = (html: string) => [...html.matchAll(/<(button|a) .*?<\/\1>/gs)].map(([found]) => /^<[^>]* aria-label="([^"]*)"/.exec(found)?.[1] ?? words(found));

/** A plan that was bought and paid for, as it is known here afterwards. */
async function bought(plan: PlanId = "growth", interval: Interval = "month") {
  const id = await workspaceIn("ended"), sub = stripe.pay(await startCheckout(id, plan, interval, "ann@example.com")); await refreshSubscription(id);
  /** Something happens at Stripe, and we hear of it. */
  const meet = async (happens: () => unknown) => { await happens(); await refreshSubscription(id); };
  /** Another price than the one that is sold today. */
  const price = (change: Record<string, unknown>) => { const old = { ...stripe.prices.get(sub.items.data[0].price), id: `price_old_${sub.id}`, lookup_key: null, ...change }; stripe.prices.set(old.id, old); sub.items.data[0].price = old.id; };
  return { id, sub, meet, price };
}
const people = async (id: string) => ({ ann: await signedIn(await makeMember("ann@example.com", "admin", id)), vic: await signedIn(await makeMember("vic@example.com", "viewer", id)) });
/** Three sizes have a price already and are not sold yet. */
const EVERY = ["By the month", "By the year"], LATER = ["Write to us", "Write to us", "Write to us"], CHOOSE = [...EVERY, "Choose 100,000 events a month", "Choose 500,000 events a month", "Choose 1,000,000 events a month", ...LATER];
/** How a workspace can stand, and what an admin can do then, in the order of the page. */
const PLACES: [string, () => Promise<string>, string[]][] = [
  ["open", () => workspaceIn("open"), []],
  ["trial", () => workspaceIn("trial"), CHOOSE],
  ["ended", () => workspaceIn("ended"), CHOOSE],
  ["new", () => workspaceIn("new"), CHOOSE],
  ["suspended", () => workspaceIn("suspended"), ["Write to support@example.com"]],
  ["active", async () => (await bought()).id, ["Cancel the plan", "Invoices and payment", ...EVERY, "Change to 100,000 events a month", "Change to 1,000,000 events a month", ...LATER]],
  ["cancelled", async () => { const { id, sub, meet } = await bought(); await meet(() => stripe.portalCancel(sub.id)); return id; }, ["Keep the plan", "Invoices and payment", ...EVERY, ...LATER]],
  ["past due", async () => { const { id, sub, meet } = await bought(); await meet(() => { stripe.card(sub.customer, "declined"); stripe.pass(31, sub.customer); }); return id; }, ["Pay", "Pay or change the card", "End the plan now"]],
  // No line is the one of this workspace then, and all three are something else than what there is.
  ["a size made by hand", async () => { const { id, price, meet } = await bought(); await meet(() => price({ unit_amount: 900, metadata: { plan: "growth", interval: "month", events: "750000" } })); return id; }, ["Cancel the plan", "Invoices and payment", ...EVERY, "Change to 100,000 events a month", "Change to 500,000 events a month", "Change to 1,000,000 events a month", ...LATER]],
];

describe("the tab", () => {
  it("offers an admin what can be done, in every state, and tells everybody else whom to ask", async () => {
    for (const [name, make, can] of PLACES) {
      const id = await make(), { ann, vic } = await people(id); expect(pressable(await tab(ann, id)), name).toEqual(can);
      // Nor do they read what is paid, or the address where it is.
      const read = await tab(vic, id); expect(pressable(read), name).toEqual(name === "open" ? [] : ["ann@example.com"]); expect(read, name).not.toMatch(/EUR|127\.0\.0\.1/); expect(words(read), name).toContain((await planView(id, "viewer")).title);
    }
  });
  it("says what is paid as Stripe has it, and does without while Stripe is silent", async () => {
    const { id, sub, price } = await bought(), { ann } = await people(id), line = (costs: string) => `500,000 ${costs} a month Your plan`; price({ unit_amount: 900 });
    const said = words(await tab(ann, id)); expect(said).toMatch(/EUR 9 a month, without tax\. The next payment is EUR 11\.25 on /); expect(said).toContain(line("EUR 9"));
    // A change that waits for the bank comes before everything else, with the page where it is paid.
    stripe.card(sub.customer, "confirm"); const { change } = await ann.run(() => askChange(id, "scale", "month")), { address } = await ann.run(() => switchPlan(id, "scale", "month", change)), waits = await tab(ann, id);
    expect(words(waits)).toMatch(/^The change to 1,000,000 events a month waits for a payment of EUR [\d.]+\. Until it is paid nothing changes/); expect(waits).toContain(`href="${address}"`); expect(pressable(waits)[0]).toBe("Pay");
    vi.spyOn(console, "error").mockImplementation(() => {}); stripe.before = () => "lost";
    const silent = words(await tab(ann, id)); expect(silent).toMatch(/^500,000 events a month The plan with 500,000 events is paid by the month\./); expect(silent).toContain(line("EUR 12")); expect(silent).not.toMatch(/next payment|waits/);
  });
  it("begins with the prices that somebody pays by", async () => {
    const { id } = await bought("growth", "year"), said = words(await tab((await people(id)).ann, id)); expect(said).toContain("100,000 EUR 50 a year"); expect(said).toContain("500,000 EUR 120 a year Your plan"); expect(said).toContain("10,000,000 EUR 990 a year Write to us"); expect(said).not.toContain("EUR 5 a month");
  });
  it("knows what was paid when somebody comes back, before Stripe has told us", async () => {
    const id = await workspaceIn("ended"), { ann } = await people(id), { address } = await ann.run(() => goToCheckout(id, "growth", "month"));
    // With the back button, so nothing is paid.
    const begun = await tab(ann, id); expect(words(begun)).toContain("A purchase was begun, and no payment has arrived yet."); expect(pressable(begun)).toEqual(CHOOSE);
    stripe.pay(address); expect(words(await tab(ann, id, { from: "stripe" }))).toMatch(/^500,000 events a month The plan with 500,000 events is paid by the month\./);
  });
});

describe("the banner", () => {
  it("stands above every page but the tab that says the same, and leads there", async () => {
    for (const [name, make] of PLACES) {
      const id = await make(), { ann, vic } = await people(id), site = await makeSite(`s${id.slice(0, 8)}`, { workspace_id: id }), here = `href="/workspace/${id}?tab=plan"`;
      const around = async (who: Browser) => (await show(who, SiteLayout, { site: site.id })).replace(/^.*?Skip to the report<\/a>/s, ""), told = await planBanner(id, "admin"), above = await around(ann), read = await around(vic);
      expect(["trial", "ended", "new", "suspended", "past due"].includes(name), name).toBe(!!told);
      expect(words(above), name).toBe(told ? `${told.text} ${told.step!.label}` : ""); expect(above.includes("_warning_"), name).toBe(told?.urgent ?? false); if (told) expect(above, name).toContain(name === "suspended" ? 'href="mailto:support@example.com"' : here);
      // Whoever cannot take that step has nothing to press.
      expect(words(read), name).toBe(told ? `${(await planBanner(id, "viewer"))!.text} Ask ann@example.com.` : ""); expect(pressable(read), name).toEqual(told ? ["ann@example.com"] : []);
      const page = (at: string) => show(ann, WorkspacePage, { id }, { tab: at }); expect((await page("people")).includes(told?.text.split(/(?<=\.) /)[0] ?? here), name).toBe(!!told); expect(await page("plan"), name).not.toContain(here);
    }
  });
});
