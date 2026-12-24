/**
 * The page that buyers come back to. Stripe, Polar and Paddle write the number of a checkout into its address, when the shop
 * asks for that. The page view brings the number along, so the payment with it belongs to that visit, also when nothing else
 * says so: the link stood in a mail, or the button was Stripe's own.
 *
 * Either of the two can be here first. So both write down what they know, the one waits while the other is writing, and
 * whoever comes second finds both. Only a hash of the number is kept, for three days or until the visit is erased.
 */
import type { Queryable } from "../core/db.ts";
import { sha256 } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";
import { storing, there } from "../usage/meter.ts";
import { holdPayers, tieGuest, tieVisit } from "./owner.ts";

const DAY = 86_400_000;
/** What the numbers of the three look like. Nothing else that stands in an address does, so what a page calls "session_id" or "checkout_id" for reasons of its own is none. */
const LOOKS = [/^cs_(?:live|test)_[A-Za-z0-9]{10,200}$/, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, /^txn_[0-9a-z]{20,40}$/];
/** The script brings it with the name that it has in the address, as in checkout_id=..., because that keeps the script small. One that a browser kept for a day brings the number alone. */
export function checkoutNumber(value: unknown): string | null {
  const said = typeof value === "string" ? value.slice(value.indexOf("=") + 1) : "", number = said.startsWith("cs_") ? said : said.toLowerCase();
  return LOOKS.some(look => look.test(number)) ? number : null;
}
const mark = (number: string) => sha256(`checkout ${number}`);

/** The number of a payment, as long as somebody can still come to the page with it. */
export const freshCheckout = (number: string | null | undefined, at: Date, now = new Date()): string | null => (number && now.getTime() - at.getTime() < 3 * DAY ? checkoutNumber(number) : null);

/** A page view came with this number, and `visit` is what the script calls it. The first one keeps it. When a payment is here already that waits for the page, it belongs to this visit from now on. One that knew its visit by itself has left nothing here. */
export async function keepCheckout(site: Pick<Site, "id" | "workspace_id">, number: string, visit: string): Promise<void> {
  await storing(site, async db => {
    const { rows: [first] } = await db.query(`insert into frondsight.checkouts as c (site_id, key, visit) select $1, $2, $3 where exists (select 1 from frondsight.events e where e.site_id = $1 and e.dedupe_key = 'b:' || $3)
      on conflict (site_id, key) do update set visit = excluded.visit where c.visit is null returning c.customer_id as customer, c.user_id as "user", c.named, ${there("c")} as waits`, [site.id, mark(number), visit]);
    if (!first?.waits) return;
    await holdPayers(db, site.id, [first.user], [visit]);
    if (first.customer) await tieVisit(db, site.id, first.customer, visit, first.user, first.named);
    else if (number.startsWith("cs_")) await tieGuest(db, site.id, `st:${number}`, visit, first.user);
  });
}

/** Payments with such numbers are written down. Gives back the visits that came with them, and leaves whom they named here for those that are still to come. */
export async function visitsWith(db: Queryable, siteId: string, paid: { number: string; customer: string | null; user: string | null; /** It names the account itself. */ named: boolean }[]): Promise<Map<string, string>> {
  const numbers = new Map(paid.map(({ number }) => [mark(number), number]));
  if (!numbers.size) return new Map();
  // In one order for all, so that no two wait for each other. A payment and its subscription have one number.
  const { rows } = await db.query(`insert into frondsight.checkouts as c (site_id, key, customer_id, user_id, named) select $1, t.key, max(t.customer), max(t.person), bool_or(t.named) from unnest($2::text[], $3::text[], $4::text[], $5::boolean[]) as t (key, customer, person, named) group by t.key order by t.key
    on conflict (site_id, key) do update set customer_id = coalesce(c.customer_id, excluded.customer_id), user_id = coalesce(c.user_id, excluded.user_id), named = c.named or excluded.named returning c.key, c.visit`, [siteId, paid.map(({ number }) => mark(number)), paid.map(({ customer }) => customer), paid.map(({ user }) => user), paid.map(({ named }) => named)]);
  return new Map(rows.filter(row => row.visit).map(row => [numbers.get(row.key)!, row.visit as string]));
}
/** Somebody who was erased paid, so nobody waits for that page. */
export const forgetCheckout = (db: Queryable, siteId: string, number: string) => db.query("delete from frondsight.checkouts where site_id = $1 and key = $2", [siteId, mark(number)]);
