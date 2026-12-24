import { publicUrl } from "../core/env.ts";
import { plural, type Site } from "../core/sites.ts";
import { country, money } from "../format.ts";
import type { Message } from "../mail.ts";
import { accountName } from "../names.ts";
import { payerLine } from "../payments/payer.ts";
import { placeOf } from "../places/show.ts";
import { bare, humanEvent, isMoneyWord } from "../query/conditions.ts";
import type { Part, Values } from "./fill.ts";
import type { EventConfig, Kind, TrialConfig } from "./kinds.ts";
import { sourceName, type Happening } from "./match.ts";
import type { ToWhom } from "./where.ts";

/** With fields in them, unless they are ready as they are. */
export interface Words { subject: string; body: string; ready?: true }
/** Words as they went out, in the pieces that they were filled in with, so another try says the same and stays as harmless. */
export interface Went { subject: string; body: Part[] }
/** What every rule has: what it is called, words of one's own, and where it goes. */
export interface Head { id: string; name: string; kind: Kind; config: unknown; subject: string | null; body: string | null; to_whom: ToWhom }

/**
 * What stands in `about` of a row of `sent`, for thirty days: everything that a message can say, and nobody has to look for it
 * again when a try fails or somebody reads it later. Ids of accounts and users stand in it under names of their own, so
 * whoever is erased takes the message along.
 */
export interface Said extends Values {
  /** For a program of one's own, such as `alert.payment`. */ type: string;
  /** The page behind the message, on this install. */ path: string;
  accounts?: string[]; ids?: { user?: string; visitor?: string; visit?: string };
  /** For a program: the same without our wording, and the ids. */ facts?: Record<string, unknown>;
  /** What stands below the words, such as the accounts that an alert found. */ lines?: Message["lines"]; footer?: string;
  /** The page that shows all of its kind, for when several came at once. */ all?: string;
  /** Our words. */ words?: Words; /** Those that went out, once it was tried. */ went?: Went;
  /** Ready as it is. */ message?: Message;
  /** It only says how many were held back, or how often something happened. */ held?: true; counted?: true; /** They were held back because the workspace had no mail left for that day. */ mails?: true;
}

/** What is known about a message, the way Postgres takes it. One sign that it refuses, out of a name that a stranger chose, would lose the message, and with it all that is written down together. */
export const asStored = (what: Partial<Said> | Went): string => JSON.stringify(what, (_, value) => (typeof value === "string" ? value.replaceAll("\0", "").toWellFormed() : value));

