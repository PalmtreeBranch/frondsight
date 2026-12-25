import type { LeftOut } from "../ingest/left-out.ts";
import { one, sql } from "./db.ts";
import { hosted } from "./env.ts";
import type { ChannelRule } from "../ingest/channel.ts";

export interface Site {
  id: string; workspace_id: string; name: string; hostnames: string[]; timezone: string; currency: string; privacy_guard: boolean; signup_event: string;
  account_noun: string; account_label_prop: string | null; account_link_template: string | null; slack_webhook_enc: string | null;
  stripe_secret_enc: string | null; alert_emails: string[]; weekly_summary: boolean; last_weekly_on: string | null; monthly_summary: boolean; last_monthly_on: string | null; /** When the last summary went out, because nothing came in any more. */ summaries_ended_at: Date | null; created_at: Date;
  retention_months: number | null; /** Whether totals by day stay when visits are too old. */ keep_totals: boolean; /** Visits from before this moment are gone, or going. */ gone_until: Date | null; setup_hidden: boolean; channel_rules: ChannelRule[]; /** A subscription that ended within so many days was a mistake, not a customer who left. */ short_days: number; /** Whether the first visits from another site give a note. */ new_sites: boolean; /** The figure the overview begins with, see lib/aim.ts. */ aim: string | null;
  /** Visits may be looked at one by one. */ single_visits: boolean;
  /** Whether accounts are rated by how likely they are to pay. Null is by itself, which means where accounts are not single people. */ score: boolean | null; own_accounts: boolean;
  /** Several people share an account, see lib/ingest/person.ts. An admin has said so, or the opposite, and what arrives does not change it. */ accounts_fixed: boolean;
  /** Further hosts whose visits count as one with this site's. */ joined: string[];
  /** The ids that ad platforms put on a click are kept, for visitors who agreed. */ keep_click_ids: boolean;
  /** Pages, addresses, countries and hosts that are not counted. Only admins may read the addresses. */ left_out: LeftOut;
  /** Made-up visits, see lib/ingest/shield.ts: what to do about them, since when and until when it is done, and what ten minutes usually bring, for each hour of a week. */ shield: "auto" | "on" | "off"; shield_since: Date | null; shield_until: Date | null; usual: number[] | null;
  /** Amounts in other currencies are counted in that of the site. */ convert: boolean;
  /** Set while the history is being sorted by rules that were changed. */
  unsorted_at: Date | null;
  /** What the alerts of the site wait for, see lib/alerts/queue.ts. */ awaited: string[];
}

/**
 * The one way to read a site. A closed one, and every one of a closed workspace, is no longer there for anybody, so visits,
 * keys, connections, reads and alerts all end with it. With many customers nobody can switch the guard for visitors' data off.
 */
const SITE = () => `select s.*, ${hosted() ? "true as privacy_guard, " : ""}(select coalesce(json_agg(json_build_object('id', r.id, 'field', r.field, 'op', r.op, 'value', r.value, 'channel', r.channel) order by r.position, r.created_at), '[]') from frondsight.channel_rules r where r.site_id = s.id) as channel_rules,
    array(select distinct a.name from frondsight.alert_rules r, unnest(r.awaits) as a (name) where r.site_id = s.id and r.enabled) as awaited
  from frondsight.sites s join frondsight.workspaces w on w.id = s.workspace_id where s.closed_at is null and w.closed_at is null`;

// Pages and the API are built as two programs in one process, each with its own copy of this file. A change made on a page
// has to reach the API at once, so what they remember is kept outside.
const holder = globalThis as unknown as { __frondsightSites?: Map<string, { site: Site | undefined; until: number }> };
const cache = (holder.__frondsightSites ??= new Map());

/** Ids come out of addresses and from scripts on other websites, so this is asked with anything at all. The ingest path asks on every hit, so the answer is kept for a few seconds. */
export async function siteById(id: string, fresh = false): Promise<Site | undefined> {
  // sql() drops zero bytes, so "s1\0" would find s1 and stay in here under a name that forgetSite does not know.
  if (typeof id !== "string" || id.length > 80 || id.includes("\0")) return undefined;
  const hit = cache.get(id);
  if (!fresh && hit && hit.until > Date.now()) return hit.site;
  const found = await one<Site>(`${SITE()} and s.id = $1`, [id]);
  cache.delete(id); cache.set(id, { site: found, until: Date.now() + 10_000 });
  if (cache.size > 5_000) cache.delete(cache.keys().next().value!);
  return found;
}

export const forgetSite = (id: string) => { cache.delete(id); };
/** What was known of a site last, however long ago, for whoever cannot ask the database right now. */
export const lastKnown = (id: string) => cache.get(id)?.site;
/** Every site of the install, whoever it belongs to. For background work only. */
export const listSites = () => sql<Site>(`${SITE()} order by s.created_at, s.id`);
export const sitesOf = (workspaceId: string) => sql<Site>(`${SITE()} and s.workspace_id = $1 order by s.created_at, s.id`, [workspaceId]);

export function plural(noun: string): string {
  return /[^aeiou]y$/.test(noun) ? `${noun.slice(0, -1)}ies` : /(s|x|ch|sh)$/.test(noun) ? `${noun}es` : `${noun}s`;
}
