import { choreRow } from "../chores/soon.ts";
import { one, sql } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { date } from "../format.ts";
import { cleanCampaign } from "../ingest/privacy.ts";
import { signal, type SignalKind } from "../ingest/signals.ts";
import { ask } from "../query/ask.ts";
import { isoDate } from "../query/range.ts";
import type { Broken } from "./broken.ts";
import { PLATFORM, platformOf, type Platform } from "./costs.ts";
import { alone, sourceNames } from "./save.ts";

/**
 * Costs that a script sends every night are missed when they stop, and on a page nobody would see it: without them, what ads
 * brought only looks better from day to day. So the source is noted each time that something comes, also when it says that
 * nothing was spent. Whoever came by themselves on three days is expected from then on.
 */
const KIND: string = "spend", DAY = 86_400_000;
export const QUIET = "ads-quiet";

/**
 * A program brought costs of this source, or an empty list that says it still runs. Call it for each source of the rows that
 * were right. Not for a file that somebody brought by hand, because nobody waits for the next one. Never waited for.
 */
export const costsCame = (siteId: string, source: string | null | undefined): Promise<unknown> => signal(siteId, KIND as SignalKind, cleanCampaign(source) ?? "");

/** What is remembered of one source. */
interface Heard { source: string; /** The last day on which it came. */ day: string; /** How many days lay between the last times, the newest last. */ pauses: number[]; /** Somebody was told that it has stopped. */ told?: true }
/** What the chore remembers of a site. */
export interface Listening { heard: Heard[]; /** From this day on we were there every day, and would have heard it. */ since: string; /** The last round. */ ran: string }
const between = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY), later = (a: string, b: string) => (a > b ? a : b);
const byItself = ({ pauses }: Heard) => pauses.length >= 2;
/** Two days more than it usually takes have gone by: three for what comes every day, and nine for what comes once a week. */
const overdue = (one: Heard, since: string, today: string) => byItself(one) && between(later(one.day, since), today) >= Math.max(1, ...one.pauses) + 2;

/**
 * One round a day. `signs` is when something came of each source for the last time. While a site takes in nothing (`open`), and
 * after a time in which nobody was here to listen, the waiting begins anew, or everybody would be told that their script stopped.
 */
export function listen(before: Partial<Listening>, signs: readonly { source: string; day: string }[], { now, today, open }: { now: Date; today: string; open: boolean }): Listening {
  const since = open && before.since && before.ran && now.getTime() - Date.parse(before.ran) < 40 * 3_600_000 ? before.since : today;
  return {
    heard: signs.map(({ source, day }) => {
      const old = before.heard?.find(one => one.source === source);
      if (!old) return { source, day, pauses: [] };
      if (day <= old.day) return old;
      // A pause that somebody was told about was not a usual one.
      return { source, day, pauses: old.told ? old.pauses : [...old.pauses, Math.max(1, between(later(old.day, since), day))].slice(-7) };
    }), since, ran: now.toISOString(),
  };
}

