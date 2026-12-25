import type { Queryable } from "../core/db.ts";
import { Params } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import type { Site } from "../core/sites.ts";
import { limitKey, limits } from "../ingest/ratelimit.ts";
import { ask } from "../query/ask.ts";
import { among, isMoneyWord } from "../query/conditions.ts";
import { creditFor, hasOthers, lay, sendOnce, type Tried } from "./due.ts";
import { checkWords, EXAMPLES, type Part } from "./fill.ts";
import { TRIAL_EVENTS, type Happens, type LikelyNow, type Only } from "./kinds.ts";
import { likelyNow, sayRisen, topOf } from "./likely.ts";
import { about, happenedSql, type Happening } from "./match.ts";
import { DAILY, HOUR, wouldSend } from "./put.ts";
import { countMatches, describeRule, looksAtAccounts, matches, parseRule, titlesOf } from "./rules.ts";
import { readRule, type Given } from "./save.ts";
import { sayJump, saySilence, SILENCE, trafficNow, type Traffic } from "./traffic.ts";
import { placesFor, waysOf } from "./where.ts";
import { atTime, sayAccounts, sayHappened, sayRaised, type Said } from "./words.ts";

/**
 * What an alert would do, for whoever is still writing it: how often it would have sent something, and what the message looks
 * like with the latest thing that really happened. It goes through the same code as the real one, so it cannot promise
 * anything else.
 */
export interface Preview {
  /** Accounts that match right now, for the kinds that look for them. */ accounts?: number;
  /** How often it happened in the last thirty days, and how many messages that would have been. `more`: nobody counted to the end. */ often?: { times: number; messages: number; more?: true };
  traffic?: Traffic; likely?: LikelyNow;
  /** What is wrong with the words of one's own. */ problems?: { subject?: string; body?: string };
  message?: Shown;
}
export interface Shown {
  subject: string; body: Part[]; lines: string[]; footer?: string; link?: string;
  /** What it was made with, as a sentence: something real and when, or an example. */ from: string;
  /** Nobody knows which account it was, as with most of what visitors do. */ nobody?: true;
}
type Parsed = ReturnType<typeof parseRule>;
const MANY = 20_000, DAYS = 30;
const happens = (rule: Parsed): rule is Parsed & Happens => rule.kind === "event" || rule.kind === "payment" || rule.kind === "trial";
/** Questions of `about` through the line that the reports wait in. */
const patient = (siteId: string): Queryable => ({ query: async (text: string, values?: unknown[]) => ({ rows: await ask(siteId, text, values) }) } as unknown as Queryable);

async function oftenOf(site: Site, rule: Happens): Promise<NonNullable<Preview["often"]>> {
  const params = new Params(), text = happenedSql(params, site, rule, "e.ts, e.account_id is null as nobody", () => `e.ts > now() - interval '${DAYS} days' and e.ts <= now()`, true);
  const rows = await ask<{ at: number; nobody: boolean }>(site.id, `select extract(epoch from ts)::float8 * 1000 as at, nobody from (${text}) x order by ts desc limit ${MANY + 1}`, params.values);
  // Where single visits are nobody's business, whatever happens without an account is only counted, once an hour.
  const counted = rule.kind === "event" && !site.single_visits ? rows.filter(row => row.nobody) : [], told = counted.length ? rows.filter(row => !row.nobody) : rows;
  return { times: Math.min(rows.length, MANY), messages: wouldSend(told.map(row => row.at), hosted() ? DAILY : Infinity) + new Set(counted.map(row => Math.floor(row.at / HOUR))).size, ...(rows.length > MANY ? { more: true as const } : {}) };
}

