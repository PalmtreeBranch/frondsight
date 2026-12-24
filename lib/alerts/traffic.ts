import { runSoon } from "../chores/soon.ts";
import { one, tx } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { count, several } from "../format.ts";
import { ask } from "../query/ask.ts";
import { median } from "../query/attribution-math.ts";
import { notExcluded } from "../query/filters.ts";
import { visitorsSql } from "../query/people.ts";
import { refusedDays } from "../usage/meter.ts";
import { shieldOn } from "../ingest/shield.ts";
import { standing } from "../workspace/standing.ts";
import type { TrafficConfig } from "./kinds.ts";
import { sourceName } from "./match.ts";
import { holdAlerts, put } from "./put.ts";
import { placesFor, waysOf } from "./where.ts";
import { moment, type Head, type Said } from "./words.ts";

/**
 * Many more visitors than usual, and none at all. Whole days are judged by `lib/query/unusual.ts`, a day too late to do anything
 * about it. This asks for the last hour, and holds it against the same hour of the same weekday, so a quiet night is a night
 * and a busy Monday a Monday. The numbers are chosen so that a small site gets no message by chance.
 */
const HOUR = 3_600_000, WEEKS = 8, ENOUGH = 4;
/** A jump has so many visitors in an hour, and so many times what is usual. It is told twice a day at most. */
export const JUMP = { least: 50, times: 3, again: 12 * HOUR };
/** A silence lasts so long, at a time that always had so many visitors. */
export const SILENCE = { hours: 2, least: 10 };

export interface Traffic {
  /** Visitors of the last hour, and what this hour usually has. Null while there are too few days to say so. */ hour: number; usual: number | null;
  /** Those of the last two hours, what these two usually have, and the fewest they ever had. */ two: number; usually: number | null; fewest: number | null;
}
/** The last eight weeks where four of them were counted, and the last seven days on a younger site. */
export async function trafficNow(site: Pick<Site, "id" | "timezone">, now = new Date()): Promise<Traffic> {
  const visitors = (hours: number) => `(select ${visitorsSql("s")} from frondsight.sessions s where s.site_id = $1 and s.started_at > w.until - interval '${hours} hours' and s.started_at <= w.until and ${notExcluded("s")})::int`;
  const rows = await ask<{ kind: "now" | "week" | "day"; hour: number; two: number }>(site.id, `with t as (select $3::timestamptz at time zone $2 as here), w (kind, until) as (
      select 'now', $3::timestamptz union all select 'week', (t.here - i * interval '7 days') at time zone $2 from t, generate_series(1, ${WEEKS}) i union all select 'day', (t.here - i * interval '1 day') at time zone $2 from t, generate_series(1, 7) i)
    select w.kind, ${visitors(1)} as hour, ${visitors(SILENCE.hours)} as two from w where w.kind = 'now' or w.until - interval '${SILENCE.hours} hours' >= (select min(started_at) from frondsight.sessions where site_id = $1)`, [site.id, site.timezone, now]);
  const of = (kind: string) => rows.filter(row => row.kind === kind), here = of("now")[0], weeks = of("week"), days = of("day"), like = weeks.length >= ENOUGH ? weeks : days, two = like.map(row => row.two);
  return { hour: here.hour, usual: like.length >= 2 ? median(like.map(row => row.hour)) : null, two: here.two, ...(weeks.length >= ENOUGH || days.length === 7 ? { usually: median(two), fewest: Math.min(...two) } : { usually: null, fewest: null }) };
}
export const isJump = ({ hour, usual }: Traffic) => usual !== null && hour >= JUMP.least && hour >= JUMP.times * usual;
const isSilent = ({ two, fewest }: Traffic) => two === 0 && fewest !== null && fewest >= SILENCE.least;

/** Where most of the last hour came from, and the page that most of them began on. */
export async function mostOf(site: Pick<Site, "id">, now: Date): Promise<{ source?: [string, number]; page?: [string, number] }> {
  const rows = await ask<{ kind: "source" | "page"; value: string; n: number }>(site.id, `with s as (select * from frondsight.sessions s where s.site_id = $1 and s.started_at > $2::timestamptz - interval '1 hour' and s.started_at <= $2 and ${notExcluded("s")})
    (select 'source' as kind, coalesce(utm_source, referrer_host, channel) as value, ${visitorsSql("s")}::int as n from s group by 2 order by 3 desc limit 200) union all (select 'page', entry_path, ${visitorsSql("s")}::int from s where entry_path is not null group by 2 order by 3 desc limit 1)`, [site.id, now]);
  const sources = new Map<string, number>();
  for (const { kind, value, n } of rows) if (kind === "source") sources.set(sourceName(value), (sources.get(sourceName(value)) ?? 0) + n);
  const page = rows.find(row => row.kind === "page"), [source] = [...sources].sort((a, b) => b[1] - a[1]);
  return { source, page: page && [page.value, page.n] };
}

const clock = (at: Date, timeZone: string, now: Date) => { const day = (when: Date) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(when); return new Intl.DateTimeFormat("en-GB", { timeZone, ...(day(at) === day(now) ? {} : { day: "numeric", month: "long" }), hour: "2-digit", minute: "2-digit" }).format(at); };
type Named = Pick<Head, "id" | "name">;
type At = Pick<Site, "id" | "timezone">;
const said = (site: At, rule: Named, path: string, now: Date, subject: string, body: string, facts: Record<string, unknown>): Said =>
  ({ type: "alert.traffic", path: `/${encodeURIComponent(site.id)}${path}`, event: subject, time: moment(now, site.timezone, now), facts: { rule: { id: rule.id, name: rule.name }, ...facts }, words: { subject, body, ready: true } });
