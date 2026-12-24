import { aimEvent } from "../aim.ts";
import { runSoon } from "../chores/soon.ts";
import { one, sql, tx } from "../core/db.ts";
import { hosted, publicUrl } from "../core/env.ts";
import { siteById, type Site } from "../core/sites.ts";
import { count } from "../format.ts";
import type { Delivered } from "../hooks/hooks.ts";
import { withQuery } from "../href.ts";
import { limits } from "../ingest/ratelimit.ts";
import { valueLabel } from "../labels.ts";
import { mailReady, type Line, type Message } from "../mail.ts";
import { listDevices, tellDevices } from "../push/devices.ts";
import { pushProblem, type Words } from "../push/send.ts";
import { outcomes } from "../query/outcomes.ts";
import { periodOf } from "../query/period.ts";
import { isoDate, localDate, localMidnight, resolveRange } from "../query/range.ts";
import { breakdown, webOverview } from "../query/web.ts";
import { setupState } from "../setup.ts";
import { gapText } from "../usage/gaps.ts";
import { refusedDays } from "../usage/meter.ts";
import { standing } from "../workspace/standing.ts";
import { mailOnce } from "./due.ts";
import { stillMine } from "./mine.ts";
import { stopMorningLink } from "./stops.ts";
import { broughtBy, tooMuch, type Figure } from "./summary.ts";
import { lastSign, NOTHING } from "./weekly.ts";

/**
 * The numbers of the day before for one person alone: about the sites they chose, at an hour of their own, by mail or on their
 * devices. None of it stands in the list of what a site sent, because others read that, and one message can be about sites of
 * several workspaces. What cannot be sent is tried for a few hours, and then waits for the next morning.
 */
export interface Morning { hour: number; timezone: string; sites: string[]; way: "mail" | "phone"; nextAt: Date; /** When the last one went out. */ sentAt: Date | null; /** Why the last one did not. */ lastError: string | null }
/** So many sites fit into one message that somebody still reads. */
export const MOST_SITES = 20;
const HOUR = 3_600_000, /** Whoever wants it at eight does not want it at night, after a long stop. */ LATE = 4 * HOUR, AGAIN = 15 * 60_000, DAY = 24 * HOUR;

/** When a clock there shows this hour on a day. An hour that is skipped in spring comes when the clocks have jumped, and one that comes twice in autumn counts once. */
function clock(year: number, month: number, day: number, hour: number, timeZone: string): Date {
  const near = new Date(localMidnight(year, month, day, timeZone).getTime() + hour * HOUR), off = ((hour - localDate(near, timeZone).hour + 36) % 24) - 12, right = new Date(near.getTime() + off * HOUR);
  return localDate(right, timeZone).hour === hour ? right : near;
}
/** The next time that a clock there shows this hour, and the last one before it. */
export function hoursAround(hour: number, timeZone: string, now: Date): { last: Date; next: Date } {
  const { year, month, day } = localDate(now, timeZone), at = [-1, 0, 1, 2].map(later => clock(year, month, day + later, hour, timeZone)), next = at.findIndex(time => time > now);
  return { last: at[next - 1], next: at[next] };
}

const COLUMNS = `hour, timezone, sites, way, next_at as "nextAt", sent_at as "sentAt", last_error as "lastError"`;
export const morningOf = (memberId: string): Promise<Morning | undefined> => one<Morning>(`select ${COLUMNS} from frondsight.mornings where member_id = $1`, [memberId]);
/** Why it could not go this way now, or nothing. */
export async function wayClosed(memberId: string, way: Morning["way"]): Promise<string | undefined> {
  if (way === "mail") return mailReady() ? undefined : hosted() ? "Mail cannot be sent right now." : "Email needs SMTP_URL and MAIL_FROM on the server.";
  const problem = pushProblem();
  return problem ? (hosted() ? "Messages to devices cannot be sent right now." : problem) : (await listDevices(memberId)).length ? undefined : "None of your devices gets messages. Switch them on there first.";
}
/** Whoever saves it is asked nothing about a time zone: it is that of the browser. */
export async function saveMorning(memberId: string, given: { hour: unknown; timezone: unknown; sites: unknown; way: unknown }, now = new Date()): Promise<void> {
  const hour = Number(given.hour), timezone = String(given.timezone ?? "").slice(0, 60), way = given.way === "phone" ? "phone" : "mail", asked = Array.isArray(given.sites) ? given.sites.filter(id => typeof id === "string").slice(0, 500) : [];
  if (!/^\d{1,2}$/.test(String(given.hour ?? "")) || hour > 23) throw new Error("Choose an hour.");
  try { new Intl.DateTimeFormat("en", { timeZone: timezone || "-" }); } catch { throw new Error("The time zone of this browser is not known here. Set another one on this device, then try again."); }
  const sites = await stillMine(memberId, asked), closed = await wayClosed(memberId, way);
  if (!sites.length) throw new Error("Choose at least one site.");
  if (sites.length > MOST_SITES) throw new Error(`Choose ${MOST_SITES} sites at most. All of them stand in one message.`);
  if (closed) throw new Error(closed);
  await sql(`insert into frondsight.mornings (member_id, hour, timezone, sites, way, next_at) values ($1, $2, $3, $4, $5, $6)
    on conflict (member_id) do update set hour = excluded.hour, timezone = excluded.timezone, sites = excluded.sites, way = excluded.way, next_at = excluded.next_at, last_error = null`, [memberId, hour, timezone, sites, way, hoursAround(hour, timezone, now).next]);
  await runSoon(CHORE, null);
}
export const endMorning = (memberId: string) => sql("delete from frondsight.mornings where member_id = $1", [memberId]);

