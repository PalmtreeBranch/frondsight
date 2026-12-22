import type { Queryable } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { campaignOf } from "./campaign.ts";
import { channelNamed, classify, passedThrough, ruleFor } from "./channel.ts";
import { cleanCampaign, cleanTag, hostOf, scrubPath } from "./privacy.ts";

/** The script is quiet on these unless its tag says data-local, so a visit from one is somebody trying it out. */
export const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|[^/]+\.(local|localhost|test))$/;
const listed = (site: Site, host: string) => site.hostnames.length === 0 || site.hostnames.some(entry => host === entry || host.endsWith(`.${entry}`));
export const hostAllowed = (site: Site, host: string) => listed(site, host) || LOCAL.test(host);

/**
 * The columns that say where an account or a lead came from. `auto_channel` is the channel without your own rules, and
 * `campaign_id` is there when the link had only the number of the campaign.
 */
export const ORIGIN = ["channel", "auto_channel", "referrer_host", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "landing_path", "campaign_id"] as const;
export type Origin = Record<(typeof ORIGIN)[number], string | null>;
const VISIT: Partial<Record<(typeof ORIGIN)[number], string>> = { auto_channel: "coalesce(s.auto_channel, s.channel)", landing_path: "s.entry_path", campaign_id: "case when s.auto_campaign then s.campaign_id end" };
/** The same, read from a visit called s. */
export const visitOrigin = ORIGIN.map(name => ({ name, value: VISIT[name] ?? `s.${name}` }));

export interface Attribution { utm_source?: unknown; utm_medium?: unknown; utm_campaign?: unknown; utm_content?: unknown; utm_term?: unknown; referrer?: unknown; landing_path?: unknown; channel?: unknown }

/** What your own form or phone system noted down. Null when there is nothing in it, because that is no proof of a direct visit. */
export async function originOf(db: Queryable, site: Site, input: Attribution): Promise<Origin | null> {
  const utm_source = cleanCampaign(input.utm_source), utm_medium = cleanCampaign(input.utm_medium), utm_content = cleanCampaign(input.utm_content), utm_term = cleanCampaign(input.utm_term);
  const { name: utm_campaign, id, auto: number } = await campaignOf(db, site.id, cleanCampaign(input.utm_campaign), null);
  const given = typeof input.referrer === "string" ? hostOf(input.referrer.includes("://") ? input.referrer : `https://${input.referrer}`) : null;
  const referrer_host = given && !passedThrough(given) && !(site.hostnames.length > 0 && hostAllowed(site, given)) ? given : null;
  const named = channelNamed(cleanTag(input.channel), site.channel_rules), landing_path = typeof input.landing_path === "string" ? scrubPath(input.landing_path) : null;
  if (!named && !utm_source && !utm_medium && !utm_campaign && !referrer_host) return null;
  const auto_channel = named ?? classify({ referrerHost: referrer_host, source: utm_source, medium: utm_medium, campaign: utm_campaign });
  const channel = ruleFor(site.channel_rules, { utm_source, utm_medium, utm_campaign, referrer_host, landing_path }) ?? auto_channel;
  return { channel, auto_channel, referrer_host, utm_source, utm_medium, utm_campaign, utm_content, utm_term, landing_path, campaign_id: number ? id : null };
}

/** Attribution your own signup recorded is better evidence than a cookieless visit, so it replaces one. */
export async function setAttribution(db: Queryable, site: Site, accountId: string, input: Attribution, by: string) {
  const origin = await originOf(db, site, input);
  if (!origin) return;
  const columns = [...ORIGIN, "attributed_by"].join(", "), values = [...ORIGIN, by].map((_, i) => `$${i + 3}`).join(", ");
  await db.query(`update frondsight.accounts set (${columns}) = (${values}) where site_id = $1 and id = $2 and (${columns}) is distinct from (${values})`, [site.id, accountId, ...ORIGIN.map(name => origin[name]), by]);
}
