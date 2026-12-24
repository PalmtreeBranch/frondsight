import type { Params, Queryable } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { LIFECYCLE } from "../ingest/lifecycle.ts";
import { SERVICES } from "../notes/links.ts";
import { conditionSql } from "../query/conditions.ts";
import { isProvider, PROVIDERS } from "../payments/names.ts";
import { payersOf, type Payer } from "../payments/payer.ts";
import { propertyOf, TRIAL_EVENTS, type Happens, type Only, type OnlyField } from "./kinds.ts";

/**
 * Which events a rule is about, as SQL. The list of what has just come in and the question "How often would this have sent
 * something" go through the same conditions, so the answer in the form is what happens afterwards.
 */
const ACCOUNT = "left join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id";
/** The visit it belongs to. What your server or a payment provider tells has none, so there it is the last one of the account before it, or of the user. */
const VISIT = `left join lateral (select x.* from (
      (select s.*, 0 as rank from frondsight.sessions s where s.site_id = e.site_id and s.id = e.session_id)
      union all (select s.*, 1 from frondsight.sessions s where e.session_id is null and s.site_id = e.site_id and s.account_id = e.account_id and s.started_at <= e.ts order by s.started_at desc limit 1)
      union all (select s.*, 2 from frondsight.sessions s where e.session_id is null and e.account_id is null and s.site_id = e.site_id and s.user_id = e.user_id and s.started_at <= e.ts order by s.started_at desc limit 1)
    ) x order by x.rank limit 1) v on true`;
const told = `e.name in ('${LIFECYCLE.join("', '")}')`;
/** The subscription it tells about. Of a payment, the one that whoever paid has now. */
const PLAN = `left join lateral (select x.* from (
      (select b.*, 0 as rank from frondsight.subscriptions b where ${told} and b.site_id = e.site_id and b.id = regexp_replace(e.dedupe_key, '@[^@]*$', ''))
      union all (select b.*, case when b.status = 'ended' then 2 else 1 end from frondsight.subscriptions b where not ${told} and b.site_id = e.site_id and b.account_id = e.account_id)
      union all (select b.*, case when b.status = 'ended' then 2 else 1 end from frondsight.subscriptions b where not ${told} and e.account_id is null and b.site_id = e.site_id and b.customer_id = e.props ->> 'customer')
    ) x order by x.rank, x.started_at desc limit 1) b on true`;
/** An account keeps where it came from first. Without one the visit has to say it. */
const from = (column: string) => `case when a.channel is not null then a.${column} else v.${column} end`;
const SOURCE = `coalesce(${from("utm_source")}, ${from("referrer_host")}, ${from("channel")})`;
const COLUMNS: Record<string, string> = { country: "coalesce(e.country, v.country)", device: "coalesce(e.device, v.device)", page: "coalesce(e.path, v.entry_path)", plan: "coalesce(e.props ->> 'plan', b.plan)", source: SOURCE };

const ENGINES: Record<string, string> = { google: "google", bing: "bing", duckduckgo: "duckduckgo", yahoo: "yahoo", ecosia: "ecosia", yandex: "yandex", baidu: "baidu", qwant: "qwant" };
const ENGINE_NAMES: Record<string, string> = { google: "Google", bing: "Bing", duckduckgo: "DuckDuckGo", yahoo: "Yahoo", ecosia: "Ecosia", yandex: "Yandex", baidu: "Baidu", qwant: "Qwant" };
const engineOf = (text: string) => /^(?:(?:www|m|search|images|lens|[a-z]{2})\.)*(google|bing|duckduckgo|yahoo|ecosia|yandex|baidu|qwant)(?:\.[a-z]{2,3}(?:\.[a-z]{2})?)?$/i.exec(text)?.[1].toLowerCase();
const serviceNamed = (text: string) => { const name = text.toLowerCase(); return Object.values(SERVICES).find(({ label, hosts, sources }) => label.toLowerCase() === name || (hosts as readonly string[]).includes(name) || (sources as readonly string[]).includes(name) || hosts.some(host => name.endsWith(`.${host}`))); };
/** What people call a source: "t.co", "x.com" and the tag "twitter" are one, and so are all the addresses of Google's search. */
export const sourceName = (text: string): string => serviceNamed(text)?.label ?? (engineOf(text) ? ENGINE_NAMES[engineOf(text)!] : text);

