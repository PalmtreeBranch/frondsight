/** "Read everything again", and "Only some products", which needs that as well. For Stripe and for the others alike. What is there is put right, nothing counts twice, and what somebody chose to ignore stays out. */
import { whomToAsk } from "../auth/rights.ts";
import { runSoon } from "../chores/soon.ts";
import { one } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { siteById } from "../core/sites.ts";
import { clock } from "../format.ts";
import { refusal } from "../usage/meter.ts";
import { providerBy } from "./all.ts";
import { PAYMENTS } from "./names.ts";
import { chosenFrom, choosesWords, mayChoose, type Chooser, type Chosen, type Sold } from "./sold.ts";

const HOUR = 3_600_000;
interface Row { stage: string | null; again: number | null; connected_at: Date; created_by: string | null; chosen: Chosen | null; sold: Sold }

/** The connection that is meant, and where its row stands. It throws when nothing can be read for this site just now. */
async function linked(siteId: string, id: unknown, now: Date) {
  const other = id === "stripe" ? null : providerBy(id), site = await siteById(siteId, true);
  if (id !== "stripe" && !other) throw new Error("There is no payment provider by that name.");
  if (!site) throw new Error("This site no longer exists.");
  const name = other?.name ?? "Stripe", [table, where, given] = other ? ["payment_connections", "site_id = $1 and provider = $2", [site.id, other.id]] : ["stripe_connections", "site_id = $1", [site.id]];
  const row = await one<Row>(`select stage, (counts ->> 'again')::float8 as again, connected_at, created_by, chosen, sold from frondsight.${table} where ${where}`, given), no = hosted() && row && await refusal(site, "payments", now);
  if (!row) throw new Error(`${name} is not connected.`);
  if (no) throw new Error(no.text);
  return { site, other, name, table, where, given, row };
}

/** It begins with the next turn. Once an hour is enough, because every page is asked for anew, and that goes off what a key may ask. With `dry` it only says why it cannot. */
export async function readAgain(siteId: string, id: unknown, now = new Date(), dry = false): Promise<void> {
  const { site, other, name, table, where, given, row } = await linked(siteId, id, now);
  if (row.stage) throw new Error(`Everything from ${name} is being read right now. It can be read again once that is done.`);
  if (row.again && now.getTime() - row.again < HOUR) throw new Error(`Everything from ${name} was read again within the last hour. The next time is possible at ${clock(new Date(row.again + HOUR), site.timezone)}.`);
  if (dry) return;
  // By the clock of whoever compares it later, which is not that of the database.
  await one(`update frondsight.${table} set again_at = $${given.length + 1}, asked_at = null, counts = counts - 'next' where ${where} and stage is null returning 1`, [...given, now]);
  if (other) await runSoon(PAYMENTS, site.id);
}

/** What counts by it, always written the same way, to tell whether anything changes. */
const counting = (chosen: Chosen | null) => (chosen ? JSON.stringify([chosen.nameless, [...chosen.products].sort()]) : null);

/**
 * Which products of this account count at this site. `shown` is what stood in the form, and `ticked` what of it somebody wants.
 * What comes in from now on goes by that at once. What came before is put right by reading everything once more: right away, or
 * when the hour since the last time is over. A reading that runs is finished first, unless it has only just begun. `who` is
 * whoever chooses.
 */
export async function chooseProducts(siteId: string, id: unknown, { shown, ticked, nameless }: { shown: readonly string[]; ticked: readonly string[]; nameless: boolean }, who: Chooser, now = new Date()): Promise<boolean> {
  const { site, other, name, table, where, given, row } = await linked(siteId, id, now), chosen = chosenFrom(row.sold, shown, ticked, nameless);
  if (!mayChoose(who, row.created_by)) throw new Error(`${choosesWords(name)}${await whomToAsk(site.workspace_id)}`);
  if (other && !other.names) throw new Error(`${name} does not say for every payment what it was for, so its products cannot be chosen here.`);
  const anew = `${name} was connected anew in the meantime. Load the page again, and look at the list once more.`;
  // The list is that of another account.
  if (shown.length && !shown.some(id => Object.hasOwn(row.sold, id))) throw new Error(anew);
  if (chosen && !chosen.products.length && !chosen.nameless) throw new Error(`Tick at least one, or nothing from ${name} counts here. To take in nothing at all, disconnect it.`);
  // Somebody only said that a new one does not count here. It did not before either.
  const same = counting(chosen) === counting(row.chosen), early = `(stage = '${other ? "past" : "customers"}' and after_id is null) is true`, n = given.length;
  const saved = await one(`update frondsight.${table} set chosen = $${n + 1}::jsonb${same ? "" : `, asked_at = null, again_at = case when ${early} then again_at else $${n + 3} end, counts = (counts - 'next') || case when ${early} then '{}'::jsonb else '{"chose": true}'::jsonb end`} where ${where} and connected_at = $${n + 2} returning 1`,
    [...given, chosen && JSON.stringify(chosen), row.connected_at, ...(same ? [] : [new Date(Math.max(now.getTime(), (row.again ?? 0) + HOUR))])]);
  if (!saved) throw new Error(anew);
  if (other && !same) await runSoon(PAYMENTS, site.id);
  return !same;
}
