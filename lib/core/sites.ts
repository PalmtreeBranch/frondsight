import { one, sql } from "./db.ts";
import type { ChannelRule } from "../ingest/channel.ts";

export interface Site {
  id: string; name: string; hostnames: string[]; timezone: string; currency: string; privacy_guard: boolean; signup_event: string;
  account_noun: string; account_label_prop: string | null; account_link_template: string | null; slack_webhook_enc: string | null;
  stripe_secret_enc: string | null; alert_emails: string[]; weekly_summary: boolean; last_weekly_on: string | null; created_at: Date;
  retention_months: number | null; setup_hidden: boolean; channel_rules: ChannelRule[]; /** A subscription that ended within so many days was a mistake, not a customer who left. */ short_days: number;
}

const SITE = `select s.*, (select coalesce(json_agg(json_build_object('id', r.id, 'field', r.field, 'op', r.op, 'value', r.value, 'channel', r.channel) order by r.position, r.created_at), '[]') from frondsight.channel_rules r where r.site_id = s.id) as channel_rules from frondsight.sites s`;

// Pages and the API are built as two programs in one process, each with its own copy of this file. A change made on a page
// has to reach the API at once, so what they remember is kept outside.
const holder = globalThis as unknown as { __frondsightSites?: Map<string, { site: Site | undefined; until: number }> };
const cache = (holder.__frondsightSites ??= new Map());

/** The ingest path reads the site on every hit, so it is cached for a few seconds. */
export async function siteById(id: string, fresh = false): Promise<Site | undefined> {
  const hit = cache.get(id);
  if (!fresh && hit && hit.until > Date.now()) return hit.site;
  const site = await one<Site>(`${SITE} where s.id = $1`, [id]);
  if (cache.size > 500) cache.clear();
  cache.set(id, { site, until: Date.now() + 10_000 });
  return site;
}

export const forgetSite = (id: string) => { cache.delete(id); };
export const listSites = () => sql<Site>(`${SITE} order by s.created_at, s.id`);

export function plural(noun: string): string {
  return /[^aeiou]y$/.test(noun) ? `${noun.slice(0, -1)}ies` : /(s|x|ch|sh)$/.test(noun) ? `${noun}es` : `${noun}s`;
}
