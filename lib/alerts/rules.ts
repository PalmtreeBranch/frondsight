import { isUuid, one, Params, sql } from "../core/db.ts";
import { hosted, publicUrl } from "../core/env.ts";
import { plural, type Site } from "../core/sites.ts";
import { accountName } from "../names.ts";
import { ask } from "../query/ask.ts";
import { conditionLabel, conditionSql, parseCondition, type Condition } from "../query/conditions.ts";
import type { Message } from "../mail.ts";
import { isActivity } from "../query/filters.ts";
import { gapsIn, whatIsMissing, type Gap } from "../usage/gaps.ts";
import { refusedDays } from "../usage/meter.ts";
import { standing } from "../workspace/standing.ts";
import { canReach, notify } from "./notify.ts";

export interface StuckConfig { after: Condition | "created"; until: Condition; hours: number }
export interface QuietConfig { event: Condition | "any"; days: number }
export type Rule = { id: string; site_id: string; name: string; enabled: boolean; created_at: Date } & ({ kind: "stuck"; config: StuckConfig } | { kind: "quiet"; config: QuietConfig });

export const listRules = (siteId: string) => sql<Rule>("select * from frondsight.alert_rules where site_id = $1 order by created_at, id", [siteId]);
export const getRule = (siteId: string, id: unknown) => isUuid(id) ? one<Rule>("select * from frondsight.alert_rules where site_id = $1 and id = $2", [siteId, id]) : Promise.resolve(undefined);

export function parseRule(input: any): Pick<Rule, "name" | "kind" | "config"> {
  const name = String(input?.name ?? "").trim().slice(0, 80);
  if (!name) throw new Error("Give the alert a name.");
  if (input.kind === "stuck") {
    const hours = Math.round(Number(input.config?.hours));
    if (!(hours >= 1 && hours <= 2160)) throw new Error("The wait must be between 1 hour and 90 days.");
    return { name, kind: "stuck", config: { after: input.config.after === "created" ? "created" : parseCondition(input.config.after), until: parseCondition(input.config.until), hours } };
  }
  if (input.kind === "quiet") {
    const days = Math.round(Number(input.config?.days));
    if (!(days >= 1 && days <= 90)) throw new Error("The quiet time must be between 1 and 90 days.");
    return { name, kind: "quiet", config: { event: input.config.event === "any" ? "any" : parseCondition(input.config.event), days } };
  }
  throw new Error("Choose a kind of alert.");
}

export const span = (hours: number) => hours % 24 === 0 && hours >= 48 ? `${hours / 24} days` : hours === 24 ? "24 hours" : hours === 1 ? "1 hour" : `${hours} hours`;
export function describeRule(rule: Pick<Rule, "kind" | "config">, noun = "account"): string {
  if (rule.kind === "stuck") {
    const { after, until, hours } = rule.config as StuckConfig;
    return `No "${conditionLabel(until)}" within ${span(hours)} of ${after === "created" ? `the ${noun} being created` : `"${conditionLabel(after)}"`}`;
  }
  const { event, days } = rule.config as QuietConfig;
  return `${event === "any" ? "No activity" : `No "${conditionLabel(event)}"`} for ${days === 1 ? "1 day" : `${days} days`}`;
}

export const matchText = (site: Pick<Site, "account_noun">, n: number) => n === 0 ? `No ${site.account_noun} matches now.` : n === 1 ? `1 ${site.account_noun} matches now.` : `${n.toLocaleString("en-US")} ${plural(site.account_noun)} match now.`;

export interface Match { account_id: string; since: Date; due: Date; props: Record<string, unknown>; last_seen_at: Date | null; channel: string | null }

/** Every account that matches right now, as a query. */
function matchSql(params: Params, siteId: string, rule: Pick<Rule, "kind" | "config">): string {
  const site = params.add(siteId);
  if (rule.kind === "stuck") {
    const { after, until, hours } = rule.config as StuckConfig, wait = `${params.add(hours)}::int * interval '1 hour'`;
    const started = after === "created"
      ? `select id as account_id, created_at as since from frondsight.accounts where site_id = ${site} and created_at is not null`
      : `select account_id, min(ts) as since from frondsight.events e where site_id = ${site} and account_id is not null and ${conditionSql(after, params)} group by 1`;
    return `
      select s.account_id, s.since, s.since + ${wait} as due, a.props, a.last_seen_at, a.channel from (${started}) s join frondsight.accounts a on a.site_id = ${site} and a.id = s.account_id and not a.excluded
      where s.since + ${wait} <= now()
        and not exists (select 1 from frondsight.events e where e.site_id = ${site} and e.account_id = s.account_id and ${conditionSql(until, params)})`;
  }
  const { event, days } = rule.config as QuietConfig, wait = `${params.add(days)}::int * interval '1 day'`;
  return `
    select s.account_id, s.since, s.since + ${wait} as due, a.props, a.last_seen_at, a.channel
    from (select account_id, max(ts) as since from frondsight.events e where site_id = ${site} and account_id is not null and ts <= now() and ${event === "any" ? isActivity("e") : conditionSql(event, params)} group by 1) s
    join frondsight.accounts a on a.site_id = ${site} and a.id = s.account_id and not a.excluded
    where s.since + ${wait} <= now()`;
}

