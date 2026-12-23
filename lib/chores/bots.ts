import { ALWAYS } from "../bots/count.ts";
import { isFetched, CHORE, fetchesLists, fetchKeys, fetchList, nextList, SOURCES, type Found } from "../bots/fetched.ts";
import { LISTS } from "../bots/data.ts";
import { one } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { printable, tellOperator } from "../operator-notes.ts";
import { ask, askOne, step } from "../query/ask.ts";
import { localDate, localMidnight } from "../query/range.ts";
import type { Chore } from "./types.ts";

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** How many files at the same time, and how long a run goes on beginning new ones. One takes ten seconds at most, so all are done within the twenty. */
const AT_ONCE = 6, BEGINS = 8_000;
/** After how long whoever runs the install hears of a file that cannot be had. */
const SILENT = 3 * DAY;

/** As often as each needs it. After a failure an hour later, then ever more seldom, and once a day at last. A run that comes some minutes early puts nothing off by an hour. */
function isDue({ id, kind, hours }: (typeof SOURCES)[number], state: Found, now: Date): boolean {
  const failed = state.failing?.[id], last = failed?.tried ?? state[kind === "list" ? "lists" : "keys"]?.[id]?.at;
  const wait = failed ? Math.min(hours * HOUR, Math.max(HOUR, Date.parse(failed.tried) - Date.parse(failed.since))) : hours * HOUR;
  return !last || now.getTime() - Date.parse(last) >= wait - HOUR / 10;
}
const known = new Set(SOURCES.map(source => source.id));
const still = <T>(of: Record<string, T> = {}) => Object.fromEntries(Object.entries(of).filter(([id]) => known.has(id)));

/**
 * The lists of addresses and the public keys of the makers of bots (lib/bots/fetched.ts). A file that cannot be had, or that is
 * no list any more, changes nothing: the last good one goes on. What others can take from it stands in the state of the chore.
 */
export const botLists: Chore<Found & Record<string, unknown>> = {
  id: CHORE, everyMinutes: 60, outside: true, sites: null,
  async run(_, { state, now, signal }) {
    if (!fetchesLists()) return;
    const began = performance.now(), due = SOURCES.filter(source => isDue(source, state, now)), lists = still(state.lists), keys = still(state.keys), failing = still(state.failing);
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      while (performance.now() - began < BEGINS && due.length) {
        const { id, kind } = due.shift()!;
        try {
          if (kind === "list") lists[id] = nextList(id, state, await fetchList(id, signal), now); else keys[id] = { at: now.toISOString(), keys: await fetchKeys(id, signal) };
          delete failing[id];
        } catch (error) { failing[id] = { ...failing[id], since: failing[id]?.since ?? now.toISOString(), tried: now.toISOString(), why: printable(error instanceof Error ? error.message : String(error)).slice(0, 200) }; }
      }
    }));
    const silent = Object.entries(failing).filter(([, { since, told }]) => !told && now.getTime() - Date.parse(since) >= SILENT);
    if (silent.length) {
      await tellOperator(CHORE, `These files, by which bots are recognised, could not be fetched for three days: ${silent.map(([id, { why }]) => { const list = LISTS[id]; return `${isFetched(list) ? list.url : id} (${why})`; }).join(" ")} The last ones go on being used, so a visit from a new address of these bots stands as not confirmed. A newer version of FrondSight may know where they have gone.`);
      for (const [, file] of silent) file.told = true;
    }
    return { state: { lists, keys, failing }, ...(due.length ? { again: 0 } : {}) };
  },
};

/** For how many days every hour is kept, and how many pages of a bot in a month after that. */
const HOURS = 90, PAGES = 100;
const SUM = `with old as (delete from frondsight.crawls where site_id = $1 and span = 'hour' and hour >= $2 and hour < $3 and bot = $4 returning proof, path, status, hits),
    most as (select path from old where path <> '' group by path order by sum(hits) desc, path limit ${PAGES}), own as (select path from most union select unnest($5::text[]))
  insert into frondsight.crawls as c (site_id, span, hour, bot, proof, path, status, hits)
    select $1, 'month', $2, $4, o.proof, coalesce(own.path, ''), o.status, sum(o.hits) from old o left join own using (path) group by o.proof, coalesce(own.path, ''), o.status
  on conflict (site_id, span, hour, bot, proof, path, status) do update set hits = c.hits + excluded.hits`;
