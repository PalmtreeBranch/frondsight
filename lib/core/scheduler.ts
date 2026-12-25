import { evaluateAlerts } from "../alerts/rules.ts";
import { sendWeeklyIfDue } from "../alerts/weekly.ts";
import { dropOldKeys } from "../auth/making.ts";
import { dropOldLinks } from "../accounts/links.ts";
import { dropOldApps } from "../auth/oauth.ts";
import { runChores } from "../chores/run.ts";
import { letGo } from "../history/totals.ts";
import { keptSince } from "../ingest/event.ts";
import { attributeAccounts, dropOldSalts } from "../ingest/identity.ts";
import { LEAD } from "../ingest/leads.ts";
import { LIFECYCLE } from "../ingest/lifecycle.ts";
import { visitOrigin } from "../ingest/origin.ts";
import { dropOldSignals } from "../ingest/signals.ts";
import { settlePlanned } from "../ingest/subscriptions.ts";
import { printable } from "../operator-notes.ts";
import { patiently, step } from "../query/ask.ts";
import { readDueStripe } from "../stripe/due.ts";
import { readStripe, stripeDue } from "../stripe/run.ts";
import { readDueSources } from "../sync/due.ts";
import { syncSource } from "../sync/run.ts";
import { storing } from "../usage/meter.ts";
import { careForWorkspaces } from "../workspace/care.ts";
import { standing } from "../workspace/standing.ts";
import { getToKnow, sql } from "./db.ts";
import { hosted, numberEnv, sleeps } from "./env.ts";
import { tryIndexes } from "./indexes.ts";
import { cameRound, LATE, LOOPS, withLease, type Loop } from "./lease.ts";
import { applyRules } from "./rules.ts";
import { forgetSite, listSites, type Site } from "./sites.ts";

const SECOND = 1_000, MINUTE = 60 * SECOND;
/** A first read of many years goes on in the next round, so the alerts of every site keep coming. */
const STRIPE_TURN = 2 * MINUTE;

interface Entry { id: string; synced: number; errors: string[]; fired: number; delivered: number; skipped?: string; weekly: boolean }
export interface TickReport { /** Another process is doing this round. */ busy?: boolean; sites: Entry[] }
const entryOf = (site: Site): Entry => ({ id: site.id, synced: 0, errors: [], fired: 0, delivered: 0, weekly: false });

let running: Promise<TickReport> | undefined;

/** One round of background work: sync, link, alert, summarise. Safe to call from a timer, from cron, and from two containers at once. */
export function tick(): Promise<TickReport> {
  return (running ??= (hosted() ? everyLoop() : withLease("tick", round)).then(report => report ?? { busy: true, sites: [] }).finally(() => { running = undefined; }));
}

