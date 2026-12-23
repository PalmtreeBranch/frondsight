import { country } from "../format.ts";
import { ask } from "../query/ask.ts";
import { sourceName } from "./match.ts";

export interface Choice { value: string; label: string; count: number }
/** What the conditions of an alert offer to choose from, the most common first. */
export interface Choices { country: Choice[]; source: Choice[]; plan: Choice[] }

/** Out of the latest fifty thousand visits of the last thirty days, and of the plans that somebody has or had. */
export async function choicesFor(siteId: string): Promise<Choices> {
  const rows = await ask<{ field: keyof Choices; value: string; count: number }>(siteId, `with s as materialized (select country, coalesce(utm_source, referrer_host, channel) as source from frondsight.sessions where site_id = $1 and started_at > now() - interval '30 days' order by started_at desc limit 50000)
    (select 'country' as field, country as value, count(*)::int as count from s where country is not null group by 2 order by 3 desc, 2 limit 100)
    union all (select 'source', source, count(*)::int from s where source is not null group by 2 order by 3 desc, 2 limit 300)
    union all (select 'plan', plan, count(*)::int from frondsight.subscriptions where site_id = $1 and plan is not null group by 2 order by 3 desc, 2 limit 100)`, [siteId]);
  // "t.co" and "x.com" are one source to a person, and a condition on its name takes all of them.
  const found: Record<keyof Choices, Map<string, Choice>> = { country: new Map(), source: new Map(), plan: new Map() };
  for (const { field, value, count } of rows) { const name = field === "source" ? sourceName(value) : value, known = found[field].get(name); if (known) known.count += count; else found[field].set(name, { value: name, label: field === "country" ? country(name) : name, count }); }
  const list = (field: keyof Choices) => [...found[field].values()].sort((a, b) => b.count - a.count);
  return { country: list("country"), source: list("source").slice(0, 100), plan: list("plan") };
}