/** A name that people know stands for everything that is written in its place. */
function sourceSql(params: Params, value: string): string {
  const service = serviceNamed(value), engine = engineOf(value), hosts = service?.hosts.map(host => host.replace(/\./g, "\\.")).join("|");
  if (service) return `(lower(${SOURCE}) = any(${params.add([...service.hosts, ...service.sources])}::text[]) or lower(${SOURCE}) ~ ${params.add(`\\.(${hosts})$`)})`;
  if (engine) return `lower(${SOURCE}) ~ ${params.add(`^((www|m|search|images|lens|[a-z]{2})\\.)*${ENGINES[engine]}(\\.[a-z]{2,3}(\\.[a-z]{2})?)?$`)}`;
  return `lower(${SOURCE}) = lower(${params.add(value)})`;
}

/** One condition. What is not known passes only one that leaves something out. `own` is for an event that nothing was joined to: what it cannot say itself does not count there. */
function onlySql({ field, op, value }: Only, params: Params, site: Pick<Site, "currency">, alias = "e", own = false): string {
  const property = propertyOf(field);
  if (field === "amount") {
    // One that does not count, because a payment provider tells of the same payment, stands in `was` alone. It is still what somebody paid.
    const paid = `coalesce(${alias}.revenue, ${alias}.was)`, currency = `case when ${alias}.revenue is null then ${alias}.was_currency else ${alias}.currency end`;
    return `coalesce(${currency} is distinct from ${params.add(site.currency)} or abs(${paid}) ${op === "is" ? "=" : ">="} ${params.add(Number(value))}::numeric, false) and ${paid} is not null`;
  }
  const column = property ? `(${alias}.props ->> ${params.add(property)})` : own ? { country: `${alias}.country`, device: `${alias}.device`, page: `${alias}.path` }[field as string] : COLUMNS[field];
  if (!column) return "true";
  if (op === "at_least") return `case when ${column} ~ '^-?[0-9]{1,15}([.][0-9]{1,10})?$' then ${column}::numeric >= ${params.add(Number(value))}::numeric else false end`;
  if (op === "contains") return `coalesce(position(lower(${params.add(value)}) in lower(${column})) > 0, false)`;
  const same = field === "source" ? sourceSql(params, value) : field === "page" && value.endsWith("*") ? `(starts_with(${column} || '/', ${params.add(value.slice(0, -1))}))` : `lower(${column}) = lower(${params.add(value)})`;
  return op === "is" ? `coalesce(${same}, false)` : `not coalesce(${same}, false)`;
}
const needs = (fields: OnlyField[], names: string[]) => fields.some(field => names.includes(field));

/**
 * Trials that end within three days, in the shape of an event, so that everything here can be asked of them as well. It
 * "happened" three days before its end. One that was no longer than that says nothing: it began a moment ago. `past` also takes
 * those of the last month that ended since, whatever became of them.
 */
const ENDS = (site: string, past = false) => `(select b.site_id, 0::bigint as id, b.trial_ends_at - interval '3 days' as ts, b.trial_ends_at - interval '3 days' as received_at, 'trial_started'::text as name, b.source, null::text as visitor_id, null::uuid as session_id, null::text as user_id, b.account_id, null::text as path, null::text as country, null::text as device,
      jsonb_strip_nulls(jsonb_build_object('customer', b.customer_id, 'plan', b.plan)) as props, null::numeric as revenue, null::text as currency, null::numeric as was, null::text as was_currency, b.id || '@ends ' || (extract(epoch from b.trial_ends_at) * 1000)::bigint as dedupe_key
    from frondsight.subscriptions b where b.site_id = ${site} and b.trial_ends_at <= now() + interval '3 days' and b.trial_ends_at - b.started_at > interval '3 days'
      and ${past ? "b.trial_ends_at > now() - interval '27 days' and (b.canceled_at is null or b.canceled_at > b.trial_ends_at - interval '3 days')" : "b.status = 'trial' and b.trial_ends_at > now() and b.canceled_at is null"})`;

