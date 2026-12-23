import { expect } from "vitest";
import { sizeOf, usageOf, written, type Measured } from "../lib/usage/meter.ts";
import { sql } from "./helpers.ts";

/** What is really there, counted from the rows. Nothing may be stored before the workspace was made, or in another month than this one. */
export async function recount(workspace: string) {
  const [found] = await sql<{ events: number; browser: number; bytes: number }>(`select count(*) as events, count(*) filter (where e.source = 'browser') as browser, coalesce(sum(${sizeOf("events", "e")}), 0) as bytes
    from frondsight.events e join frondsight.sites s on s.id = e.site_id where s.workspace_id = $1`, [workspace]);
  for (const table of ["leads", "accounts", "users", "subscriptions", "subscription_changes", "stripe_customers"] as Measured[])
    found.bytes += (await sql<{ bytes: number }>(`select coalesce(sum(${sizeOf(table, "x")}), 0) as bytes from frondsight.${table} x join frondsight.sites s on s.id = x.site_id where s.workspace_id = $1`, [workspace]))[0].bytes;
  return found;
}

/** The one rule about counting: what `usage` says is what is there. `all` adds up every day, so events of any month may be there. */
export async function expectCounted(workspace: string) {
  await written(true);
  const [counted] = await sql("select coalesce(sum(events), 0) as events, coalesce(sum(browser), 0) as browser, coalesce(sum(bytes), 0) as bytes from frondsight.usage where workspace_id = $1", [workspace]);
  expect(counted).toEqual(await recount(workspace));
  return usageOf(workspace);
}