/** The last whole day of a site, beside the same day a week before. */
interface Day { site: Site; iso: string; figures: Figure[]; /** There is a whole day to hold it against. */ compared: boolean; top?: string; notes: string[] }
const weekday = (iso: string, long = false) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", ...(long ? { day: "numeric", month: "long" } : {}) }).format(new Date(iso));
/** Null for a site that has nothing to tell: one where nothing was counted yet, or nothing for four weeks. */
async function dayOf(site: Site, now: Date): Promise<Day | null> {
  const zone = site.timezone, { year, month, day } = localDate(now, zone), sign = await lastSign(site.id);
  if (!sign || now.getTime() - sign.getTime() > NOTHING * DAY || !(await standing(site.workspace_id)).reports) return null;
  const [iso, earlier] = [1, 8].map(back => new Date(Date.UTC(year, month - 1, day - back)).toISOString().slice(0, 10)), [range, was] = [iso, earlier].map(date => resolveRange({ from: date, to: date }, zone, now));
  const begun = (await periodOf(site, { range: "all" }, now)).from, gap = gapText(await refusedDays(site.workspace_id), { from: range.from, to: range.to });
  if (begun >= range.to) return null;
  const known = { site, iso, compared: begun < was.from, notes: [gap, begun >= range.from && "Counting began on this day, so it is not a whole one."].filter(Boolean) as string[] };
  try {
    const goal = aimEvent(site.aim), has = await setupState(site), seen = has.visit || has.past;
    const [web, came, past, from] = await Promise.all([webOverview(site, { ...range, previousFrom: was.from, previousTo: was.to }), outcomes(site, range, { goal }), outcomes(site, was, { goal }), seen ? breakdown(site, range, "referrer", {}, 1) : []]);
    const { figures } = await broughtBy(site, has, goal, came.totals, past.totals);
    if (seen) figures.unshift({ key: "visitors", label: "Visitors", now: web.totals.visitors, before: web.previous.visitors, write: count, say: (value, n) => `${value} ${n === 1 ? "visitor" : "visitors"}` });
    if (!figures.length) return null;
    return { ...known, figures, ...(from[0] ? { top: `Top referring site: ${valueLabel("referrer", from[0].value)} (${count(from[0].visitors)})` } : {}) };
  } catch (error) {
    if (!tooMuch(error)) throw error;
    return { ...known, figures: [], notes: ["There was too much to look through for this day."] };
  }
}

const said = ({ now: value, write, say }: Figure) => say(write(value!), value!);
/** By its date, because "yesterday" is another day as soon as the one at the site is over, and that can be an hour later. */
const pathOf = ({ site, iso }: Day) => withQuery(`/${encodeURIComponent(site.id)}`, {}, { range: "custom", from: iso, to: iso });
/** What the last day of a site is called where the reader is. Somewhere else it can still be the day before. */
const dayName = ({ iso }: Day, today: string) => (Date.parse(today) - Date.parse(iso) === DAY ? "Yesterday" : weekday(iso));
const listed = (words: string[]) => new Intl.ListFormat("en-GB").format(words);

