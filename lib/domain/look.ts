import type { CaaRecord } from "node:dns";
import { Resolver } from "node:dns/promises";
import { isPublicAddress } from "../core/public-address.ts";
import { hmac } from "../core/secret.ts";
import { isCloudflare } from "../ingest/cloudflare.ts";
import { isEnding } from "./name.ts";

/**
 * Where a customer's name leads. Their own name servers are asked and not the nearest one, because that one may remember for
 * hours that there was no record. Never while Caddy waits for an answer: that comes from memory, see allowed.ts.
 */

/** How tests reach made-up name servers and a Caddy on this machine. They put it on `globalThis`. */
export interface Tried { /** Takes the place of the name server of this machine, as address and port. */ dns?: string; /** The same for a name server of a customer, by its address. */ server?(ip: string): string | undefined; caddy?: { host: string; port: number }; /** The authority that its certificates come from. */ ca?: string }
export const tried = (): Tried => (globalThis as unknown as { __frondsightNames?: Tried }).__frondsightNames ?? {};

/** What a name server says about a name. For `a` and `aaaa` the aliases are followed. */
export interface Answers { cname: string[]; a: string[]; aaaa: string[] }
export interface Found {
  /** One for each of the customer's name servers that answered. */ views: Answers[];
  /** Who may make certificates for it, from the closest rules that say so. Null when nobody is kept out. */ caa: string[] | null;
  /** What stands in the record that shows whose it is. */ text: string[];
  /** The domain that the record belongs in, and who runs its name servers, as far as that is known. */ zone?: string; at?: string; /** The domain that would be it, when nobody has registered that. */ nobodys?: string;
}
export interface Ours { target: string; a: string[]; aaaa: string[] }

export type State = "good" | "missing" | "elsewhere" | "doubled" | "proxied" | "ipv6" | "caa" | "uneven";
/** What a sentence about it needs besides the name. It is stored, so that the page can say it without looking again. */
export interface Seen { zone?: string; at?: string; /** Where the name leads instead. */ to?: string; /** Who may make certificates for it. */ only?: string[]; /** When it first stopped leading here. */ since?: string; /** Every name of the domain that has no record of its own leads there. */ star?: true; nobodys?: string }

export const plain = (name: string) => name.trim().toLowerCase().replace(/\.$/, "");
/** The authority that Caddy asks, as it is called in the rules of a domain. */
export const AUTHORITY = "letsencrypt.org";

function judgeOne(found: Answers, ours: Ours, zone?: string): { state: State; to?: string } {
  if (found.cname.some(name => plain(name) === ours.target)) return { state: "good" };
  const strange = found.a.filter(ip => !ours.a.includes(ip)), strange6 = found.aaaa.filter(ip => !ours.aaaa.includes(ip)), alias = found.cname[0] && plain(found.cname[0]);
  // Many forms add the domain by themselves when there is no full stop at the end.
  if (alias && zone && alias === `${ours.target}.${zone}`) return { state: "doubled", to: alias };
  if (!found.a.length && !found.aaaa.length) return alias ? { state: "elsewhere", to: alias } : { state: "missing" };
  // Cloudflare gives its own addresses and hides the alias behind them. Somebody else's service there still shows one.
  if (!alias && [...strange, ...strange6].some(isCloudflare)) return { state: "proxied" };
  if (strange.length || !found.a.length) return { state: "elsewhere", to: alias || strange[0] || strange6[0] };
  // Browsers and the authority try IPv6 first.
  if (strange6.length) return { state: "ipv6", to: strange6[0] };
  return { state: "good" };
}

/** Who a rule about certificates lets make them. */
const authorityOf = (rule: string) => plain(rule.split(";")[0]);
/** Whether we can have one under this rule. It can name our authority for the account of somebody else, or for a kind of check that Caddy does not take here. */
const letsUs = (rule: string) => authorityOf(rule) === AUTHORITY && !/;\s*accounturi\s*=|;\s*validationmethods\s*=(?![^;]*(?:http-01|tls-alpn-01))/i.test(rule);