const DROP = `with gone as (delete from frondsight.crawls where ctid = any(array(select ctid from frondsight.crawls where site_id = $1 and span = $2 and hour < $3 limit 5000)) returning 1) select count(*) as gone from gone`;
function monthsBefore(now: Date, months: number): Date {
  const at = new Date(now), day = at.getUTCDate();
  at.setUTCMonth(at.getUTCMonth() - months);
  // A month before the 31st can be a day that does not exist, and would come out later.
  if (at.getUTCDate() !== day) at.setUTCDate(0);
  return at;
}

/**
 * Takes away what is older than the site keeps it, and adds up what is left of each month that ended 90 days ago. A month is one
 * of the time zone of the site, and its sums stand at its first moment. One bot and one month at a time, so that a report never
 * sees a month twice or not at all, and nobody waits long for the rows. False when the time was up before all was done.
 */
export async function addUpBots(site: Pick<Site, "id" | "timezone" | "retention_months">, now = new Date(), forMs = 12_000): Promise<boolean> {
  const began = performance.now(), late = () => performance.now() - began > forMs, { id, timezone, retention_months: keeps } = site;
  // The sums of a month are as old as its last day.
  if (keeps) for (const [span, before] of [["hour", monthsBefore(now, keeps)], ["month", monthsBefore(now, keeps + 1)]] as const) {
    for (let gone = 1; gone; ) { if (late()) return false; gone = (await step(id, db => db.query(DROP, [id, span, before]))).rows[0].gone; }
  }
  const latest = localDate(new Date(now.getTime() - HOURS * DAY), timezone), until = localMidnight(latest.year, latest.month, 1, timezone);
  for (;;) {
    const oldest = await askOne<{ hour: Date }>(id, "select hour from frondsight.crawls where site_id = $1 and span = 'hour' and hour < $2 order by hour limit 1", [id, until]);
    if (!oldest) return true;
    const { year, month } = localDate(oldest.hour, timezone), from = localMidnight(year, month, 1, timezone), to = localMidnight(year, month + 1, 1, timezone);
    for (const { bot } of await ask<{ bot: string }>(id, "select distinct bot from frondsight.crawls where site_id = $1 and span = 'hour' and hour >= $2 and hour < $3 order by bot", [id, from, to])) {
      if (late()) return false;
      await step(id, db => db.query(SUM, [id, from, to, bot, ALWAYS]));
    }
  }
}
export const botMonths: Chore = {
  id: "bot-months", everyMinutes: 1_440,
  // Rather one site too many than a time zone in here: what is really due shows when it is its turn.
  sites: `select s.id from frondsight.sites s where exists (select 1 from frondsight.crawls c where c.site_id = s.id and c.span = 'hour' and c.hour < greatest(now() - interval '${HOURS} days', now() - make_interval(months => s.retention_months)))
    or exists (select 1 from frondsight.crawls c where c.site_id = s.id and c.span = 'month' and c.hour < now() - make_interval(months => s.retention_months + 1))`,
  async run(site, { now }) { if (site && !(await addUpBots(site, now))) return { again: 0 }; },
};

/** The ids by which a visit counts once. A sender tries again for a day at most. */
export const botIds: Chore = {
  id: "bot-ids", everyMinutes: 60, sites: null,
  async run(_, { now }) {
    const began = performance.now(), before = new Date(now.getTime() - 2 * DAY);
    for (let gone = 1; gone; ) {
      if (performance.now() - began > 10_000) return { again: 0 };
      gone = (await one<{ gone: number }>("with gone as (delete from frondsight.crawl_ids where ctid = any(array(select ctid from frondsight.crawl_ids where at < $1 order by at limit 5000)) returning 1) select count(*) as gone from gone", [before]))!.gone;
    }
  },
};

/** For the list in lib/chores/list.ts. */
export const BOT_CHORES: Chore[] = [botLists, botMonths, botIds];
