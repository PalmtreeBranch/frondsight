import { isUuid, one, Params, sql } from "../core/db.ts";
import { publicUrl } from "../core/env.ts";
import { plural, type Site } from "../core/sites.ts";
import { accountName } from "../names.ts";
import { conditionLabel, conditionSql, parseCondition, type Condition } from "../query/conditions.ts";
import type { Message } from "../mail.ts";
import { isActivity } from "../query/filters.ts";
import { canNotify, notify } from "./notify.ts";

export interface StuckConfig { after: Condition | "created"; until: Condition; hours: number }
export interface QuietConfig { event: Condition | "any"; days: number }
export type Rule = { id: string; site_id: string; name: string; enabled: boolean; created_at: Date } & ({ kind: "stuck"; config: StuckConfig } | { kind: "quiet"; config: QuietConfig });

export const listRules = (siteId: string) => sql<Rule>("select * from frondsight.alert_rules where site_id = $1 order by created_at", [siteId]);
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
  return sql<Match>(`${query} order by s.since desc, s.account_id limit ${params.add(limit)} offset ${params.add(offset)}`, params.values);
}
export async function countMatches(siteId: string, rule: Pick<Rule, "kind" | "config">): Promise<number> {
  const params = new Params(), query = matchSql(params, siteId, rule);
  return (await one<{ n: number }>(`select count(*) as n from (${query}) m`, params.values))!.n;
}

export const accountUrl = (site: Pick<Site, "id">, id: string) => publicUrl() ? `${publicUrl()}/${site.id}/accounts/${encodeURIComponent(id)}` : undefined;

/** A failing sync makes every account look stalled, so its site is skipped until the data is fresh again. */
export async function staleSource(siteId: string): Promise<string | null> {
  const [row] = await sql("select name from frondsight.sources where site_id = $1 and enabled and (last_ok_at is null or last_ok_at < now() - interval '2 hours') limit 1", [siteId]);
  return row?.name ?? null;
}

export async function evaluateAlerts(site: Site): Promise<{ fired: number; delivered: number; skipped?: string }> {
  const rules = (await listRules(site.id)).filter(rule => rule.enabled);
  if (!rules.length) return { fired: 0, delivered: 0 };
  const stale = await staleSource(site.id);
  if (stale) return { fired: 0, delivered: 0, skipped: `"${stale}" has not synced in two hours` };
  let fired = 0, delivered = 0;
  for (const rule of rules) {
    // Accounts that were already stalled when the rule was made are listed in the interface and never sent.
    const due = (await matches(site.id, rule, 2_000)).filter(match => match.due >= rule.created_at);
    if (due.length) fired += (await sql(
      `insert into frondsight.alert_firings (rule_id, site_id, account_id, dedupe, since)
       select $1, $2, t.account_id, t.dedupe, t.since from unnest($3::text[], $4::text[], $5::timestamptz[]) as t (account_id, dedupe, since) on conflict do nothing returning id`,
      [rule.id, site.id, due.map(match => match.account_id), due.map(match => (rule.kind === "stuck" ? "once" : match.since.toISOString())), due.map(match => match.since)])).length;
    delivered += await deliver(site, rule);
  }
  return { fired, delivered };
}

/** A message that did not get through is tried again for a day, first after ten minutes and later once an hour. */
async function deliver(site: Site, rule: Rule): Promise<number> {
  if (!canNotify(site)) return 0;
  const waiting = await sql(`select f.id, f.account_id, f.since, a.props from frondsight.alert_firings f left join frondsight.accounts a on a.site_id = f.site_id and a.id = f.account_id
    where f.rule_id = $1 and f.delivered_at is null and f.fired_at > now() - interval '1 day' and (f.tried_at is null or f.tried_at < now() - least(f.attempts, 6) * interval '10 minutes' + interval '30 seconds')
    order by f.since desc limit 100`, [rule.id]);
  if (!waiting.length) return 0;
  const ids = waiting.map(row => row.id), many = waiting.length !== 1;
  const message: Message = {
    subject: `${rule.name}: ${waiting.length} ${many ? plural(site.account_noun) : site.account_noun}`, intro: `${describeRule(rule, site.account_noun)}.`,
    lines: waiting.slice(0, 20).map(row => ({ text: `${accountName(site, row.account_id, row.props)}, since ${when(row.since, site.timezone)}`, url: accountUrl(site, row.account_id) })),
    footer: waiting.length > 20 ? `And ${waiting.length - 20} more.` : undefined, link: publicUrl() ? { label: `See every ${site.account_noun} it matches`, url: `${publicUrl()}/${site.id}/alerts/${rule.id}` } : undefined,
  };
  try {
    await notify(site, message);
    await sql("update frondsight.alert_firings set delivered_at = now(), tried_at = now(), attempts = attempts + 1, last_error = null where id = any($1)", [ids]);
    return waiting.length;
  } catch (error) {
    await sql("update frondsight.alert_firings set tried_at = now(), attempts = attempts + 1, last_error = $2 where id = any($1)", [ids, (error instanceof Error ? error.message : "Failed").slice(0, 300)]);
    return 0;
  }
}

export const when = (at: Date | string, timeZone: string) => new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(at));