export function judge(found: Found, ours: Ours): { state: State; seen: Seen } {
  const all = found.views.map(view => judgeOne(view, ours, found.zone)), bad = all.find(one => one.state !== "good"), seen: Seen = { ...(found.zone ? { zone: found.zone } : {}), ...(found.at ? { at: found.at } : {}), ...(found.nobodys ? { nobodys: found.nobodys } : {}) };
  if (bad && all.some(one => one.state === "good")) return { state: "uneven", seen };
  if (bad) return { state: bad.state, seen: { ...seen, ...(bad.to ? { to: bad.to } : {}) } };
  if (found.caa && !found.caa.some(letsUs)) return { state: "caa", seen: { ...seen, only: [...new Set(found.caa.map(authorityOf).filter(Boolean))] } };
  return { state: "good", seen };
}

/** Who runs a name server, by the end of its name. Only those where the page of the records belongs to the same company. */
const HOSTS: Record<string, string> = {
  "ns.cloudflare.com": "Cloudflare", "domaincontrol.com": "GoDaddy", "registrar-servers.com": "Namecheap", "dns-parking.com": "Hostinger", "squarespacedns.com": "Squarespace", "wixdns.net": "Wix", "porkbun.com": "Porkbun", "name.com": "Name.com", "hover.com": "Hover",
  "vercel-dns.com": "Vercel", "digitalocean.com": "DigitalOcean", "dnsimple.com": "DNSimple", "gandi.net": "Gandi", "ovh.net": "OVHcloud", "hetzner.com": "Hetzner", "hetzner.de": "Hetzner", "rzone.de": "STRATO", "inwx.de": "INWX", "transip.net": "TransIP", "infomaniak.ch": "Infomaniak",
  "loopia.se": "Loopia", "one.com": "one.com", "dreamhost.com": "DreamHost", "bluehost.com": "Bluehost", "siteground.net": "SiteGround",
};
export function hostOf(server: string): string | undefined {
  const name = plain(server);
  if (/(?:^|\.)awsdns-\d+\.(?:com|net|org|co\.uk)$/.test(name)) return "Amazon Route 53";
  if (/(?:^|\.)azure-dns\.(?:com|net|org|info)$/.test(name)) return "Azure";
  if (/(?:^|\.)ui-dns\.(?:com|de|org|biz)$/.test(name)) return "IONOS";
  return HOSTS[Object.keys(HOSTS).find(end => name.endsWith(`.${end}`)) ?? ""];
}

const NOTHING = new Set(["ENODATA", "ENOTFOUND", "EBADNAME"]);
/** The questions of one look. When its time is up they end with it, and no further one is asked. */
class Round {
  private readonly made: Resolver[] = [];
  private over = false;
  /** A question is asked twice, and the second time there is about twice as long for an answer. */
  server(servers = tried().dns ? [tried().dns!] : undefined, timeout = 1_500): Resolver { const one = new Resolver({ timeout, tries: 2 }); if (servers) one.setServers(servers); this.made.push(one); return one; }
  /** Nothing there is an answer too. Everything else means that nobody answered. */
  async ask<T>(question: () => Promise<T[]>): Promise<T[]> {
    if (this.over) throw new Error("late");
    try { return await question(); } catch (error) { if (NOTHING.has((error as { code?: string })?.code ?? "")) return []; throw error; }
  }
  end() { this.over = true; for (const one of this.made) one.cancel(); }
}
/** An IPv6 address needs brackets only when a port follows. */
const serverAt = (ip: string) => tried().server?.(ip) ?? ip;

