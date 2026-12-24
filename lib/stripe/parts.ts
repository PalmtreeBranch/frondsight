/**
 * What only messages tell. Without a key, Stripe says up to four times that one payment came in: as a payment by itself, as
 * the part of an invoice, as the invoice and as the checkout, and in any order. A checkout names its payment. An invoice has
 * named none since the version of March 2025. Which payment was for which invoice is a message of its own then, and it only
 * comes to whoever has asked for it.
 *
 * So a payment counts as soon as anybody speaks of it, and turns into the invoice or the checkout that it was for. As long as
 * nobody has said which one that is, the same amount from the same customer at the same time is taken for the same money. A
 * row says of itself that this is only likely (`guess`), and when it turns out to be something else, both find their place.
 * `invoice` stands in a payment whose invoice has not come yet, and in each part of one that was paid in parts. What was read
 * with a key has neither, because Stripe says all of it at once there.
 */
import type { Queryable } from "../core/db.ts";
import { dropEvents, insertEvent } from "../ingest/event.ts";
import type { Props } from "../ingest/privacy.ts";
import { fromMinor, toMinor } from "./amounts.ts";
import type { Money } from "./record.ts";

/** A payment by itself, an invoice or a part of one, a checkout. */
export interface Row { id: string; key: string; name: string; at: Date; account: string | null; user: string | null; minor: number; currency: string; props: Props }

const find = async (db: Queryable, siteId: string, where: string, ...values: unknown[]): Promise<Row[]> => (await db.query(
  `select e.id::text, e.dedupe_key as key, e.name, e.ts as at, e.account_id as account, e.user_id as "user", coalesce(e.was, e.revenue)::float8 as amount, coalesce(e.was_currency, e.currency) as currency, e.props
   from frondsight.events e where e.site_id = $1 and e.source = 'stripe' and e.revenue is not null and ${where}`, [siteId, ...values])).rows.map(({ amount, ...row }) => ({ ...row, minor: toMinor(amount, row.currency) }) as Row);
/** What is here of a payment, apart from what went back of it. */
export const ofPayment = (db: Queryable, siteId: string, payment: string) => find(db, siteId, "e.props ->> 'payment' = $2 and e.name <> 'refund' order by e.id", payment);
/** What is here of an invoice: what nobody knows the payment of comes first, then what was only guessed. */
export const ofInvoice = (db: Queryable, siteId: string, invoice: string) =>
  find(db, siteId, "(e.dedupe_key = $2 or e.props ->> 'invoice' = $3) and e.name = 'invoice_paid' order by e.props ->> 'payment' is not null, e.props ->> 'guess' is null, e.ts, e.id", `st:${invoice}`, invoice);
/** The payments that wait for an invoice. */
export const waitingFor = (db: Queryable, siteId: string, invoice: string) => find(db, siteId, "e.props ->> 'invoice' = $2 and e.name = 'payment_received' order by e.ts, e.id", invoice);
/** Which invoice a row is a part of. */
export const billOf = (row: Row) => row.key.slice(3).split("/")[0];

/** At the same time: Stripe says that a payment worked and that an invoice is paid within seconds. */
const SAME = "2 minutes";
/** The other half of the same money, as far as somebody can tell: an invoice that nobody knows the payment of, or a payment that nobody knows the invoice of. */
export async function nearest(db: Queryable, siteId: string, name: "invoice_paid" | "payment_received", { customer, minor, currency, at }: { customer: unknown; minor: number; currency: string; at: Date }): Promise<Row | undefined> {
  if (!customer) return undefined;
  return (await find(db, siteId, `e.props ->> 'customer' = $2 and e.name = $3 and e.props ->> '${name === "invoice_paid" ? "payment" : "invoice"}' is null and coalesce(e.was, e.revenue) = $4 and coalesce(e.was_currency, e.currency) = $5
    and e.ts between $6::timestamptz - interval '${SAME}' and $6::timestamptz + interval '${SAME}' order by abs(extract(epoch from e.ts - $6::timestamptz)), e.id limit 1`, customer, name, fromMinor(minor, currency), currency, at))[0];
}