/** The latest that really happened in three months. */
async function latest(site: Site, rule: Happens): Promise<Happening | undefined> {
  const params = new Params(), ends = rule.kind === "trial" && rule.config.what === "ends", text = happenedSql(params, site, rule, "e.id, e.dedupe_key, e.ts", () => "e.ts > now() - interval '90 days' and e.ts <= now()", true);
  const [row] = await ask<{ id: number; dedupe_key: string }>(site.id, `select id, dedupe_key from (${text}) x order by ts desc, id desc limit 1`, params.values);
  return row && [...(await about<number | string>(patient(site.id), site.id, [ends ? row.dedupe_key : Number(row.id)])).values()][0];
}
/** One that never was. It meets the conditions of the alert, so the words read as they will. */
function madeUp(site: Site, rule: Happens, now: Date): Happening {
  const wants = (field: string) => (rule.config.only as Only[]).find(one => one.field === field && one.op !== "is_not")?.value, page = rule.kind === "event" ? rule.config.event.page : undefined, trial = rule.kind === "trial" ? rule.config.what : null;
  const day = (n: number) => new Date(now.getTime() + n * 86_400_000), paid = rule.kind === "payment", least = Math.max(49, paid ? rule.config.from ?? 0 : 0, Number(wants("amount") ?? 0)), source = wants("source");
  // A word such as "Paid" is always about an amount.
  const word = rule.kind === "event" ? rule.config.event.event : undefined, money = paid || !!wants("amount") || (isMoneyWord(word) && among(word!) === null), back = paid ? rule.config.which === "refund" : word === "refunded";
  return {
    id: 0, ts: now, at: now, name: page ? "$pageview" : rule.kind === "event" ? rule.config.event.event! : paid ? "payment" : TRIAL_EVENTS[trial!] ?? "trial_started", title: null, account_id: EXAMPLES.account, user_id: null, visitor_id: null, session_id: null,
    path: page ? page.replace(/\*$/, "example") : wants("page")?.replace(/\*$/, "example") ?? null, props: Object.fromEntries((rule.config.only as Only[]).filter(one => one.field.startsWith("property:") && one.op !== "is_not").map(one => [one.field.slice(9), one.value])), account_props: null,
    revenue: money ? (back ? -least : least) : null, currency: site.currency, country: wants("country") ?? "SE", region: null, city: null, device: wants("device") ?? "Desktop", browser: EXAMPLES.browser, os: EXAMPLES.os,
    channel: "Referral", referrer_host: source ? null : EXAMPLES.source, utm_source: source ?? null, utm_medium: null, utm_campaign: null, utm_content: null, utm_term: null, first_visit: day(-3), plan: wants("plan") ?? (rule.kind === "event" ? null : EXAMPLES.plan), monthly: trial ? 49 : null, monthly_currency: trial ? site.currency : null,
    trial_ends_at: trial ? day(3) : null, ends_at: trial ? day(12) : null, first: !paid || rule.config.which === "first",
  };
}

