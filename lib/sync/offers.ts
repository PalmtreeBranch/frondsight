/** Which of your tables hold subscriptions or leads, and what each of their columns would be used for. Runs in the browser too, so it only knows the catalog. */
import { namesPerson } from "../ingest/privacy.ts";
import type { Column, Table } from "./catalog.ts";
import { cameFrom, currencyNamed, cursorOf, keep, moneyFrom } from "./columns.ts";
import { columnIn, columnsOf, plansColumn, type EventStream, type LeadStream, type SubscriptionStream } from "./mapping.ts";
import { base, by, CREATED, isNumber, isText, isTheirId, isTime, singular, snake, theirId } from "./names.ts";
import { intervalIn } from "./worth.ts";

/** A line without its name and its table, which whoever proposes it knows. */
type Line<T> = Omit<T, "name" | "table" | "id">;
const list = (words: string) => words.split(" ");
/** What is left to choose from once the columns that already have a job are taken. */
const others = <T extends Line<SubscriptionStream> | Line<LeadStream>>(kind: "subscriptions" | "leads", stream: T, table: Table, most: number): T => ({ ...stream, ...keep(table, columnsOf({ kind, stream: { name: "", table: table.name, id: [], ...stream } } as Parameters<typeof columnsOf>[0]), most) });

/* Subscriptions */

const STARTED = list("started_at start_date starts_at started_on start_at subscribed_at begins_at start"), TRIAL = list("trial_ends_at trial_end trial_end_at trial_end_date trial_ends_on trial_until trial_expires_at");
/** Filled in on the day the first money is due. "activated_at" can mean anything, except next to a trial. */
const PAID_FROM = list("paid_from paid_since billing_started_at billing_start_date billing_starts_at first_paid_at activated_at");
const CANCELED = list("canceled_at cancelled_at canceled_on cancelled_on cancellation_date cancelation_date cancel_date churned_at");
/** Never "current_period_end" or "renews_at": those keep moving for as long as it runs. */
const ENDS = list("ends_at cancel_at ends_on end_date end_at"), ENDED = list("ended_at ended_on terminated_at deactivated_at closed_at");
const PLAN = list("plan plan_name plan_key plan_code plan_slug plan_type tier package product product_name");
/** What a plan is called in a table of its own. */
const NAMED = /^(name|title|key|slug|code)$/;
const EVERY = list("billing_interval billing_period billing_cycle billing_frequency payment_interval payment_frequency recurring_interval plan_interval plan_period renewal_interval interval period cycle frequency interval_months billing_interval_months period_months term_months");
const PRICE = list("monthly_price price_monthly price_per_month monthly_amount amount_monthly monthly_fee monthly_cost mrr recurring_amount subscription_amount subscription_price plan_price unit_price unit_amount price_per_seat price_per_unit price_per_user amount price fee yearly_price price_yearly price_per_year annual_price price_annual annual_amount yearly_amount annual_fee arr");

/** "price_in_cents" and "price_sek" are both a price. */
const plainPrice = (name: string) => { const short = name.replace(/_(in_)?(cents|minor|pence|ore)$/, ""); return currencyNamed(short) ? short.slice(0, -4) : short; };
export const priceIn = (table: Table) => PRICE.flatMap(name => table.columns.find(column => isNumber(column) && plainPrice(snake(column.name)) === name) ?? [])[0];
/** How often a price is paid, when its name says so. */
const paidEvery = (column: Column) => { const name = snake(column.name); return /(^|_)(month|monthly|mrr)(_|$)/.test(name) ? "month" : /(^|_)(year|yearly|annual|arr)(_|$)/.test(name) ? "year" : undefined; };
const saysHowOften = (column: Column) => (isText(column) || isNumber(column)) && (!column.values?.length || column.values.some(value => intervalIn(value) !== undefined));
const intervalOf = (table: Table) => by(table, EVERY, saysHowOften);

