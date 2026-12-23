import type { Params } from "../core/db.ts";
import { meaning } from "./meaning.ts";

/**
 * How many visitors. Without consent a visitor has a new id every day, so over a month somebody who comes daily counts thirty
 * times. Of whoever signed in we know better: they count once, however many days they came. Somebody who reads first and signs in
 * later on the same day has one id for both visits, and is one visitor as well.
 *
 * `alias` is a table with one row for each visit, or for each event, with `visitor_id` and `user_id`. What a server tells of a user
 * is not a visit. The ids are told apart byte by byte, because putting 200,000 of them in the order of a language takes seconds.
 */
export const visitorsSql = (alias: string) => `(count(distinct ${alias}.visitor_id collate "C") - count(distinct ${alias}.visitor_id collate "C") filter (where ${alias}.user_id is not null) + count(distinct ${alias}.user_id collate "C") filter (where ${alias}.visitor_id is not null))`;
/**
 * The same number for every value of a long list, without putting the ids in order, which takes twice as long. `rows` has `value`,
 * `visitor_id`, `user_id` and `times`, the answer `value`, `visitors` and the sum of `times`. A table is read twice, as that is
 * fastest. What has to be put together first, such as the events of all visits, is read `once`.
 */
export const visitorsPer = (rows: string, once = false) => once ? `select value, (count(*) filter (where not by_user and not known) + count(user_id) filter (where by_user))::bigint as visitors, sum(times) filter (where not by_user) as times
    from (select value, user_id, grouping(visitor_id) = 1 as by_user, bool_or(user_id is not null) as known, sum(times) as times from ${rows} group by grouping sets ((value, visitor_id), (value, user_id))) two group by 1`
  : `select value, sum(n)::bigint as visitors, sum(times) as times from (
    select value, count(*) filter (where not known) as n, sum(times) as times from (select value, visitor_id, bool_or(user_id is not null) as known, sum(times) as times from ${rows} group by 1, 2) v group by 1
    union all select value, count(*), null from (select distinct value, user_id from ${rows} where user_id is not null) u group by 1) two group by 1`;

/**
 * Who a visit, an event or a lead is about: the account, else the user, else the visitor of that day. The same words stand in
 * front of the ids everywhere: "a:" for an account, "u:" for a user and "v:" for a visitor.
 */
export const personSql = (alias: string) => `coalesce('a:' || ${alias}.account_id, 'u:' || ${alias}.user_id, 'v:' || ${alias}.visitor_id)`;
/** The same for an event, which can know less than the visit it belongs to: somebody signed in on one page and went on to another. */
export const eventPersonSql = (alias: string) => `coalesce((select ${personSql("v")} from frondsight.sessions v where v.site_id = ${alias}.site_id and v.id = ${alias}.session_id), ${personSql(alias)})`;

/** Everything that people did, as rows of who it was. `account`, `person` and `visitor` are ids, and `visit` is where to look for more of them. */
const row = (table: string, where: string, visit = "x.session_id") => `select x.account_id as account, x.user_id as person, x.visitor_id as visitor, ${visit} as visit from frondsight.${table} x where ${where}`;
/** Whoever had a subscription that cost something is a customer without a single payment, as in the reports about money. One that was over within the days that the site leaves out never counted. */
const subscribed = (site: string) => `select s.account_id, null, null, null::uuid from frondsight.subscriptions s join frondsight.subscription_changes c on c.site_id = s.site_id and c.subscription_id = s.id
  where s.site_id = ${site} and s.account_id is not null and c.monthly > 0 and c.how <> 'planned' and c.at <= now() and not coalesce(s.status = 'ended' and s.ended_at < c.at + make_interval(days => (select short_days from frondsight.sites where id = ${site})), false)`;

/**
 * Everybody who did one of these things on any day that is kept, as rows of `key` that `personSql` can be compared with. It does
 * not matter where the event came from. An event counts for its account and for the visitor it came from, because what somebody
 * read before they signed in belongs to them on that day. A user belongs to what others of the same account did, as an account
 * is one customer. What an account did that is left out of the reports was done by nobody else: neither by its users nor by the
 * visitors they were, whose other visits do count. The account itself did it, as the list of those left out says.
 */
export function reachedSql(params: Params, site: string, names: string[]): string {
  const plain = names.filter(name => !meaning(name)), words = names.flatMap(name => meaning(name)?.event?.("x") ?? []), rows: string[] = [];
  const events = [...(plain.length ? [`x.name = any(${params.add(plain)}::text[])`] : []), ...words.map(test => `(${test})`)];
  // Page views are read for nobody. That they were seen is asked with the page.
  if (events.length) rows.push(row("events", `x.site_id = ${site} and (${events.join(" or ")})`));
  if (names.includes("lead")) rows.push(row("leads", `x.site_id = ${site}`));
  if (names.includes("paid")) rows.push(subscribed(site));
  if (names.includes("signed_up")) rows.push(row("sessions", `x.site_id = ${site} and x.account_id is not null`, "null::uuid"), `select a.id, null, null, null::uuid from frondsight.accounts a where a.site_id = ${site}`);
  return `with rows (account, person, visitor, visit) as (${rows.join(" union all ")}), did as (
      select coalesce(r.account, v.account_id, u.account_id) as account, coalesce(r.person, v.user_id) as person, r.visitor from rows r
      left join frondsight.sessions v on v.site_id = ${site} and v.id = r.visit left join frondsight.users u on u.site_id = ${site} and u.id = coalesce(r.person, v.user_id)
    ), found as materialized (select distinct d.account, d.person, d.visitor from did d), counted as (select * from found where account is null or account not in (select x.id from frondsight.accounts x where x.site_id = ${site} and x.excluded))
    select 'a:' || account as key from found where account is not null union all select 'u:' || person from counted where person is not null union all select 'v:' || visitor from counted where visitor is not null
    union all select 'u:' || u.id from frondsight.users u where u.site_id = ${site} and u.account_id in (select account from counted)`;
}

/** Everybody whose visits can be counted over all days, and how many there were. Without consent and without signing in, somebody is new every day. */
export const visitCountsSql = (site: string, test: (count: string) => string) => `select key from (
    select 'a:' || s.account_id as key, count(*) as n from frondsight.sessions s where s.site_id = ${site} and s.account_id is not null group by 1
    union all select 'u:' || s.user_id, count(*) from frondsight.sessions s where s.site_id = ${site} and s.user_id is not null group by 1
    union all select 'v:' || s.visitor_id, count(*) from frondsight.sessions s where s.site_id = ${site} and s.visitor_id like 'p%' group by 1) c where ${test("n")}`;

/** Accounts of which this is true, and their users. `test` is about a row of accounts called `a`. */
export const accountKeysSql = (site: string, test: string) => `select 'a:' || a.id as key from frondsight.accounts a where a.site_id = ${site} and ${test}
    union all select 'u:' || u.id from frondsight.users u join frondsight.accounts a on a.site_id = u.site_id and a.id = u.account_id where u.site_id = ${site} and ${test}`;
