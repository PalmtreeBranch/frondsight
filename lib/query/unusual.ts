import { kept } from "../core/kept.ts";
import type { Site } from "../core/sites.ts";
import { count, country } from "../format.ts";
import { CHANNELS } from "../ingest/channel.ts";
import { serviceFor } from "../notes/links.ts";
import { ask } from "./ask.ts";
import { median } from "./attribution-math.ts";
import { notExcluded } from "./filters.ts";
import { visitorsSql } from "./people.ts";
import { isoDate, localMidnight } from "./range.ts";

/**
 * What made a day unusual: far more or far fewer visitors than the same weekday had in the eight weeks before, and the source,
 * the first page and the country that differ most.
 *
 * A small site has days like that by chance, some sites waver a lot, and one that grows has more visitors every week. None of
 * that is news. So a day is held against the trend as well, and against how much the days of the last nine weeks differ from
 * those a week before and after them. Tried with made-up sites of every kind, of which nothing had happened: fewer than one
 * day in a hundred is called unusual, on sites that shrink by a fifth every week fewer than two.
 */
const WEEKS = 8, ENOUGH = 4, LEAST = 20, /** So many times what days differ by anyway, as a ratio and not as a number. */ FAR = 3.25, /** Nobody notices a tenth. */ TENTH = .1;
export const DAYS_BEFORE = 7 * (WEEKS + 1);

type Way = "up" | "down" | null;
/** Zero has no ratio to anything, so one is added to every number. */
const ratio = (n: number, to: number) => Math.log((n + 1) / (to + 1));
/** Whether a number is far from what is usual, and outside of what the same weekdays have seen. `noise` is how much days differ anyway. */
function farFrom(n: number, usual: number, noise: number, same: readonly number[]): Way {
  // Many people who decide on their own differ by the root of their number.
  if (Math.max(n, usual) < LEAST || Math.abs(ratio(n, usual)) < FAR * Math.max(noise, 1 / Math.sqrt(usual + 1), TENTH)) return null;
  // One other day like this may have been there among many. A second one makes it usual.
  const sorted = [...same].sort((a, b) => a - b), one = same.length >= 6 ? 1 : 0;
  return n > usual ? (n >= 1.25 * sorted[sorted.length - 1 - one] ? "up" : null) : n <= .8 * sorted[one] ? "down" : null;
}
/**
 * Whether a day is unusual, from numbers alone. `before` holds the days before it, the newest first, and null where nobody
 * counted. `usual` is the middle of the same weekday, and null when fewer than four of them are known.
 */
export function judge(n: number, before: readonly (number | null)[]): { usual: number | null; same: number[]; noise: number; way: Way } {
  const known = (list: (number | null | undefined)[]) => list.filter(item => typeof item === "number"), weekdays = (i: number) => known(Array.from({ length: WEEKS }, (_, week) => before[i + 7 * (week + 1)]));
  const same = weekdays(-1);
  if (same.length < ENOUGH) return { usual: null, same, noise: 0, way: null };
  const usual = median(same)!, lately = known(Array.from({ length: 7 }, (_, i) => { const then = weekdays(i), there = before[i]; return typeof there === "number" && then.length >= 3 ? ratio(there, median(then)!) : null; }));
  const wavers = known(before.map((day, i) => { const newer = before[i - 7], older = before[i + 7]; return typeof day === "number" && typeof newer === "number" && typeof older === "number" ? Math.abs(ratio(day, 0) - (ratio(newer, 0) + ratio(older, 0)) / 2) : null; }));
  // The middle of the distances becomes what is called a standard deviation, and three days waver more than one.
  const noise = 1.4826 / Math.sqrt(1.5) * (median(wavers) ?? 0), trend = lately.length >= ENOUGH ? (usual + 1) * Math.exp(median(lately)!) - 1 : usual;
  return { usual, same, noise, way: farFrom(n, n > usual ? Math.max(usual, trend) : Math.min(usual, trend), noise, same) };
}