/** What is left of old events: payments, also those whose amount is left out because a provider tells of them too, leads, and the turns that a customer took. */
const LASTING = `(revenue is not null or was is not null or name in ('${[LEAD, ...LIFECYCLE].join("', '")}'))`;
const NEVER = (row: string) => `coalesce(${row}.last_seen_at, ${row}.first_seen_at) is null`;
/** Each looks for up to $3 rows of site $1 from before $2 and takes them away. */
const OLD: { size: number; visits?: boolean; people?: boolean; text: string }[] = [
  // A lead can become a customer long after its visit is gone, so it takes along where that visit came from, and nothing else.
  { size: 1_000, text: `with old as (select l.id from frondsight.leads l join frondsight.sessions s on s.site_id = l.site_id and s.id = l.session_id where l.site_id = $1 and s.started_at < $2 limit $3),
      kept as (update frondsight.leads l set visitor_id = null, session_id = null, ${visitOrigin.map(({ name, value }) => `${name} = case when l.channel is null then ${value} else l.${name} end`).join(", ")}
        from old, frondsight.sessions s where l.site_id = $1 and l.id = old.id and s.site_id = $1 and s.id = l.session_id and s.started_at < $2 returning l.id),
      told as (update frondsight.events e set visitor_id = null, session_id = null from kept where e.site_id = $1 and e.dedupe_key = 'l:' || kept.id)
    select (select count(*) from old) as found, (select count(*) from kept) as gone` },
  { size: 5_000, visits: true, text: `with old as (select id from frondsight.events where site_id = $1 and ts < $2 and not ${LASTING} limit $3), gone as (delete from frondsight.events t where t.site_id = $1 and t.id = any(array(select id from old)) returning 1)
    select (select count(*) from old) as found, (select count(*) from gone) as gone` },
  // A lead that was tied to one of them just now is asked about it first, the next time.
  { size: 5_000, visits: true, text: `with old as (select id from frondsight.sessions s where site_id = $1 and started_at < $2 and not exists (select 1 from frondsight.leads l where l.site_id = $1 and l.session_id = s.id) limit $3), gone as (delete from frondsight.sessions t where t.site_id = $1 and t.id = any(array(select id from old)) returning 1)
    select (select count(*) from old) as found, (select count(*) from gone) as gone` },
  // Whoever was only named by a payment was never seen. They stay for as long as there is one, or a subscription of theirs.
  { size: 5_000, people: true, text: `with old as (select id from frondsight.users u where site_id = $1 and (last_seen_at < $2 or (${NEVER("u")} and not exists (select 1 from frondsight.subscriptions p where p.site_id = $1 and p.account_id = u.account_id))) and not exists (select 1 from frondsight.events e where e.site_id = $1 and e.user_id = u.id) limit $3),
      gone as (delete from frondsight.users t where t.site_id = $1 and t.id = any(array(select id from old)) and (t.last_seen_at < $2 or ${NEVER("t")}) returning 1)
    select (select count(*) from old) as found, (select count(*) from gone) as gone` },
  // What was sent stays noted for as long as it can come up again: while the account is there, and with it the event that the alert counts from.
  { size: 5_000, people: true, text: `with old as (select f.id from frondsight.alert_firings f where f.site_id = $1 and f.fired_at < $2 and not (exists (select 1 from frondsight.accounts a where a.site_id = $1 and a.id = f.account_id)
        and (f.dedupe = 'once' or exists (select 1 from frondsight.events e where e.site_id = $1 and e.account_id = f.account_id and e.ts >= f.since and e.ts < f.since + interval '1 millisecond'))) limit $3), gone as (delete from frondsight.alert_firings t where t.site_id = $1 and t.id = any(array(select id from old)) returning 1)
    select (select count(*) from old) as found, (select count(*) from gone) as gone` },
];

/** Which pages bots fetched, and how many visits were left out. */
for (const [table, old] of [["crawls", "hour < $2"], ["skipped", "day < $2::date"]]) OLD.push({ size: 5_000, text: `with old as (select ctid from frondsight.${table} where site_id = $1 and ${old} limit $3), gone as (delete from frondsight.${table} where ctid = any(array(select ctid from old)) returning 1)
  select (select count(*) from old) as found, (select count(*) from gone) as gone` });

/**
 * Deletes visits and events that are older than the site keeps them, a day at a time, and the oldest first. Unless somebody
 * switched that off, the totals of a day are written down before anything of it goes. Payments, subscriptions, leads and accounts
 * stay. A hosted install also forgets people who were not seen since and have nothing left, and which alerts went out. It goes in
 * small steps, so new events never wait for a long delete, and for about `forMs`. What is left then goes the next time.
 */
export async function dropOldData(site: Pick<Site, "id" | "retention_months"> & Partial<Pick<Site, "timezone" | "gone_until">>, now = new Date(), forMs = Infinity): Promise<number> {
  const began = performance.now(), since = keptSince(site, now);
  if (!since) return 0;
  let dropped = 0;
  // What was let go the last time and is still there goes before another day does.
  for (let before = site.gone_until ?? null, more = true; ;) {
    if (before) for (const { size, visits, people, text } of OLD) {
      if (people && !hosted()) continue;
      for (let found = size; found === size;) {
        const until = before, { rows: [row] } = await step(site.id, db => db.query(text, [site.id, until, size]));
        found = row.found;
        if (visits) dropped += row.gone;
        if (performance.now() - began > forMs) return dropped;
      }
    }
    if (!more) break;
    const last: Date | null = before;
    ({ until: before, more } = await letGo(site.id, since));
    // Reports take that day from its totals from now on.
    if (before) forgetSite(site.id);
    if (!before || (!more && last && before <= last)) break;
  }
  return dropped;
}

/** Does one part of the work. What goes wrong in it is written down and holds up nothing else. */
async function attempt(errors: string[], work: () => Promise<unknown>) {
  try { await work(); } catch (error) { const text = error instanceof Error ? error.message : String(error); if (!errors.includes(text)) errors.push(text); }
}
const tell = (about: string, errors: string[]) => { for (const error of errors) console.error(printable(`[frondsight] ${about}: ${error}`)); };

