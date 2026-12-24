import { aimEvent } from "./aim.ts";
import type { Site } from "./core/sites.ts";
import { clock, date, duration, inWords, money, several } from "./format.ts";
import { LIFECYCLE } from "./ingest/lifecycle.ts";
import { ORIGINS } from "./labels.ts";
import { isProvider, PROVIDERS } from "./payments/names.ts";
import { humanEvent } from "./query/conditions.ts";
import { serviceName } from "./services.ts";
import type { Viewer } from "./share/view.ts";

/**
 * What happened in one visit, in a few plain sentences and by plain rules: where somebody came from, what they read and for
 * how long, what they did, whether they signed up or paid, and what came later. The same sentences stand on the page of the
 * visit, in the text that somebody copies, and in the answer to an assistant.
 *
 * It asks for nothing and stores nothing. Amounts, accounts and users are left out here for whoever may not see them, also
 * when they were handed over by mistake.
 */
type When = Date | string;
/** One line of the timeline. */
export interface StoryEntry {
  at: When; /** As it is stored: "$pageview", "signup", "invoice_paid". */ name: string;
  /** What the site calls it, or what it means. Left out, it is made from the name. */ title?: string | null;
  /** The site keeps this event out of sight. */ hidden?: boolean;
  /** "browser", "server", "sync" or a payment company. */ source: string;
  path?: string | null; /** Where a link led that left the site. */ to?: string | null;
  /** Somebody got in touch, with what the site calls this way of doing it. */ lead?: string | null;
  amount?: number | null; currency?: string | null; /** What it was before it was counted in the currency of the site. */ was?: number | null; wasCurrency?: string | null;
  /** A payment that came by itself, and not from somebody at the screen. */ renewal?: boolean;
}
/** What came after the visit, and how we know that it was the same somebody. An id of the day can belong to several people. */
export interface StoryLater { by: "account" | "user" | "visitor" | "day"; visits: number; last?: When | null; entries?: StoryEntry[] }
export interface StoryVisit {
  startedAt: When; lastAt: When; channel: string | null; referrer?: string | null; source?: string | null; /** By its name, not by its number. */ campaign?: string | null; device?: string | null;
  account?: string | null; user?: string | null; /** Had paid before this visit began. */ customer?: boolean;
  /** Everything that belongs to the visit. */ entries: StoryEntry[]; later?: StoryLater | null;
}
export interface StoryOptions {
  site: Pick<Site, "timezone" | "signup_event"> & { aim?: string | null }; viewer: Pick<Viewer, "money" | "accounts">;
  /** What may be named of its place, and nothing else: the answer of `placeOf()`. */ place?: { country: string | null; region?: string; city?: string } | null;
  /** How words are written that a stranger can have chosen: `quoted` on a page, `ticked` in Markdown. */ quote?: (text: string) => string;
}

const LONG = 80, NAMED = 4;
/** One line without signs that nobody sees, and not longer than anybody reads. Whoever writes a path can write anything into it. */
export function plainly(text: string): string {
  const line = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]+/gu, " ").replace(/\s+/g, " ").trim(), signs = line.length > LONG ? [...line] : null;
  return (signs && signs.length > LONG ? `${signs.slice(0, LONG).join("")}…` : line) || "(empty)";
}
export const quoted = (text: string): string => `“${plainly(text)}”`;
/** For Markdown, where only a backtick ends what stands between backticks. */
export const ticked = (text: string): string => `\`${plainly(text).replaceAll("`", "'")}\``;

