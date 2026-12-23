import type { Role } from "../auth/rights.ts";
import { isUuid, one } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { count, date, money } from "../format.ts";
import { printable } from "../operator-notes.ts";
import { billingReady, supportEmail } from "../operator.ts";
import { fromMinor } from "../stripe/amounts.ts";
import { usageByMonth } from "../usage/meter.ts";
import { ceilingIn, standingOf, WORKSPACE, type BillingRow, type Standing, type State, type WorkspaceRow } from "../workspace/standing.ts";
import { convertedAt, creditIn, firstPayment, inTime, isCancelled, lives, mayAsk, owes, runs, taxIn, timeOf, type Change } from "./billing.ts";
import { planById, plans, type Interval, type PlanId } from "./plans.ts";
import { stripe } from "./stripe.ts";

/**
 * What is true about the plan of a workspace, and what can be done about it, in words that a page only has to show. What will
 * be on a later day comes from `standingOf`, which also opens and closes the reports, asked about that day. So what is said
 * here is what happens. Whatever a page shows, the engine refuses on its own what cannot be done.
 */
export interface Step {
  /** `cancelPlan` stands behind "cancel" and "end", `keepPlan` behind "keep", `openPortal` behind "portal". "write" is a mail to the operator. */
  does: "cancel" | "keep" | "end" | "portal" | "write"; label: string;
  /** What follows from it, to read before it is done. */ asks?: string;
}
export interface Offer {
  plan: PlanId; interval: Interval; name: string; /** A month. */ events: number;
  /** Euros for a month or a year, without tax, for whoever chooses it today. The one that runs can cost another amount, and only `paymentsOf` knows it. */ price: number; /** The one that is paid now. */ current: boolean;
  /** "buy" leads to a checkout, "change" to a dialog that says what it costs. Null cannot be chosen now, and `note` says why. */ does: "buy" | "change" | null;
  note: string | null; /** Why it does not hold what this workspace takes in. */ small: string | null;
}
export interface Month { events: number; limit: number | null; /** How much of the plan is used, from 0 to 1. */ share: number | null; /** More than the plan holds. */ over: boolean; /** Nothing more is taken in. */ full: boolean; text: string }
/** What is so, and one step to take. Only admins get the step. Viewers read in the text that an admin can take it. */
export interface Banner { text: string; urgent: boolean; step: { label: string; href: string } | null }
export interface PlanView {
  state: State; title: string; /** Whole sentences, the most important one first. */ facts: string[];
  /** Null where nothing is taken in. */ month: Month | null; /** Empty where there is nothing to choose. */ offers: Offer[]; steps: Step[]; banner: Banner | null;
}

const day = (at: Date) => date(at, "UTC"), amount = (cents: number, currency: string) => money(fromMinor(cents, currency.toUpperCase()), currency.toUpperCase());
/** "the plan Growth". One that is no longer sold keeps its numbers and has no name. */
const thePlan = (id: string | null) => { const plan = planById(id); return plan ? `the plan ${plan.name}` : "the plan"; }, ThePlan = (id: string | null) => thePlan(id).replace("t", "T");

/** What is so right after a moment when nobody does anything until then. `over` is for a plan that ends in it. */
function afterwards(row: WorkspaceRow, at: Date, over: boolean, closed = false): string {
  const then = standingOf({ ...row, suspended_at: null }, over ? { ...row, status: "canceled" } : row, true, new Date(at.getTime() + 1));
  if (row.suspended_at) return then.deletesAt ? `What is stored is kept until ${day(then.deletesAt)}, and then deleted.` : "";
  if (then.state === "ended") return `After that the reports ${closed ? "stay closed" : "close"} until an admin chooses a plan. Events are taken in until ${day(then.stopsAt!)}, and what is stored is deleted on ${day(then.deletesAt!)}.`;
  if (then.state === "trial") return `After that the trial goes on until ${day(then.until!)}.`;
  return then.limit === null ? "After that everything stays open, without a limit." : `After that ${thePlan(then.plan)} counts, with ${count(then.limit)} events a month.`;
}

function monthOf(now: Standing, row: WorkspaceRow, { month, events }: { month: string; events: number }, at: Date): Month | null {
  if (!now.collects) return null;
  const { limit, state } = now, ceiling = ceilingIn(now, row, month), over = limit !== null && events > limit, full = ceiling !== null && events >= ceiling;
  const much = `${count(events)} events this month, and ${state === "trial" ? "the trial" : thePlan(now.plan)} holds ${count(limit ?? 0)}.`;
  return {
    events, limit, over, full, share: limit === null ? null : Math.min(1, events / limit),
    text: full ? `${much} Nothing more is taken in until ${day(new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1)))}.` : over ? `${much} Up to ${count(ceiling!)} are taken in, and nothing costs extra.` : limit === null ? `${count(events)} events this month.` : `${count(events)} of ${count(limit)} events this month.`,
  };
}