/** The domain that a record for this name belongs in, with its name servers. */
async function homeOf(name: string, usual: Resolver, round: Round): Promise<{ zone?: string; at?: string; ips: string[]; nobodys?: string }> {
  let domain = "";
  for (let zone = name.slice(name.indexOf(".") + 1); zone.includes(".") && !isEnding(zone); zone = zone.slice(zone.indexOf(".") + 1)) {
    domain = zone;
    const [alias, hosts] = await Promise.all([round.ask(() => usual.resolveCname(zone)), round.ask(() => usual.resolveNs(zone))]);
    // An alias has no name servers of its own. These are of whoever it leads to.
    if (alias.length || !hosts.length) continue;
    const ips = (await Promise.all(hosts.slice(0, 4).map(host => round.ask(() => usual.resolve4(host)).catch(() => [])))).flat().filter(ip => isPublicAddress(ip) || !!tried().server?.(ip));
    return { zone, at: hosts.map(hostOf).find(Boolean), ips: [...new Set(ips)].slice(0, 4) };
  }
  // "There is no such name" is another answer than "there are no name servers for it", which some networks give for every domain.
  return domain && await usual.resolveNs(domain).then(() => false, error => error?.code === "ENOTFOUND") ? { ips: [], nobodys: domain } : { ips: [] };
}

/** The closest rules about certificates. An authority follows an alias, so those of our own name count for whoever points to it. */
async function rulesFor(name: string, usual: Resolver, round: Round): Promise<string[] | null> {
  for (let at = name; at.includes("."); at = at.slice(at.indexOf(".") + 1)) {
    const zone = at, set = await round.ask<CaaRecord>(() => usual.resolveCaa(zone));
    // Rules that only say where to complain, or only speak of names with a star, keep nobody out.
    if (set.length) { const only = set.flatMap(entry => (entry.issue === undefined ? [] : [entry.issue])); return only.length ? only : null; }
  }
  return null;
}

/** A record that only whoever runs the domain can make: where it stands, and what is in it. It is for this site and this name, and nobody else can work it out. */
export const proofName = (name: string) => `_frondsight.${name}`;
export const proofOf = (siteId: string, name: string) => `frondsight=${Buffer.from(hmac(`${siteId} ${name}`, "name of a site"), "base64url").toString("hex").slice(0, 32)}`;

/** What one name server says. An alias is followed by the usual one, because this one does not know what lies elsewhere. */
async function ask(name: string, from: Resolver, usual: Resolver, round: Round): Promise<Answers> {
  const cname = await round.ask(() => from.resolveCname(name)), follow = cname.length ? usual : from;
  const [a, aaaa] = await Promise.all([round.ask(() => follow.resolve4(name)), round.ask(() => follow.resolve6(name))]);
  return { cname, a, aaaa };
}
async function lookUp(name: string, round: Round): Promise<Found> {
  const usual = round.server(), { zone, at, ips, nobodys } = await homeOf(name, usual, round).catch((): Awaited<ReturnType<typeof homeOf>> => ({ ips: [] })), theirs = ips.map(ip => round.server([serverAt(ip)], 800));
  const view = (from: Resolver) => ask(name, from, usual, round);
  // Some forms keep the quotes that somebody pasted along.
  const text = async (from: Resolver) => (await round.ask(() => from.resolveTxt(proofName(name)))).map(parts => parts.join("").replace(/^[\s"]+|[\s"]+$/g, "").toLowerCase());
  const told = (await Promise.all(theirs.map(from => Promise.all([view(from), text(from)]).catch(() => null)))).filter(one => one !== null);
  // Name servers that cannot be reached from here, as behind a firewall that lets no such question out, or that do not know a
  // domain further down: then the usual way counts. There has to be time left for it.
  if (!told.length) told.push(await Promise.all([view(usual), text(usual)]));
  return { views: told.map(([answers]) => answers), caa: await rulesFor(name, usual, round).catch(() => null), text: [...new Set(told.flatMap(([, found]) => found))], ...(zone ? { zone } : {}), ...(at ? { at } : {}), ...(nobodys ? { nobodys } : {}) };
}

