import type { Queryable } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { campaignOf } from "./campaign.ts";
import { channelNamed, classify, passedThrough, ruleFor } from "./channel.ts";
import { cleanCampaign, cleanTag, hostOf, scrubPath } from "./privacy.ts";

/** The script is quiet on these unless its tag says data-local, so a visit from one is somebody trying it out. */
export const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|[^/]+\.(local|localhost|test))$/;
const under = (list: string[], host: string) => list.some(entry => host === entry || host.endsWith(`.${entry}`));
const listed = (site: Site, host: string) => site.hostnames.length === 0 || under(site.hostnames, host);
export const hostAllowed = (site: Site, host: string) => listed(site, host) || LOCAL.test(host);
/** Whether a host is the site's own: on its list, or another domain with the same visitors. Without a list every domain is let in, and that says nothing. */
export const isOwn = (site: Site, host: string) => (site.hostnames.length > 0 && hostAllowed(site, host)) || under(site.joined, host);
/** Whether a link on a page leads to the site itself: to the same host, to one on its list, or to another domain with the same visitors. */
export const staysHere = (site: Site, page: string, host: string) => host === page || under(site.hostnames, host) || under(site.joined, host);

/**
 * The columns that say where an account or a lead came from. `auto_channel` is the channel without your own rules, and
 * `campaign_id` is there when the link had only the number of the campaign.
 */
export const ORIGIN = ["channel", "auto_channel", "referrer_host", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "landing_path", "campaign_id"] as const;
export type Origin = Record<(typeof ORIGIN)[number], string | null>;
const VISIT: Partial<Record<(typeof ORIGIN)[number], string>> = { auto_channel: "coalesce(s.auto_channel, s.channel)", landing_path: "s.entry_path", campaign_id: "case when s.auto_campaign then s.campaign_id end" };
/** The same, read from a visit called s. */
export const visitOrigin = ORIGIN.map(name => ({ name, value: VISIT[name] ?? `s.${name}` }));
/**
 * What an account keeps, beside its source, of the visit that brought it. It stays when the visit itself is deleted, so the city
 * is not among them: with few people in one place it could say who somebody is. Every visit has a device, so an account without
 * one has not been given any of these yet.
 */
export const BROUGHT = ["country", "region", "device", "browser", "os", "hostname"] as const;
/** Takes away from an account where it came from, for an update. `attributeAccounts` then looks for it anew. */
export const NO_SOURCE = [...ORIGIN, "attributed_by", ...BROUGHT].map(name => `${name} = null`).join(", ");

export interface Attribution { utm_source?: unknown; utm_medium?: unknown; utm_campaign?: unknown; utm_content?: unknown; utm_term?: unknown; referrer?: unknown; landing_path?: unknown; channel?: unknown }

/** What your own form or phone system noted down. Null when there is nothing in it, because that is no proof of a direct visit. */
export async function originOf(db: Queryable, site: Site, input: Attribution): Promise<Origin | null> {
  const utm_source = cleanCampaign(input.utm_source), utm_medium = cleanCampaign(input.utm_medium), utm_content = cleanCampaign(input.utm_content), utm_term = cleanCampaign(input.utm_term);
  const { name: utm_campaign, id, auto: number } = await campaignOf(db, site.id, cleanCampaign(input.utm_campaign), null);
  const given = typeof input.referrer === "string" ? hostOf(input.referrer.includes("://") ? input.referrer : `https://${input.referrer}`) : null;
  const referrer_host = given && !passedThrough(given) && !isOwn(site, given) ? given : null;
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
