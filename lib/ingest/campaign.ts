import { Params, type Queryable, type Row } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { ask, step } from "../query/ask.ts";
import { roomFor } from "../workspace/caps.ts";
import { cleanCampaign } from "./privacy.ts";

/**
 * An ad platform can always put a campaign's number on a link, and not always its name. Meta sometimes adds the numbers of the ad
 * set and the ad. A newsletter called 20261222 is a date.
 */
const NUMBER = /^(?!20\d\d[01]\d[0-3]\d$)(\d{7,20})(?:_\d{7,20}){0,2}$/;
export const numberIn = (campaign: string | null | undefined): string | null => NUMBER.exec(campaign ?? "")?.[1] ?? null;
/** A platform that could not fill in the number leaves its own placeholder, such as {campaignid}. */
export function cleanCampaignId(value: unknown): string | null {
  const id = cleanCampaign(typeof value === "number" ? String(value) : value);
  return id && id.length <= 64 && !/[{}]|^__/.test(id) ? numberIn(id) ?? id : null;
}

/** `auto` means that the link did not say a name, so the campaign is called what it is called elsewhere, now and later. */
export interface Campaign { name: string | null; id: string | null; auto: boolean }

/** What to call the campaign of a visit or a signup. A tag with a name in it stays as it is, because somebody chose it. */
export async function campaignOf(db: Queryable, siteId: string, tag: string | null, given: string | null): Promise<Campaign> {
  const number = numberIn(tag), id = given ?? number;
  if (!id || (tag && !number)) return { name: tag, id, auto: false };
  const known = (await db.query("select name from frondsight.campaigns where site_id = $1 and id = $2", [siteId, id])).rows[0]?.name as string | undefined;
  return { name: known ?? number ?? id, id, auto: true };
}

/** What has a channel and a campaign of its own, with what says there that the link had only the number of the campaign. */
export const ORIGINS = { sessions: "x.auto_campaign", accounts: "x.campaign_id is not null", leads: "x.campaign_id is not null" } as const;
export type Kept = keyof typeof ORIGINS;

const STEP = 1_000;
/**
 * The ids of a site's visits, accounts or leads, a thousand at a time, so that what is done with them can be committed step
 * by step. Visits come from the newest back, because people look at those first, the others by their primary key.
 */
export async function* idsOf(siteId: string, table: Kept, only?: (params: Params) => string): AsyncGenerator<string[]> {
  for (let last: Row | undefined; ;) {
    const params = new Params(), site = params.add(siteId), visits = table === "sessions";
    const after = !last ? "" : visits ? `and (x.started_at, x.id) < (${params.add(last.at)}::timestamptz, ${params.add(last.id)}::uuid)` : `and x.id > ${params.add(last.id)}`;
    const { rows } = await step(siteId, db => db.query(
      `select x.id${visits ? ", x.started_at::text as at" : ""} from frondsight.${table} x where x.site_id = ${site} ${after} ${only ? `and ${only(params)}` : ""} order by ${visits ? "x.started_at desc, x.id desc" : "x.id"} limit ${STEP}`, params.values));
    if (rows.length) yield rows.map(row => row.id as string);
    if (rows.length < STEP) return;
    last = rows.at(-1);
  }
}

/** Calls these visits, accounts or leads what their campaign is called now. Gives back how many got another name. */
export const nameRows = async (db: Queryable, siteId: string, table: Kept, ids: string[]): Promise<number> => (await db.query(
  `update frondsight.${table} x set utm_campaign = c.name from frondsight.campaigns c
   where x.site_id = $1 and x.id = any($2) and ${ORIGINS[table]} and c.site_id = $1 and c.id = x.campaign_id and x.utm_campaign is distinct from c.name`, [siteId, ids])).rowCount ?? 0;

/** Brings the visits, the customers, the leads and the totals by day of these campaigns under the names they have now, step by step. Says whether any got another one. */
export async function spread(siteId: string, ids: string[]): Promise<boolean> {
  let changed = 0;
  const other = (table: Kept) => (params: Params) => `x.campaign_id = any(${params.add(ids)}) and ${ORIGINS[table]} and exists (select 1 from frondsight.campaigns c where c.site_id = x.site_id and c.id = x.campaign_id and c.name is distinct from x.utm_campaign)`;
  if (!ids.length) return false;
  for (const table of Object.keys(ORIGINS) as Kept[]) for await (const some of idsOf(siteId, table, other(table))) changed += await step(siteId, db => nameRows(db, siteId, table, some));
  // The totals of days whose visits are gone hold no numbers of campaigns. One that is still called by its number can only be this one.
  changed += await step(siteId, async db => (await db.query(
    `update frondsight.imported d set utm_campaign = c.name from frondsight.imports i, frondsight.campaigns c
     where i.site_id = $1 and i.source = 'own' and d.site_id = $1 and d.import_id = i.id and d.kind = 'source' and c.site_id = $1 and c.id = any($2) and d.utm_campaign = c.id and c.name <> c.id`, [siteId, ids])).rowCount ?? 0);
  return changed > 0;
}