/** An invoice can stay open for this long, and be paid bit by bit. Of so many payments the ones are looked for that make up its sum. */
const OPEN = "90 days", FEW = 12;
/** The fewest of these payments that are together exactly as much as an invoice. */
function together(rows: Row[], total: number, fits: (set: Row[]) => boolean): Row[] {
  let best: Row[] = [];
  const look = (from: number, left: number, set: Row[]): void => {
    if (!left) { if (set.length > 1 && fits(set) && (!best.length || set.length < best.length)) best = set; return; }
    for (let i = from; i < rows.length; i++) if (rows[i].minor <= left) look(i + 1, left - rows[i].minor, [...set, rows[i]]);
  };
  look(0, total, []);
  return best;
}
/** The payments of one customer that nobody knows the invoice of, and that are together this one. The last of them came in when it was paid. */
async function adding(db: Queryable, siteId: string, { customer, minor, currency, at }: { customer: unknown; minor: number; currency: string; at: Date }, one?: Row): Promise<Row[]> {
  const others = await find(db, siteId, `e.props ->> 'customer' = $2 and e.name = 'payment_received' and e.props ->> 'invoice' is null and coalesce(e.was_currency, e.currency) = $3
    and e.ts between $4::timestamptz - interval '${OPEN}' and $4::timestamptz + interval '${SAME}' order by e.ts desc, e.id limit ${FEW}`, customer, currency, at);
  return together([...(one ? [one] : []), ...others], minor, set => (!one || set.includes(one)) && set.some(row => Math.abs(row.at.getTime() - at.getTime()) <= 120_000));
}
/** An invoice that is here without its payments, when this one and others that are here make up its sum. */
export async function pieceOf(db: Queryable, siteId: string, one: Row): Promise<{ invoice: string; parts: Row[] } | undefined> {
  const { customer } = one.props;
  if (!customer) return undefined;
  for (const bill of await find(db, siteId, `e.props ->> 'customer' = $2 and e.name = 'invoice_paid' and e.props ->> 'payment' is null and coalesce(e.was, e.revenue) > $3 and coalesce(e.was_currency, e.currency) = $4
    and e.ts between $5::timestamptz - interval '${SAME}' and $5::timestamptz + interval '${OPEN}' order by e.ts, e.id limit ${FEW}`, customer, fromMinor(one.minor, one.currency), one.currency, one.at)) {
    const parts = await adding(db, siteId, { ...bill, customer }, one);
    if (parts.length) return { invoice: billOf(bill), parts };
  }
  return undefined;
}

const write = (db: Queryable, siteId: string, { key, name, at, account, user, minor, currency, props }: Omit<Row, "id">) =>
  insertEvent(db, { siteId, ts: at, name, source: "stripe", accountId: account, userId: user, revenue: fromMinor(minor, currency), currency, props, dedupe: key }, true);
export const drop = (db: Queryable, siteId: string, row: Row) => dropEvents(db, "site_id = $1 and id = $2", [siteId, row.id]);
/** A payment and an invoice that are likely to be the same money. */
export const take = (db: Queryable, siteId: string, bill: Row, payment: unknown) => write(db, siteId, { ...bill, props: { ...bill.props, payment: String(payment), guess: true } });

/** An invoice whose payment was that of something else. It takes what is left and fits, or waits for its own. Gives back which payment that is. */
export async function reopen(db: Queryable, siteId: string, row: Row): Promise<string[]> {
  const { payment, guess, ...props } = row.props, next = await nearest(db, siteId, "payment_received", { ...row, customer: props.customer }), open = { ...row, props };
  if (!next) { await write(db, siteId, open); return []; }
  await drop(db, siteId, next); await take(db, siteId, open, next.props.payment);
  return [String(next.props.payment)];
}
/**
 * Takes out an invoice, a checkout or a payment that does not count here, under each of its numbers and with all that went back
 * of it. An invoice that only seemed to have been paid by it waits for its own payment again. Gives back what is gone.
 */
export async function takeOut(db: Queryable, siteId: string, key: string, payments: string[]): Promise<Row[]> {
  const found = new Map<string, Row>(), add = async (where: string, value: string) => { for (const row of await find(db, siteId, where, value)) found.set(row.id, row); };
  await add("e.dedupe_key = $2", `st:${key}`);
  if (key.startsWith("in_")) await add("e.props ->> 'invoice' = $2", key);
  const own = [...found.values()].flatMap(({ props }) => (typeof props.payment === "string" && !props.guess ? [props.payment] : []));
  for (const payment of new Set([...payments, ...own])) await add("e.props ->> 'payment' = $2", payment);
  const wrong = [...found.values()].filter(row => row.props.guess && billOf(row) !== key), gone = [...found.values()].filter(row => !wrong.includes(row));
  for (const row of gone) await drop(db, siteId, row);
  for (const row of wrong) await reopen(db, siteId, row);
  return gone;
}
/** A payment that was taken for that of an invoice, and was for something else. */
export async function free(db: Queryable, siteId: string, row: Row): Promise<string[]> {
  const payment = String(row.props.payment), { customer } = row.props, bill = await nearest(db, siteId, "invoice_paid", { ...row, customer });
  if (bill) await take(db, siteId, bill, payment);
  else if (!(await ofPayment(db, siteId, payment)).length) await write(db, siteId, { ...row, key: `st:${payment}`, name: "payment_received", props: { ...(customer ? { customer } : {}), payment } });
  return [payment];
}

