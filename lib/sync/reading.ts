/** What reading any kind of line has in common. */
import { gatherStatistics, one, quoteIdent as q, sql, type Queryable } from "../core/db.ts";
import { sha256 } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";
import { linkCustomers } from "../stripe/owner.ts";
import type { Reader } from "./connection.ts";
import type { Line, Mapping } from "./mapping.ts";
import { accountOf, countRows, relationOf } from "./rows.ts";

export interface Source { id: string; site_id: string; name: string; url_env: string; mapping: Mapping; version: number; enabled: boolean; last_started_at: Date | null; last_ok_at: Date | null; last_error: string | null; warnings: string[]; created_at: Date }

/** One read of one database. */
export interface Reading { reader: Reader; site: Site; source: Source; warnings: Set<string>; growth: Growth }

export const cursorOf = async (source: Source, stream: string) => (await one<{ cursor_ts: string | null }>("select cursor_ts from frondsight.source_cursors where source_id = $1 and stream = $2", [source.id, stream]))?.cursor_ts ?? null;

/** The mapping was changed or removed while it was being read. Whoever changed it starts a new read. */
export class Changed extends Error {}
/** Each page is stored only while the mapping is still the one it was read with. First in the transaction, like whoever changes it. */
export async function hold(db: Queryable, source: Source) {
  if (!(await db.query("select 1 from frondsight.sources where id = $1 and version = $2 for share", [source.id, source.version])).rowCount) throw new Changed();
}
export const SAVE_CURSOR = `insert into frondsight.source_cursors as c (source_id, stream, cursor_ts, rows_synced) values ($1, $2, $3, $4)
  on conflict (source_id, stream) do update set cursor_ts = excluded.cursor_ts, cursor_id = null, rows_synced = c.rows_synced + excluded.rows_synced, updated_at = now()`;
/** The last rows are read again every time, so adding them up would say nothing. This is how many the table has. */
export const saveCount = async ({ reader, source }: Reading, line: Line) => { await sql("update frondsight.source_cursors set rows_synced = $3 where source_id = $1 and stream = $2", [source.id, line.stream.name, (await countRows(reader.read, line)).rows]); };

/** Asks Postgres to look at many new rows on the way, so the pages are quick while a first read still runs. */
export class Growth {
  private rows = 0;
  private seen = 0;
  async add(rows: number) { this.rows += rows; if (this.rows >= 5_000 && this.rows >= this.seen * 4) await this.look(); }
  async end() { if (this.rows >= 5_000 && this.rows > this.seen) await this.look(); }
  private async look() { this.seen = this.rows; await gatherStatistics(["events", "accounts", "users", "subscriptions", "subscription_changes", "leads"]); }
}

/** What a row said the last time, so that one that says the same again costs nothing. */
export const markOf = (value: unknown) => sha256(JSON.stringify(value)).slice(0, 24);

/** Whose the customers in Stripe are, as the rows of one line say it. A row that only names a subscription says it too, because Stripe knows who pays for that. */
export async function linkPayers(db: Queryable, { reader, site, source, warnings }: Reading, { stream }: Line<"accounts"> | Line<"subscriptions">, pairs: [customer: string, account: string][]) {
  const table = relationOf(stream.table).sql, named = async (column: string, values: string[]) => (await reader.read(`select distinct ${table}.${q(column)}::text as value, ${accountOf(stream)}::text as account from ${table} where ${table}.${q(column)}::text = any($1)`, [values])) as { value: string; account: string }[];
  const others = await linkCustomers(db, site.id, pairs, source.id, async customers => {
    const paid = "stripe_subscription" in stream && stream.stripe_subscription ? new Map((await db.query("select substr(id, 4) as id, customer_id as customer from frondsight.subscriptions where site_id = $1 and source = 'stripe' and customer_id = any($2)", [site.id, customers])).rows.map(row => [row.id as string, row.customer as string])) : new Map<string, string>();
    return [
      ...(stream.stripe_customer ? await named(stream.stripe_customer, customers) : []).map((row): [string, string] => [row.value, row.account]),
      ...("stripe_subscription" in stream && stream.stripe_subscription && paid.size ? await named(stream.stripe_subscription, [...paid.keys()]) : []).map((row): [string, string] => [paid.get(row.value)!, row.account]),
    ];
  });
  if (others) warnings.add(`${stream.name}: some customers in Stripe already belong to another account, and stay there.`);
}