/** One message about all of the days: for a mail, and in short for a phone. */
export function wordsOf(days: Day[], today: string): { mail: Message; phone: Words; little: string } {
  const base = publicUrl(), alone = days.length === 1, names = [...new Set(days.map(day => dayName(day, today)))], name = names.length === 1 ? names[0] : "The last day", compared = days.some(day => day.compared);
  const lines = days.flatMap((day): Line[] => {
    const { site, figures, top, notes } = day, called = dayName(day, today), columns = [site.name, called, ...(day.compared ? ["Week before"] : [])], when = names.length === 1 ? "" : called === "Yesterday" ? " yesterday" : ` on ${called}`, url = base && !alone ? base + pathOf(day) : undefined;
    const rows = figures.map((figure, i): Line => { const then = day.compared ? figure.write(figure.before!) : null; return { text: `${said(figure)}${i ? "" : when}${then === null ? "" : `, ${then} a week before`}`, rows: [{ cells: [figure.label, figure.write(figure.now!), ...(then === null ? [] : [then])] }], ...(i ? {} : { head: columns }) }; });
    const below: Line[] = [top, ...notes].filter((text): text is string => !!text).map(text => ({ text })), all = [...rows, ...below, ...(url ? [{ text: `Open ${site.name}`, url }] : [])];
    return rows.length ? all : all.map((line, i) => (i ? line : { ...line, head: [site.name] }));
  });
  const told = days.filter(day => day.figures.length), first = told.slice(0, 3).map(({ site, figures }) => `${said(figures[0])} on ${site.name}`), more = days.length - first.length, dates = [...new Set(days.map(day => day.iso))];
  const subject = alone ? `${name} on ${days[0].site.name}${told.length ? `: ${days[0].figures.filter((figure, i) => !i || figure.now).slice(0, 4).map(said).join(", ")}` : ""}` : `${name}: ${[...first, ...(more > 0 ? [`${count(more)} more ${more === 1 ? "site" : "sites"}`] : [])].join(", ")}`;
  const short = ({ figures, compared: held, notes }: Day) => (figures.length ? `${figures.map(said).join(", ")}${held && alone ? `. A week before: ${figures.map(figure => figure.write(figure.before!)).join(", ")}` : ""}` : notes[0].replace(/\.$/, ""));
  return {
    mail: {
      subject, intro: `${dates.length === 1 ? weekday(dates[0], true) : "The last whole day of each site"}${compared ? ", beside the same day a week before" : ""}.`, lines,
      ...(base ? { link: alone ? { label: "Open the overview", url: base + pathOf(days[0]) } : { label: "Open all sites", url: `${base}/sites` } } : {}),
    },
    phone: { title: `${name} on ${alone ? days[0].site.name : `${days.length} sites`}`, body: `${days.map(day => (alone ? [short(day), day.top].filter(Boolean).join(". ") : `${day.site.name}: ${short(day)}`)).join(". ")}.`, path: alone ? pathOf(days[0]) : "/sites", tag: "morning", again: true },
    little: "The numbers of yesterday are here",
  };
}
/** After four weeks without anything it says once that it stops, in the one morning of the day in which the four weeks are over. */
function lastWords(sites: Site[]): ReturnType<typeof wordsOf> {
  const [site] = sites, name = sites.length === 1 ? site.name : "your sites", intro = `Nothing has come in for ${name} for four weeks, so the message of every morning stops here. It starts again by itself with the next visit or event.`, path = sites.length === 1 ? `/${encodeURIComponent(site.id)}/settings?tab=install` : "/sites";
  return {
    mail: { subject: `${sites.length === 1 ? site.name : "Your sites"}: the last message for now`, intro, lines: [{ text: "Does this surprise you? Check that the script is still on your pages.", ...(publicUrl() ? { url: publicUrl() + path } : {}) }] },
    phone: { title: "The last message for now", body: intro, path, tag: "morning", again: true }, little: "The last message for now",
  };
}

const CHORE = "mornings";
type Days = Map<string, Promise<Day | null>>;
interface Due { member_id: string; email: string; hour: number; timezone: string; sites: string[]; way: Morning["way"] }
/** Takes the one that has waited longest and puts it off to the next morning in the same step. So it goes once, however many processes there are. */
const take = (now: Date) => tx<Due | undefined>(async db => {
  const [row] = (await db.query("select m.member_id, p.email, m.hour, m.timezone, m.sites, m.way from frondsight.mornings m join frondsight.members p on p.id = m.member_id where m.next_at <= $1 order by m.next_at, m.member_id limit 1 for update of m skip locked", [now])).rows as Due[];
  if (row) await db.query("update frondsight.mornings set next_at = $2 where member_id = $1", [row.member_id, hoursAround(row.hour, row.timezone, now).next]);
  return row;
});