const WHY: Partial<Record<Platform, string>> = {
  google: "A script in Google Ads runs as the person who authorised it, and stops when they lose access to the account. Look at its history there, under Tools, Bulk actions, Scripts.",
  microsoft: "Microsoft switches a script off after too many failures, and writes to the person who made it. Look at its history there, under Tools, Bulk actions, Scripts.",
};
/** In the middle of a sentence. */
const labelOf = (source: string | null): string => { const platform = platformOf(source); return platform ? PLATFORM[platform].label.replace(/ \(.*/, "") : source || "an unnamed source"; };
/** What to say about a source that has stopped, on the page and in the message. `last` is when it came for the last time. */
export const quietText = (source: string, last: Date | string, zone: string) => `The last costs of ${labelOf(source)} came on ${date(last, zone)}. ${WHY[platformOf(source)!] ?? "Look at the program that sends them."}`;
/** The same about Meta, which we ask ourselves. `okAt` is null when nothing ever came. */
export const metaQuiet = (okAt: Date | null, since: Date, zone: string) => (okAt ? `The last costs of Meta came on ${date(okAt, zone)}.` : `No costs have come since Meta was connected on ${date(since, zone)}.`);

const signsOf = (siteId: string) => sql<{ source: string; last_at: Date }>("select detail as source, last_at from frondsight.signals where site_id = $1 and kind = $2 order by detail", [siteId, KIND]);
/** One round for a site: what is remembered after it, and what somebody has to be told, all of it in one message. */
export async function missedCosts(site: Site, before: Partial<Listening>, open: boolean, now = new Date()): Promise<{ state: Listening; broken: Broken | null }> {
  const today = isoDate(now, site.timezone), signs = await signsOf(site.id), state = listen(before, signs.map(({ source, last_at }) => ({ source, day: isoDate(last_at, site.timezone) })), { now, today, open });
  const gone = state.heard.filter(one => !one.told && overdue(one, state.since, today)).map(one => ({ ...one, text: quietText(one.source, signs.find(({ source }) => source === one.source)!.last_at, site.timezone) }));
  if (!gone.length) return { state, broken: null };
  const end = "Until they come again, every return on ads is higher than it should be. If you no longer use this, say so on the page, and we stop waiting.", go = { go: "sources?view=spend", label: "Open ad spend" };
  return { state, broken: gone.length === 1
    ? { key: `ads:${gone[0].source}:${gone[0].day}`, subject: `Costs of ${labelOf(gone[0].source)} have stopped`, text: `${gone[0].text} ${end}`, ...go }
    : { key: `ads:${gone.map(({ source, day }) => `${source}:${day}`).join(",")}`, subject: "Costs of ads have stopped", text: `Costs that came by themselves do not come any more. ${end}`, lines: gone.map(({ text }) => text), ...go } };
}
/** The same after somebody was told. */
export const afterTelling = (site: Site, state: Listening, now = new Date()): Listening => ({ ...state, heard: state.heard.map(one => (overdue(one, state.since, isoDate(now, site.timezone)) ? { ...one, told: true } : one)) });

/** Where costs come from, one row for each source, for the page that says how it stands with every platform. */
export interface CostSource {
  /** What the costs are called here. */ source: string | null; platform: Platform | null; label: string;
  /** We read them ourselves, a program sent them on three days or more, or somebody brought them now and then. */ by: "us" | "program" | "hand";
  /** The first and the last day that has costs. */ first: string | null; last: string | null;
  /** What the last thirty days cost, in the currency of the site, and for how many campaigns. */ amount: number; campaigns: number;
  /** When something came for the last time, also when nothing was spent. Of the last thirty days. */ sign: Date | null;
  /** Nothing comes any more, though it should. This is what to say about it. */ quiet: string | null;
}
/** The most expensive first. A source that only ever said that nothing was spent is in it too. */
export async function costSources(site: Site, now = new Date()): Promise<CostSource[]> {
  const today = isoDate(now, site.timezone), from = new Date(Date.parse(today) - 29 * DAY).toISOString().slice(0, 10);
  const [spent, signs, row, names, meta] = await Promise.all([
    ask<{ source: string | null; first: string; last: string; amount: number; campaigns: number }>(site.id, `select a.source, a.first, a.last, coalesce(r.amount, 0)::float8 as amount, coalesce(r.campaigns, 0)::int as campaigns
      from (select utm_source as source, min(first_day) as first, max(last_day) as last from frondsight.spend where site_id = $1 group by 1) a
      left join (select source, sum(amount) as amount, count(campaign) as campaigns from (
        select utm_source as source, coalesce(campaign_id, title) as campaign, sum(amount * (least(last_day, $3::date) - greatest(first_day, $2::date) + 1) / (last_day - first_day + 1)) as amount
        from frondsight.spend where site_id = $1 and first_day <= $3 and last_day >= $2 group by 1, 2) c group by 1) r on r.source is not distinct from a.source`, [site.id, from, today]),
    signsOf(site.id), choreRow(QUIET, site.id),
    sourceNames(alone, site.id),
    one<{ ok_at: Date | null; created_at: Date }>("select ok_at, created_at from frondsight.outside where site_id = $1 and service = 'meta_ads'", [site.id]),
  ]);
  const state = row?.state as Partial<Listening> | undefined, found = new Map<string | null, CostSource>();
  const at = (source: string | null) => { if (!found.has(source)) { const platform = platformOf(source); found.set(source, { source, platform, label: platform ? PLATFORM[platform].label : source ?? "Without a source", by: "hand", first: null, last: null, amount: 0, campaigns: 0, sign: null, quiet: null }); } return found.get(source)!; };
  for (const { source, first, last, amount, campaigns } of spent) Object.assign(at(source), { first, last, amount: Math.round(amount * 100) / 100, campaigns });
  for (const { source, last_at } of signs) {
    const here = at((names.get(source) ?? source) || null), one = state?.heard?.find(one => one.source === source);
    if (!here.sign || here.sign < last_at) here.sign = last_at;
    if (one && byItself(one)) here.by = "program";
    if (one && overdue({ ...one, day: later(one.day, isoDate(last_at, site.timezone)) }, state!.since!, today)) here.quiet = quietText(source, last_at, site.timezone);
  }
  if (meta) Object.assign(at(names.get(PLATFORM.meta.source) ?? PLATFORM.meta.source), { by: "us", sign: meta.ok_at, quiet: now.getTime() - (meta.ok_at ?? meta.created_at).getTime() >= 3 * DAY ? metaQuiet(meta.ok_at, meta.created_at, site.timezone) : null });
  return [...found.values()].sort((a, b) => b.amount - a.amount || ((b.last ?? "") > (a.last ?? "") ? 1 : -1));
}

/** "I no longer use it": nobody waits for this source any more, by the name it has in `costSources`. When something comes again, the waiting begins again. */
export async function stopWaiting(siteId: string, source: string | null): Promise<void> {
  const names = [...await sourceNames(alone, siteId)].flatMap(([says, name]) => (name === source ? says : []));
  await sql("delete from frondsight.signals where site_id = $1 and kind = $2 and detail = any($3)", [siteId, KIND, [source ?? "", ...names]]);
}
