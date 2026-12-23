import { runSoon } from "../chores/soon.ts";
import { isUuid, one, Params, sql, tx } from "../core/db.ts";
import { plural, type Site } from "../core/sites.ts";
import { cleanText } from "../ingest/privacy.ts";
import { ask } from "../query/ask.ts";
import { conditionLabel, conditionSql, parseCondition, textIn, type Condition } from "../query/conditions.ts";
import { isActivity } from "../query/filters.ts";
import { gapsIn, whatIsMissing, type Gap } from "../usage/gaps.ts";
import { refusedDays } from "../usage/meter.ts";
import { standing } from "../workspace/standing.ts";
import { trialsEnding } from "./happen.ts";
import { awaitsOf, describeKind, isKind, nameFor, parseKind, titled, type Happens, type Naming, type Noticed } from "./kinds.ts";
import { holdAlerts, put, type Target } from "./put.ts";
import { placesFor, waysOf } from "./where.ts";
import { sayAccounts, when, type Found, type Head, type Said } from "./words.ts";

export interface StuckConfig { after: Condition | "created"; until: Condition; hours: number }
export interface QuietConfig { event: Condition | "any"; days: number }
type Looks = { kind: "stuck"; config: StuckConfig } | { kind: "quiet"; config: QuietConfig };
type Common = Omit<Head, "kind" | "config"> & { site_id: string; enabled: boolean; created_at: Date; /** The names of events that wake it, see queue.ts. */ awaits: string[] };
/** One that looks for accounts that did not do something. It has a list of those that match right now. */
export type AccountRule = Common & Looks;
export type Rule = AccountRule | (Common & (Happens | Noticed));
export const looksAtAccounts = <R extends { kind: string }>(rule: R): rule is R & Looks => rule.kind === "stuck" || rule.kind === "quiet";

export const listRules = (siteId: string) => sql<Rule>("select * from frondsight.alert_rules where site_id = $1 order by created_at, id", [siteId]);
export const getRule = (siteId: string, id: unknown) => isUuid(id) ? one<Rule>("select * from frondsight.alert_rules where site_id = $1 and id = $2", [siteId, id]) : Promise.resolve(undefined);
/** An alert that says when this event happens, whatever else has to hold. One that is on goes first. */
export const ruleFor = (siteId: string, event: string) => one<Pick<Rule, "id" | "enabled">>("select id, enabled from frondsight.alert_rules where site_id = $1 and kind = 'event' and config -> 'event' ->> 'event' = $2 order by enabled desc, created_at limit 1", [siteId, event]);
/** What a customer calls their events. */
export const titlesOf = async (siteId: string): Promise<Record<string, string>> => Object.fromEntries((await sql("select name, title from frondsight.event_names where site_id = $1 and title is not null", [siteId])).map(row => [row.name, row.title]));

/** A name as it is kept. */
export const nameIn = (value: unknown): string => cleanText(textIn(value, 1_000).replace(/\s+/g, " "), 100).trim();
/** What somebody wrote, checked. Without a name it gets one that says what it is about. */
export function parseRule(input: any, naming?: Naming): { name: string; awaits: string[] } & (Looks | Happens | Noticed) {
  if (!isKind(input?.kind)) throw new Error("Choose what the alert is about.");
  const about = parseAbout(input);
  return { name: nameIn(input.name) || nameIn(nameFor(about.kind, about.config, naming)), awaits: awaitsOf(about), ...about };
}
function parseAbout(input: any): Looks | Happens | Noticed {
  if (input.kind === "stuck") {
    const hours = Math.round(Number(input.config?.hours));
    if (!(hours >= 1 && hours <= 2160)) throw new Error("The wait must be between 1 hour and 90 days.");
    return { kind: "stuck", config: { after: input.config.after === "created" ? "created" : parseCondition(input.config.after), until: parseCondition(input.config.until), hours } };
  }
  if (input.kind === "quiet") {
    const days = Math.round(Number(input.config?.days));
    if (!(days >= 1 && days <= 90)) throw new Error("The quiet time must be between 1 and 90 days.");
    return { kind: "quiet", config: { event: input.config.event === "any" ? "any" : parseCondition(input.config.event), days } };
  }
  return parseKind(input.kind, input.config)!;
}

export const span = (hours: number) => hours % 24 === 0 && hours >= 48 ? `${hours / 24} days` : hours === 24 ? "24 hours" : hours === 1 ? "1 hour" : `${hours} hours`;
export function describeRule(rule: Looks | Happens | Noticed, noun = "account", naming: Naming = {}): string {
  if (rule.kind === "stuck") {
    const { after, until, hours } = rule.config;
    return `No "${titled(until, naming)}" within ${span(hours)} of ${after === "created" ? `the ${noun} being created` : `"${titled(after, naming)}"`}`;
  }
  if (rule.kind !== "quiet") return describeKind(rule, noun, naming);
  const { event, days } = rule.config;
  return `${event === "any" ? "No activity" : `No "${titled(event, naming)}"`} for ${days === 1 ? "1 day" : `${days} days`}`;
}