/** What happens to the data of a workspace whose time is over. */
const keptText = ({ deletesAt }: Standing, at: Date) => (!deletesAt ? null : deletesAt > at ? `What is stored is kept until ${day(deletesAt)}, and then deleted.` : "What is stored can be deleted any day now.");
/** What has ended is a plan or a gift, also one that is no longer sold, or the trial. */
const hadPlan = (now: Standing, row: WorkspaceRow) => !!now.plan || !!row.subscription_id;
/** What stands above the pages of a workspace until somebody has done something about it. */
function bannerOf(now: Standing, row: WorkspaceRow, owing: boolean, month: Month | null, at: Date): Banner | null {
  const { state, until } = now, support = supportEmail(), tab = (label: string, text: string, urgent = true): Banner => ({ text, urgent, step: { label, href: `/workspace/${row.id}?tab=plan` } });
  const write = (text: string, urgent = true): Banner => ({ text, urgent, step: support ? { label: `Write to ${support}`, href: `mailto:${support}` } : null });
  if (state === "suspended") return write("This workspace is suspended. Its reports are closed, and nothing is taken in.");
  if (state === "past_due") return tab("Pay", `The last payment did not come through. ${ThePlan(now.plan)} ends on ${day(until!)} unless it is paid by then.`);
  if (state === "new") return tab("Choose a plan", "This workspace has no plan yet, so its reports are closed and nothing is taken in.");
  if (state === "ended") return tab(owing ? "Pay" : "Choose a plan", `${hadPlan(now, row) ? ThePlan(now.plan) : "The trial"} has ended, so the reports are closed. ${now.collects ? `Events are taken in until ${day(now.stopsAt!)}.` : keptText(now, at)}`);
  if (owing) return tab("Pay", `A payment for ${thePlan(row.plan)} is still open.`);
  const more = !!month && (month.over || month.full);
  if (state === "trial") return more ? tab("Choose a plan", month.text, month.full) : tab("Choose a plan", `The trial runs until ${day(until!)}. After that the reports close until an admin chooses a plan.`, until!.getTime() - at.getTime() < 3 * 86_400_000);
  // Whoever has as much as the largest plan needs one that is not for sale.
  return !more ? null : now.limit! < plans.at(-1)!.events ? tab("Choose a larger plan", month.text, month.full) : write(month.text, month.full);
}

