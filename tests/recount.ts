import { expect } from "vitest";
import { sizeOf, usageOf, written, type Measured } from "../lib/usage/meter.ts";
import { sql } from "./helpers.ts";

/** Every table that takes up room besides the events. The type complains when one is missing. */
const TABLES = Object.keys({ leads: 1, accounts: 1, users: 1, subscriptions: 1, subscription_changes: 1, stripe_customers: 1, spend: 1 } satisfies Record<Exclude<Measured, "events">, 1>) as Measured[];
/** What is really there, counted from the rows. Nothing may be stored before the workspace was made, or in another month than this one. */
export async function recount(workspace: string) {
  const [found] = await sql<{ events: number; browser: number; bytes: number }>(`select count(*) as events, count(*) filter (where e.source = 'browser') as browser, coalesce(sum(${sizeOf("events", "e")}), 0) as bytes
    from frondsight.events e join frondsight.sites s on s.id = e.site_id where s.workspace_id = $1`, [workspace]);
  for (const table of TABLES)
    found.bytes += (await sql<{ bytes: number }>(`select coalesce(sum(${sizeOf(table, "x")}), 0) as bytes from frondsight.${table} x join frondsight.sites s on s.id = x.site_id where s.workspace_id = $1`, [workspace]))[0].bytes;
  return found;
}

/** The meter gets the numbers of what is there right now, for a test that changed rows behind its back. */
export async function asItIs(workspace: string, day = new Date()) {
  await written(true); await sql("delete from frondsight.usage where workspace_id = $1", [workspace]); const { events, browser, bytes } = await recount(workspace);
  await sql("insert into frondsight.usage (workspace_id, day, events, browser, bytes) values ($1, $2, $3, $4, $5)", [workspace, day, events, browser, bytes]);
}

/** The one rule about counting: what `usage` says is what is there. `all` adds up every day, so events of any month may be there. */
export async function expectCounted(workspace: string) {
  await written(true);
  const [counted] = await sql("select coalesce(sum(events), 0) as events, coalesce(sum(browser), 0) as browser, coalesce(sum(bytes), 0) as bytes from frondsight.usage where workspace_id = $1", [workspace]);
  expect(counted).toEqual(await recount(workspace));
  return usageOf(workspace);
}