export interface Reason { kind: "source" | "page" | "country"; /** What it is stored as: a service, a tag or a host, a path, or the code of a country. */ value: string; name: string; visitors: number; usual: number; /** Such as "Hacker News brought 412 visitors, usually 3." */ text: string }
export interface Unusual {
  day: string; weekday: string; /** The day goes on, so it is held against as much of the days before. */ running: boolean;
  visitors: number; /** What this weekday usually brings. Null when there are fewer than four weeks to say so. */ usual: number | null; weeks: number;
  /** Null for a day like others, and then there is nothing to say. */ way: Way;
  /** The one that differs most of each kind, the largest first. */ because: Reason[]; text: string | null;
}
/** On a day that goes on, the days before are counted up to the same time, and the sentence says so. */
const usualText = (usual: number, running: boolean) => `usually ${Math.round(usual) ? count(usual) : "none"}${running ? " by this time" : ""}`, people = (n: number) => (n === 1 ? "1 visitor" : `${n ? count(n) : "No"} visitors`);
/** "from Sweden", and "from the United States". */
const withArticle = (name: string) => (/^(?:United |Isle |(?:Bahamas|Comoros|Gambia|Maldives|Philippines|Seychelles)$)|(?:Islands|Netherlands|Republic|Territory|Territories)$/.test(name) ? `the ${name}` : name);
const SAY: Record<Reason["kind"], (name: string, visitors: string, usual: string) => string> = {
  source: (name, visitors, usual) => (name === "Direct" ? `${visitors} came directly, ${usual}.` : `${name} brought ${visitors.replace(/^No/, "no")}, ${usual}.`),
  page: (name, visitors, usual) => `${visitors} came to ${name} first, ${usual}.`, country: (name, visitors, usual) => `${visitors} came from ${withArticle(name)}, ${usual}.`,
};

interface Part { kind: Reason["kind"]; value: string; name: string; days: number[] }
/** The visitors of some days by where they came from, the page they came to first, and their country. Only what brought a few people on one of them. */
async function partsOf(site: Site, days: { from: Date; to: Date }[]): Promise<Iterable<Part>> {
  const rows = await ask<{ i: number; kind: Reason["kind"]; value: string; n: number }>(site.id,
    `with v as materialized (select d.i, s.visitor_id, s.user_id, coalesce(s.utm_source, s.referrer_host, s.channel) as source, s.entry_path as page, s.country
       from unnest($2::int[], $3::timestamptz[], $4::timestamptz[]) as d (i, since, until) join frondsight.sessions s on s.site_id = $1 and s.started_at >= d.since and s.started_at < d.until and ${notExcluded("s")}),
     n as (${["source", "page", "country"].map(kind => `select v.i, '${kind}' as kind, v.${kind} as value, ${visitorsSql("v")} as n from v where v.${kind} is not null group by 1, 3`).join(" union all ")})
     select n.i, n.kind, n.value, n.n from n join (select kind, value from n group by 1, 2 having max(n.n) >= 5) few using (kind, value)`, [site.id, days.map((_, i) => i), days.map(({ from }) => from), days.map(({ to }) => to)]);
  const found = new Map<string, Part>();
  for (const { i, kind, value, n } of rows) {
    // t.co, x.com and the tag "twitter" are one place, and so they are one row here.
    const { id, label } = kind === "source" && !(CHANNELS as readonly string[]).includes(value) ? serviceFor(null, value)! : { id: value, label: kind === "country" ? country(value) : value };
    const there = found.get(`${kind} ${id}`) ?? { kind, value: id, name: label, days: days.map(() => 0) };
    there.days[i] += n;
    found.set(`${kind} ${id}`, there);
  }
  return found.values();
}

const NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** Looks at one day of a site, named as YYYY-MM-DD in its time zone. Whether whoever asks may see the numbers is decided before. */
export async function unusual(site: Site, day: string, now = new Date()): Promise<Unusual> {
  const [text, year, month, date] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day) ?? [], at = text ? new Date(Date.UTC(+year, +month - 1, +date)) : null;
  if (!at || at.toISOString().slice(0, 10) !== day) throw new Error("Write the day as a date, such as 2026-12-24.");
  const today = isoDate(now, site.timezone), nothing = { day, weekday: NAMES[at.getUTCDay()], running: day === today, visitors: 0, usual: null, weeks: 0, way: null, because: [], text: null };
  // A day that is over can still change, when somebody brings in an older history.
  return day > today ? nothing : kept(site.id, `unusual ${day}`, nothing.running ? 60 : 600, async () => ({ ...nothing, ...await look(site, [+year, +month, +date], nothing.weekday, nothing.running ? now : null) }));
}

