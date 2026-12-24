import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Site } from "../lib/core/sites.ts";
import { recordBrowserHit } from "../lib/ingest/record.ts";
import { save } from "../lib/payments/keep.ts";
import type { Other, Payment, Told } from "../lib/payments/types.ts";
import { withoutVisit, type Without } from "../lib/payments/without.ts";
import { withoutWords } from "../lib/payments/words.ts";
import { paymentStatus } from "../lib/reports/payments.ts";
import { reportByName } from "../lib/reports/registry.ts";
import { stripeClient } from "../lib/stripe/client.ts";
import { connectStripe } from "../lib/stripe/connect.ts";
import { recordStripe } from "../lib/stripe/record.ts";
import { readStripe } from "../lib/stripe/run.ts";
import { customer, event, FakeStripe, invoice, price, session, subscription } from "./fake-stripe.ts";
import { from, hostedOn, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { expectCounted } from "./recount.ts";

/* Of which purchases nobody knows the visit, and why. The settings tell somebody what to do about it, so a wrong reason would send them the wrong way. */

const NOW = new Date("2026-12-22T12:00:00Z"), KEY = "rk_live_working1234567890", DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY), iso = (days: number) => ago(days).toISOString(), quick = (key: string) => stripeClient(key, async () => {});
let shop: FakeStripe, site: Site, workspace: string, off: () => void;
beforeEach(async () => {
  await reset(); vi.useFakeTimers({ toFake: ["Date"], now: NOW }); off = hostedOn(); shop = new FakeStripe(); process.env.STRIPE_API_URL = await shop.start();
  workspace = await workspaceIn("active", { created_at: ago(400), trial_ends_at: ago(386) }); site = await makeSite("s1", { currency: "SEK", workspace_id: workspace });
});
afterEach(async () => { try { await expectCounted(workspace); } finally { vi.useRealTimers(); await shop.stop(); off(); delete process.env.STRIPE_API_URL; } });
afterAll(stop);

/** Somebody came to the site so many days ago. Gives back how the script calls that visit. */
async function came(days: number, more = {}) { const k = randomUUID(); vi.setSystemTime(ago(days)); await recordBrowserHit(site, { n: "$pageview", u: "https://shop.example/", k, ...more }, from("9.9.9.9"), ago(days)); vi.setSystemTime(NOW); return `fs_visit_${k}`; }
/** So many of one kind, and how many of them came before the first that carried a visit, once there was one. */
const part = (count: number, before: number | null = null) => ({ count, before }), NONE: Without = { purchases: 0, alone: 0, links: part(0), marks: part(0), rest: part(0), lost: 0, since: null };
const LINK = "plink_1Abc", sold = (days: number, more = {}) => shop.add("/v1/checkout/sessions", session(iso(days), { amount_total: 4900, payment_intent: `pi_${randomUUID().replaceAll("-", "")}`, ...more }));
/** A subscription that somebody took through the checkout, with its first bill and so many after that. */
function took(days: number, more: any = {}, months = 0, plan: any = {}) {
  const who = shop.add("/v1/customers", customer(iso(days))), of = price(4900), sub = shop.add("/v1/subscriptions", subscription(who, [[of]], iso(days), plan)), bills = Array.from({ length: months + 1 }, (_, month) => shop.add("/v1/invoices", invoice(sub, [{ amount: 4900, from: iso(days - month * 30), to: iso(days - 30 - month * 30), price: of }], { billing_reason: month ? "subscription_cycle" : "subscription_create" })));
  return { sub, bills, session: shop.add("/v1/checkout/sessions", session(iso(days), { amount_total: 4900, mode: "subscription", subscription: sub.id, invoice: bills[0].id, customer: who.id, ...more })) };
}
const read = async () => { await connectStripe("s1", KEY, quick); while ((await readStripe("s1", { client: quick })).more); };
const again = async () => { await sql("update frondsight.stripe_connections set again_at = $1", [ago(1)]); while ((await readStripe("s1", { client: quick })).more); };
const found = async () => (await withoutVisit("s1", NOW.getTime())).stripe, words = async () => { const said = await found(); return said ? withoutWords("stripe", said, "account", "UTC") : []; };