/** Large hosts give other addresses of theirs each time, and those share how they begin. */
const block = (ip: string) => ip.split(/[.:]/).slice(0, 2).join(".");
/**
 * Whether a name beside it, which nobody has, leads to the same place. Then a record for all names (*) does that. Many hosts make
 * such a record by themselves, and whoever enters a new name there must not hear that something of theirs runs at it.
 */
async function isStar(name: string, views: Answers[], round: Round): Promise<boolean> {
  const usual = round.server(), other = await ask(`no-such-name-frondsight-asks${name.slice(name.indexOf("."))}`, usual, usual, round), places = [...other.a, ...other.aaaa].map(block);
  return views.some(({ cname, a, aaaa }) => (cname.length || other.cname.length ? plain(cname[0] ?? "") === plain(other.cname[0] ?? "") : [...a, ...aaaa].some(ip => places.includes(block(ip)))));
}

/** Whether our own name has no address at all, so that nothing that points to it works. No as well when nobody answers. */
export async function leadsNowhere(target: string): Promise<boolean> {
  const round = new Round(), usual = round.server();
  try { return !(await Promise.all([round.ask(() => usual.resolve4(target)), round.ask(() => usual.resolve6(target))])).flat().length; } catch { return false; } finally { round.end(); }
}

/** For how long the addresses of our own name are remembered. */
const KEPT = 60_000;
const holder = globalThis as unknown as { __frondsightTarget?: { name: string; until: number; ours: Ours } };
/** Where our own name leads, for those whose provider turns the alias into an address. When nobody says it right now, it is where it was, or null when that is not known. */
async function here(target: string, round: Round): Promise<Ours | null> {
  const last = holder.__frondsightTarget, kept = last?.name === target ? last : undefined;
  if (kept && kept.until > Date.now()) return kept.ours;
  const usual = round.server(), [a, aaaa] = await Promise.all([round.ask(() => usual.resolve4(target)).catch(() => kept?.ours.a), round.ask(() => usual.resolve6(target)).catch(() => kept?.ours.aaaa ?? [])]);
  if (!a) return null;
  const ours = { target, a, aaaa };
  if (a.length || aaaa.length) holder.__frondsightTarget = { name: target, until: Date.now() + KEPT, ours };
  return ours;
}

export interface Look { /** "silent" when nobody answered. That says nothing about the record. */ state: State | "silent"; seen: Seen; /** What stands in the record that shows whose it is. */ text: string[] }
/** Looks where a name leads. At most `limit` milliseconds, and it never throws. */
export async function lookAt(name: string, target: string, limit = 10_000): Promise<Look> {
  let timer: NodeJS.Timeout | undefined;
  const round = new Round(), late = new Promise<never>((_, stop) => { timer = setTimeout(() => stop(new Error("late")), limit); });
  /** What only makes the answer clearer may be missing. */
  const inTime = <T>(more: Promise<T>, without: T) => Promise.race([more, late]).catch(() => without);
  try {
    const [found, ours] = await Promise.race([Promise.all([lookUp(name, round), here(target, round)]), late]), { state, seen } = judge(found, ours ?? { target, a: [], aaaa: [] });
    // Without our own addresses nobody can tell whether one of theirs is ours, and our bad day is not theirs.
    if (!ours && !["good", "missing", "doubled", "caa"].includes(state)) return { state: "silent", seen: {}, text: [] };
    // Some forms want only what comes before the domain, and make "stats.example.com.example.com" of a whole name.
    if (["elsewhere", "proxied"].includes(state) && found.zone && await inTime(isStar(name, found.views, round), false)) return { state, seen: { ...seen, star: true }, text: found.text };
    if (state === "missing" && found.zone && (await inTime(round.ask(() => round.server().resolveCname(`${name}.${found.zone}`)), [])).some(to => plain(to) === target)) return { state: "doubled", seen, text: found.text };
    return { state, seen, text: found.text };
  } catch { return { state: "silent", seen: {}, text: [] }; } finally { clearTimeout(timer); late.catch(() => {}); round.end(); }
}