/** What every round does for a site after its databases were read. On a hosted install the reports of a customer can be locked, and one with a lot to look through has to stop at some point. */
async function careFor(site: Site, entry: Entry, forMs?: number) {
  await attempt(entry.errors, () => storing(site, db => settlePlanned(db, site.id), { together: true }));
  await attempt(entry.errors, () => storing(site, db => attributeAccounts(db, site.id), { together: true }));
  await attempt(entry.errors, async () => {
    if (!(await standing(site.workspace_id)).reports) return;
    await patiently(async () => {
      await attempt(entry.errors, async () => Object.assign(entry, await evaluateAlerts(site)));
      await attempt(entry.errors, async () => { entry.weekly = await sendWeeklyIfDue(site); });
    }, forMs);
  });
}

/** Where sorting the history of a site was broken off, the one that waits longest first. During the first minute whoever saved the rules is mostly still at it. */
const brokenOff = (sites: Site[]) => sites.filter(site => site.unsorted_at && Date.now() - site.unsorted_at.getTime() > MINUTE).sort((a, b) => a.unsorted_at!.getTime() - b.unsorted_at!.getTime());
/** Goes on with it. Where somebody is at it already, nothing happens. */
async function sortOn(site: Site) { const errors: string[] = []; await attempt(errors, () => applyRules(site.id)); tell(site.id, errors); }

async function round(): Promise<TickReport> {
  const report = await work();
  holder.__frondsightRound = new Date();
  return report;
}

async function work(): Promise<TickReport> {
  const report: TickReport = { sites: [] }, sites = await listSites();
  await dropOldSalts();
  await dropOldSignals();
  await dropOldApps();
  await dropOldKeys();
  await dropOldLinks();
  for (const site of sites) {
    const entry = entryOf(site);
    report.sites.push(entry);
    for (const { id, name } of await sql<{ id: string; name: string }>("select id, name from frondsight.sources where site_id = $1 and enabled", [site.id])) {
      const result = await syncSource(id);
      entry.synced += result.events + result.subscriptions + result.leads;
      if (result.error) entry.errors.push(`${name}: ${result.error}`);
    }
    await attempt(entry.errors, async () => { if (await stripeDue(site.id)) { const { error } = await readStripe(site.id, { forMs: STRIPE_TURN }); if (error) entry.errors.push(`Stripe: ${error}`); } });
    await attempt(entry.errors, () => getToKnow(site.id));
    await careFor(site, entry);
    await attempt(entry.errors, () => dropOldData(site));
  }
  for (const site of brokenOff(sites)) await sortOn(site);
  return report;
}

/** How long a round takes on more sites, how many at once, and how long one of them may ask questions and delete. Then others have their turn. */
const BUDGET = 45 * SECOND, LANES = 3, ASKS = 5 * MINUTE, DELETES = 10 * SECOND;
/** Data that is many months old does not have to go the minute it may. */
const TIDY = 10 * MINUTE;
/** When a site last had its turn, and when all that was old in it was gone. */
const turns = new Map<string, { last: number; tidied: number }>();
let sorting: Promise<unknown> | undefined;

/** One round over the sites of a hosted install. The one that waited longest comes first, and what is left when the time is up comes first in the next round. */
async function careForSites(): Promise<Entry[]> {
  const began = performance.now(), entries: Entry[] = [], errors: string[] = [], taken = new Set<string>();
  for (const tidy of [dropOldSalts, dropOldSignals, dropOldApps, dropOldKeys, dropOldLinks]) await attempt(errors, () => tidy());
  tell("tidying", errors);
  const sites = await listSites(), known = new Map(turns);
  turns.clear();
  // Nobody has had a turn after a start. Chance decides then, or a process that keeps starting would only ever get to the first ones.
  for (const { id } of sites) turns.set(id, known.get(id) ?? { last: -Math.random(), tidied: -Infinity });
  const waiting = [...sites].sort((a, b) => turns.get(a.id)!.last - turns.get(b.id)!.last);
  await Promise.all(Array.from({ length: LANES }, async () => {
    while (performance.now() - began < BUDGET) {
      // One site of a customer at a time, or whoever has many large ones takes every lane.
      const at = waiting.findIndex(site => !taken.has(site.workspace_id));
      if (at < 0) return;
      const [site] = waiting.splice(at, 1), entry = entryOf(site), turn = turns.get(site.id)!, start = performance.now();
      entries.push(entry); taken.add(site.workspace_id);
      if (start - turn.tidied > TIDY) await attempt(entry.errors, () => getToKnow(site.id));
      await careFor(site, entry, ASKS);
      if (start - turn.tidied > TIDY) await attempt(entry.errors, async () => { const from = performance.now(); await dropOldData(site, new Date(), DELETES); if (performance.now() - from < DELETES) turn.tidied = start; });
      tell(site.id, entry.errors);
      turn.last = start; taken.delete(site.workspace_id);
    }
  }));
  // A long history takes its time. The next round does not wait for it, and neither does a short one, because their steps take turns.
  sorting = Promise.all([sorting, ...brokenOff(sites).map(sortOn)]);
  return entries;
}

