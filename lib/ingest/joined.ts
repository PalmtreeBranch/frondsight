import { sql } from "../core/db.ts";
import { LOCAL } from "./origin.ts";

/**
 * The domains whose visitors are one after a yes: `sites.joined`. The tag names them in `data-hosts`, and a click from one to
 * another brings the id of the visitor along. So all of them have to belong to the site.
 */
const MOST = 20;
/** Names under which anybody can have a site. With one of them in the tag, the ids of visitors would go to strangers. */
const SHARED = new RegExp(`^(?:(?:com?|org|net|gov|edu|ac)\\.[a-z]{2}|(?:or|ne|go)\\.(?:jp|kr)|${`azurewebsites.net blogspot.com bubbleapps.io carrd.co cloudfront.net firebaseapp.com fly.dev framer.app framer.website
  ghost.io github.io gitlab.io herokuapp.com lovable.app myshopify.com netlify.app notion.site onrender.com pages.dev replit.app squarespace.com up.railway.app vercel.app web.app webflow.io wixsite.com
  wixstudio.com wordpress.com workers.dev`.trim().split(/\s+/).join("|").replaceAll(".", "\\.")})$`);
const within = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** What becomes of the domains that somebody asked for: the whole list, and those that the site did not let in until now. `own` is its list, and an empty one lets every domain in. */
export function joinDomains(own: string[], asked: string[]): { joined: string[]; added: string[] } {
  for (const host of asked) if (!/^[^.]+(?:\.[^.]+)+$/.test(host) || SHARED.test(host)) throw new Error(`"${host}" is not a domain of your own. Write it like example.com.`);
  const letIn = (host: string) => own.some(one => within(host, one)), related = (host: string) => letIn(host) || own.some(one => within(one, host));
  // Whoever names only the other domain means the one that is there already as well. And whoever names example.com where only its shop was let in means all of it.
  const joined = asked.length && !asked.some(related) ? [...own, ...asked] : asked, added = own.length ? asked.filter(host => !letIn(host)) : [];
  if (joined.length > MOST || own.length + added.length > MOST) throw new Error(`A site can have ${MOST} domains at most.`);
  return { joined, added };
}

/** How many of the latest visits are asked, so that a large site waits no longer than a small one. */
const LATEST = 5_000;
export interface Host { host: string; visits: number; /** Whether somebody who was there agreed to be recognised. */ agreed: boolean }
/** The hosts of the last seven days, the busiest first. An app is none, because it has no tag, and neither is one that hardly anybody opened. */
export const hostsSeen = async (siteId: string) => (await sql<Host>(
  `select hostname as host, count(*)::int as visits, bool_or(visitor_id like 'p%') as agreed from (select hostname, visitor_id, browser from frondsight.sessions where site_id = $1 and started_at > now() - interval '7 days' order by started_at desc limit ${LATEST}) s
   where browser is distinct from 'App' and hostname is not null group by hostname having bool_or(visitor_id like 'p%') or count(distinct visitor_id) > 2 order by visits desc, hostname`, [siteId])).filter(({ host }) => !LOCAL.test(host));

/** What somebody registered: example.com for app.example.com, example.co.uk for www.example.co.uk, and acme.github.io for itself. */
const domainOf = (host: string) => { if (/^[\d.]+$/.test(host)) return host; const parts = host.split("."), ends = parts.map((_, at) => parts.slice(at).join(".")), shared = ends.findIndex(end => SHARED.test(end)); return ends[shared > 0 ? shared - 1 : Math.max(0, ends.length - 2)]!; };
const shortest = (hosts: string[]) => [...new Set(hosts)].filter((host, _, all) => !all.some(one => one !== host && within(host, one)));
export interface Apart { hosts: string[]; /** The shortest list that would make them one. */ name: string[]; /** Whether the site says itself that these are its own. */ known: boolean }
/**
 * The hosts between which a visitor who agreed counts twice, or null when all is well. It is enough to have agreed on one of them:
 * the banner often stands on the website alone, and the app knows nobody from there. `own` is the list of the site, and an empty one
 * lets every domain in.
 */
export function apart(seen: Host[], joined: string[], own: string[]): Apart | null {
  // Anybody can send a visit that claims to be on their domain, and nobody may be told to name that one. So without a list, only the domain with the most visits is taken for the site's own.
  const visits = new Map<string, number>(); for (const one of seen) visits.set(domainOf(one.host), (visits.get(domainOf(one.host)) ?? 0) + one.visits);
  const main = [...visits].sort((a, b) => b[1] - a[1])[0]?.[0], mine = seen.filter(({ host }) => (own.length ? own.some(one => within(host, one)) : domainOf(host) === main)), hosts = mine.map(one => one.host);
  if (hosts.length < 2 || !mine.some(one => one.agreed) || hosts.every(host => joined.some(one => within(host, one)))) return null;
  const each = shortest([...joined, ...hosts]), several = (host: string) => each.filter(one => domainOf(one) === domainOf(host)).length > 1;
  // A site with a host for each of its customers names what they all stand below.
  const name = each.length > 3 ? shortest(each.map(host => (several(host) ? domainOf(host) : host))) : each;
  return name.length > MOST ? null : { hosts, name, known: own.length > 0 };
}
