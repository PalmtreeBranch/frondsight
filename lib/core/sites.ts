import { one, sql } from "./db.ts";

export interface Site {
  id: string; name: string; hostnames: string[]; timezone: string; currency: string; privacy_guard: boolean; signup_event: string;
  account_noun: string; account_label_prop: string | null; account_link_template: string | null; slack_webhook_enc: string | null;
  stripe_secret_enc: string | null; alert_emails: string[]; weekly_summary: boolean; last_weekly_on: string | null; created_at: Date;
}

const cache = new Map<string, { site: Site | undefined; until: number }>();

/** The ingest path reads the site on every hit, so it is cached for a few seconds. */
export async function siteById(id: string, fresh = false): Promise<Site | undefined> {
  const hit = cache.get(id);
  if (!fresh && hit && hit.until > Date.now()) return hit.site;
  const site = await one<Site>("select * from frondsight.sites where id = $1", [id]);
  if (cache.size > 500) cache.clear();
  cache.set(id, { site, until: Date.now() + 10_000 });
  return site;
}

export const forgetSite = (id: string) => { cache.delete(id); };
export const listSites = () => sql<Site>("select * from frondsight.sites order by created_at, id");

export function plural(noun: string): string {
  return /[^aeiou]y$/.test(noun) ? `${noun.slice(0, -1)}ies` : /(s|x|ch|sh)$/.test(noun) ? `${noun}es` : `${noun}s`;
}
