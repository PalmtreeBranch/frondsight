import { one, tx } from "../core/db.ts";
import { publicUrl } from "../core/env.ts";
import type { Site } from "../core/sites.ts";
import { askOne } from "../query/ask.ts";
import { periodOf } from "../query/period.ts";
import { isoDate, localDate } from "../query/range.ts";
import { standing } from "../workspace/standing.ts";
import type { Message } from "../mail.ts";
import { limitKey, limits } from "../ingest/ratelimit.ts";
import { runSoon } from "../chores/soon.ts";
import { sendOnce, type Tried } from "./due.ts";
import { lastPeriod, summaryOf, type Span } from "./summary.ts";
import { tellSite } from "./tell.ts";
import { placesFor, waysOf } from "./where.ts";

/** The two summaries of a site: when they are due, and where it is written down that one went out. */
const SPANS = {
  week: { kind: "weekly", wanted: "weekly_summary", last: "last_weekly_on" },
  month: { kind: "monthly", wanted: "monthly_summary", last: "last_monthly_on" },
} as const satisfies Record<Span, object>;
/** They are worked out from five in the morning on, so those of everybody are ready when they go out at eight. */
const BEGIN = 5, OUT = 8;
/** After so many days in which nothing came in, a summary only says that it is the last. */
export const NOTHING = 28;

export const weeklyMessage = async (site: Site, now = new Date()): Promise<Message> => (await summaryOf(site, "week", now)).message;

/** When a site last heard anything from its pages or its product. */
export const lastSign = async (siteId: string): Promise<Date | null> => (await askOne<{ at: Date | null }>(siteId, "select greatest((select max(started_at) from frondsight.sessions where site_id = $1), (select max(ts) from frondsight.events where site_id = $1 and ts <= now())) as at", [siteId]))!.at;
const lastOne = (site: Site): Message => ({
  subject: `${site.name}: the last summary for now`, intro: "Nothing has come in for four weeks, so the summaries stop here. They start again by themselves with the next visit or event.",
  lines: [{ text: "Does this surprise you? Check that the script is still on your pages.", url: publicUrl() ? `${publicUrl()}/${encodeURIComponent(site.id)}/settings?tab=install` : undefined }],
});

/** When the summaries of a site ended because nothing came in any more. Null while they go on, and as soon as something came in again. */
export async function summariesEnded(site: Site): Promise<Date | null> {
  const ended = site.summaries_ended_at, sign = ended && await lastSign(site.id);
  return ended && !(sign && sign > ended) ? ended : null;
}

/** Whether a site counted anything before the end of this week or month. */
const counted = async (site: Site, span: Span, now: Date): Promise<boolean> => (await periodOf(site, { range: "all" }, now)).from < lastPeriod(span, site.timezone, now).to;

/** The summary of last week at once, for whoever wants to see it where it arrives. Before there is one, a word says that messages arrive. */
export async function summaryNow(site: Site, now = new Date()): Promise<Tried[]> {
  const { places, none } = placesFor(await waysOf(site, "weekly"));
  if (!places.length) throw new Error(none);
  if (!limits.connect.allow(limitKey(site))) throw new Error("That was a lot at once. Wait a minute, then try again.");
  const about = (await lastSign(site.id)) && (await counted(site, "week", now)) ? await summaryOf(site, "week", now)
    : { message: { subject: `Messages from FrondSight about ${site.name}`, intro: `This is a test. Nothing was counted last week, so there is no summary to show yet.${site.weekly_summary ? " The first one comes on a Monday." : ""}`, lines: [] } };
  return sendOnce(site, places, { rule: null, kind: "weekly", about: { type: "summary.week", path: `/${encodeURIComponent(site.id)}`, ...about }, subject: null, body: null }, { real: true });
}

/** Puts the summaries on the list of messages that are due at a site: that of the week on a Monday, and that of the month on the first. Says whether there was one. */
export async function sendWeeklyIfDue(site: Site, now = new Date()): Promise<boolean> {
  const { weekday, day, hour } = localDate(now, site.timezone), today = isoDate(now, site.timezone);
  const due = (["week", "month"] as const).filter(span => site[SPANS[span].wanted] && (span === "week" ? weekday === 1 : day === 1));
  if (!due.length || hour < BEGIN || !(await standing(site.workspace_id)).reports) return false;
  let told = false;
  for (const span of due) {
    const { kind, last } = SPANS[span], open = `${last} is distinct from $2::date`, ways = await waysOf(site, kind);
    if (!placesFor(ways).places.length || !(await one(`select 1 from frondsight.sites where id = $1 and ${open}`, [site.id, today]))) continue;
    const sign = await lastSign(site.id), over = !!sign && now.getTime() - sign.getTime() > NOTHING * 86_400_000;
    // Before the first visit, and in the first days after it, there is no week to sum up. Whoever got the last summary hears no more until something comes in.
    if (!sign || (over && site.summaries_ended_at) || !(await counted(site, span, now))) continue;
    const about = { type: `summary.${span}`, path: `/${encodeURIComponent(site.id)}`, ...(over ? { message: lastOne(site) } : await summaryOf(site, span, now)) };
    // The day is claimed together with the messages, so two processes cannot both send and none is lost in between.
    told = await tx(async db => !!(await db.query(`update frondsight.sites set ${last} = $2, summaries_ended_at = $3 where id = $1 and ${open}${over ? " and summaries_ended_at is null" : ""}`, [site.id, today, over ? now : null])).rowCount
      && !!(await tellSite(db, site, ways, { kind, key: `${span}:${today}`, about, from: { day: today, hour: OUT, timezone: site.timezone } }))) || told;
    // A week and a month that end on the same day end the summaries once.
    if (over) break;
  }
  if (told) await runSoon("messages", null);
  return told;
}