export const matchText = (site: Pick<Site, "account_noun">, n: number) => n === 0 ? `No ${site.account_noun} matches now.` : n === 1 ? `1 ${site.account_noun} matches now.` : `${n.toLocaleString("en-US")} ${plural(site.account_noun)} match now.`;

export interface Match { account_id: string; since: Date; due: Date; props: Record<string, unknown>; last_seen_at: Date | null; channel: string | null }

/** Every account that matches right now, as a query. */
function matchSql(params: Params, siteId: string, rule: Looks): string {
  const site = params.add(siteId);
  if (rule.kind === "stuck") {
    const { after, until, hours } = rule.config, wait = `${params.add(hours)}::int * interval '1 hour'`;
    const started = after === "created"
      ? `select id as account_id, created_at as since from frondsight.accounts where site_id = ${site} and created_at is not null`
      : `select account_id, min(ts) as since from frondsight.events e where site_id = ${site} and account_id is not null and ${conditionSql(after, params)} group by 1`;
    return `
      select s.account_id, s.since, s.since + ${wait} as due, a.props, a.last_seen_at, a.channel from (${started}) s join frondsight.accounts a on a.site_id = ${site} and a.id = s.account_id and not a.excluded
      where s.since + ${wait} <= now()
        and not exists (select 1 from frondsight.events e where e.site_id = ${site} and e.account_id = s.account_id and ${conditionSql(until, params)})`;
  }
  const { event, days } = rule.config, wait = `${params.add(days)}::int * interval '1 day'`;
  return `
    select s.account_id, s.since, s.since + ${wait} as due, a.props, a.last_seen_at, a.channel
    from (select account_id, max(ts) as since from frondsight.events e where site_id = ${site} and account_id is not null and ts <= now() and ${event === "any" ? isActivity("e") : conditionSql(event, params)} group by 1) s
    join frondsight.accounts a on a.site_id = ${site} and a.id = s.account_id and not a.excluded
    where s.since + ${wait} <= now()`;
}

/** The accounts themselves, newest first. The interface shows this list; alerts use the part that is new. */
export async function matches(siteId: string, rule: Looks, limit = 500, offset = 0): Promise<Match[]> {
  const params = new Params(), query = matchSql(params, siteId, rule);
  return ask<Match>(siteId, `${query} order by s.since desc, s.account_id limit ${params.add(limit)} offset ${params.add(offset)}`, params.values);
}
export async function countMatches(siteId: string, rule: Looks): Promise<number> {
  const params = new Params(), query = matchSql(params, siteId, rule);
  return (await ask<{ n: number }>(siteId, `select count(*) as n from (${query}) m`, params.values))[0].n;
}

/** A failing sync makes every account look stalled, so nobody looks for them until the data is fresh again. */
export async function staleSource(siteId: string): Promise<string | null> {
  const [row] = await sql("select name from frondsight.sources where site_id = $1 and enabled and (last_ok_at is null or last_ok_at < now() - interval '2 hours') limit 1", [siteId]);
  return row?.name ?? null;
}

/** How far back an alert looks, in milliseconds. */
const reach = (rule: Looks) => (rule.kind === "stuck" ? rule.config.hours : rule.config.days * 24) * 3_600_000;
/** A day on which something was only slowed down makes no alert wait, or one office behind one address would silence every alert of a customer. */
const turnedAway = async (site: Pick<Site, "workspace_id">): Promise<Gap[]> => (await refusedDays(site.workspace_id)).filter(day => day.refused);
const waitsFor = (rule: Looks, gaps: Gap[]) => gapsIn(gaps, [new Date(Date.now() - reach(rule)), new Date()]);

/**
 * The alerts that wait, by their id, and why. An alert is about what did not happen, and what was turned away may be that
 * very thing. It goes on once those days lie further back than it looks.
 */
export async function waitingRules(site: Pick<Site, "workspace_id" | "account_noun" | "timezone">, all: Pick<Rule, "id" | "kind" | "config" | "enabled">[]): Promise<Map<string, string>> {
  const rules = all.filter(looksAtAccounts), gaps = rules.length ? await turnedAway(site) : [], waiting = new Map<string, string>();
  for (const rule of rules) {
    const days = waitsFor(rule, gaps);
    // One that is off waits for nothing, but its list can be just as wrong.
    if (days.length) waiting.set(rule.id, `${whatIsMissing(days)}, so any ${site.account_noun} could look ${rule.kind}.${rule.enabled ? ` This alert waits until ${when(new Date(Date.parse(days.at(-1)!.day) + 86_400_000 + reach(rule)), site.timezone)}, or longer if more is turned away.` : ""}`);
  }
  return waiting;
}