const day = (at: Date, timeZone: string, now: Date) => { const year = (when: Date) => new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric" }).format(when); return new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "long", ...(year(at) === year(now) ? {} : { year: "numeric" }) }).format(at); };
/** "23 December, 14:05", as the field {{time}} says it. */
export const moment = (at: Date, timeZone: string, now = new Date()) => `${day(at, timeZone, now)}, ${new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" }).format(at)}`;
/** "today at 14:02", "yesterday at 14:02", "on 3 December at 14:02". */
export function atTime(at: Date, timeZone: string, now = new Date()): string {
  const dayOf = (when: Date) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(when), that = dayOf(at), name = that === dayOf(now) ? "today" : that === dayOf(new Date(now.getTime() - 86_400_000)) ? "yesterday" : `on ${day(at, timeZone, now)}`;
  return `${name} at ${new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" }).format(at)}`;
}
/** What came so late has to say when it happened. */
export const LATE = 15 * 60_000;
/** Text that one of our templates may hold as it is. Anything else could be read as an address or a sign somewhere. */
const harmless = (name: string) => /^[\p{L}\p{N}_ -]{1,40}$/u.test(name);
const IDS = new Set(["customer", "payment", "subscription", "reason"]);

const PAID = { first: "New customer", again: "Payment", back: "Refund" }, TRIAL: Record<TrialConfig["what"], string> = { begins: "Trial started", ends: "Trial ends", won: "New customer after a trial", canceled: "Canceled" };
/** It is told three days before, unless a connection was down or a trial was made shorter. One that is over is an example, and says what it said then. */
const inDays = (end: Date | null, now: Date) => { const left = end ? Math.round((end.getTime() - now.getTime()) / 86_400_000) : 3; return end && end > now && left < 3 ? ["in a few hours", "in one day", "in two days"][left] : "in three days"; };

/** The overview, for those who saw this page, or one of those that begin like it. */
const viewsOf = (page: string) => { const start = page.replace(/\*$/, ""); return start.length < 2 ? "" : page.endsWith("*") ? `?page.has=${encodeURIComponent(start)}` : `?page=${encodeURIComponent(bare(page))}`; };
/** Everything known about it, by the names of the fields, and what we would say. */
export function sayHappened(site: Site, rule: Pick<Head, "id" | "name" | "kind" | "config">, it: Happening, now = new Date()): Said {
  // Where visits may not be looked at one by one, a message about nobody in particular says what happened and nothing else.
  const open = site.single_visits || !!it.account_id, zone = site.timezone, props = it.props ?? {}, paid = rule.kind === "payment" || (rule.kind === "event" && !!it.revenue), trial = rule.kind === "trial";
  // Whoever waits for "Paid" reads that word, and not what the payment provider calls it.
  const waited = rule.kind === "event" ? (rule.config as EventConfig).event.event : undefined, word = isMoneyWord(waited) ? waited : undefined;
  const place = placeOf(open ? it : {}), raw = it.utm_source ?? it.referrer_host, amount = trial ? it.monthly : it.revenue || null, currency = trial ? it.monthly_currency : it.currency;
  const what = rule.kind === "payment" ? PAID[(it.revenue ?? 0) < 0 ? "back" : it.first ? "first" : "again"] : trial ? `${TRIAL[(rule.config as TrialConfig).what]}${(rule.config as TrialConfig).what === "ends" ? ` ${inDays(it.trial_ends_at, now)}` : ""}` : it.name === "$pageview" ? `Viewed ${it.path ?? "a page"}` : it.title ?? humanEvent(word ?? it.name);
  const values: Values = {
    event: what, account: it.account_id && (site.account_label_prop && it.account_props?.[site.account_label_prop] ? accountName(site, it.account_id, it.account_props) : it.account_id),
    amount: amount !== null && currency ? money(Math.abs(amount), currency) : null, plan: it.plan, time: moment(it.ts, zone, now),
    ...(open ? {
      source: raw ? sourceName(raw) : it.channel, channel: it.channel, medium: it.utm_medium, campaign: it.utm_campaign, content: it.utm_content, term: it.utm_term, country: place.country && country(place.country), region: place.region, city: place.city,
      device: it.device, browser: it.browser, os: it.os, page: it.path, first_visit: it.first_visit && day(it.first_visit, zone, now), properties: props,
    } : {}),
  };
  const known = (name: keyof typeof values) => values[name] !== null && values[name] !== undefined && values[name] !== "";
  // Built of the fields that are known, so nothing of ours ever says "an unknown country".
  const who = known("account") ? { from: " from {{account}}", to: " to {{account}}", is: ": {{account}}" } : { from: "", to: "", is: "" };
  const subject = rule.kind === "payment" ? `{{event}}: {{amount}}${(it.revenue ?? 0) < 0 ? who.to : who.from}` : paid && known("amount") ? `{{event}}: {{amount}}${who.from}` : `{{event}}${who.is}`;
  const until = trial && (rule.config as TrialConfig).what === "canceled" ? it.ends_at : trial && (rule.config as TrialConfig).what === "ends" ? it.trial_ends_at : null;
  const first = known("first_visit"), way = !known("source") ? (first ? "First visit on {{first_visit}}." : "") : `${it.channel === "Direct" && !raw ? "Came directly" : "Came from {{source}}"}${known("campaign") ? ", campaign {{campaign}}" : ""}${first ? ", first visit on {{first_visit}}" : ""}.`;
  // Only our own words for a device stand in it as they are.
  const device = ["Desktop", "Mobile", "Tablet"].find(name => name === values.device), where = known("country") ? `{{country}}${device ? `, ${device.toLowerCase()}` : ""}.` : device ? `${device}.` : "";
  const own = rule.kind === "event" && open ? Object.entries(props).filter(([key, value]) => harmless(key) && !IDS.has(key) && key !== "plan" && value !== null && ["string", "number", "boolean"].includes(typeof value) && value !== "").slice(0, 4).map(([key]) => `${humanEvent(key)}: {{property:${key}}}`) : [];
  const lines = [
    [known("plan") && (trial ? `Plan: {{plan}}${known("amount") ? ", {{amount}} a month" : ""}.` : "Plan: {{plan}}."), trial && !known("plan") && known("amount") && "{{amount}} a month.", until && `${(rule.config as TrialConfig).what === "ends" ? "It ends" : "It runs until"} ${(rule.config as TrialConfig).what === "ends" ? "on " : ""}${day(until, zone, now)}.`].filter(Boolean).join(" "),
    ...own, [way, where, rule.kind === "event" && it.name !== "$pageview" && known("page") && "On {{page}}."].filter(Boolean).join(" "),
    now.getTime() - it.ts.getTime() > LATE && !(trial && (rule.config as TrialConfig).what === "ends") ? "It happened on {{time}}." : "",
  ].filter(Boolean);
  const path = `/${encodeURIComponent(site.id)}${it.account_id ? `/accounts/${encodeURIComponent(it.account_id)}` : open && it.session_id ? `/visits/${it.session_id}` : rule.kind === "event" && it.name !== "$pageview" ? `/events/${encodeURIComponent(it.name)}` : ""}`;
  const all = `/${encodeURIComponent(site.id)}${rule.kind === "payment" ? "/revenue" : trial ? "/revenue?view=recurring" : it.name === "$pageview" ? viewsOf((rule.config as EventConfig).event.page ?? "") : `/events/${encodeURIComponent(it.name)}`}`;
  const facts = {
    rule: { id: rule.id, name: rule.name }, event: it.name, at: it.ts.toISOString(), account: it.account_id, user: it.user_id, amount, currency: amount !== null ? currency : null, plan: it.plan, payer: it.payer,
    ...(open ? { source: raw, channel: it.channel, medium: it.utm_medium, campaign: it.utm_campaign, content: it.utm_content, term: it.utm_term, country: it.country, device: it.device, browser: it.browser, os: it.os, page: it.path, first_visit: it.first_visit?.toISOString(), properties: Object.keys(props).length ? props : null } : {}),
    ...(until ? { until: until.toISOString() } : {}), link: publicUrl() ? publicUrl() + path : null,
  };
  return {
    ...Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null && value !== undefined && value !== "")), type: `alert.${rule.kind}`, path, all, facts: Object.fromEntries(Object.entries(facts).filter(([, value]) => value !== null && value !== undefined)),
    ...(it.payer ? { lines: [payerLine(it.payer)] } : {}), ...(it.account_id ? { accounts: [it.account_id] } : {}), ids: Object.fromEntries(Object.entries({ user: it.user_id, visitor: it.visitor_id, visit: it.session_id }).filter(([, id]) => id)), words: { subject, body: lines.join("\n") },
  };
}