/** What somebody gets this morning. Null when there is nothing to say, and `gone` when they may see none of the sites any more. */
async function messageFor({ member_id, timezone, sites }: Due, now: Date, days: Days): Promise<ReturnType<typeof wordsOf> | "gone" | null> {
  const mine = (await Promise.all((await stillMine(member_id, sites)).map(id => siteById(id)))).filter(site => site !== undefined);
  if (!mine.length) return "gone";
  const told: Day[] = [];
  // Colleagues who get the same site at the same hour cost one look.
  for (const site of mine) { if (!days.has(site.id)) days.set(site.id, dayOf(site, now)); const day = await days.get(site.id)!; if (day) told.push(day); }
  if (told.length) return wordsOf(told, isoDate(now, timezone));
  const signs = await Promise.all(mine.map(async site => ((await standing(site.workspace_id)).reports ? await lastSign(site.id) : null))), quiet = now.getTime() - Math.max(...signs.map(sign => sign?.getTime() ?? 0)) - NOTHING * DAY;
  return quiet > 0 && quiet <= DAY ? lastWords(mine) : null;
}
async function send({ member_id, email, way }: Pick<Due, "member_id" | "email" | "way">, { mail, phone, little }: ReturnType<typeof wordsOf>, asked?: boolean): Promise<Delivered> {
  if (way === "phone") { const closed = await wayClosed(member_id, way); return closed ? { state: "refused", why: closed } : tellDevices(member_id, phone, little, { ttl: 6 * 3_600 }); }
  const why = `You get this because you asked for the numbers of every morning. You can change that or end it in your account (${publicUrl()}/account).`;
  return mailOnce(email, { ...mail, why, stop: stopMorningLink(member_id, email) }, asked);
}

/** The message of this morning for everybody whose hour has come. Says whether somebody is left when `signal` ends it. */
export async function sendMornings(signal?: AbortSignal, now = new Date()): Promise<boolean> {
  const days: Days = new Map(), worker = async () => { for (let due; !signal?.aborted && (due = await take(now));) await deliver(due, now, days); };
  await Promise.all(Array.from({ length: 3 }, worker));
  return Boolean(signal?.aborted);
}
async function deliver(due: Due, now: Date, days: Days): Promise<void> {
  const { last } = hoursAround(due.hour, due.timezone, now), note = (error: string | null, sent = false) => sql(`update frondsight.mornings set last_error = $2${sent ? ", sent_at = now()" : ""} where member_id = $1`, [due.member_id, error]);
  if (now.getTime() - last.getTime() > LATE) return void await note("It was too late in the day, so it was left out.");
  let went: Delivered;
  try {
    const message = await messageFor(due, now, days);
    if (message === "gone") return void await sql("delete from frondsight.mornings where member_id = $1 and sites = $2", [due.member_id, due.sites]);
    if (!message) return void await note(null);
    went = await send(due, message);
  } catch (error) {
    console.error("[frondsight] the message of a morning was not sent:", (error as Error).message);
    went = { state: "later", why: "The numbers were not ready.", wait: 0 };
    days.clear();
  }
  if (went.state === "sent") return void await note(null, true);
  await note(went.why);
  // Whoever has changed or ended it in the meantime is left alone.
  if (went.state === "later" && now.getTime() - last.getTime() < LATE - AGAIN) await sql("update frondsight.mornings set next_at = $2 where member_id = $1 and next_at > $2 and hour = $3 and timezone = $4", [due.member_id, new Date(now.getTime() + AGAIN), due.hour, due.timezone]);
}
/** In how many minutes the next one is due, a quarter of an hour at most. */
export const nextMorning = async (): Promise<number> => Math.min(15, Math.max(0, (await one<{ minutes: number | null }>("select extract(epoch from min(next_at) - now())::float8 / 60 as minutes from frondsight.mornings"))?.minutes ?? 15));

/** The message as it would come now, for whoever wants to see one. The next one still comes in the morning. */
export async function morningNow(memberId: string, now = new Date()): Promise<void> {
  const [row] = await sql<Due>("select m.member_id, p.email, m.hour, m.timezone, m.sites, m.way from frondsight.mornings m join frondsight.members p on p.id = m.member_id where m.member_id = $1", [memberId]);
  if (!row) throw new Error("Switch the message on first.");
  if (!limits.connect.allow(`morning ${memberId}`)) throw new Error("That was a lot at once. Wait a minute, then try again.");
  const message = await messageFor(row, now, new Map());
  if (message === "gone") throw new Error("You cannot open any of these sites any more. Choose others.");
  if (!message) throw new Error("Nothing was counted at these sites on their last day, so there is nothing to send yet.");
  const went = await send(row, message, true);
  if (went.state !== "sent") throw new Error(went.why);
}
