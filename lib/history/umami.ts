/**
 * Umami has no export, but whoever runs it on a server of their own has its database. This script adds up its visits by day over
 * there and writes one table for the upload, so nothing about a single person leaves that server.
 */
export const UMAMI_FILE = "umami-to-csv.sql", UMAMI_TABLE = "umami.csv";
export const UMAMI_SQL = String.raw`-- For whoever runs Umami with Postgres on a server of their own. Adds up its visits by day and writes one table that FrondSight can
-- take in. The table holds sums and nothing about a single person. The script only reads.
--   psql "$DATABASE_URL" -v website=<id of the website> -v zone=Europe/Stockholm -f umami-to-csv.sql > umami.csv
-- Written for Umami 3.5.1. An older one has to be brought up to date first. Not for Umami with ClickHouse or MySQL.
-- Page views (type 1) and events (type 2) count. Clicks on Umami's links, its pixels and measured speed (types 3, 4 and 5) stay out.
\set QUIET on
\set ON_ERROR_STOP on
begin;
create function pg_temp.tag(query text, name text) returns text language plpgsql as $$
declare raw text := replace(substring(query from '(?:^|&)' || name || '=([^&]*)'), '+', ' ');
begin
  return (select convert_from(string_agg(case when m[1] like '\%__' then decode(substr(m[1], 2), 'hex') else convert_to(m[1], 'UTF8') end, '' order by n), 'UTF8')
    from regexp_matches(raw, '%[0-9A-Fa-f]{2}|.', 'g') with ordinality as found(m, n));
exception when others then return raw;
end $$;
create temporary table step on commit drop as
  select visit_id, session_id, event_id, created_at, event_type = 1 as seen, event_name, coalesce(nullif(url_path, ''), '/') as page, hostname,
    url_query, referrer_domain, utm_source, utm_medium, utm_campaign, utm_content, utm_term, gclid, msclkid
  from website_event where website_id = :'website' and event_type in (1, 2);
create temporary table visit on commit drop as
  with first as (select distinct on (visit_id) * from step order by visit_id, created_at, event_id),
  whole as (select visit_id, count(*) filter (where seen) as pageviews, (count(*) filter (where seen) <= 1 and bool_and(seen))::int as bounce, round(extract(epoch from max(created_at) - min(created_at)))::int as seconds,
    (array_agg(page order by created_at, event_id) filter (where seen))[1] as entry, (array_agg(page order by created_at desc, event_id desc) filter (where seen))[1] as exit from step group by 1)
  select visit_id, session_id, (first.created_at at time zone :'zone')::date as day, referrer_domain, pageviews, bounce, seconds, entry, exit, country, initcap(device) as device,
    -- The columns for tags came with migration 08 and were not filled for what was there before, so the address is asked too.
    coalesce(utm_source, old.source) as utm_source, coalesce(utm_campaign, old.campaign) as utm_campaign, coalesce(utm_content, old.content) as utm_content, coalesce(utm_term, old.term) as utm_term,
    coalesce(utm_medium, old.medium, case when gclid is not null or url_query ~ '(^|&)gclid=' then '(gclid)' when msclkid is not null or url_query ~ '(^|&)msclkid=' then '(msclkid)' end) as utm_medium,
    case when browser in ('chrome', 'crios', 'chromium-webview') then 'Chrome' when browser in ('safari', 'ios', 'ios-webview') then 'Safari' when browser in ('firefox', 'fxios') then 'Firefox' when browser like 'edge%' then 'Edge'
      when browser = 'samsung' then 'Samsung Internet' when browser like 'opera%' then 'Opera' when browser = 'yandexbrowser' then 'Yandex Browser' when browser in ('facebook', 'instagram') then initcap(browser) || ' app' else initcap(browser) end as browser,
    case when os ~ '^Windows (\d|ME|XP|Vista|Server)' then 'Windows' else os end as os
  from first join whole using (visit_id) left join session using (session_id)
    left join lateral (select pg_temp.tag(url_query, 'utm_source') as source, pg_temp.tag(url_query, 'utm_medium') as medium, pg_temp.tag(url_query, 'utm_campaign') as campaign, pg_temp.tag(url_query, 'utm_content') as content, pg_temp.tag(url_query, 'utm_term') as term
      where url_query like '%utm\_%') old on true;
analyze step; analyze visit;
copy (
  select day as date, list, value, source as utm_source, medium as utm_medium, campaign as utm_campaign, content as utm_content, term as utm_term,
    count(distinct session_id) as visitors, count(*) as visits, sum(pageviews) as pageviews, sum(bounce) as bounces, sum(seconds) as visit_duration, 0 as events
  from visit cross join lateral (values ('total', null, null, null, null, null, null), ('source', referrer_domain, utm_source, utm_medium, utm_campaign, utm_content, utm_term), ('entry_page', entry, null, null, null, null, null), ('exit_page', exit, null, null, null, null, null),
    ('country', country, null, null, null, null, null), ('device', device, null, null, null, null, null), ('browser', browser, null, null, null, null, null), ('operating_system', os, null, null, null, null, null)) as lists (list, value, source, medium, campaign, content, term)
  group by 1, 2, 3, 4, 5, 6, 7, 8
  union all
  -- What was seen during a visit belongs to the day on which the visit began.
  select visit.day, list, value, null, null, null, null, null, count(distinct step.session_id), case when seen then count(distinct visit_id) else 0 end, count(*) filter (where seen), 0, 0, count(*) filter (where not seen)
  from step join visit using (visit_id) cross join lateral (values (case when seen then 'page' else 'event' end, case when seen then page else event_name end), (case when seen then 'host' end, hostname)) as lists (list, value)
  where list is not null and value is not null group by 1, 2, 3, seen
  order by 1, 2, 9 desc, 3
) to stdout with (format csv, header);
rollback;
`;

/** What to type where the script was put, for a database that can be reached and for one that Umami's own set-up runs in Docker. Somebody without the id finds it in Umami under Settings, Websites, Edit. */
export function umamiCommands({ website, timezone }: { website?: string; timezone: string }): { direct: string; docker: string } {
  const id = website?.trim().toLowerCase();
  if (id && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw new Error("This is not the id of a website in Umami. It has five groups of letters and numbers, such as 98defd6e-e70d-4b1d-8a41-6cecdf391f58.");
  const about = `-v website=${id || "WEBSITE_ID"} -v zone=${timezone}`;
  return { direct: `psql "$DATABASE_URL" ${about} -f ${UMAMI_FILE} > ${UMAMI_TABLE}`, docker: `docker compose exec -T db psql -U umami -d umami ${about} < ${UMAMI_FILE} > ${UMAMI_TABLE}` };
}