/**
 * Stripe says that this payment was for that invoice, or with `likely` it only looks like it. `rows` is what is here of the
 * payment. Gives back the payments that have another place now, or null when the invoice has not come yet.
 */
export async function belongs(db: Queryable, siteId: string, { payment, minor, at }: { payment: string; minor: number; at: Date }, invoice: string, rows: Row[], likely = false): Promise<string[] | null> {
  const own = rows.find(row => row.name === "invoice_paid" && billOf(row) === invoice), alone = rows.find(row => row.name === "payment_received"), wrong = rows.filter(row => row.props.guess && row !== own), moved = [payment];
  if (own) {
    const { guess, ...props } = own.props;
    if (guess) await write(db, siteId, { ...own, props });
    return moved;
  }
  const known = await ofInvoice(db, siteId, invoice), bill = known.find(row => !row.props.payment || row.props.guess);
  if (!known.length) {
    if (!wrong.length) return null;
    const [{ props: { customer }, ...row }] = wrong;
    await write(db, siteId, { ...row, key: `st:${payment}`, name: "payment_received", props: { ...(customer ? { customer } : {}), payment, invoice } });
  }
  if (bill) {
    const { payment: other, guess, ...rest } = bill.props, props = { ...rest, payment, ...(likely ? { guess: true } : {}) }, left = bill.minor - minor, part = `st:${invoice}/${payment}`, move = (row: Row) => db.query("update frondsight.events set dedupe_key = $3 where site_id = $1 and id = $2", [siteId, row.id, part]);
    // It was paid in parts, and this is one of them. What is left waits for the next one. Whoever was told of this payment is not told again.
    if (left > 0) {
      if (alone) await move(alone);
      await write(db, siteId, { ...bill, key: part, at, minor, props: { ...props, invoice } }); await write(db, siteId, { ...bill, minor: left, props: { ...rest, invoice } });
    } else {
      if (bill.key !== `st:${invoice}`) await move(bill);
      // Paid at once, it is money of the moment at which the invoice was paid. In parts, each one has its own day.
      await write(db, siteId, { ...bill, key: bill.key === `st:${invoice}` ? bill.key : part, at: known.length > 1 ? at : bill.at, props });
      if (alone) await drop(db, siteId, alone);
    }
    for (const row of wrong) moved.push(...await reopen(db, siteId, row));
    if (other) moved.push(...await free(db, siteId, bill));
    return moved;
  }
  // The invoice is here with all of its payments, so this one is in its sum already.
  if (alone && known.length) await drop(db, siteId, alone);
  for (const row of wrong) moved.push(...await reopen(db, siteId, row));
  return moved;
}

/** The parts in which an invoice was paid. The first of them stands under the key of the invoice. */
export function inParts(invoice: string, total: number, parts: Omit<Money, "key" | "name">[]): Money[] {
  const listed = parts.reduce((sum, part) => sum + part.minor, 0);
  return parts.toSorted((a, b) => a.at.getTime() - b.at.getTime()).map((part, index) => ({ ...part, name: "invoice_paid", key: index ? `${invoice}/${part.payment ?? index}` : invoice, minor: part.minor + (index ? 0 : total - listed) }));
}
/** An invoice as a message tells of it, put together with what was told of its payments before. One that is here already stays as it is. */
export async function billed(db: Queryable, siteId: string, whole: Money, customer: string | null, currency: string): Promise<Money[]> {
  const invoice = whole.key;
  if ((await ofInvoice(db, siteId, invoice)).length) return [whole];
  const parts: Omit<Money, "key" | "name">[] = (await waitingFor(db, siteId, invoice)).map(row => ({ payment: String(row.props.payment), minor: row.minor, at: row.at })), left = whole.minor - parts.reduce((sum, part) => sum + part.minor, 0);
  if (left > 0) {
    const named = parts.some(part => part.payment === whole.payment) ? null : whole.payment, open = { customer, minor: left, currency, at: whole.at }, near = named ? undefined : await nearest(db, siteId, "payment_received", open);
    const likely = near ? [near] : named || !customer ? [] : await adding(db, siteId, open);
    if (likely.length) parts.push(...likely.map(row => ({ minor: row.minor, at: near ? whole.at : row.at, payment: String(row.props.payment), guess: true })));
    else parts.push({ minor: left, at: whole.at, payment: named });
  }
  // One payment can be for several invoices, and brings more than this one takes.
  const [only] = parts;
  return parts.length > 1 && left >= 0 ? inParts(invoice, whole.minor, parts).map(item => ({ ...item, invoice })) : [{ ...whole, ...(only ? { payment: only.payment, guess: only.guess } : {}) }];
}