const OPEN = { title: "No limit", facts: ["Everything is open here, and there is nothing to pay."] };
/** Everything about one workspace. `row` is what `WORKSPACE` selects, `months` are the last ones with the running one at the end, and `sells` is whether there are plans at all. */
export function viewOf(row: WorkspaceRow | undefined, months: { month: string; events: number }[], sells: boolean, at = new Date()): PlanView {
  const now = standingOf(row, row, sells, at), { state, until } = now, locked = state === "suspended", nothing = { state, facts: [], month: null, offers: [], steps: [], banner: null };
  if (!row || state === "closed") return { ...nothing, title: "This workspace no longer exists." };
  const month = monthOf(now, row, months.at(-1) ?? { month: at.toISOString().slice(0, 7), events: 0 }, at), support = supportEmail();

  // What is paid at Stripe can stand behind a larger gift or a suspension. It goes on there until somebody ends it.
  const paid = sells && lives(row) ? row : undefined, it = ThePlan(row.plan), ends = row.cancel_at, end = row.period_end ?? at, waits = row.status === "trialing", hidden = locked || now.gift;
  const then = (at: Date, over: boolean) => ` ${afterwards(row, at, over, state === "ended")}`.trimEnd();
  const bill = !paid ? null
    : state === "past_due" ? `The last payment did not come through. The plan ends on ${day(until!)} unless it is paid by then.${then(until!, false)}`
    : owes(paid) ? `A payment for ${thePlan(row.plan)} is still open.${locked ? "" : " When it is paid, the plan goes on."}`
    : ends ? `${it} was cancelled and ends on ${day(ends)}${waits ? ", before anything is charged" : ""}.${hidden ? "" : ` Until then everything stays as it is.${then(ends, true)}`}`
    : `${it} is paid ${row.interval ? `by the ${row.interval}` : "at Stripe"}. ${waits ? `The first payment is on ${day(end)}, and nothing is charged before` : `It renews on ${day(end)}`}.`;
  const begun = !paid && row.checkout_id && !locked ? "A purchase was begun, and no payment has arrived yet. If somebody has paid, look again in a minute. Choosing a plan again starts over." : null;
  const kept = keptText(now, at);
  const words: Record<Exclude<State, "closed">, () => [title: string, ...facts: (string | null)[]]> = {
    open: () => [OPEN.title, ...(bill ? ["Everything is open here.", bill] : OPEN.facts)],
    trial: () => ["Trial", `The trial runs until ${day(until!)}, with ${count(now.limit!)} events a month.${then(until!, false)}`, bill, begun],
    active: () => (now.gift ? [`${planById(now.plan)!.name}, free of charge`, until ? `It is free until ${day(until)}.${then(until, false)}` : "It is free, and it has no end.", bill, begun] : [planById(now.plan)?.name ?? "Your plan", bill]),
    past_due: () => [planById(now.plan)?.name ?? "Your plan", bill],
    ended: () => [`${hadPlan(now, row) ? ThePlan(now.plan) : "The trial"} has ended`, owes(paid) ? "The reports are closed." : "The reports are closed until an admin chooses a plan.", bill, begun, now.collects ? `Events are taken in until ${day(now.stopsAt!)}.` : `No events have been taken in since ${day(now.stopsAt!)}.`, kept],
    new: () => ["No plan yet", "Reports and events wait until an admin chooses a plan.", bill, begun, now.deletesAt! > at ? `Without one the workspace is deleted on ${day(now.deletesAt!)}.` : "Without one the workspace can be deleted any day now."],
    suspended: () => ["Suspended", "The reports are closed, and nothing is taken in.", bill, kept],
  };
  const [title, ...facts] = words[state]();

  const steps: Step[] = [], step = (does: Step["does"], label: string, asks?: string) => { steps.push(asks ? { does, label, asks } : { does, label }); };
  if (locked && support) step("write", `Write to ${support}`);
  if (owes(paid)) {
    step("portal", locked ? "Invoices and payment" : "Pay or change the card");
    step("end", "End the plan now", `${it} ends right away, and what is open is not charged any more.${then(at, true)}`);
  }
  if (runs(paid) && !ends) step("cancel", "Cancel the plan", `${it} is not renewed and ends on ${day(end)}${waits ? ", before anything is charged" : ""}.${locked ? "" : " Until then it can be taken back."}${then(end, true)}`);
  if (runs(paid) && ends && !locked) step("keep", "Keep the plan", `${it} goes on. ${waits ? "The first payment is" : "It renews"} on ${day(end)}.`);
  if (sells && row.subscription_id && !owes(paid)) step("portal", "Invoices and payment");

  const busiest = Math.max(0, ...months.map(({ events }) => events)), sold = sells && !locked && state !== "open" && !owes(paid) ? plans : [];
  const offers = sold.flatMap(plan => (["month", "year"] as const).map((interval): Offer => {
    const current = !!paid && row.plan === plan.id && row.interval === interval && row.events === plan.events, first = firstPayment(row, plan, at);
    const [does, note]: [Offer["does"], string | null] = current ? [null, "This is the plan you have."] : paid ? (ends ? [null, "Keep your plan first, then you can change it."] : ["change", waits ? `Nothing is charged before ${day(end)}.` : null])
      : first === "never" ? [null, "You have as much for free."] : ["buy", first ? `Nothing is charged before ${day(first)}.` : "It is charged at once."];
    return { plan: plan.id, interval, name: plan.name, events: plan.events, price: plan[interval], current, does, note, small: busiest > plan.events ? `Your busiest month had ${count(busiest)} events.` : null };
  }));
  return { state, title, facts: facts.filter(fact => fact !== null), month, offers, steps, banner: bannerOf(now, row, owes(paid), month, at) };
}

const rowsOf = (workspaceId: string, months: number) => Promise.all([one<WorkspaceRow>(`${WORKSPACE} where w.id = $1`, [workspaceId]), usageByMonth(workspaceId, months)]);
/** Viewers read what is so and who can do something about it, and get nothing to press. */
function forRole(view: PlanView, role: Role): PlanView {
  const { banner } = view, label = banner?.step?.label;
  if (role === "admin") return view;
  return { ...view, offers: [], steps: [], banner: banner && { ...banner, step: null, text: label && !/\ban admin\b/.test(banner.text) ? `${banner.text} An admin can ${label[0].toLowerCase()}${label.slice(1)}.` : banner.text } };
}
/** For the Plan tab, from our own database only. */
export async function planView(workspaceId: string, role: Role): Promise<PlanView> {
  if (!hosted()) return { state: "open", ...OPEN, month: null, offers: [], steps: [], banner: null };
  const [row, months] = isUuid(workspaceId) ? await rowsOf(workspaceId, 3) : [undefined, []];
  return forRole(viewOf(row, months, billingReady()), role);
}
/** For every page of a workspace. Nothing on an install that somebody runs for themselves, and nothing is asked there. */
export async function planBanner(workspaceId: string, role: Role): Promise<Banner | null> {
  if (!hosted() || !isUuid(workspaceId)) return null;
  const [row, months] = await rowsOf(workspaceId, 1);
  return forRole(viewOf(row, months, billingReady()), role).banner;
}