/** What a message of this rule would say now, and how that is called. */
async function sayNow(site: Site, id: string, rule: Parsed, now: Date): Promise<{ said: Said; from: string; real: boolean }> {
  const head = { id, name: rule.name, kind: rule.kind, config: rule.config }, made = "With a made-up example, because nothing like it has happened here in the last 90 days.";
  if (looksAtAccounts(rule)) {
    const what = describeRule(rule, site.account_noun, { titles: await titlesOf(site.id) }), [match] = await matches(site.id, rule, 1), hours = rule.kind === "stuck" ? rule.config.hours : rule.config.days * 24;
    return { said: sayAccounts(site, head, what, [match ?? { account_id: EXAMPLES.account, since: new Date(now.getTime() - hours * HOUR), props: null }], now), real: !!match, from: match ? `With ${/^[aeiou]/i.test(site.account_noun) ? "an" : "a"} ${site.account_noun} that matches now.` : `With a made-up example, because no ${site.account_noun} matches now.` };
  }
  if (happens(rule)) {
    const it = await latest(site, rule);
    // As it was told when it happened. What came late would say so, and hardly anything does.
    return { said: sayHappened(site, head, it ?? madeUp(site, rule, now), it?.ts ?? now), real: !!it, from: it ? `With what happened ${atTime(it.ts, site.timezone, now)}.` : made };
  }
  if (rule.kind === "likely") {
    const [top, one] = await Promise.all([topOf(site), `${/^[aeiou]/i.test(site.account_noun) ? "an" : "a"} ${site.account_noun}`]);
    return { said: sayRisen(site, head, top ? [top] : [{ account_id: EXAMPLES.account, since: now, props: null, signs: ["Looked at the prices, as 64 of 100 who paid did and 12 of 100 others.", "Came on 5 days or more, as 71 of 100 who paid did and 20 of 100 others."] }], now), real: !!top, from: top ? `With ${one} at the highest step now.` : `With a made-up example, because no ${site.account_noun} stands at the highest step.` };
  }
  if (rule.kind === "traffic") return { said: rule.config.jump ? sayJump(site, head, { hour: 412, usual: 30 }, { source: ["Hacker News", 380] }, now) : saySilence(site, head, { usually: 30 }, new Date(now.getTime() - SILENCE.hours * HOUR), now), real: false, from: "With a made-up example." };
  const home = `/${encodeURIComponent(site.id)}`, example = rule.kind === "broken" ? { subject: `${site.name}: Stripe can no longer be read`, lines: ["Payments and subscriptions from Stripe no longer come in. The key was revoked. Make a new one and paste it in the settings."], path: `${home}/settings?tab=payments&open=stripe` } : { subject: `${site.name}: Many made-up visits at once`, lines: ["9,000 visits came in ten minutes, and nearly all of them look made up."], path: home };
  return { said: sayRaised(site, head, rule.kind, example, now), real: false, from: "With a made-up example." };
}
/** The fields that somebody uses in an example that has nothing for them. Nobody has its account, so whatever would lead to that leads to the site. */
function complete(site: Site, said: Said, words: string): Said {
  const asked = [...words.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map(([, name]) => name), properties = { ...said.properties }, more: Record<string, unknown> = {};
  for (const name of asked) if (name.startsWith("property:")) { const key = name.slice(9).trim(); properties[key] ??= `[${key}]`; } else if (Object.hasOwn(EXAMPLES, name) && !Object.hasOwn(said, name)) more[name] = EXAMPLES[name as keyof typeof EXAMPLES];
  const { facts, lines } = said, home = `/${encodeURIComponent(site.id)}`, there = (address: string) => address.replace(`${home}/accounts/${EXAMPLES.account}`, home);
  return { ...more, ...said, properties, path: there(said.path), ...(lines && { lines: lines.map(line => (line.url ? { ...line, url: there(line.url) } : line)) }), ...(typeof facts?.link === "string" && { facts: { ...facts, link: there(facts.link) } }) };
}
const checked = (value: unknown, what: "subject" | "text"): { words: string | null; problem?: string } => { try { return { words: checkWords(value, what) || null }; } catch (error) { return { words: null, problem: (error as Error).message }; } };

/** `rule` comes from `parseRule`. Words that cannot be saved yet are named in `problems`, and ours stand in their place. */
export async function previewRule(site: Site, rule: Parsed, given: Pick<Given, "subject" | "body">, now = new Date()): Promise<Preview> {
  const { words: subject, problem: wrong } = checked(given.subject, "subject"), { words: body, problem } = checked(given.body, "text");
  const [figures, found] = await Promise.all([
    looksAtAccounts(rule) ? countMatches(site.id, rule).then(accounts => ({ accounts })) : happens(rule) ? oftenOf(site, rule).then(often => ({ often })) : rule.kind === "traffic" ? trafficNow(site, now).then(traffic => ({ traffic })) : rule.kind === "likely" ? likelyNow(site).then(likely => ({ likely })) : {},
    sayNow(site, "", rule, now),
  ]);
  const said = found.real ? found.said : complete(site, found.said, `${subject} ${body}`);
  const { note } = lay(site, { rule: rule.name, kind: rule.kind, events: 1, about: said, subject, body }, { credit: await creditFor(subject, body, said), named: await hasOthers(site) });
  return {
    ...figures, ...(wrong || problem ? { problems: { ...(wrong ? { subject: wrong } : {}), ...(problem ? { body: problem } : {}) } } : {}),
    message: { subject: note.subject, body: note.body ?? [], lines: note.lines.map(line => line.text), ...(note.footer ? { footer: note.footer } : {}), ...(note.link ? { link: note.link.label } : {}), from: found.from, ...(said.account ? {} : { nobody: true as const }) },
  };
}

/** Sends it once to the places that are chosen, with "Test: " in front. */
export async function testRule(site: Site, given: Given, { share = true }: { share?: boolean } = {}, now = new Date()): Promise<Tried[]> {
  const ways = await waysOf(site), rule = await readRule(site, given, { share, ways }), { places, none } = placesFor(ways, rule.toWhom);
  if (!places.length) throw new Error(none);
  if (!limits.connect.allow(limitKey(site))) throw new Error("That was a lot of tests. Wait a minute, then try again.");
  const found = await sayNow(site, "", rule, now);
  return sendOnce(site, places, { rule: rule.name, kind: rule.kind, about: found.real ? found.said : complete(site, found.said, `${rule.subject} ${rule.body}`), subject: rule.subject, body: rule.body });
}