describe("purchases at Stripe that nobody knows the visit of", () => {
  it("come through payment links, once and for a subscription, and a renewal is none", async () => {
    await came(60); sold(3, { payment_link: LINK }); sold(4); took(5, { payment_link: LINK }); took(40, { payment_link: LINK }, 1); sold(45, { payment_link: LINK }); await read();
    expect(await found()).toEqual({ ...NONE, purchases: 3, alone: 3, links: part(2), rest: part(1) });
    expect(await words()).toEqual([{ text: "2 of 3 purchases of the last 30 days came through payment links and carry no visit. Add `data-payments` to the tag, so that clicks on your site carry it." }, { text: "1 of the 3 carries no visit either. Write the visit into the metadata of the checkout as `frondsight_visit`, or your own account id as `account_id`." }]);
    // Whatever is read once more says the same, also when only the plan is told of again.
    await again(); expect(await found()).toMatchObject({ purchases: 3, links: part(2) });
  });
  it("say the same when they are told one by one, in any order", async () => {
    await came(60); await read(); const { sub, bills, session: checkout } = took(0, { payment_link: LINK }), one = sold(0, { payment_link: LINK, customer: null });
    for (const told of [event("customer.subscription.created", sub, NOW), event("checkout.session.completed", checkout, NOW), event("invoice.paid", bills[0], NOW), event("checkout.session.completed", one, NOW)]) shop.add("/v1/events", told);
    vi.setSystemTime(new Date(NOW.getTime() + 60_000)); await readStripe("s1", { client: quick }); expect(await found()).toMatchObject({ purchases: 2, alone: 2, links: part(2) });
    // The plan changes afterwards, and how it came about stays.
    shop.add("/v1/events", event("customer.subscription.updated", { ...sub, status: "active" }, NOW, { status: "incomplete" })); vi.setSystemTime(new Date(NOW.getTime() + 120_000)); await readStripe("s1", { client: quick }); expect(await found()).toMatchObject({ purchases: 2, links: part(2) });
  });
  it("say by a webhook alone that a payment link was it", async () => {
    await came(60); await recordStripe(site, event("payment_intent.succeeded", { id: "pi_1", object: "payment_intent", amount: 4900, amount_received: 4900, created: NOW.getTime() / 1000, currency: "sek", customer: null, metadata: {}, status: "succeeded" }, NOW));
    expect(await found()).toMatchObject({ purchases: 1, alone: 1, links: part(0), rest: part(1) }); await recordStripe(site, event("checkout.session.completed", session(iso(0), { payment_link: LINK, amount_total: 4900, payment_intent: "pi_1" }), NOW)); expect(await found()).toMatchObject({ purchases: 1, alone: 1, links: part(1), rest: part(0) });
  });
  it("are told what else to do where clicks on the site do carry the visit", async () => {
    const visit = await came(2); sold(1, { payment_link: LINK, client_reference_id: visit }); sold(1, { payment_link: LINK }); await read();
    expect(await found()).toEqual({ ...NONE, purchases: 2, alone: 1, links: part(1, 0), since: ago(2) });
    expect((await words()).map(({ text }) => text)).toEqual(["1 of 2 purchases since the first visit on 20 Dec 2026 came through a payment link and carries no visit. Clicks on your site do carry it, so this one was opened somewhere else, such as in a mail, or in a browser that blocks the script. Let every payment link send buyers back to your site after paying, with `?session_id={CHECKOUT_SESSION_ID}` at the end of the address."]);
  });
  it("ask for nothing more once somebody has done it, and the ones from before stand apart", async () => {
    const visit = await came(60), asked = "Add `data-payments` to the tag, so that clicks on your site carry it."; sold(9, { payment_link: LINK }); took(8, { payment_link: LINK }); sold(7, { payment_link: LINK }); await read();
    expect((await words()).map(({ text }) => text)).toEqual([`All 3 purchases of the last 30 days came through payment links and carry no visit. ${asked}`]);
    // The first click that carries it, here of somebody who takes a subscription, so only that one knows of the link.
    took(3, { payment_link: LINK, client_reference_id: visit }); await again(); expect(await found()).toEqual({ ...NONE, purchases: 4, alone: 3, links: part(3, 3) });
    expect((await words()).map(({ text }) => text)).toEqual(["3 of 4 purchases of the last 30 days carry no visit. They came before the first purchases that do."]);
    sold(1, { payment_link: LINK }); sold(1); await again(); expect(await found()).toEqual({ ...NONE, purchases: 6, alone: 5, links: part(4, 3), rest: part(1) });
    const said = (await words()).map(({ text }) => text); expect(said).toHaveLength(3); expect(said[0]).toMatch(/^1 of 6 purchases of the last 30 days came through a payment link and carries no visit\. Clicks on your site do carry it, so this one was/);
    expect(said[1]).toMatch(/^1 of the 6 carries no visit either\. Write the visit/); expect(said[2]).toBe("Another 3 came before the first purchases that carry a visit.");
  });
  it("go by the first click of all time, not by the first of the month", async () => {
    const visit = await came(60); sold(45, { payment_link: LINK, client_reference_id: visit }); sold(20, { payment_link: LINK }); sold(5, { payment_link: LINK, client_reference_id: visit }); await read(); expect(await found()).toEqual({ ...NONE, purchases: 2, alone: 1, links: part(1, 0) });
  });
  it("do not take somebody who came back after paying for a click that carried the visit", async () => {
    const number = `cs_live_${"a1B2".repeat(12)}`; await came(60); sold(2, { payment_link: LINK }); sold(0, { id: number, payment_link: LINK }); await came(0, { u: `https://shop.example/thanks?session_id=${number}`, co: `=${number}` }); await read();
    expect(await found()).toEqual({ ...NONE, purchases: 2, alone: 1, links: part(1) }); expect((await words())[0].text).toMatch(/Add `data-payments` to the tag/);
  });
  it("say when a purchase names a visit that is not here", async () => {
    await came(60); sold(1, { payment_link: LINK, client_reference_id: `fs_visit_${randomUUID()}` }); await read(); expect(await found()).toEqual({ ...NONE, purchases: 1, alone: 1, lost: 1 });
    expect(await words()).toEqual([{ text: "The one purchase of the last 30 days names a visit that is not here. It belongs to another site, is left out on this one, or was stopped by a blocker." }]);
    sold(1, { metadata: { frondsight_visit: `fs_visit_${randomUUID()}` } }); sold(0); sold(3, { payment_link: LINK }); await again();
    // It can have been a click on another site with the same account. So it does not prove that this one carries the visit.
    expect(await found()).toEqual({ ...NONE, purchases: 4, alone: 4, links: part(1), rest: part(1), lost: 2 });
    expect((await words()).map(({ text }) => text)).toEqual(["1 of 4 purchases of the last 30 days came through a payment link and carries no visit. Add `data-payments` to the tag, so that clicks on your site carry it.", "1 of the 4 carries no visit either. Write the visit into the metadata of the checkout as `frondsight_visit`, or your own account id as `account_id`.", "2 of the 4 name visits that are not here. They belong to another site, are left out on this one, or were stopped by a blocker."]);
  });
  it("carry the mark of DataFast where the code writes only that", async () => {
    const visit = await came(60), mark = { datafast_visitor_id: "5e1c9f7a-1111-2222-3333-444455556666" };
    sold(1, { metadata: mark }); sold(2, { metadata: { ...mark, frondsight_visit: visit } }); took(3, {}, 0, { metadata: mark }); took(4, { metadata: mark }); await read();
    // Two of them came before the first one with both marks, so only the last says that some code still writes the one.
    expect(await found()).toEqual({ ...NONE, purchases: 4, alone: 3, marks: part(3, 2), rest: part(0, 0) }); const [said, old, ...none] = await words(); expect(none).toEqual([]);
    expect(said).toEqual({ text: "1 of 4 purchases of the last 30 days carries DataFast's mark and not ours. Add this line beside it. The visit is what `frondsight.visit` says on your page.", line: "frondsight_visit: visit," }); expect(old).toEqual({ text: "Another 2 came before the first purchases that carry a visit." });
    // It says who came by at another company, so it is never written down here.
    expect(JSON.stringify([await sql("select * from frondsight.events"), await sql("select * from frondsight.subscriptions")])).not.toContain("5e1c9f7a");
  });
  it("are explained to whoever asks about the connections, and not to whoever may see no amounts", async () => {
    await came(60); sold(1, { payment_link: LINK }); sold(2, { metadata: { datafast_visitor_id: "5e1c9f7a-1111-2222-3333-444455556666" } }); await read(); vi.useRealTimers();
    // The report looks at the clock itself, so everything moves along.
    await sql("update frondsight.events set ts = ts + (now() - $1)", [NOW]);
    const { providers } = await reportByName("get_payment_connections")!.run(site, {}) as { providers: { provider: string; warnings: string[] }[] }, stripe = providers.find(row => row.provider === "stripe")!;
    expect(stripe.warnings).toEqual(["1 of 2 purchases of the last 30 days came through a payment link and carries no visit. Add data-payments to the tag, so that clicks on your site carry it.", "1 of the 2 carries DataFast's mark and not ours. Add this line beside it. The visit is what frondsight.visit says on your page. The line is frondsight_visit: visit."]);
    expect(JSON.stringify(await paymentStatus(site, true))).not.toContain("purchase");
  });
  it("are no news when the site has no visits, when all of them are older, and when each has one", async () => {
    sold(3, { payment_link: LINK }); await read(); expect(await found()).toBeUndefined(); await came(2); expect(await found()).toBeUndefined();
    const visit = await came(1); sold(0, { client_reference_id: visit }); await again(); expect(await found()).toMatchObject({ purchases: 1, alone: 0 }); expect(await words()).toEqual([]);
  });
});