/** What a change to this plan leads to, for the dialog that asks before anything happens. */
export function changeInWords(change: Change, planId: PlanId, interval: Interval): string[] {
  const { currency, due, dueTax, credit, then, thenTax, from, warning, converted } = change, { name, events } = planById(planId)!, much = (cents: number) => amount(cents, currency), tax = (cents: number) => (cents > 0 ? `, including ${much(cents)} of tax` : "");
  return [
    due > 0 ? `${much(due)} is charged now${credit ? `, after ${much(credit)} of credit` : tax(dueTax)}. The unused part of your current plan is already taken off.`
      : due < 0 ? `Nothing is charged now. ${much(-due)} of what you have paid is left over, and the next payments use it up.` : `Nothing is charged now${credit ? `, because ${much(credit)} of credit pays for it` : ""}.`,
    `${name} starts ${due > 0 ? "as soon as that is paid" : "right away"}, with ${count(events)} events a month. ${from ? `From ${day(from)} it costs` : "After that it costs"} ${much(then)} a ${interval}${tax(thenTax)}.`, ...(converted ? [converted] : []), ...(warning ? [warning] : []),
  ];
}

/** What only Stripe knows about the money. */
export interface Payments {
  /** Such as "EUR 12 a month, without tax". It is what was bought, which can be another price than the one that is sold today. */ costs: string | null;
  /** When the next payment is and how much, in whole sentences. */ next: string | null;
  /** Something that Stripe waits for, and the page where it is paid. */ waits: { text: string; address: string } | null;
}
/** For the Plan tab of an admin, beside `planView`. Never for viewers, because it leads to invoices. Undefined when nothing is paid, and when Stripe does not answer in time: then the page goes without it. */
export async function paymentsOf(workspaceId: string): Promise<Payments | undefined> {
  const row = billingReady() && isUuid(workspaceId) ? await one<BillingRow>("select * from frondsight.billing where workspace_id = $1", [workspaceId]) : undefined;
  if (!lives(row) || !mayAsk(workspaceId)) return undefined;
  try { return await inTime(paymentsAt(row!)); }
  catch (error) { console.error(`[frondsight] could not ask what ${workspaceId} pays:`, error instanceof Error ? printable(error.message) : error); return undefined; }
}
async function paymentsAt(row: BillingRow): Promise<Payments> {
  const sub = await stripe.get(`/v1/subscriptions/${row.subscription_id}`, { expand: ["latest_invoice"] }), item = sub.items.data[0], { unit_amount, currency, recurring: every } = item.price;
  const coming = runs(sub) && !isCancelled(sub) ? await stripe.post("/v1/invoices/create_preview", { customer: row.customer_id!, subscription: sub.id }) : undefined;
  const open = sub.latest_invoice?.status === "open" && (sub.pending_update || owes(sub)) ? sub.latest_invoice : undefined, left = open && amount(open.amount_remaining, open.currency);
  const tax = coming ? taxIn(coming) : 0, credit = coming ? creditIn(coming) : 0, wanted = planById(sub.pending_update?.subscription_items?.[0]?.price?.metadata?.plan);
  return {
    costs: unit_amount === null || !every ? null : `${amount(unit_amount, currency)} ${every.interval_count === 1 ? `a ${every.interval}` : `every ${every.interval_count} ${every.interval}s`}, without tax`,
    next: !coming ? null : [`The ${sub.status === "trialing" ? "first" : "next"} payment is ${amount(coming.amount_due, coming.currency)} on ${day(timeOf(item.current_period_end)!)}${credit > 0 ? `, after ${amount(credit, coming.currency)} of credit` : tax > 0 ? `, including ${amount(tax, coming.currency)} of tax` : ""}.`, convertedAt(sub)].filter(Boolean).join(" "),
    waits: !open?.hosted_invoice_url ? null : { address: open.hosted_invoice_url, text: sub.pending_update ? `The change${wanted ? ` to ${wanted.name}` : ""} waits for a payment of ${left}. Until it is paid nothing changes, and after ${day(timeOf(sub.pending_update.expires_at)!)} it is dropped.` : `${left} is still open.` },
  };
}
