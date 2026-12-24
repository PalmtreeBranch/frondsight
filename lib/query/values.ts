import { Params } from "../core/db.ts";
import { kept } from "../core/kept.ts";
import type { Site } from "../core/sites.ts";
import { hiddenEvents } from "../event-names.ts";
import { COUNTRIES } from "../places/large.ts";
import type { Viewer } from "../share/view.ts";
import { ask, askOne } from "./ask.ts";
import { columnOf, isDimension, isPeople, NONE, NO_RIGHT, notExcluded, propOf, testsOf, type FilterKey } from "./filters.ts";
import { eventNames } from "./known.ts";
import { aboutCustomers, aboutMoney, MEANINGS, type Word } from "./meaning.ts";
import { READY } from "./ready.ts";

/**
 * What the menu of filters offers to choose from. The browser looks through these lists itself, so nobody is asked with each
 * key that is pressed. They are the same whatever the page is narrowed to, and ten minutes old at most. A list that a few
 * thousand rows made is made again in no time, and somebody who has just begun waits for the first ones to show up in it.
 */
export interface Choice { value: string; /** Visits, or views for a page, times for an event and accounts for a property. Null for what is not counted. */ count: number | null }
export interface Choices { rows: Choice[]; /** There is more than the menu can show. */ more: boolean }
const MOST = 1_000, LATEST = 50_000;
const good = (rows: { count: number | null }[]) => (rows.reduce((sum, { count }) => sum + (count ?? 0), 0) < 5_000 ? 10 : 600);
type Who = Pick<Viewer, "accounts">;

/** The names of the properties that accounts have, the most common first. What holds a list or more properties inside has no single value to compare. */
export const propNames = async (site: Pick<Site, "id">, viewer: Who): Promise<string[]> => (!viewer.accounts ? [] : (await kept(site.id, "property names", good, () => ask<{ key: string; count: number }>(site.id, `
  select p.key, count(*) as count from (select a.props from frondsight.accounts a where a.site_id = $1 and not a.excluded order by a.last_seen_at desc nulls last limit ${LATEST}) a, jsonb_each(a.props) p
  where jsonb_typeof(p.value) in ('string', 'number', 'boolean') and length(p.key) <= 100 group by 1 order by 2 desc, 1 limit 200`, [site.id]))).map(row => row.key));

/** Which words can be asked for on this site. Without a single payment nobody wants to choose between twelve things that customers did. */
async function wordsOf(siteId: string, names: Set<string>): Promise<Word[]> {
  const has = await askOne<Record<"signed_up" | "lead" | "paid" | "renewed" | "refunded" | "trial_converted", boolean>>(siteId, `select exists (select 1 from frondsight.accounts where site_id = $1) as signed_up, exists (select 1 from frondsight.leads where site_id = $1) as lead,
    exists (select 1 from frondsight.events where site_id = $1 and revenue is not null and revenue > 0) or exists (select 1 from frondsight.subscriptions where site_id = $1) as paid,
    exists (select 1 from frondsight.events where site_id = $1 and revenue is not null and revenue > 0 and props ->> 'reason' = 'renewal') as renewed, exists (select 1 from frondsight.events where site_id = $1 and revenue is not null and revenue < 0) as refunded,
    exists (select 1 from frondsight.events e where e.site_id = $1 and ${MEANINGS.trial_converted.event("e")}) as trial_converted`, [siteId]);
  return (Object.keys(MEANINGS) as Word[]).filter(word => (word in has! ? has![word as "paid"] : names.has(word)));
}

/** Everything there is to choose for a field, the most common first. */
export function valuesOf(site: Pick<Site, "id">, viewer: Who, key: FilterKey): Promise<Choices> {
  const prop = propOf(key);
  if (prop !== null && !viewer.accounts) throw new Error(NO_RIGHT);
  return kept(site.id, `values ${viewer.accounts} ${key}`, ({ rows }) => good(rows), async () => {
    if (key === "visits") return { rows: [], more: false };
    if (key === "event" || key === "reached") {
      const hidden = await hiddenEvents(site.id), events = (await eventNames(site.id)).filter(({ name }) => !name.startsWith("$") && !hidden.has(name)), names = new Set(events.map(({ name }) => name)), words: string[] = key === "reached" && viewer.accounts ? await wordsOf(site.id, names) : [];
      // A word wins over an event that is called the same, so such an event cannot be asked for.
      const open = events.filter(({ name }) => (key === "event" ? viewer.accounts || !aboutMoney(name) : (viewer.accounts || !aboutCustomers(name)) && !Object.hasOwn(MEANINGS, name)));
      return { rows: [...words.map(value => ({ value, count: null })), ...open.map(({ name, count }) => ({ value: name, count }))], more: events.length >= 300 };
    }
    const params = new Params(), id = params.add(site.id);
    const from = prop !== null ? `select a.props ->> ${params.add(prop)} as value from (select a.props from frondsight.accounts a where a.site_id = ${id} and not a.excluded order by a.last_seen_at desc nulls last limit ${LATEST}) a`
      : key === "page" ? `select e.path as value from (select e.path from frondsight.events e where e.site_id = ${id} and e.name = '$pageview' order by e.ts desc limit ${LATEST}) e where e.path is not null`
        : isDimension(key) ? `select ${columnOf(params, key, "s")} as value from (select s.* from frondsight.sessions s where s.site_id = ${id} and ${notExcluded("s")} order by s.started_at desc limit ${LATEST}) s` : "";
    if (!from || (isPeople(key) && prop === null)) return { rows: [], more: false };
    const rows = await ask<{ value: string; count: number }>(site.id, `select coalesce(left(value, 300), '${NONE}') as value, count(*) as count from (${from}) v group by 1 order by 2 desc, 1 limit ${MOST + 1}`, params.values), some = rows.slice(0, MOST);
    // A country is compared by its two letters, which nobody types, so all of them can be chosen by name.
    if (key === "country") { const seen = new Set(some.map(row => row.value)); some.push(...Object.keys(COUNTRIES).filter(code => !seen.has(code)).map(value => ({ value, count: 0 }))); }
    return { rows: some, more: rows.length > MOST };
  });
}

/** The filters with a name of their own that this site has something for, by their ids. */
export async function readyFor(site: Pick<Site, "id">, viewer: Who): Promise<string[]> {
  const keys = [...new Set(READY.flatMap(({ filters }) => testsOf(filters).map(({ key }) => key)))], there = new Map(await Promise.all(keys.map(async key => [key, new Set((await valuesOf(site, viewer, key)).rows.map(({ value }) => value))] as const)));
  return READY.filter(({ filters }) => testsOf(filters).every(({ key, values }) => values.some(value => there.get(key)!.has(value)))).map(({ id }) => id);
}
