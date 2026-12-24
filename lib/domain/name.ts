import { isIP } from "node:net";
import { domainToASCII } from "node:url";
import { hosted, publicUrl } from "../core/env.ts";

/** Names of a customer's own, such as stats.example.com, that lead here with one record. This file knows how such a name is written. */

const bare = (text: string) => text.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/[/?#].*$/s, "").replace(/^.*@/s, "").replace(/:\d*$/, "").replace(/\.+$/, "");
/** Where nobody on the internet finds anything, and nobody makes a certificate for. */
const NOWHERE = /(?:^|\.)(?:local|localhost|localdomain|lan|home|internal|intranet|test|invalid|example|onion|arpa)$/;
const LABEL = /^(?!(?!xn)..--)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const findable = (name: string) => name.includes(".") && name.length <= 253 && !isIP(name) && !NOWHERE.test(name) && /\.(?:[a-z]{2,}|xn--[a-z0-9-]+)$/.test(name) && name.split(".").every(part => LABEL.test(part));

let told = false;
/**
 * The name that the records of customers point to, or "" when this install takes no names. OWN_DOMAIN_TARGET says it. Without
 * it, a service takes the host of its own address, because its Caddy asks for certificates. Vercel has no such Caddy, and an
 * install that somebody runs for themselves has another proxy in front, so there it is off until somebody turns it on.
 */
export function target(): string {
  const said = process.env.OWN_DOMAIN_TARGET?.trim() ?? "";
  if (/^(?:off|none|no|false|0)$/i.test(said)) return "";
  const name = said ? bare(said) : hosted() && !process.env.VERCEL && publicUrl().startsWith("https://") ? ownHost() : "";
  if (!name || findable(name)) return name;
  if (said && !told) { told = true; console.warn("[frondsight] OWN_DOMAIN_TARGET is not a name such as names.example.com, so nobody can use a name of their own."); }
  return "";
}

/** Under these, somebody has a domain with three parts, such as example.co.uk. */
export const isEnding = (name: string) => /^(?:ac|co|com|edu|gov|ne|net|or|org)\.[a-z]{2}$/.test(name);
/** The host of this install's own address, or "" when nobody said it. */
export const ownHost = () => (publicUrl() ? new URL(publicUrl()).hostname : "");
/** Whether a site already gets the script from below its own domain, where one of a customer's own would change nothing: stats.example.com for example.com and app.example.com. Two apps at one platform have no domain in common. */
export function isNear(host: string, hostnames: readonly string[]): boolean {
  const parts = host.split("."), above = parts.slice(1).join("."), home = parts.length > 2 && !isEnding(above) && !platformOf(host) ? above : host;
  return hostnames.some(name => under(bare(name).replace(/^\*\./, ""), home));
}

/** Whoever has a site at one of these cannot make a record there. */
const PLATFORMS: Record<string, string> = {
  "webflow.io": "Webflow", "framer.website": "Framer", "framer.app": "Framer", "framer.ai": "Framer", "wixsite.com": "Wix", "wixstudio.com": "Wix", "squarespace.com": "Squarespace", "myshopify.com": "Shopify", "vercel.app": "Vercel", "netlify.app": "Netlify",
  "pages.dev": "Cloudflare", "workers.dev": "Cloudflare", "web.app": "Firebase", "firebaseapp.com": "Firebase", "github.io": "GitHub", "gitlab.io": "GitLab", "herokuapp.com": "Heroku", "onrender.com": "Render", "fly.dev": "Fly.io", "railway.app": "Railway",
  "ondigitalocean.app": "DigitalOcean", "azurewebsites.net": "Azure", "cloudfront.net": "Amazon", "amazonaws.com": "Amazon", "wordpress.com": "WordPress.com", "blogspot.com": "Blogger", "notion.site": "Notion", "carrd.co": "Carrd", "weebly.com": "Weebly",
  "lovable.app": "Lovable", "replit.app": "Replit", "bubbleapps.io": "Bubble", "ghost.io": "Ghost", "substack.com": "Substack", "beehiiv.com": "beehiiv",
};
const under = (name: string, domain: string) => name === domain || name.endsWith(`.${domain}`);
const platformOf = (name: string) => Object.keys(PLATFORMS).find(domain => under(name, domain));

const plainly = (host: string) => host.replace(/^www\./, "");
/** The name that the page proposes: `stats.` and the domain of the site. Nothing for a site without one of its own. */
export function proposal(hostnames: readonly string[]): string {
  const own = hostnames.map(host => plainly(bare(host))).find(host => findable(host) && !platformOf(host));
  return own && `stats.${own}`.length <= 253 ? `stats.${own}` : "";
}

/**
 * What somebody typed, as the name it means: "https://Stats.Example.com/" is stats.example.com. Throws what is wrong with it,
 * and what to take instead. Whether the name is theirs is another question, and look.ts asks it.
 */
export function readName(text: string, hostnames: readonly string[] = []): string {
  const such = proposal(hostnames) || "stats.example.com", raw = String(text ?? "").trim(), ours = [target(), ownHost()].filter(Boolean);
  if (raw.length > 1_000) throw new Error(`This name is too long. Take a shorter one, such as ${such}.`);
  const typed = bare(raw);
  if (isIP(raw) || isIP(typed) || typed.startsWith("[")) throw new Error(`This is the address of a server. It has to be a name, such as ${such}.`);
  if (!typed) throw new Error(`Write the name that you want to use, such as ${such}.`);
  if (typed.includes("*")) throw new Error(`A star stands for many names, and this needs a single one, such as ${such}.`);
  if (typed.includes("_")) throw new Error(`Nobody makes a certificate for a name with "_" in it. Take one such as ${such}.`);
  const name = domainToASCII(typed), parts = name.split(".");
  if (isIP(name)) throw new Error(`This is the address of a server. It has to be a name, such as ${such}.`);
  if (typed.length > 253 || name.length > 253 || parts.length > 10 || parts.some(part => part.length > 63)) throw new Error(`This name is too long. Take a shorter one, such as ${such}.`);
  if (!name || /\s/.test(typed) || !parts.every(part => LABEL.test(part)) || parts.length > 1 && !NOWHERE.test(name) && !/^(?:[a-z]{2,}|xn--[a-z0-9-]+)$/.test(parts.at(-1)!)) throw new Error(`"${typed.slice(0, 60)}" cannot be a name on the internet. Take one such as ${such}.`);
  if (parts.length === 1 || NOWHERE.test(name)) throw new Error(`Nobody on the internet finds ${name}. Take a name of your own domain, such as ${such}.`);
  if (ours.some(own => under(name, own))) throw new Error(`${name} is an address of ours. Take a name of your own domain, such as ${such}.`);
  const platform = platformOf(name);
  if (platform) throw new Error(`${platform} belongs to ${PLATFORMS[platform]}, so you cannot make a record there. Give your site a domain of its own first, and then take a name below that one.`);
  if (hostnames.some(host => plainly(bare(host)) === plainly(name))) throw new Error(`${name} is your website. Take a name below it, such as ${such}. The domain itself stays with your website.`);
  if (parts.length === 2) throw new Error(`Take a name below it, such as stats.${name}. The domain itself stays with your website.`);
  if (parts[0] === "www") throw new Error(`${name} is where people look for a website. Take another name, such as stats.${plainly(name)}.`);
  return name;
}