/** The accounts themselves, newest first. The interface shows this list; alerts use the part that is new. */
export async function matches(siteId: string, rule: Pick<Rule, "kind" | "config">, limit = 500, offset = 0): Promise<Match[]> {
  const params = new Params(), query = matchSql(params, siteId, rule);
  return ask<Match>(siteId, `${query} order by s.since desc, s.account_id limit ${params.add(limit)} offset ${params.add(offset)}`, params.values);
}
export async function countMatches(siteId: string, rule: Pick<Rule, "kind" | "config">): Promise<number> {
  const params = new Params(), query = matchSql(params, siteId, rule);
  return (await ask<{ n: number }>(siteId, `select count(*) as n from (${query}) m`, params.values))[0].n;
}

export const accountUrl = (site: Pick<Site, "id">, id: string) => publicUrl() ? `${publicUrl()}/${site.id}/accounts/${encodeURIComponent(id)}` : undefined;

/** A failing sync makes every account look stalled, so its site is skipped until the data is fresh again. */
export async function staleSource(siteId: string): Promise<string | null> {
  const [row] = await sql("select name from frondsight.sources where site_id = $1 and enabled and (last_ok_at is null or last_ok_at < now() - interval '2 hours') limit 1", [siteId]);
  return row?.name ?? null;
}

/** How far back an alert looks, in milliseconds. */
const reach = (rule: Pick<Rule, "kind" | "config">) => (rule.kind === "stuck" ? (rule.config as StuckConfig).hours : (rule.config as QuietConfig).days * 24) * 3_600_000;
/** A day on which something was only slowed down makes no alert wait, or one office behind one address would silence every alert of a customer. */
const turnedAway = async (site: Pick<Site, "workspace_id">): Promise<Gap[]> => (await refusedDays(site.workspace_id)).filter(day => day.refused);
const waitsFor = (rule: Pick<Rule, "kind" | "config">, gaps: Gap[]) => gapsIn(gaps, [new Date(Date.now() - reach(rule)), new Date()]);

/**
 * The alerts that wait, by their id, and why. An alert is about what did not happen, and what was turned away may be that
 * very thing. It goes on once those days lie further back than it looks.
 */
export async function waitingRules<R extends Pick<Rule, "id" | "kind" | "config" | "enabled">>(site: Pick<Site, "workspace_id" | "account_noun" | "timezone">, rules: R[]): Promise<Map<string, string>> {
  const gaps = rules.length ? await turnedAway(site) : [], waiting = new Map<string, string>();
  for (const rule of rules) {
    const days = waitsFor(rule, gaps);
    // One that is off waits for nothing, but its list can be just as wrong.
    if (days.length) waiting.set(rule.id, `${whatIsMissing(days)}, so any ${site.account_noun} could look ${rule.kind}.${rule.enabled ? ` This alert waits until ${when(new Date(Date.parse(days.at(-1)!.day) + 86_400_000 + reach(rule)), site.timezone)}, or longer if more is turned away.` : ""}`);
  }
  return waiting;
}

export async function evaluateAlerts(site: Site): Promise<{ fired: number; delivered: number; skipped?: string }> {
  const rules = (await listRules(site.id)).filter(rule => rule.enabled);
  // A message about a locked workspace would link to pages that nobody can open.
  if (!rules.length || !(await standing(site.workspace_id)).reports) return { fired: 0, delivered: 0 };
  const stale = await staleSource(site.id);
  if (stale) return { fired: 0, delivered: 0, skipped: `"${stale}" has not synced in two hours` };
  const gaps = await turnedAway(site), able = rules.filter(rule => !waitsFor(rule, gaps).length);
  let fired = 0, delivered = 0;
  try {
    for (const rule of able) {
      // When its last sign of life was deleted for its age, an account seems to be quiet since the one before. That is told already.
      // Accounts that were already stalled when the rule was made are listed in the interface and never sent. Nor are those that may have got on, with something that was turned away.
      const due = (await matches(site.id, rule, 2_000)).filter(match => match.due >= rule.created_at && !(rule.kind === "stuck" && gapsIn(gaps, [match.since, match.due]).length));
      if (due.length) fired += (await sql(
        `insert into frondsight.alert_firings (rule_id, site_id, account_id, dedupe, since)
         select $1, $2, t.account_id, t.dedupe, t.since from unnest($3::text[], $4::text[], $5::timestamptz[]) as t (account_id, dedupe, since)
         where not exists (select 1 from frondsight.alert_firings f where f.rule_id = $1 and f.account_id = t.account_id and f.since > t.since) on conflict do nothing returning id`,
        [rule.id, site.id, due.map(match => match.account_id), due.map(match => (rule.kind === "stuck" ? "once" : match.since.toISOString())), due.map(match => match.since)])).length;
      if (!hosted()) delivered += await deliver(site, [rule]);
    }
  } finally {
    // One message about all of them. What was found goes out even when a later one could not be worked out.
    if (hosted()) delivered = await deliver(site, rules);
  }
  return { fired, delivered, ...(able.length < rules.length ? { skipped: `${rules.length - able.length} of ${rules.length} alerts wait, because events were turned away` } : {}) };
}

