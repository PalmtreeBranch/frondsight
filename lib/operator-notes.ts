import { sql } from "./core/db.ts";
import { hosted } from "./core/env.ts";

/** Names, addresses and errors come from customers. With control characters in them, a name could rewrite the screen of whoever reads the log. */
export const printable = (text: string) => text.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, " ").trim();

/**
 * Something that a person has to look at. It goes to the log at once, and once a day by mail with everything else that is new.
 * `key` says what it is about: the same text is told once, another one under the same key again. It never throws, because
 * whoever calls it has something else to finish.
 */
export async function tellOperator(key: string, text: string): Promise<void> {
  const note = printable(text);
  try {
    const told = !hosted() || (await sql(
      `insert into frondsight.operator_notes as n (key, text) values ($1, $2)
       on conflict (key) do update set text = excluded.text, noted_at = now(), sent_at = null where n.text <> excluded.text returning 1`, [key, note])).length;
    if (told) console.warn(`[frondsight] for the operator: ${note}`);
  } catch (error) { console.error(`[frondsight] for the operator: ${note} (not stored: ${error instanceof Error ? error.message : error})`); }
}
