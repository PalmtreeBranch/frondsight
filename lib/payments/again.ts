/** "Read everything again", for Stripe and for the others alike. What is there is put right, nothing counts twice, and what somebody chose to ignore stays out. */
import { runSoon } from "../chores/soon.ts";
import { one } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { siteById } from "../core/sites.ts";
import { clock } from "../format.ts";
import { refusal } from "../usage/meter.ts";
import { providerBy } from "./all.ts";
import { PAYMENTS } from "./names.ts";

const HOUR = 3_600_000;
interface Row { stage: string | null; again: number | null }

/** It begins with the next turn. Once an hour is enough, because every page is asked for anew, and that goes off what a key may ask. With `dry` it only says why it cannot. */
export async function readAgain(siteId: string, id: unknown, now = new Date(), dry = false): Promise<void> {
  const other = id === "stripe" ? null : providerBy(id), site = await siteById(siteId, true);
  if (id !== "stripe" && !other) throw new Error("There is no payment provider by that name.");
  if (!site) throw new Error("This site no longer exists.");
  const name = other?.name ?? "Stripe", [table, where, given] = other ? ["payment_connections", "site_id = $1 and provider = $2", [site.id, other.id]] : ["stripe_connections", "site_id = $1", [site.id]];
  const row = await one<Row>(`select stage, (counts ->> 'again')::float8 as again from frondsight.${table} where ${where}`, given), no = hosted() && row && await refusal(site, "payments", now);
  if (!row) throw new Error(`${name} is not connected.`);
  if (no) throw new Error(no.text);
  if (row.stage) throw new Error(`Everything from ${name} is being read right now. It can be read again once that is done.`);
  if (row.again && now.getTime() - row.again < HOUR) throw new Error(`Everything from ${name} was read again within the last hour. The next time is possible at ${clock(new Date(row.again + HOUR), site.timezone)}.`);
  if (dry) return;
  // By the clock of whoever compares it later, which is not that of the database.
  await one(`update frondsight.${table} set again_at = $${given.length + 1}, asked_at = null, counts = counts - 'next' where ${where} and stage is null returning 1`, [...given, now]);
  if (other) await runSoon(PAYMENTS, site.id);
}