/**
 * What did not happen, worked out every few minutes: accounts that are stuck or went quiet, and trials that end soon. What it
 * found is handed over as messages, and `lib/alerts/due.ts` sends them.
 */
export async function evaluateAlerts(site: Site): Promise<{ fired: number; delivered: number; skipped?: string }> {
  const all = (await listRules(site.id)).filter(rule => rule.enabled), rules = all.filter(looksAtAccounts), ending = all.filter(rule => rule.kind === "trial" && rule.config.what === "ends");
  // A message about a locked workspace would link to pages that nobody can open.
  if (!rules.length && !ending.length || !(await standing(site.workspace_id)).reports) return { fired: 0, delivered: 0 };
  const stale = await staleSource(site.id), gaps = rules.length ? await turnedAway(site) : [], able = stale ? [] : rules.filter(rule => !waitsFor(rule, gaps).length), ways = await waysOf(site), naming = { titles: await titlesOf(site.id) };
  let fired = 0, delivered = 0, messages = 0, wrong: unknown;
  // An alert that cannot be worked out holds up none of the others.
  const each = async <R>(some: R[], look: (rule: R) => Promise<void>) => { for (const rule of some) try { await look(rule); } catch (error) { wrong ??= error; } };
  try {
    await each(ending, async rule => { const n = await trialsEnding(site, rule as Common & Happens, placesFor(ways, rule.to_whom), !!stale); fired += n; delivered += n; messages += n; });
    await each(able, async rule => {
      // When its last sign of life was deleted for its age, an account seems to be quiet since the one before. That is told already.
      // Accounts that were already stalled when the rule was made are listed in the interface and never sent. Nor are those that may have got on, with something that was turned away.
      const due = (await matches(site.id, rule, 2_000)).filter(match => match.due >= rule.created_at && !(rule.kind === "stuck" && gapsIn(gaps, [match.since, match.due]).length));
      if (due.length) fired += (await sql(
        `insert into frondsight.alert_firings (rule_id, site_id, account_id, dedupe, since)
         select $1, $2, t.account_id, t.dedupe, t.since from unnest($3::text[], $4::text[], $5::timestamptz[]) as t (account_id, dedupe, since)
         where not exists (select 1 from frondsight.alert_firings f where f.rule_id = $1 and f.account_id = t.account_id and f.since > t.since) on conflict do nothing returning id`,
        [rule.id, site.id, due.map(match => match.account_id), due.map(match => (rule.kind === "stuck" ? "once" : match.since.toISOString())), due.map(match => match.since)])).length;
      const what = describeRule(rule, site.account_noun, naming), told = await handOver(site, rule, rows => sayAccounts(site, rule, what, rows), placesFor(ways, rule.to_whom));
      delivered += told; messages += told;
    });
  } finally { if (messages) await runSoon("messages", null); }
  if (wrong) throw wrong;
  return { fired, delivered, ...(stale && rules.length ? { skipped: `"${stale}" has not synced in two hours` } : able.length < rules.length ? { skipped: `${rules.length - able.length} of ${rules.length} alerts wait, because events were turned away` } : {}) };
}

/** One message about all accounts that were found and not told yet. What was found when the round broke off is told in the next one, for a day. */
export const handOver = (site: Site, rule: Rule, say: (rows: (Found & { /** What speaks for it and against it, see `signsOf`. */ score_why: string[] | null })[]) => Said, target: Target): Promise<number> => tx(async db => {
  await holdAlerts(db, site.id);
  const { rows } = await db.query(`select f.id, f.account_id, f.since, a.props, a.score_why from frondsight.alert_firings f join frondsight.alert_rules r on r.id = f.rule_id and r.enabled left join frondsight.accounts a on a.site_id = f.site_id and a.id = f.account_id
    where f.rule_id = $1 and f.delivered_at is null and f.fired_at > now() - interval '1 day' order by f.since desc, f.id for update of f`, [rule.id]);
  if (!rows.length) return 0;
  await put(db, site, rule, [{ key: `f:${Math.max(...rows.map(row => Number(row.id)))}`, said: say(rows as never), account: rows.length === 1 ? rows[0].account_id : null }], target, { alone: true });
  await db.query("update frondsight.alert_firings set delivered_at = now(), tried_at = now(), attempts = attempts + 1, last_error = null where id = any($1)", [rows.map(row => row.id)]);
  return rows.length;
});

export { when };