async function look(site: Site, [year, month, date]: [number, number, number], weekday: string, now: Date | null): Promise<Pick<Unusual, "visitors" | "usual" | "weeks" | "way" | "because" | "text">> {
  const start = (back: number) => localMidnight(year, month, date - back, site.timezone), passed = now ? now.getTime() - start(0).getTime() : null;
  const [[first], rows] = await Promise.all([
    ask<{ at: Date | null }>(site.id, "select min(started_at) as at from frondsight.sessions where site_id = $1", [site.id]),
    ask<{ day: string; n: number }>(site.id, `select (s.started_at at time zone $4)::date::text as day, ${visitorsSql("s")} as n from frondsight.sessions s
      where s.site_id = $1 and s.started_at >= $2 and s.started_at < $3 and ${notExcluded("s")}${now ? " and (s.started_at at time zone $4)::time < ($3::timestamptz at time zone $4)::time" : ""} group by 1`, [site.id, start(DAYS_BEFORE), now ?? start(-1), site.timezone]),
  ]);
  const byDay = new Map(rows.map(row => [row.day, row.n])), visitors = byDay.get(isoDate(start(0), site.timezone)) ?? 0;
  // Before the first visit nobody counted, and the day on which it came is only a part of one.
  const counted = Array.from({ length: DAYS_BEFORE }, (_, i) => { const at = start(i + 1); return first?.at && at >= first.at ? byDay.get(isoDate(at, site.timezone)) ?? 0 : null; });
  // A day without anybody on a site that is never empty is one on which nothing was counted either.
  const before = counted.map((n, i) => (n === 0 && (median(counted.filter((other, j) => other && (i - j) % 7 === 0) as number[]) ?? 0) >= LEAST ? null : n));
  const { usual, same, noise, way } = judge(visitors, before), answer = { visitors, usual: usual === null ? null : Math.round(usual), weeks: same.length, way, because: [], text: null };
  if (!way) return answer;
  if (!visitors) return { ...answer, text: `Nobody came${now ? " so far" : ""}, ${usualText(usual!, !!now)} on a ${weekday}. Check that the script is still on your pages.` };

  const span = (back: number) => ({ from: start(back), to: passed === null ? start(back - 1) : new Date(Math.min(start(back).getTime() + passed, start(back - 1).getTime())) });
  const found: (Reason & { by: number })[] = [], weeks = Array.from({ length: WEEKS }, (_, i) => 7 * (i + 1)).filter(back => before[back - 1] !== null);
  for (const { kind, value, name, days: [n, ...then] } of await partsOf(site, [0, ...weeks].map(span))) {
    const often = median(then)!, by = Math.abs(n - often), wavers = 1.4826 * median(then.map(other => Math.abs(ratio(other, often))))!;
    // Among hundreds of pages one always differs. It has to be clear by itself, and matter for the day.
    if (farFrom(n, often, Math.max(noise, wavers), then) !== way || by < Math.abs(visitors - usual!) / 10 || (way === "up" ? n < 2 * often : n > often / 2)) continue;
    found.push({ kind, value, name, visitors: n, usual: Math.round(often), by, text: SAY[kind](name, people(n), usualText(often, !!now)) });
  }
  const most = (kind: Reason["kind"]) => found.filter(one => one.kind === kind).sort((a, b) => b.by - a.by || (a.value < b.value ? -1 : 1))[0];
  const because = [most("source"), most("page"), most("country")].filter(one => !!one).sort((a, b) => b.by - a.by).map(({ by: _, ...reason }) => reason);
  return { ...answer, because, text: (because.find(({ kind }) => kind === "source") ?? because[0])?.text ?? `${people(visitors)} came${now ? " so far" : ""}, ${usualText(usual!, !!now)} on a ${weekday}.` };
}