/** The background work of a hosted install. Each goes round by itself, so a slow database of one customer never holds up the alerts of another. `every` is from one start to the next. */
const WORK: Record<Loop, { every: number; work: (now: Date) => Promise<unknown> }> = {
  sources: { every: 5 * SECOND, work: readDueSources },
  stripe: { every: 5 * SECOND, work: readDueStripe },
  sites: { every: MINUTE, work: careForSites },
  care: { every: 5 * MINUTE, work: careForWorkspaces },
  // Small work, and small work that calls somebody outside. Neither waits for the other.
  chores: { every: 10 * SECOND, work: () => runChores("quick") },
  calls: { every: 10 * SECOND, work: () => runChores("outside") },
};
/** When somebody else is at it, or something went wrong. */
const AGAIN = 30 * SECOND;

/** Once round a loop. Undefined when another process is doing it. A round that fails is not noted, so whoever watches sees that it did not come round. */
const goRound = (loop: Loop) => withLease(`loop:${loop}`, async () => { const done = await patiently(() => WORK[loop].work(new Date())); await cameRound(loop); return { done }; });

/** For /api/cron on a hosted install. */
async function everyLoop(): Promise<TickReport | undefined> {
  const rounds = await Promise.allSettled(LOOPS.map(goRound));
  await sorting;
  for (const round of rounds) if (round.status === "rejected") throw round.reason;
  const came = rounds.map(round => (round as PromiseFulfilledResult<{ done: unknown } | undefined>).value);
  return came.some(Boolean) ? { sites: (came[LOOPS.indexOf("sites")]?.done as Entry[] | undefined) ?? [] } : undefined;
}

function startLoops(): NodeJS.Timeout {
  // Not the time of day, because somebody can turn that clock.
  const came = new Map(LOOPS.map(loop => [loop, performance.now()]));
  for (const loop of LOOPS) {
    const go = async () => {
      const start = performance.now();
      let wait = AGAIN;
      try {
        if (await goRound(loop)) wait = Math.max(SECOND, WORK[loop].every - (performance.now() - start));
        came.set(loop, performance.now());
      } catch (error) { tell(`the round of "${loop}" failed`, [error instanceof Error ? error.message : String(error)]); }
      setTimeout(go, wait).unref();
    };
    setTimeout(go, 5 * SECOND).unref();
  }
  return setInterval(() => {
    const late = LOOPS.filter(loop => performance.now() - came.get(loop)! > LATE * MINUTE);
    if (!late.length) return;
    console.error(`[frondsight] background work has not come round for ${LATE} minutes (${late.join(", ")}), so this process ends and has to be started again`);
    process.exit(1);
  }, MINUTE);
}

/** On an install of one's own the small work has a timer beside the one of the rounds, because most of it is due sooner than those. */
const chores = () => Promise.all([runChores("quick"), runChores("outside")]);

/** For /api/cron: everything once. Without a process that keeps running nobody else does the small work either, nor what a start leaves undone where it sleeps. */
export async function goOnce(): Promise<TickReport> {
  const report = await tick();
  if (!hosted()) await chores();
  if (sleeps() && !report.busy) await tryIndexes();
  return report;
}

const holder = globalThis as unknown as { __frondsightTimer?: NodeJS.Timeout; __frondsightRound?: Date };
/** When this process last finished a round. Kept outside the module, because pages and the timer are loaded separately. */
export const lastRound = () => holder.__frondsightRound;

export function startScheduler() {
  if (holder.__frondsightTimer || process.env.SCHEDULER === "off") return;
  if (hosted()) { holder.__frondsightTimer = startLoops(); holder.__frondsightTimer.unref(); return; }
  const minutes = numberEnv("SYNC_EVERY_MINUTES", 5, 1, 1440);
  const run = () => tick().then(report => { for (const site of report.sites) tell(site.id, site.errors); }).catch(error => console.error("[frondsight] background work failed:", error.message));
  holder.__frondsightTimer = setInterval(run, minutes * MINUTE);
  holder.__frondsightTimer.unref();
  setTimeout(run, 5 * SECOND).unref();
  let going = false;
  setInterval(() => {
    if (going) return;
    going = true;
    chores().catch(error => console.error("[frondsight] small background work failed:", error instanceof Error ? error.message : error)).finally(() => { going = false; });
  }, 10 * SECOND).unref();
}