const ms = (at: When) => new Date(at).getTime();
const list = (parts: string[]) => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`);
/** "once" says nothing when everything was done once. */
const times = (n: number) => (n === 2 ? "twice" : `${n.toLocaleString("en-US")} times`);
const isPage = (entry: StoryEntry) => entry.name === "$pageview" && !!entry.path;

/** Nobody knows whether somebody still looks at a page that has been open for so long. */
export const LONGEST = 30 * 60;
export const openFor = (seconds: number): string => (seconds > LONGEST ? "over 30 min" : duration(seconds));
/**
 * For how many seconds each page was open: until the next page, and the last one until the last sign of life. In the order of
 * the entries, which have to stand from the first to the last, and null for what is no page.
 */
export function openTimes(entries: readonly StoryEntry[], lastAt: When): (number | null)[] {
  let next = ms(lastAt);
  const open = new Array<number | null>(entries.length).fill(null);
  for (let i = entries.length - 1; i >= 0; i--) if (isPage(entries[i])) { const at = ms(entries[i].at); open[i] = Math.max(0, (next - at) / 1000); next = at; }
  return open;
}

const DEVICES: Record<string, string> = { Mobile: "on a phone", Tablet: "on a tablet", Desktop: "on a computer" };
/** What somebody writes as a source when it only repeats that it was a mail. */
const MAILS = /^(?:e-?mails?|newsletters?|mail)$/;
function cameFrom({ channel, source, referrer, campaign }: StoryVisit, quote: (text: string) => string): string | null {
  const said = source || referrer || null, place = serviceName(said) ?? (said ? quote(said) : null), of = campaign ? `, with the campaign ${quote(campaign)},` : "";
  if (channel === "Paid search" || channel === "Paid social" || channel === "Display") return `through an ad${place ? ` on ${place}` : ""}${of}`;
  if (channel === "Organic search") return `from a search${place ? ` on ${place}` : ""}`;
  if (channel === "Email") return `from an email${place && !MAILS.test(said!) ? ` (${place})` : ""}${of}`;
  if (channel === "Partner") return `through a partner${place ? ` (${place})` : ""}${of}`;
  if (place) return `${source || serviceName(said) ? "from" : "from a link on"} ${place}${of}`;
  return campaign ? `from the campaign ${quote(campaign)}` : null;
}

/** For how long after the beginning something happened. Within a visit to the second, later in hours, days and months. */
function after(from: number, at: When): string {
  const seconds = Math.max(0, (ms(at) - from) / 1000), hours = seconds / 3600, days = hours / 24;
  return seconds < 1 ? "at once" : `after ${hours < 1 ? duration(seconds) : hours < 48 ? several(Math.round(hours), "hour") : days < 60 ? several(Math.round(days), "day") : several(Math.round(days / 30), "month")}`;
}

const TURNS: Record<(typeof LIFECYCLE)[number], string> = {
  trial_started: "started a trial", subscription_started: "subscribed", subscription_upgraded: "moved to a larger plan", subscription_downgraded: "moved to a smaller plan", subscription_canceled: "cancelled", subscription_resumed: "came back", subscription_ended: "had their subscription end", subscription_kept: "took the cancellation back",
};
const isTurn = (name: string): name is keyof typeof TURNS => Object.hasOwn(TURNS, name);
const PAYMENTS = new Set(["invoice_paid", "checkout_paid", "payment_received", "refund"]);
/** Whatever tells about money, with or without an amount. Whoever may not see money does not hear that there was any. */
const isMoney = (entry: StoryEntry) => isProvider(entry.source) || isTurn(entry.name) || PAYMENTS.has(entry.name) || !!entry.amount;

/** Amounts of one currency as one sum, and beside it what they were before they were counted, when that is one currency too. */
function sums(entries: StoryEntry[]): { now: string; was: string } {
  const add = (of: (entry: StoryEntry) => [number | null | undefined, string | null | undefined]) => { const found = new Map<string, number>(); for (const entry of entries) { const [amount, currency] = of(entry); if (amount && currency) found.set(currency, (found.get(currency) ?? 0) + Math.abs(amount)); } return [...found].map(([currency, amount]) => money(Math.round(amount * 1000) / 1000, currency)); };
  const now = add(entry => [entry.amount, entry.currency]), was = add(entry => [entry.was, entry.wasCurrency]);
  return { now: list(now), was: was.length === 1 && now.length === 1 && entries.every(entry => entry.was) ? `${was[0]}, ` : "" };
}

/** What somebody did that counts, each kind of it once, with the time of its first. The kinds that say most are kept when there are too many. */
function turns(entries: StoryEntry[], from: number, { site, viewer, quote }: Required<Pick<StoryOptions, "site" | "viewer" | "quote">>): string[] {
  const goal = aimEvent(site.aim), kinds = new Map<string, { weight: number; at: number; say: (all: StoryEntry[]) => string; entries: StoryEntry[] }>();
  const note = (key: string, weight: number, entry: StoryEntry, say: (all: StoryEntry[]) => string) => { const kind = kinds.get(key); if (kind) kind.entries.push(entry); else kinds.set(key, { weight, at: ms(entry.at), say, entries: [entry] }); };
  const since = (all: StoryEntry[], said = "") => `(${said}${all.length > 1 ? "the first " : ""}${after(from, all[0].at)})`;
  for (const entry of entries) {
    if (isMoney(entry)) {
      if (!viewer.money) continue;
      if (entry.amount && entry.amount > 0) note("paid", 6, entry, all => { const { now, was } = sums(all), by = all.every(({ renewal }) => renewal); return `paid ${now}${by ? ` for ${all.length > 1 ? `${all.length} renewals` : "a renewal"}` : all.length > 1 ? ` in ${all.length} payments` : ""} ${since(all, was)}`; });
      else if (entry.amount) note("back", 4, entry, all => { const { now, was } = sums(all); return `got ${now} back ${since(all, was)}`; });
      else if (isTurn(entry.name)) { const name = entry.name; note(name, name === "subscription_ended" || name === "subscription_canceled" ? 5 : name === "trial_started" ? 3 : 1, entry, all => `${TURNS[name]} (${after(from, all[0].at)})`); }
    } else if (entry.name === site.signup_event) note("signup", 7, entry, all => `signed up (${after(from, all[0].at)})`);
    else if (entry.lead) note("lead", 5, entry, all => `got in touch through ${named(all.map(({ lead }) => lead!), quote)} ${since(all)}`);
    else if (entry.name === goal) note("goal", 6, entry, all => `reached ${quote(all[0].title || humanEvent(all[0].name))}${all.length > 1 ? ` ${times(all.length)}` : ""} ${since(all)}`);
  }
  // Who paid for a subscription has subscribed.
  if (kinds.has("paid")) kinds.delete("subscription_started");
  return [...kinds.values()].sort((a, b) => b.weight - a.weight).slice(0, 5).sort((a, b) => a.at - b.at).map(kind => kind.say(kind.entries));
}

/** Each name once, in the order of its first time, with how often. */
function named(names: string[], quote: (text: string) => string, where: (name: string) => string = () => ""): string {
  const often = new Map<string, number>();
  for (const name of names) often.set(name, (often.get(name) ?? 0) + 1);
  const all = [...often], once = all.every(([, n]) => n === 1), left = all.length - NAMED;
  return list([...all.slice(0, left > 1 ? NAMED : NAMED + 1).map(([name, n]) => `${quote(name)}${where(name)}${once ? "" : n === 1 ? " once" : ` ${times(n)}`}`), ...(left > 1 ? [`${left.toLocaleString("en-US")} more`] : [])]);
}

function read(entries: StoryEntry[], { startedAt, lastAt }: StoryVisit, quote: (text: string) => string): string[] {
  const open = openTimes(entries, lastAt), pages = new Map<string, { path: string; opened: number; seconds: number; over: boolean }>();
  let views = 0;
  entries.forEach((entry, i) => {
    const seconds = open[i];
    if (seconds === null) return;
    const page = pages.get(entry.path!) ?? { path: entry.path!, opened: 0, seconds: 0, over: false };
    pages.set(page.path, page); views++; page.opened++; page.seconds += seconds; page.over ||= seconds > LONGEST;
  });
  const all = [...pages.values()], known = (page: { seconds: number }) => page.seconds >= 1, long = (page: { seconds: number; over: boolean }) => (page.over ? "over 30 min" : duration(page.seconds));
  if (!all.length) return ["They opened no page."];
  if (views === 1) return [known(all[0]) ? `They opened one page, ${quote(all[0].path)}, for ${long(all[0])}.` : `They opened one page, ${quote(all[0].path)}, and nothing tells for how long.`];
  const tell = (page: (typeof all)[number]) => `${quote(page.path)}${page.opened > 1 ? ` ${times(page.opened)}` : ""}${known(page) ? ` for ${long(page)}${page.opened > 1 ? " in all" : ""}` : ""}`;
  if (all.length <= NAMED) return [all.length === 1 ? `They opened ${tell(all[0])}.` : `They opened ${tell(all[0])}, then ${list(all.slice(1).map(tell))}.`];
  const whole = (ms(lastAt) - ms(startedAt)) / 1000, longest = all.filter(known).sort((a, b) => Number(b.over) - Number(a.over) || b.seconds - a.seconds).slice(0, 2), last = entries.findLast(isPage)!.path!;
  return [`They opened ${several(views, "page")}${whole >= 1 ? ` in ${duration(whole)}` : ""}, first ${quote(all[0].path)} and last ${quote(last)}.`,
    ...(longest.length ? [`${quote(longest[0].path)} was open the longest, ${long(longest[0])}${longest[1] ? `, then ${quote(longest[1].path)}, ${long(longest[1])}` : ""}.`] : [])];
}

const originOf = (source: string) => (source === "browser" ? "" : ` (${isProvider(source) ? PROVIDERS[source] : (ORIGINS as Record<string, string>)[source] ?? "elsewhere"})`);

/** The story of one visit, a sentence for each part of the answer. Joined with spaces they are one paragraph. */
export function tell(visit: StoryVisit, { site, viewer, place, quote = quoted }: StoryOptions): string[] {
  const from = ms(visit.startedAt), inOrder = (entries: readonly StoryEntry[] = []) => entries.filter(entry => !entry.hidden && entry.name !== "$identify").sort((a, b) => ms(a.at) - ms(b.at)), entries = inOrder(visit.entries), options = { site, viewer, quote };
  const who = !viewer.accounts ? "" : visit.account ? ` from ${quote(visit.account)}` : visit.user ? ` signed in as ${quote(visit.user)}` : "", close = place?.city ?? place?.region;
  const where = place?.country ? ` in ${close ? `${plainly(close)}, ${inWords(place.country)} (estimated)` : inWords(place.country)}` : "", paid = visit.customer && viewer.money ? ", who had paid before," : "";
  const way = cameFrom(visit, quote), device = DEVICES[visit.device ?? ""], day = `on ${date(from, site.timezone)} at ${clock(from, site.timezone)}`;
  const story = [`Somebody${who}${where}${paid} came${way ? ` ${way}` : ""} ${day}${device ? `, ${device}` : ""}.`, ...(way ? [] : ["Nothing says from where."]), ...read(entries, visit, quote)];

  // What counts is told by itself, so it is not among the rest. What a link away led to is the host, and the rest of its address is not told.
  const rest = entries.filter(entry => entry.name !== "$pageview" && entry.name !== "outbound_link_clicked" && !isMoney(entry) && entry.name !== site.signup_event && !entry.lead && entry.name !== aimEvent(site.aim));
  const origins = new Map(rest.map(entry => [entry.title || humanEvent(entry.name), originOf(entry.source)]));
  if (rest.length) story.push(`They did ${named(rest.map(entry => entry.title || humanEvent(entry.name)), quote, name => origins.get(name) ?? "")}.`);
  const away = [...new Set(entries.filter(entry => entry.name === "outbound_link_clicked" && entry.to).map(entry => entry.to!))];
  if (away.length) story.push(`They left through a link to ${named(away, quote)}.`);
  const counted = turns(entries, from, options);
  if (counted.length) story.push(`They ${list(counted)}.`);

  const { later } = visit;
  if (later && (viewer.accounts || later.by === "visitor" || later.by === "day")) {
    // An id of the day is a browser and a network. In an office both can belong to many people, so it is not said that they came back.
    if (later.by === "day") { if (later.visits > 0) story.push(`The same browser and network came back that day${later.last ? `, the last time at ${clock(later.last, site.timezone)}` : ""}. That can have been somebody else.`); }
    else {
      const back = later.visits > 0 ? [`came back ${later.visits === 1 ? "once" : times(later.visits)}${later.last ? `, ${later.visits === 1 ? "" : "the last time "}on ${date(later.last, site.timezone)}` : ""}`] : [], came = turns(inOrder(later.entries), from, options);
      if (back.length || came.length) story.push(`Later they ${list([...back, ...came])}.`);
    }
  }
  return story;
}