/** The payment of somebody who never paid before. What the provider calls a renewal is none, also when what came before it was never read. Nobody knows about a payment without an account, a user or a customer, so it counts as one. */
const FIRST = `coalesce(e.props ->> 'reason', '') not in ('renewal', 'change') and not exists (select 1 from frondsight.events p where p.site_id = e.site_id and p.revenue > 0 and p.id <> e.id and (p.ts, p.id) < (e.ts, e.id) and p.account_id = e.account_id)
    and not exists (select 1 from frondsight.events p where e.account_id is null and p.site_id = e.site_id and p.revenue > 0 and p.id <> e.id and (p.ts, p.id) < (e.ts, e.id) and p.user_id = e.user_id)
    and not exists (select 1 from frondsight.events p where p.site_id = e.site_id and p.revenue > 0 and p.id <> e.id and (p.ts, p.id) < (e.ts, e.id) and p.source not in ('browser', 'server', 'sync') and p.source = e.source and p.props ->> 'customer' = e.props ->> 'customer')`;

/**
 * The events that a rule is about, and nothing of accounts that are left out. `narrow` says which are asked for: those that
 * have just come in, or a stretch of time. `past` is for looking back at trials that ended since.
 */
export function happenedSql(params: Params, site: Pick<Site, "id" | "currency">, rule: Happens, columns: string, narrow: (params: Params) => string, past = false): string {
  const id = params.add(site.id), tests = [narrow(params)], { only } = rule.config, fields = only.map(one => one.field), ends = rule.kind === "trial" && rule.config.what === "ends";
  if (rule.kind === "event") {
    const { event, once } = rule.config;
    tests.push(conditionSql(event, params));
    // An account that did this long before anybody asked for it is not new, and nobody wants to hear of all of them at their next visit.
    if (once) tests.push(`not exists (select 1 from frondsight.events p where p.site_id = e.site_id and p.account_id = e.account_id and (p.ts, p.id) < (e.ts, e.id) and ${[conditionSql(event, params, "p"), ...only.map(one => onlySql(one, params, site, "p", true))].join(" and ")})`);
  } else if (rule.kind === "payment") {
    const { which, from: least } = rule.config;
    tests.push(which === "refund" ? "e.revenue < 0" : "e.revenue > 0", ...(which === "first" ? [FIRST] : []), ...(least ? [onlySql({ field: "amount", op: "at_least", value: String(least) }, params, site)] : []));
  } else if (!ends) {
    const { what } = rule.config;
    tests.push(`e.name = ${params.add(TRIAL_EVENTS[what])}`);
    if (what === "won") tests.push("(b.trial_ends_at > b.started_at or exists (select 1 from frondsight.events p where p.site_id = e.site_id and p.account_id = e.account_id and p.name = 'trial_started' and p.ts <= e.ts))");
  }
  tests.push(...only.map(one => onlySql(one, params, site)));
  const visit = needs(fields, ["country", "source", "device", "page"]), plan = needs(fields, ["plan"]) || (rule.kind === "trial" && rule.config.what === "won");
  return `select ${columns} from ${ends ? ENDS(id, past) : "frondsight.events"} e ${ACCOUNT} ${visit ? VISIT : ""} ${plan ? PLAN : ""} where e.site_id = ${id} and not coalesce(a.excluded, false) and ${tests.join(" and ")}`;
}

/**
 * Only what is news to somebody who has this rule: not older than a day, not from before the rule, and not what a connection
 * that was made later brings along from its past.
 */
