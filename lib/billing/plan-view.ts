import { can, type Role } from "../auth/roles.ts";
import { isUuid, one } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { count, date, money } from "../format.ts";
import { printable } from "../operator-notes.ts";
import { billingReady, supportEmail } from "../operator.ts";
import { fromMinor } from "../stripe/amounts.ts";
import { launchWaits } from "../usage/launch.ts";
import { usageByMonth, usageOf, type Usage } from "../usage/meter.ts";
import { standingOf, WORKSPACE, type BillingRow, type Standing, type State, type WorkspaceRow } from "../workspace/standing.ts";
import { convertedAt, creditIn, firstPayment, inTime, isCancelled, lives, mayAsk, owes, runs, taxIn, timeOf, withHeld, type Change } from "./billing.ts";
import { boughtEvents, monthOf, thePlan, tooLarge, type Month } from "./month.ts";
import { LARGER, planById, plans, type Interval, type PlanId } from "./plans.ts";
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
  plan: PlanId; interval: Interval; /** A month. */ events: number;
  /** Euros for a month or a year, without tax, for whoever chooses it today. The one that runs can cost another amount, and only `paymentsOf` knows it. */ price: number; /** The one that is paid now. */ current: boolean;
  /** "buy" leads to a checkout, "change" to a dialog that says what it costs, and "write" is a mail to the operator, for a size that is not sold yet. Null cannot be chosen now, and `note` says why. */ does: "buy" | "change" | "write" | null;
  note: string | null; /** Why it does not hold what this workspace takes in. */ small: string | null;
}
/** What is so, and one step to take. Only admins get the step. Viewers read in the text that an admin can take it. */
export interface Banner { text: string; urgent: boolean; step: { label: string; href: string } | null }
export interface PlanView {
  state: State; title: string; /** Whole sentences, the most important one first. */ facts: string[];
  /** Null where nothing is taken in. */ month: Month | null; /** Empty where there is nothing to choose. */ offers: Offer[]; steps: Step[]; banner: Banner | null;
}

const day = (at: Date) => date(at, "UTC"), amount = (cents: number, currency: string) => money(fromMinor(cents, currency.toUpperCase()), currency.toUpperCase());
const capital = (text: string) => text[0].toUpperCase() + text.slice(1);
/** What a workspace has, or had last. */
const itsPlan = ({ plan, limit }: Standing) => thePlan(plan && limit), theirs = (row: WorkspaceRow) => thePlan(boughtEvents(row));

/** What is so right after a moment when nobody does anything until then. `over` is for a plan that ends in it. Stripe knows whole seconds only, so a plan bought in a trial ends up to one before it: a second later both are over. */
function afterwards(row: WorkspaceRow, at: Date, over: boolean, closed = false): string {
  const then = standingOf(row, over ? { ...row, status: "canceled" } : row, true, new Date(at.getTime() + 1_000));
  if (row.suspended_at) return then.deletesAt ? `What is stored is kept until ${day(then.deletesAt)}, and then deleted.` : "";
  if (then.state === "ended") return `After that the reports ${closed ? "stay closed" : "close"} until an admin chooses a plan. Events are taken in until ${day(then.stopsAt!)}, and what is stored is deleted on ${day(then.deletesAt!)}.`;
  if (then.state === "trial") return `After that the trial goes on until ${day(then.until!)}.`;
  return then.limit === null ? "After that everything stays open, without a limit." : `After that ${itsPlan(then)} a month counts.`;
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
  if (state === "past_due") return tab("Pay", `The last payment did not come through. ${capital(itsPlan(now))} ends on ${day(until!)} unless it is paid by then.`);
  if (state === "new") return tab("Choose a plan", "This workspace has no plan yet, so its reports are closed and nothing is taken in.");
  if (state === "ended") return tab(owing ? "Pay" : "Choose a plan", `${hadPlan(now, row) ? capital(itsPlan(now)) : "The trial"} has ended, so the reports are closed. ${now.collects ? `Events are taken in until ${day(now.stopsAt!)}.` : keptText(now, at)}`);
  if (owing) return tab("Pay", `A payment for ${theirs(row)} is still open.`);
  const more = !!month && (month.over || month.full || month.stopped), urgent = !!month && (month.full || month.stopped);
  if (state === "trial") return more ? tab("Choose a plan", month.text, urgent) : tab("Choose a plan", `The trial runs until ${day(until!)}. After that the reports close until an admin chooses a plan.`, until!.getTime() - at.getTime() < 3 * 86_400_000);
  // Whoever has as much as the largest plan needs one that is not for sale.
  return !more ? null : now.limit! < plans.at(-1)!.events ? tab("Choose a larger plan", month.text, urgent) : write(month.text, urgent);
}