/** `most` is only said where it is more than half, and otherwise that it is the largest part. */
export function sayJump(site: At, rule: Named, { hour, usual }: Pick<Traffic, "hour" | "usual">, { source, page }: Awaited<ReturnType<typeof mostOf>>, now = new Date()): Said {
  const part = ([name, n]: [string, number]) => (n * 2 > hour ? "Most" : "The largest part") + (name === "Direct" ? " came directly" : ` came from ${name}`) + ` (${count(n)}).`;
  const first = page && page[1] * 2 > hour ? ` Most of them began on ${page[0]} (${count(page[1])}).` : "";
  return said(site, rule, "/live", now, `${several(hour, "visitor")} in the last hour, usually ${usual ? count(usual) : "none"}`, `${source ? part(source) : ""}${first}`.trim(), { event: "jump", visitors: hour, usual: Math.round(usual ?? 0), ...(source ? { source: source[0], from_source: source[1] } : {}), ...(first ? { page: page![0] } : {}) });
}
export const saySilence = (site: At, rule: Named, { usually }: Pick<Traffic, "usually">, last: Date, now: Date): Said =>
  said(site, rule, "/settings?tab=install", now, `Nobody has come since ${clock(last, site.timezone, now)}`, `At this time there are usually ${several(Math.round(usually ?? 0), "visitor")} in two hours. See whether the script is still on your pages.`, { event: "silence", since: last.toISOString(), usual: Math.round(usually ?? 0) });

/** What one look leaves for the next. */
export interface Seen { looked?: string; /** Since when this install has been awake without a break. */ up?: string; jumped?: string; /** The last visitor before a silence that was told. */ silent?: string }
/** Looks further apart than this were not looks: the install was away, and missed whoever came. */
const AWAY = HOUR / 2;

/** Nobody came anywhere, although other sites here had visitors at this time a week ago or yesterday. Then it is this install that hears nothing, and not a site that lost its script. */
async function onlyUs(siteId: string, now: Date): Promise<boolean> {
  const others = (until: string) => `exists (select 1 from frondsight.sites o where o.id <> $1 and o.closed_at is null and exists (select 1 from frondsight.sessions s where s.site_id = o.id and s.last_at > ${until} - interval '${SILENCE.hours} hours' and s.last_at <= ${until}))`;
  const { heard, usually } = (await one<{ heard: boolean; usually: boolean }>(`select ${others("$2::timestamptz")} as heard, ${others("($2::timestamptz - interval '1 day')")} or ${others("($2::timestamptz - interval '7 days')")} as usually`, [siteId, now]))!;
  return usually && !heard;
}

/** One look at a site. What it finds is put down as messages, and `lib/alerts/due.ts` sends them. */
export async function lookAtTraffic(site: Site, seen: Seen, now = new Date()): Promise<Seen> {
  if (!(await standing(site.workspace_id)).reports) return {};
  const at = now.toISOString(), since = (then?: string) => (then ? now.getTime() - Date.parse(then) : Infinity), up = since(seen.looked) > AWAY && seen.looked ? at : seen.up, next: Seen = { ...seen, looked: at, ...(up ? { up } : {}) };
  // A rush of made-up visits is told by the alert that is about them.
  const traffic = await trafficNow(site, now), jump = isJump(traffic) && !shieldOn(site, now) && since(seen.jumped) >= JUMP.again;
  // Somebody came, so the next silence is a new one.
  if (traffic.two) delete next.silent;
  // Whoever is turned away came all the same. Those are counted by days in UTC.
  const quiet = isSilent(traffic) && !seen.silent && (!up || since(up) >= SILENCE.hours * HOUR) && !(await refusedDays(site.workspace_id)).some(({ day, refused }) => refused && Date.parse(day) > now.getTime() - 26 * HOUR) && !(await onlyUs(site.id, now));
  if (!jump && !quiet) return next;
  const last = quiet ? (await one<{ at: Date | null }>("select max(last_at) as at from frondsight.sessions where site_id = $1 and last_at <= $2", [site.id, now]))?.at : null;
  // Somebody who came long ago and still reads is a sign that the script is there.
  if (quiet && (!last || now.getTime() - last.getTime() < SILENCE.hours * HOUR)) return next;
  const most = jump ? await mostOf(site, now) : {}, ways = await waysOf(site), hour = at.slice(0, 13);
  const { rules, begun } = await tx(async db => {
    await holdAlerts(db, site.id);
    const rules = (await db.query("select * from frondsight.alert_rules where site_id = $1 and kind = 'traffic' and enabled order by created_at, id", [site.id])).rows as unknown as (Head & { config: TrafficConfig })[];
    let begun = 0;
    for (const rule of rules) {
      if (jump && rule.config.jump) begun += await put(db, site, rule, [{ key: `jump:${hour}`, said: sayJump(site, rule, traffic, most, now) }], placesFor(ways, rule.to_whom), { alone: true });
      if (quiet && rule.config.stop) begun += await put(db, site, rule, [{ key: `silence:${last!.toISOString()}`, said: saySilence(site, rule, traffic, last!, now) }], placesFor(ways, rule.to_whom), { alone: true });
    }
    return { rules, begun };
  });
  if (begun) await runSoon("messages", null);
  // What no alert asked for is not told either, so an alert that somebody adds an hour later still hears of it.
  const told = (what: keyof TrafficConfig) => rules.some(rule => rule.config[what]);
  return { ...next, ...(jump && told("jump") ? { jumped: at } : {}), ...(quiet && told("stop") ? { silent: last!.toISOString() } : {}) };
}
