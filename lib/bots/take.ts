import type { Site } from "../core/sites.ts";
import { isPrivate } from "../ingest/client.ts";
import { isCloudflare } from "../ingest/cloudflare.ts";
import { hostAllowed } from "../ingest/origin.ts";
import { cleanText, scrubPath } from "../ingest/privacy.ts";
import { addressIn } from "./addresses.ts";
import { readRecords, when, type Problem, type Sent } from "./bodies.ts";
import { countVisits, goesOn, untilStopped, type Visit } from "./count.ts";
import type { Bot } from "./data.ts";
import { findBot, findSigned } from "./known.ts";
import { prove, proveNow, PROVEN, type Claim, type Proof } from "./proof.ts";
import { botSettings, leavesOut } from "./settings.ts";

/**
 * Takes in what a server tells about its visits, and counts those of bots. The user agent becomes the id of a bot, the address
 * is held against the maker's lists, and both are forgotten.
 */

/** What became of the lines that are not counted. Whoever connects a server sees it in the answer. */
export type Reason = "not_a_bot" | "left_out" | "method" | "other_host" | "file" | "time" | "twice" | "unproven" | "unreadable";
export interface Taken { /** Visits of bots, also those whose proof is still being looked for. */ visits: number; left: Partial<Record<Reason, number>> }

const HOUR = 3_600_000, WEEK = 7 * 24 * HOUR;
/** So many addresses of one body are asked for their names, and so many signatures are checked. The rest counts as not confirmed. */
const ADDRESSES = 200, SIGNATURES = 1_000;
/** What a page consists of, and what only programs ask for. Neither says what a bot read. Texts such as robots.txt, sitemaps and Markdown do. */
const FILE = /\.(?:css|js|mjs|map|json|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|mp4|webm)$/i, NOISE = /^\/(?:_next|_vercel|_netlify|cdn-cgi|wp-admin)\/|^\/(?:wp-login|xmlrpc)\.php$/;

const text = (value: unknown, most: number) => (typeof value === "string" && value.length <= most ? value : undefined);
/** By how many minutes the hours of a place are shifted: 30 in India, 45 in Nepal, 0 nearly everywhere. A day there has to begin with an hour. */
const shiftOf = (timezone: string, at: number) => (Number(new Intl.DateTimeFormat("en-US", { timeZone: timezone, minute: "numeric" }).format(at)) - new Date(at).getUTCMinutes() + 60) % 60 * 60_000;

/** One visit, before anything is known about its proof. A word says why it is none. */
function visitIn(sent: Sent, site: Site, off: (bot: Bot) => boolean, now: number): { claim: Claim; path: string; status: number; id?: string } | Reason {
  const agent = typeof sent.agent === "string" ? sent.agent : "", signatureAgent = text(sent.signatureAgent, 500), bot = findBot(agent) ?? findSigned(signatureAgent);
  if (!bot) return "not_a_bot";
  if (off(bot)) return "left_out";
  const method = sent.method === undefined || sent.method === null ? "GET" : sent.method, url = typeof sent.url === "string" ? URL.parse(sent.url.slice(0, 8_000)) : null;
  if (method !== "GET" && method !== "HEAD") return "method";
  if (!url || !/^https?:$/.test(url.protocol)) return "unreadable";
  if (!hostAllowed(site, url.hostname)) return "other_host";
  if (FILE.test(url.pathname) || NOISE.test(url.pathname)) return "file";
  const at = when(sent.time);
  if (!(Math.abs(now - at) < WEEK)) return "time";
  const signature = text(sent.signature, 5_000), signatureInput = text(sent.signatureInput, 5_000), status = Number(sent.status), id = text(sent.id, 200);
  return {
    claim: { bot, at, address: typeof sent.ip === "string" ? addressIn(sent.ip) : undefined, ...(signature && signatureInput ? { signed: { method, url: url.href, signature, signatureInput, signatureAgent } } : {}) },
    path: scrubPath(url.pathname) || "/", status: status >= 100 && status < 600 ? Math.trunc(status) : 0, ...(id ? { id: cleanText(id, 200) } : {}),
  };
}

/**
 * Reads a body and counts what is in it. A problem means that nothing of it was counted, so it can be sent again. `address` is
 * that of the site, such as https://example.com, for logs that do not name it. Names and signatures are looked at after this has
 * come back: `written` waits for them.
 */