type Priced = Pick<SubscriptionStream, "amount" | "divide_by" | "currency" | "interval">;
/** What a column with a price says about money. `at` is how its table is written in the mapping. */
export function pricedBy(table: Table, price: Column, currency: string, at: (column: string) => string): Priced {
  const money = moneyFrom(table, price, currency), own = columnIn(money.currency), said = paidEvery(price), every = said ? undefined : intervalOf(table)?.name;
  return { amount: at(price.name), ...(money.divide_by ? { divide_by: money.divide_by } : {}), ...(own ? { currency: { column: at(own) } } : money.currency !== currency ? { currency: money.currency as string } : {}), ...(said && said !== "month" ? { interval: said } : every ? { interval: { column: at(every) } } : {}) };
}

/* What the form offers */

/** Columns that could say how long a period is, which plan it is, and how it is right now. */
export const intervalColumns = (table: Table) => table.columns.filter(column => saysHowOften(column) && (EVERY.includes(snake(column.name)) || !!column.values?.some(value => intervalIn(value) !== undefined)));
export const planColumns = (table: Table, isPlans = false) => table.columns.filter(column => isText(column) && (PLAN.includes(snake(column.name)) || (isPlans ? NAMED : /(^|_)(plan|tier|package|product|level|name)(_|$)/).test(snake(column.name))));
export const statusColumns = (table: Table) => table.columns.filter(column => column.type === "boolean" || (isText(column) && (!!column.values?.length || /(^|_)(status|state)$/.test(snake(column.name)))));

const THEIRS = /(^|_)(stripe|polar|paddle|dodo|dodopayments|creem|woocommerce|woo|wc|shopify|external|subscription|customer|billing|payments?|provider|processor|gateway)(_|$)/;
/** What is said about one of them, such as "billing_interval" and "payment_method". */
const ABOUT = /(^|_)(interval|period|cycle|frequency|status|state|type|kind|mode|plan|method|currency|reason|country|city|region|zip|postcode|locale|language|url|link)$/;
/** Columns that could hold what a payment provider calls a customer or a subscription. */
export const theirIdColumns = (table: Table) => table.columns.filter(column => isTheirId(column) && THEIRS.test(snake(column.name)) && !column.values?.length && !ABOUT.test(snake(column.name)) && !namesPerson(snake(column.name)));
/** A table can also go by the id from there. */
export const theirKey = (table: Table) => table.columns.filter(column => table.key?.length === 1 && column.name === table.key[0] && isTheirId(column) && !theirIdColumns(table).includes(column));

/** The table of plans that a row points into, by a foreign key or by a name such as "plan_id". */
export function plansOf(table: Table, tables: Table[]): { column: string; table: Table; id: string } | undefined {
  for (const column of table.columns) {
    const ref = table.refs.find(item => item.column === column.name), [, word, end] = snake(column.name).match(/^(.*?)(?:_(id|key|slug|code|name))?$/)!;
    const to = tables.find(other => other !== table && (ref ? other.name === ref.table : singular(base(other.name)) === word)), id = ref?.to ?? to?.columns.find(item => snake(item.name) === (end ?? "id") && item.type === column.type && to.unique.includes(item.name))?.name;
    if (to && id && /(^|_)(plan|price|product|package|tier)$/.test(singular(base(to.name)))) return { column: column.name, table: to, id };
  }
}

export const soldAgain = (table: Table) => /(^|_)(subscription|billing|contract|license|licence|agreement|plan)$/.test(singular(base(table.name)));
export interface Sold { stream: Line<SubscriptionStream>; /** A column says what it costs. */ priced: boolean; /** It is about something that is paid again and again. */ sure: boolean; /** A column says what it is called at the provider that is connected, so it counts once. */ named: boolean }