export const accountUrl = (site: Pick<Site, "id">, id: string) => (publicUrl() ? `${publicUrl()}/${encodeURIComponent(site.id)}/accounts/${encodeURIComponent(id)}` : undefined);
export const when = (at: Date | string, timeZone: string) => new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(at));
export interface Found { account_id: string; since: Date; props: Record<string, unknown> | null }
/** What every message about accounts has: who they are, for a field, for a program and for whoever is erased. */
function aboutThem(site: Site, rule: Pick<Head, "id" | "name" | "kind">, found: Found[], line: (row: Found, name: string) => string, now: Date): Omit<Said, "path" | "event" | "words"> {
  const n = found.length, [first] = found, name = accountName(site, first.account_id, first.props), told = found.slice(0, 100);
  return {
    type: "alert.accounts", account: n > 1 ? `${name} and ${n - 1} more` : site.account_label_prop ? name : first.account_id, time: moment(first.since, site.timezone, now), accounts: told.map(row => row.account_id),
    facts: { alerts: [{ id: rule.id, name: rule.name, kind: rule.kind, accounts: told.map(({ account_id, since }) => ({ id: account_id, since: since.toISOString() })), ...(n > told.length ? { more: n - told.length } : {}) }] },
    lines: found.slice(0, 20).map(row => ({ text: line(row, accountName(site, row.account_id, row.props)), url: accountUrl(site, row.account_id) })), ...(n > 20 ? { footer: `And ${n - 20} more.` } : {}),
  };
}
/** Accounts that an alert found, the first ones by name. `what` says what they did not do. */
export const sayAccounts = (site: Site, rule: Pick<Head, "id" | "name" | "kind">, what: string, found: Found[], now = new Date()): Said => ({
  ...aboutThem(site, rule, found, (row, name) => `${name}, since ${when(row.since, site.timezone)}`, now), path: `/${encodeURIComponent(site.id)}/alerts/${rule.id}`, event: what,
  words: { subject: `${rule.name}: ${found.length} ${found.length === 1 ? site.account_noun : plural(site.account_noun)}`, body: `${what}.`, ready: true },
});
/** Accounts that came up to the highest step of "Likely to pay". `signsOf` says what speaks for each of them, as whole sentences. */
export function sayLikely<Row extends Found>(site: Site, rule: Pick<Head, "id" | "name" | "kind">, found: Row[], signsOf: (row: Row) => string[], now = new Date()): Said {
  const [first] = found, nouns = plural(site.account_noun), home = `/${encodeURIComponent(site.id)}/accounts`, short = (signs: string[]) => signs.map(sign => sign.replace(/, as \d+ of 100 .*$/s, "")).join(". ");
  const about = aboutThem(site, rule, found, (row, name) => { const signs = short(signsOf(row as Row)); return signs ? `${name}: ${signs}` : name; }, now);
  if (found.length > 1) return { ...about, path: `${home}?sort=likely`, event: `${found.length} ${nouns} are likely to pay`, words: { subject: `${found.length} ${nouns} are likely to pay`, body: 'They came up to the step "Very likely". This is what speaks for each of them.', ready: true } };
  // Its name stands in a field, so a phone that lies on the table goes without it.
  return { ...about, path: `${home}/${encodeURIComponent(first.account_id)}`, event: "Likely to pay", lines: signsOf(first).map(text => ({ text })), words: { subject: "{{event}}: {{account}}", body: 'It came up to the step "Very likely".' } };
}

/** What another part of FrondSight noticed, in the words of that part. */
export const sayRaised = (site: Pick<Site, "timezone">, rule: Pick<Head, "id" | "name">, kind: "broken" | "shield", { subject, lines, path }: { subject: string; lines: string[]; path: string }, now = new Date()): Said =>
  ({ type: `alert.${kind}`, path, event: subject, time: moment(now, site.timezone, now), facts: { rule: { id: rule.id, name: rule.name }, event: subject, lines }, words: { subject, body: lines.join("\n"), ready: true } });

/** For a phone that lies on the table: our words without what only says who it was. */
export const forPhone = ({ subject, body }: Pick<Words, "subject" | "body">): Words => ({ subject: subject.replace(/(?:: | from | to )\{\{account\}\}/g, ""), body: body.split("\n").filter(line => !/\{\{(?:property:|account\}\})/.test(line)).join("\n") });