export async function takeVisits(site: Site, bytes: Buffer, { most, address, now = Date.now() }: { most: number; address?: string; now?: number }): Promise<Taken | Problem> {
  const settings = botSettings(site), off = leavesOut(settings), shift = shiftOf(site.timezone, now), ids = new Set<string>(), left: Taken["left"] = {}, no = (why: Reason) => { left[why] = (left[why] ?? 0) + 1; };
  const settled = new Map<string, Visit>(), open = new Map<string, Open>(), asked = new Set<string>();
  let visits = 0, signatures = 0;
  const heard: Heard = { at: now, visits: 0, left, hosts: [] }, seen = { proxy: 0, direct: 0 };
  const problem = await readRecords(bytes, { most, site: address }, record => {
    if (typeof record === "string") return no(record === "person" ? "not_a_bot" : record === "odd" ? "unreadable" : "twice");
    const found = visitIn(record, site, off, now);
    if (found === "other_host") addHost(heard.hosts, URL.parse(String(record.url))!.hostname);
    if (typeof found === "string") return no(found);
    const { claim, path, status, id } = found, { bot, address, signed } = claim;
    if (id && ids.has(id)) return no("twice");
    let proof = proveNow(claim);
    if (proof === undefined && signed && ++signatures > SIGNATURES) proof = "failed";
    if (proof === undefined && !signed && address && !asked.has(address)) { if (asked.size < ADDRESSES) asked.add(address); else proof = "failed"; }
    // It came with the user agent of a browser. Without a signature that holds it is one.
    if (proof !== undefined && !bot.match.length && proof !== "signature") return no("not_a_bot");
    if (proof !== undefined && settings.proven && !PROVEN.includes(proof)) return no("unproven");
    if (id) ids.add(id);
    const proxy = address && proxyIn(address);
    if (proxy) { seen.proxy++; heard.proxy = proxy; } else if (address) seen.direct++;
    visits++;
    const visit = { hour: Math.floor((claim.at + shift) / HOUR) * HOUR - shift, bot: bot.id, path, status, hits: 1, id };
    if (proof !== undefined) return add(settled, { ...visit, proof });
    // Every signature is one of its own. An address is the same for all visits that came from it.
    const key = signed ? `${visits}` : `${bot.id} ${address}`, one = open.get(key) ?? { claim, visits: new Map() };
    open.set(key, one); add(one.visits, { ...visit, proof: "failed" });
  });
  if (problem) return problem;
  hear(site.id, { ...heard, visits }, seen);
  if (settled.size) await countVisits(site, settled.values());
  if (open.size) goesOn(settle(site, [...open.values()], settings.proven));
  return { visits, left };
}

interface Open { claim: Claim; visits: Map<string, Visit> }
function add(sums: Map<string, Visit>, visit: Visit) {
  const key = visit.id ? `\n${visit.id}` : `${visit.hour}\n${visit.bot}\n${visit.proof}\n${visit.status}\n${visit.path}`, known = sums.get(key);
  if (known) known.hits += visit.hits; else sums.set(key, visit);
}
/** Finds out what could not be said at once. When the server stops in the meantime, the rest counts as not confirmed. */
async function settle(site: Site, open: Open[], proven: boolean): Promise<void> {
  const one = async ({ claim, visits }: Open) => {
    const proof: Proof = await untilStopped(() => prove(claim), "failed");
    if (PROVEN.includes(proof) || (claim.bot.match.length && !proven)) await countVisits(site, [...visits.values()].map(visit => ({ ...visit, proof })));
  };
  await Promise.all(open.filter(({ claim }) => !claim.signed).map(one));
  // These cost work here and not at a name server, so they go one after the other.
  for (const signed of open.filter(({ claim }) => claim.signed)) { await one(signed); await new Promise(resolve => setImmediate(resolve)); }
}

/** What came lately for a site, for whoever is setting it up. It is in memory and nowhere else, so only the process that took it in knows it. */
export interface Heard {
  /** When the last body came, in milliseconds. */ at: number;
  /** Since the first one within a day. */ visits: number; left: Taken["left"];
  /** Names that a server told us and that do not belong to the site, three at most. */ hosts: string[];
  /** Most visits come with an address that cannot be the visitor's: "private" is one inside of their own network, "cloudflare" one of Cloudflare. No list can prove anything then. */ proxy?: "private" | "cloudflare";
}
interface Lately extends Heard { since: number; ways: { proxy: number; direct: number } }
const holder = globalThis as unknown as { __frondsightBotsHeard?: Map<string, Lately> }, lately = () => (holder.__frondsightBotsHeard ??= new Map());
const proxyIn = (address: string): Heard["proxy"] => (isPrivate(address) ? "private" : isCloudflare(address) ? "cloudflare" : undefined);
const addHost = (hosts: string[], host: string) => { if (hosts.length < 3 && !hosts.includes(host)) hosts.push(host.slice(0, 100)); };
function hear(siteId: string, { at, visits, left, hosts, proxy }: Heard, ways: Lately["ways"]) {
  const all = lately(), before = all.get(siteId), known = before && at - before.since < 24 * HOUR ? before : { since: at, at, visits: 0, left: {} as Taken["left"], hosts: [], ways: { proxy: 0, direct: 0 } };
  known.at = at; known.visits += visits; known.ways.proxy += ways.proxy; known.ways.direct += ways.direct; known.proxy = proxy ?? known.proxy;
  for (const [why, count] of Object.entries(left) as [Reason, number][]) known.left[why] = (known.left[why] ?? 0) + count;
  for (const host of hosts) addHost(known.hosts, host);
  all.delete(siteId); all.set(siteId, known);
  if (all.size > 5_000) all.delete(all.keys().next().value!);
}
export function heardOf(siteId: string): Heard | undefined {
  const known = lately().get(siteId);
  if (!known) return undefined;
  const { at, visits, left, hosts, ways, proxy } = known;
  return { at, visits, left: { ...left }, hosts: [...hosts], ...(proxy && ways.proxy >= 3 && ways.proxy > ways.direct ? { proxy } : {}) };
}