/** Calls the costs what their campaigns are called now. A cost without a number still finds its campaign by the title, as long as only one campaign is called that. */
export async function nameCosts(db: Queryable, siteId: string) {
  await db.query(
    `update frondsight.spend s set utm_campaign = n.name from (
       select x.id, coalesce(c.name, t.name, x.title) as name from frondsight.spend x left join frondsight.campaigns c on c.site_id = x.site_id and c.id = x.campaign_id
       left join (select title, min(name) as name from frondsight.campaigns where site_id = $1 and title is not null group by title having count(distinct name) = 1) t on x.campaign_id is null and t.title = x.title
       where x.site_id = $1) n
     where s.id = n.id and s.utm_campaign is distinct from n.name`, [siteId]);
}

/** Throws a sentence when a site of a service names too many campaigns. First thing in the transaction that names them, because this holds the workspace. */
export async function roomForNames(db: Queryable, siteId: string, ids: string[]): Promise<void> {
  if (!hosted() || !ids.length) return;
  const known = (await db.query("select count(*)::int as n from frondsight.campaigns where site_id = $1 and id = any($2)", [siteId, ids])).rows[0].n as number;
  if (known < ids.length) await roomFor("campaigns", siteId, db, ids.length - known);
}

/** What the links of these campaigns say, where all visits of one say the same. That can be many visits to read, so this comes before anything is locked. */
export const tagsOf = async (db: Queryable, siteId: string, ids: string[]): Promise<Map<string, string>> => new Map(!ids.length ? [] : (await db.query(
  `select campaign_id as id, min(utm_campaign) as tag from frondsight.sessions where site_id = $1 and campaign_id = any($2) and not auto_campaign and utm_campaign is not null
   group by 1 having count(distinct utm_campaign) = 1`, [siteId, ids])).rows.map(row => [row.id, row.tag]));

/**
 * `titles` are the names in the ad account, by number, from an export. When every tagged visit of a campaign says the same,
 * that tag is its name: you chose it, and it may cover more than the ads. Otherwise the campaign goes by its title. A name
 * given by hand wins over both. Says whether anything is known now that was not known before.
 */
export async function learnNames(db: Queryable, siteId: string, titles: Map<string, string>, tags: Map<string, string>): Promise<boolean> {
  const ids = [...titles.keys()];
  if (!ids.length) return false;
  const { rowCount } = await db.query(
    `insert into frondsight.campaigns as c (site_id, id, title, name) select $1, * from unnest($2::text[], $3::text[], $4::text[])
     on conflict (site_id, id) do update set title = excluded.title, name = case when c.by_hand then c.name else excluded.name end
     where c.title is distinct from excluded.title or (not c.by_hand and c.name <> excluded.name)`,
    [siteId, ids, ids.map(id => titles.get(id)), ids.map(id => tags.get(id) ?? titles.get(id))]);
  return !!rowCount;
}

/** Gives a campaign a name of your own. Without one, it goes by its title again, or by its number. Says whether that changed anything. */
export async function nameCampaign(db: Queryable, siteId: string, id: string, name: string | null): Promise<boolean> {
  const { rowCount } = await db.query(name === null
    ? "update frondsight.campaigns set name = coalesce(title, id), by_hand = false where site_id = $1 and id = $2 and (by_hand or name <> coalesce(title, id))"
    : `insert into frondsight.campaigns as c (site_id, id, name, by_hand) values ($1, $2, $3, true)
       on conflict (site_id, id) do update set name = excluded.name, by_hand = true where not c.by_hand or c.name <> excluded.name`, name === null ? [siteId, id] : [siteId, id, name]);
  return !!rowCount;
}

/** `tagged` means that the name is written on the links. Another name here would take the costs away from those visits. */
export interface KnownCampaign { id: string; title: string | null; name: string | null; source: string | null; visitors: number; tagged: boolean }
/** The campaigns that are known by a number, those without a name first. */
export const listCampaigns = (siteId: string, since: Date) => ask<KnownCampaign>(siteId,
  `select coalesce(c.id, v.id) as id, c.title, nullif(c.name, c.id) as name, v.source, coalesce(v.visitors, 0) as visitors, coalesce(not c.by_hand and c.name = any(v.tags), false) as tagged from (
     select campaign_id as id, count(distinct visitor_id)::int as visitors, max(utm_source) as source, bool_or(auto_campaign) as auto, array_agg(distinct utm_campaign) filter (where not auto_campaign) as tags
     from frondsight.sessions where site_id = $1 and campaign_id is not null and started_at > $2 group by 1) v
   full join (select * from frondsight.campaigns where site_id = $1) c on c.id = v.id
   where v.auto or c.id is not null order by nullif(c.name, c.id) is null desc, 5 desc, 1 limit 100`, [siteId, since]);