export const isNews = (params: Params, since: Date) => `e.ts > now() - interval '3 days' and (e.ts > now() - interval '1 day' or e.id = 0) and e.ts >= ${params.add(since)} and e.ts >= coalesce(case
      when e.source = 'stripe' then (select c.connected_at from frondsight.stripe_connections c where c.site_id = e.site_id)
      when e.source = 'sync' then (select c.created_at from frondsight.sources c where c.site_id = e.site_id and c.id::text = split_part(e.dedupe_key, ':', case when e.dedupe_key like 'l:%' then 3 else 2 end))
      when e.source in (${Object.keys(PROVIDERS).map(name => `'${name}'`).join(", ")}) then (select c.connected_at from frondsight.payment_connections c where c.site_id = e.site_id and c.provider = e.source) end, '-infinity')`;

/** Everything that a message can say about an event, or about a subscription. */
export interface Happening {
  id: number; ts: Date; at: Date; name: string; title: string | null; account_id: string | null; user_id: string | null; visitor_id: string | null; session_id: string | null; path: string | null; props: Record<string, unknown>; account_props: Record<string, unknown> | null;
  revenue: number | null; currency: string | null; country: string | null; region: string | null; city: string | null; device: string | null; browser: string | null; os: string | null;
  channel: string | null; referrer_host: string | null; utm_source: string | null; utm_medium: string | null; utm_campaign: string | null; utm_content: string | null; utm_term: string | null;
  first_visit: Date | null; plan: string | null; monthly: number | null; monthly_currency: string | null; trial_ends_at: Date | null; ends_at: Date | null;
  /** Whoever paid is known, and never paid before. */ first: boolean; /** Who it was, as the payment provider knows them. */ payer?: Payer | null;
}
/** By their ids, or by the keys of trials that end. Of two events that are called the same, each goes by the name it was sent with, as in `titles()`. */
export async function about<Id extends number | string>(db: Queryable, siteId: string, ids: Id[]): Promise<Map<Id, Happening>> {
  const ends = typeof ids[0] === "string";
  const { rows } = await db.query(`select e.id, e.ts, e.received_at as at, e.name, e.source, case when exists (select 1 from frondsight.event_names o where o.site_id = n.site_id and o.name <> n.name and lower(o.title) = lower(n.title)) then e.name else n.title end as title, e.account_id, e.user_id, e.dedupe_key, coalesce(e.visitor_id, v.visitor_id) as visitor_id, coalesce(e.session_id, v.id) as session_id, e.path, e.props, a.props as account_props,
      coalesce(e.was, e.revenue)::float8 as revenue, coalesce(e.was_currency, e.currency) as currency, ${COLUMNS.country} as country, v.region, v.city, ${COLUMNS.device} as device, v.browser, v.os,
      ${["channel", "referrer_host", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"].map(name => `${from(name)} as ${name}`).join(", ")},
      case when e.account_id is not null then (select min(s.started_at) from frondsight.sessions s where s.site_id = e.site_id and s.account_id = e.account_id) when e.user_id is not null then (select min(s.started_at) from frondsight.sessions s where s.site_id = e.site_id and s.user_id = e.user_id) end as first_visit,
      ${COLUMNS.plan} as plan, coalesce(b.was_monthly, b.monthly)::float8 as monthly, coalesce(b.was_currency, b.currency) as monthly_currency, b.trial_ends_at, b.ends_at, e.revenue > 0 and coalesce(e.account_id, e.user_id, e.props ->> 'customer') is not null and ${FIRST} as first
    from ${ends ? ENDS("$1", true) : "frondsight.events"} e ${ACCOUNT} ${VISIT} ${PLAN} left join frondsight.event_names n on n.site_id = e.site_id and n.name = e.name where e.site_id = $1 and ${ends ? "e.dedupe_key = any($2::text[])" : "e.id = any($2::bigint[])"}`, [siteId, ids]);
  const payers = rows.some(row => isProvider(row.source as string)) ? await payersOf(siteId, db) : null;
  return new Map(rows.map(({ dedupe_key, source, ...row }) => [(ends ? dedupe_key : Number(row.id)) as Id, { ...row, id: Number(row.id), payer: payers?.of({ source: source as string, props: row.props as Happening["props"] }) } as Happening]));
}