/** What a table of subscriptions says about them. Nothing when it does not lead to a customer, or has no first day. */
export function soldIn(table: Table, tables: Table[], link: Pick<EventStream, "account" | "through">, currency: string, connected?: readonly string[]): Sold | undefined {
  const started = by(table, STARTED, column => isTime(column) && !column.empty) ?? by(table, CREATED, isTime) ?? by(table, STARTED, isTime);
  if (!link.account || !started) return undefined;
  const date = (names: string[]) => by(table, names, column => isTime(column) && column.empty && column !== started)?.name, text = (names: string[]) => by(table, names, isText)?.name, trial = by(table, TRIAL, isTime)?.name;
  const plans = plansOf(table, tables), own = priceIn(table), theirs = own || !plans ? undefined : priceIn(plans.table), price = own ?? theirs;
  const money = own ? pricedBy(table, own, currency, name => name) : theirs && pricedBy(plans!.table, theirs, currency, plansColumn);
  // The plan can have a price for each period, and the row then says which of them it is.
  const every = price && paidEvery(price) ? undefined : intervalOf(table)?.name;
  const plan = text(PLAN) ?? (plans && [by(plans.table, list("name title key slug code"), isText)?.name].map(name => name && plansColumn(name))[0]);
  const status = by(table, list("status state subscription_status stripe_status"), isText) ?? by(table, list("is_active active is_enabled enabled"), column => column.type === "boolean");
  // A price for one of something is multiplied. "seats" next to any other price can be how many are allowed.
  const count = by(table, price && /unit|seat|user/.test(snake(price.name)) ? list("quantity seats seat_count number_of_seats units users") : own ? [] : ["quantity"], isNumber)?.name;
  const paid = date(trial ? PAID_FROM : PAID_FROM.filter(name => name !== "activated_at")), canceled = date(CANCELED), ends = date(ENDS), ended = date(ENDED), changed = cursorOf(table);
  const { column: subscription, sure: named } = theirId(table, "subscription", connected, true), { column: customer } = theirId(table, "customer", connected);
  const stream: Line<SubscriptionStream> = {
    ...(changed ? { cursor: changed } : {}), account: link.account, ...(link.through ? { through: link.through } : {}), started: started.name, ...(trial ? { trial_ends: trial } : {}), ...(paid ? { paid_from: paid } : {}), ...(canceled ? { canceled } : {}), ...(ends ? { ends } : {}), ...(ended ? { ended } : {}),
    ...(status ? { status: { column: status.name } } : {}), ...(plan ? { plan } : {}),
    ...(money ?? (plan ? { prices: {} } : {})), ...(every ? { interval: { column: every } } : {}), ...(count ? { quantity: count } : {}), ...(subscription ? { stripe_subscription: subscription } : {}), ...(customer ? { stripe_customer: customer } : {}),
  };
  if (plans && JSON.stringify(stream).includes(`"${plansColumn("")}`)) stream.plans = { column: plans.column, table: plans.table.name, id: plans.id };
  return { stream: others("subscriptions", stream, table, 4), priced: !!money, named, sure: /(^|_)(subscription|billing)$/.test(singular(base(table.name))) || !!(trial || every || money?.interval || (price && paidEvery(price))) };
}

/* Leads */

const ASKED = /(^|_)(lead|prospect|inquiry|enquiry|callback|form_submission|early_access|beta_signup|(wait_?list|waiting_list)(_(entry|signup|user))?|(demo|contact|callback|call|quote|quotation|offer|sales|trial|access|info|information)_(request|inquiry|enquiry|form|submission|message|booking|signup))$/;
export const asksFor = (table: Table) => ASKED.test(singular(base(table.name)));

/** What a table of people who raised a hand says about them. `owner` is the column with the customer they became. */
export function askedIn(table: Table, owner?: Column): Line<LeadStream> | undefined {
  const time = by(table, CREATED, isTime) ?? table.columns.find(isTime), text = (names: string) => by(table, list(names), isText)?.name;
  if (!time) return undefined;
  const kind = by(table, list("kind type lead_type request_type form_name form interest"), column => isText(column) && !!column.values?.length), word = singular(base(table.name)).replace(/_(entry|submission|signup|user)$/, "").replace(/_/g, " ");
  const status = text("status state stage lead_status outcome result"), visit = text("frondsight_visit fs_visit visit visit_key visit_id"), path = text("page_path form_path page page_url submitted_from source_page source_url origin_url");
  return others("leads", {
    cursor: cursorOf(table, time)!, kind: kind ? { column: kind.name } : / ?(lead|prospect)$/.test(word) ? "Lead" : word.charAt(0).toUpperCase() + word.slice(1), time: time.name,
    ...(owner ? { account: owner.name } : {}), ...(status ? { status } : {}), ...(visit ? { visit } : {}), ...(path ? { path } : {}), ...cameFrom(table),
  }, table, 6);
}
