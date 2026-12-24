import { about } from "../alerts/match.ts";
import { describeRule, listRules, looksAtAccounts, matches } from "../alerts/rules.ts";
import { asStored, sayAccounts, sayHappened, type Said } from "../alerts/words.ts";
import { pool, sql } from "../core/db.ts";
import { siteById } from "../core/sites.ts";
import { DEMO } from "./open.ts";

const DAYS = 30, DAY = 86_400_000;
interface Told { rule: string; name: string; kind: string; key: string; account: string | null; event: number | null; at: Date; said: Said }

/**
 * What the alerts of the demo have said in the last thirty days, as if they went to a channel in Slack. Whatever happens after
 * that goes the way of every alert, up to the last step: `waysOf` names that channel, and nothing leaves the server.
 */
export async function tellDemo(now: Date): Promise<void> {
  const site = await siteById(DEMO, true), told: Told[] = [], from = new Date(now.getTime() - DAYS * DAY);
  if (!site) return;
  for (const rule of await listRules(DEMO)) {
    const say = (key: string | number, at: Date, said: Said, account: string | null, event: number | null = null) => told.push({ rule: rule.id, name: rule.name, kind: rule.kind, key: `${rule.id}:past:${key}`, account, event, at, said });
    if (looksAtAccounts(rule)) for (const row of await matches(DEMO, rule)) { if (row.due > from) say(row.account_id, row.due, sayAccounts(site, rule, describeRule(rule, site.account_noun), [row], row.due), row.account_id); }
    else if (rule.kind === "payment") {
      const ids = (await sql<{ id: number }>("select min(id)::int as id from frondsight.events where site_id = $1 and revenue > 0 and account_id is not null group by account_id having min(ts) > $2", [DEMO, from])).map(row => row.id);
      if (ids.length) for (const [id, it] of await about(pool(), DEMO, ids)) say(id, it.ts, sayHappened(site, rule, it, it.ts), it.account_id, id);
    }
  }
  const of = <Key extends keyof Told>(key: Key) => told.map(one => one[key]);
  await sql(`insert into frondsight.sent (site_id, rule_id, rule, kind, key, place, account_id, event_id, about, at, delivered_at, attempts, try_at)
    select $1, r::uuid, n, k, x, 'slack', a, e, s, t, t + interval '3 seconds', 1, null from unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::bigint[], $8::jsonb[], $9::timestamptz[]) as u (r, n, k, x, a, e, s, t) order by t on conflict do nothing`,
    [DEMO, of("rule"), of("name"), of("kind"), of("key"), of("account"), of("event"), of("said").map(asStored), of("at")]);
}