type Waiting = { id: number; rule_id: string; account_id: string; since: Date; props: Record<string, unknown> | null };

/** A message that did not get through is tried again for a day, first after ten minutes and later once an hour. */
async function deliver(site: Site, rules: Rule[]): Promise<number> {
  if (!(await canReach(site))) return 0;
  const waiting = await sql<Waiting>(`select f.id, f.rule_id, f.account_id, f.since, a.props from unnest($2::uuid[]) as r (id) cross join lateral (
      select * from frondsight.alert_firings f where f.site_id = $1 and f.rule_id = r.id and f.delivered_at is null and f.fired_at > now() - interval '1 day' and (f.tried_at is null or f.tried_at < now() - least(f.attempts, 6) * interval '10 minutes' + interval '30 seconds')
      order by f.since desc limit 100) f left join frondsight.accounts a on a.site_id = f.site_id and a.id = f.account_id
    order by f.since desc`, [site.id, rules.map(rule => rule.id)]);
  if (!waiting.length) return 0;
  const ids = waiting.map(row => row.id);
  try {
    const found = rules.map(rule => ({ rule, accounts: waiting.filter(row => row.rule_id === rule.id) })).filter(({ accounts }) => accounts.length);
    await notify(site, messageAbout(site, found), "alerts", { type: "alert.accounts", path: `/${encodeURIComponent(site.id)}/alerts${found.length === 1 ? `/${found[0].rule.id}` : ""}`, accounts: [...new Set(waiting.map(row => row.account_id))],
      facts: { alerts: found.map(({ rule, accounts }) => ({ id: rule.id, name: rule.name, kind: rule.kind, accounts: accounts.map(({ account_id, since }) => ({ id: account_id, since: since.toISOString() })) })) } });
    await sql("update frondsight.alert_firings set delivered_at = now(), tried_at = now(), attempts = attempts + 1, last_error = null where id = any($1)", [ids]);
    return waiting.length;
  } catch (error) {
    await sql("update frondsight.alert_firings set tried_at = now(), attempts = attempts + 1, last_error = $2 where id = any($1)", [ids, (error instanceof Error ? error.message : "Failed").slice(0, 300)]);
    return 0;
  }
}

/** The first accounts by name, as many of every alert. */
function messageAbout(site: Site, found: { rule: Rule; accounts: Waiting[] }[]): Message {
  const counted = (rows: Waiting[]) => `${rows.length} ${rows.length === 1 ? site.account_noun : plural(site.account_noun)}`, named = (each: number) => found.reduce((sum, { accounts }) => sum + Math.min(accounts.length, each), 0);
  let each = 20;
  while (each > 1 && named(each) > 20) each--;
  const [{ rule }] = found, one = found.length === 1, rest = named(Infinity) - named(each), page = `${publicUrl()}/${site.id}/alerts`;
  return {
    subject: one ? `${rule.name}: ${counted(found[0].accounts)}` : `${site.name}: ${found.length} alerts`, intro: one ? `${describeRule(rule, site.account_noun)}.` : found.map(({ rule, accounts }) => `${rule.name}: ${counted(accounts)}.`).join(" "),
    lines: found.flatMap(({ rule, accounts }) => accounts.slice(0, each).map(row => ({ text: `${one ? "" : `${rule.name}: `}${accountName(site, row.account_id, row.props)}, since ${when(row.since, site.timezone)}`, url: accountUrl(site, row.account_id) }))),
    footer: rest ? `And ${rest} more.` : undefined, link: publicUrl() ? one ? { label: `See every ${site.account_noun} it matches`, url: `${page}/${rule.id}` } : { label: "See all alerts", url: page } : undefined,
  };
}

export const when = (at: Date | string, timeZone: string) => new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(at));