describe("purchases at the others", () => {
  const nobody = { customer: null, account: null, user: null, external: null, hints: [], visit: null, datafast: null };
  const paid = (id: string, days: number, more: Partial<Payment> = {}): Payment => ({ ...nobody, customer: id, id, at: ago(days), amount: 49, currency: "SEK", reason: null, subscription: null, products: [], checkout: null, test: false, ...more });
  const tell = (provider: Other, ...payments: Payment[]) => save(site, provider, { refunds: [], disputes: [], subscriptions: [], bills: [], people: [], unread: [], payments } as Told, { sure: true });
  it("are counted apart from each other, and by their first payment", async () => {
    const visit = await came(60); await tell("polar", paid("a", 1), paid("b", 2, { visit: visit.slice(9) }), paid("c", 3, { datafast: "5e1c9f7a11112222" }), paid("d", 35, { subscription: "sub", customer: "d" }), paid("e", 5, { subscription: "sub", customer: "d" })); await tell("dodo", paid("a", 1), paid("b", 2));
    const { polar, dodo, ...none } = await withoutVisit("s1", NOW.getTime()); expect(none).toEqual({});
    expect(polar).toEqual({ ...NONE, purchases: 3, alone: 2, marks: part(1, 1), rest: part(1, 0) }); expect(dodo).toEqual({ ...NONE, purchases: 2, alone: 2, rest: part(2) });
    expect(withoutWords("polar", polar!, "team", "UTC").map(({ text }) => text)).toEqual(["1 of 3 purchases of the last 30 days carries no visit, and others do. It can come from another checkout of yours, from a link in a mail, or from a browser that blocks the script. Let Polar send buyers back to your site after paying, with `?checkout_id={CHECKOUT_ID}` at the end of the address.", "Another one came before the first purchases that carry a visit."]);
    expect(withoutWords("dodo", dodo!, "team", "UTC")).toEqual([{ text: "None of the 2 purchases of the last 30 days carries a visit. Write the visit into the metadata of the payment as `frondsight_visit`, or your own team id as `account_id`." }]);
  });
  it.each(["stripe", "polar", "paddle", "dodo", "creem", "woocommerce", "shopify"] as const)("say in plain words what to do at %s", provider => {
    const say = (more: Partial<Without>) => withoutWords(provider, { ...NONE, purchases: 40, ...more }, "account", "UTC").map(({ text }) => text);
    expect(say({})).toEqual([]); const [one] = say({ purchases: 1, rest: part(1) }), [some] = say({ rest: part(9) }), [link] = say({ links: part(40) }), [mark] = say({ marks: part(1) }), [left, old] = say({ rest: part(9, 4) });
    expect(one).toMatch(/^The one purchase of the last 30 days carries no visit\. [A-Z].*\.$/); expect(some).toMatch(/^9 of 40 purchases of the last 30 days carry no visit\. [A-Z].*`\.$|^9 of 40 purchases of the last 30 days carry no visit\. .*\.$/); expect(some).toContain("frondsight_visit");
    expect(link).toBe("All 40 purchases of the last 30 days came through payment links and carry no visit. Add `data-payments` to the tag, so that clicks on your site carry it."); expect(mark).toMatch(/^1 of 40 purchases of the last 30 days carries DataFast's mark and not ours\./);
    expect(left).toMatch(/^5 of 40 purchases of the last 30 days carry no visit, and others do\. They can come from another checkout of yours, (from a link in a mail, )?or from a browser that blocks the script\./); expect(old).toBe("Another 4 came before the first purchases that carry a visit.");
    expect([one, some, link, mark, left].join(" ")).not.toMatch(/!|—|undefined|NaN/);
  });
});