const OPEN = { title: "No limit", facts: ["Everything is open here, and there is nothing to pay."] };
const GONE: PlanView = { state: "closed", title: "This workspace no longer exists.", facts: [], month: null, offers: [], steps: [], banner: null };
/** Everything about one workspace. `row` is what `WORKSPACE` selects, `used` is the month that is running, `busiest` are the events of the one that had most lately, `sells` is whether there are plans at all, and `launch` is whether the next page view makes room for one. */
export function viewOf(row: WorkspaceRow | undefined, used: Usage, busiest: number, sells: boolean, at = new Date(), launch = false): PlanView {
  const now = standingOf(row, row, sells, at), { state, until } = now, locked = state === "suspended";
  if (!row || state === "closed") return GONE;
  const month = monthOf(now, row, used, launch), support = supportEmail();

  // What is paid at Stripe can stand behind a larger gift or a suspension. It goes on there until somebody ends it.
  const paid = sells && lives(row) ? row : undefined, it = capital(theirs(row)), ends = row.cancel_at, end = row.period_end ?? at, waits = row.status === "trialing", hidden = locked || now.gift;
  const then = (at: Date, over: boolean) => ` ${afterwards(row, at, over, state === "ended")}`.trimEnd();
  const bill = !paid ? null
    : state === "past_due" ? `The last payment did not come through. The plan ends on ${day(until!)} unless it is paid by then.${then(until!, false)}`
    : owes(paid) ? `A payment for ${theirs(row)} is still open.${locked ? "" : " When it is paid, the plan goes on."}`
    : ends ? `${it} was cancelled and ends on ${day(ends)}${waits ? ", before anything is charged" : ""}.${hidden ? "" : ` Until then everything stays as it is.${then(ends, true)}`}`
    : `${it} is paid ${row.interval ? `by the ${row.interval}` : "at Stripe"}. ${waits ? `The first payment is on ${day(end)}, and nothing is charged before` : `It renews on ${day(end)}`}.`;
  const begun = !paid && row.checkout_id ? "A purchase was begun, and no payment has arrived yet. If somebody has paid, look again in a minute. Choosing a plan again starts over." : null;
  const kept = keptText(now, at);
  const words: Record<Exclude<State, "closed">, () => [title: string, ...facts: (string | null)[]]> = {
    open: () => [OPEN.title, ...(bill ? ["Everything is open here.", bill] : OPEN.facts)],
    trial: () => ["Trial", `The trial runs until ${day(until!)}, with ${count(now.limit!)} events a month.${then(until!, false)}`, bill, begun],
    active: () => (now.gift ? [`${count(now.limit!)} events a month, free of charge`, until ? `It is free until ${day(until)}.${then(until, false)}` : "It is free, and it has no end.", bill, begun] : [`${count(now.limit!)} events a month`, bill]),
    past_due: () => [`${count(now.limit!)} events a month`, bill],
    ended: () => [`${hadPlan(now, row) ? capital(itsPlan(now)) : "The trial"} has ended`, owes(paid) ? "The reports are closed." : "The reports are closed until an admin chooses a plan.", bill, begun, now.collects ? `Events are taken in until ${day(now.stopsAt!)}.` : `No events have been taken in since ${day(now.stopsAt!)}.`, kept],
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

  // Whoever grows wants to know beforehand what it will cost, so the sizes that nobody can buy yet stand there too. They need somebody to write to.
  const shown = !sells || locked || state === "open" || owes(paid) ? [] : support ? [...plans, ...LARGER] : plans;
  const offers = shown.flatMap(plan => (["month", "year"] as const).map((interval): Offer => {
    const current = !!paid && row.plan === plan.id && row.interval === interval && row.events === plan.events, first = firstPayment(row, plan, at);
    const [does, note]: [Offer["does"], string | null] = current ? [null, "This is the plan you have."] : !plans.includes(plan) ? ["write", null] : paid ? (ends ? [null, "Keep your plan first, then you can change it."] : ["change", waits ? `Nothing is charged before ${day(end)}.` : null])
      : first === "never" ? [null, "You have as much for free."] : ["buy", first ? `Nothing is charged before ${day(first)}.` : "The first payment is due at once."];
    return { plan: plan.id, interval, events: plan.events, price: plan[interval], current, does, note, small: used.events > plan.events ? "Too small for this month." : busiest > plan.events ? `Your busiest month had ${count(busiest)} events.` : tooLarge(used.bytes, "this plan", plan.events) };
  }));
  return { state, title, facts: facts.filter(fact => fact !== null), month, offers, steps, banner: bannerOf(now, row, owes(paid), month, at) };
}

/** A workspace, its month, and whether the next page view would make room for a launch. The last one is only asked when it matters. */
async function rowsOf(workspaceId: string): Promise<[row: WorkspaceRow | undefined, used: Usage, launch: boolean]> {
  const at = new Date(), [row, used] = await Promise.all([one<WorkspaceRow>(`${WORKSPACE} where w.id = $1`, [workspaceId]), usageOf(workspaceId, at)]), now = standingOf(row, row, billingReady(), at);
  return [row, used, !!row && !!monthOf(now, row, used)?.full && (await launchWaits(row, now, at))];
}
/** Whoever has no say about the plan reads what is so and who can do something about it, and gets nothing to press. */
function forRole(view: PlanView, role: Role): PlanView {
  const { banner } = view, label = banner?.step?.label;
  if (can(role, "plan")) return view;
  return { ...view, offers: [], steps: [], banner: banner && { ...banner, step: null, text: label && !/\ban admin\b/.test(banner.text) ? `${banner.text} An admin can ${label[0].toLowerCase()}${label.slice(1)}.` : banner.text } };
}
/** For the Plan tab, from our own database only. */
export async function planView(workspaceId: string, role: Role): Promise<PlanView> {
  if (!hosted()) return { state: "open", ...OPEN, month: null, offers: [], steps: [], banner: null };
  if (!isUuid(workspaceId)) return GONE;
  const [[row, used, launch], months] = await Promise.all([rowsOf(workspaceId), usageByMonth(workspaceId, 3)]);
  return forRole(viewOf(row, used, Math.max(0, ...months.map(({ events }) => events)), billingReady(), new Date(), launch), role);
}
/** For every page of a workspace. Nothing on an install that somebody runs for themselves, and nothing is asked there. */
export async function planBanner(workspaceId: string, role: Role): Promise<Banner | null> {
  if (!hosted() || !isUuid(workspaceId)) return null;
  const [row, used, launch] = await rowsOf(workspaceId);
  return forRole(viewOf(row, used, 0, billingReady(), new Date(), launch), role).banner;
}

/** What a change to this plan leads to, for the dialog that asks before anything happens. */
export function changeInWords(change: Change, planId: PlanId, interval: Interval): string[] {
  const { currency, due, dueTax, credit, then, thenTax, from, warning, converted } = change, { events } = planById(planId)!, much = (cents: number) => amount(cents, currency), tax = (cents: number) => (cents > 0 ? `, including ${much(cents)} of tax` : "");
  return [
    due > 0 ? `${much(due)} is charged now${credit ? `, after ${much(credit)} of credit` : tax(dueTax)}. The unused part of your current plan is already taken off.`
      : due < 0 ? `Nothing is charged now. ${much(-due)} of what you have paid is left over, and the next payments use it up.` : `Nothing is charged now${credit ? `, because ${much(credit)} of credit pays for it` : ""}.`,
    `The plan with ${count(events)} events a month starts ${due > 0 ? "as soon as that is paid" : "right away"}. ${from ? `From ${day(from)} it costs` : "After that it costs"} ${much(then)} a ${interval}${tax(thenTax)}.`, ...(converted ? [converted] : []), ...(warning ? [warning] : []),
  ];
}

/** What only Stripe knows about the money. */
export interface Payments {
  /** Such as "EUR 12 a month, without tax". It is what was bought, which can be another price than the one that is sold today, also one that the operator made by hand. */ costs: string | null;
  /** When the next payment is and how much, in whole sentences. Without a plan that runs it is the credit that is left, when there is some. */ next: string | null;
  /** Something that Stripe waits for, and the page where it is paid. */ waits: { text: string; address: string } | null;
}
/** For the Plan tab of an admin, beside `planView`. Never for viewers, because it leads to invoices. Undefined when there is nothing to say, and when Stripe does not answer in time: then the page goes without it. */
export async function paymentsOf(workspaceId: string): Promise<Payments | undefined> {
  const row = billingReady() && isUuid(workspaceId) ? await one<BillingRow>("select * from frondsight.billing where workspace_id = $1 and customer_id is not null", [workspaceId]) : undefined;
  if (!row || !mayAsk(workspaceId)) return undefined;
  try { return await inTime(lives(row) ? paymentsAt(row) : leftFor(row)); }
  catch (error) { console.error(`[frondsight] could not ask what ${workspaceId} pays:`, error instanceof Error ? printable(error.message) : error); return undefined; }
}
/** What a change to a smaller plan left over is still there when that plan is over. Stripe takes the first payment of the next one from it. */
async function leftFor(row: BillingRow): Promise<Payments | undefined> {
  const { balance, currency } = await stripe.get(`/v1/customers/${row.customer_id}`);
  return balance < 0 ? { costs: null, next: `${amount(-balance, currency)} of credit is left over. It counts towards your next plan.`, waits: null } : undefined;
}
async function paymentsAt(row: BillingRow): Promise<Payments> {
  const sub = await stripe.get(`/v1/subscriptions/${row.subscription_id}`, { expand: ["latest_invoice"] }), item = sub.items.data[0], { unit_amount, currency, recurring: every, tax_behavior } = item.price;
  const open = sub.latest_invoice?.status === "open" && (sub.pending_update || owes(sub)) ? sub.latest_invoice : undefined, left = open && amount(open.amount_remaining, open.currency);
  const coming = runs(sub) && !isCancelled(sub) ? withHeld(await stripe.post("/v1/invoices/create_preview", { customer: row.customer_id!, subscription: sub.id }), open) : undefined;
  const tax = coming ? taxIn(coming) : 0, credit = coming ? creditIn(coming) : 0, wanted = planById(sub.pending_update?.subscription_items?.[0]?.price?.metadata?.plan);
  return {
    costs: unit_amount === null || !every ? null : `${amount(unit_amount, currency)} ${every.interval_count === 1 ? `a ${every.interval}` : `every ${every.interval_count} ${every.interval}s`}${{ exclusive: ", without tax", inclusive: ", including tax" }[tax_behavior as string] ?? ""}`,
    next: !coming ? null : [`The ${sub.status === "trialing" ? "first" : "next"} payment is ${amount(coming.amount_due, coming.currency)} on ${day(timeOf(item.current_period_end)!)}${credit > 0 ? `, after ${amount(credit, coming.currency)} of credit` : tax > 0 ? `, including ${amount(tax, coming.currency)} of tax` : ""}.`, convertedAt(sub)].filter(Boolean).join(" "),
    waits: !open?.hosted_invoice_url ? null : { address: open.hosted_invoice_url, text: sub.pending_update ? `The change${wanted ? ` to ${count(wanted.events)} events a month` : ""} waits for a payment of ${left}. Until it is paid nothing changes, and after ${day(timeOf(sub.pending_update.expires_at)!)} it is dropped.` : `${left} is still open.` },
  };
}
