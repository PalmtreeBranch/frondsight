import { countLeftOut, whyLeftOut, whyOutsideRoute } from "./left-out.ts";
import { randomUUID } from "node:crypto";
import { parse } from "../api/http.ts";
import { hosted } from "../core/env.ts";
import { isBusy } from "../core/gate.ts";
import { forgetSite, lastKnown, siteById, type Site } from "../core/sites.ts";
import { MARKS, markOf } from "../links.ts";
import { countUsage, overPlan, refusal, refusals, storing, tally, tallyRoom, type Amount } from "../usage/meter.ts";
import { standing } from "../workspace/standing.ts";
import { campaignOf, cleanCampaignId } from "./campaign.ts";
import { classify, passedThrough, ruleFor } from "./channel.ts";
import { placeFor } from "../places/lookup.ts";
import { countryOfZone } from "../places/names.ts";
import { clientIp, isBot, parseUa } from "./client.ts";
import { goneAmong } from "./erase.ts";
import { dedupeId, inOrder, insertEvent, readTime, tallyStored, tooOld, type StoredEvent } from "./event.ts";
import { attributeAccounts, markCreated, touchAccount, Touches, touchUser, visitorIds } from "./identity.ts";
import { LEAD, saveLead, savePageLead } from "./leads.ts";
import { inHitLine, isGone, once, type Patience } from "./lines.ts";
import { hostAllowed, LOCAL, setAttribution, type Attribution } from "./origin.ts";
import { cleanCampaign, cleanId, cleanName, cleanProps, hostOf, scrubPath } from "./privacy.ts";
import { addressGroup, limitKey, limits, warnFull } from "./ratelimit.ts";
import { noteAddress } from "./shared.ts";
import { signal } from "./signals.ts";
import { claimVisits, linkVisit, visitKey } from "./visit.ts";

const SESSION_GAP = "30 minutes";
/** About how many bytes a visit takes. The room of its events is large enough for it, so it counts only where no event comes along. */
const VISIT = 500;

/** The short keys keep the beacon small. The tracker is the only thing that sends them. */
export interface BrowserHit {
  s?: string; n?: string; u?: string; r?: string; p?: unknown; uid?: unknown; aid?: unknown; vid?: unknown; tz?: string; w?: number; k?: string;
  us?: string; um?: string; uc?: string; ut?: string; ux?: string;
  /** The name of an ad platform's mark, and the campaign's number. */
  ci?: string; ui?: string;
  /** Ad click id values sent only for consented visitors. */
  cid?: Record<string, unknown>;
  /** 1 on the page where the visitor just agreed to a lasting id. */
  vn?: number;
}

export type HitResult = "ok" | "bot" | "host" | "invalid";
export type HitAnswer = HitResult | "unknown-site" | "site-full" | "busy";

const hitOf = (text: string): (BrowserHit & { s: string }) | undefined => { const hit = parse(text); return hit && typeof hit === "object" && typeof hit.s === "string" && hit.s.length <= 80 ? hit : undefined; };
const lastingId = (vid: unknown) => (typeof vid === "string" && /^[A-Za-z0-9-]{16,40}$/.test(vid) ? `p${vid}` : null);
const CLICK_KEYS = ["gclid", "gbraid", "wbraid", "msclkid"] as const;
function cleanClickIds(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (const key of CLICK_KEYS) {
    const val = (raw as Record<string, unknown>)[key];
    if (typeof val === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{9,499}$/.test(val)) out[key] = val;
  }
  return Object.keys(out).length ? out : null;
}
/** Who somebody is, and that a page is still open, is worth knowing but no event. */
const isEvent = (name: string) => name !== "$ping" && name !== "$identify";

/** What the script sent, as it came, and what it is answered. With many customers it waits for its turn first. */
export async function takeHit(text: string, headers: Headers): Promise<HitAnswer> {
  if (!hosted()) { const hit = hitOf(text); return hit ? take(hit, headers) : "invalid"; }
  const from = senderOf(text, headers), now = new Date();
  if (!from) return "invalid";
  try { return await inHitLine(from.site, from.visitor, patient => take(hitOf(text)!, headers, now, patient)); }
  catch (error) {
    if (!isBusy(error)) throw error;
    sayBusy();
    const site = lastKnown(from.site);
    if (site) missed(site, hitOf(text)!, headers, now);
    return "busy";
  }
}
/** All that is kept in memory next to the text while it waits. Thousands can wait, and 16 kB of text can become a megabyte of objects. */
function senderOf(text: string, headers: Headers) {
  const hit = hitOf(text);
  return hit && { site: hit.s, visitor: `${hit.s} ${lastingId(hit.vid) ?? `${clientIp(headers)} ${(headers.get("user-agent") ?? "").slice(0, 300)}`}` };
}
let away = 0;
/** Says it at once, and a minute later how many it were. */
function sayBusy() {
  if (away++) return;
  console.error("[frondsight] page views are turned away, because too many wait or the database does not answer.");
  setTimeout(() => { console.error(`[frondsight] ${away} page views were turned away in the last minute.`); away = 0; }, 60_000).unref();
}

async function take(hit: BrowserHit & { s: string }, headers: Headers, now = new Date(), patient = once): Promise<HitAnswer> {
  const site = await patient(() => siteById(hit.s));
  if (!site) return "unknown-site";
  if (limits.siteHits.allow(limitKey(site))) {
    try { return await recordBrowserHit(site, hit, headers, now, patient); }
    catch (error) { if (!isGone(error)) throw error; forgetSite(site.id); return "unknown-site"; }
  }
  warnFull(site.id);
  missed(site, hit, headers, now);
  return "site-full";
}
/** Too much came at once, and a page sends nothing a second time. So the reports say on which day something is missing. */
function missed(site: Site, hit: BrowserHit, headers: Headers, now: Date) {
  const seen = judge(site, hit, headers);
  if (typeof seen === "object" && isEvent(seen.name) && !unwanted(site, hit, seen.hostname, headers)) countUsage(site.workspace_id, now, { slowed: 1 });
}

/** Why the site does not want to know of it, by its surface route rules or the exclusion lists in its settings. */
const unwanted = (site: Site, hit: BrowserHit, hostname: string, headers: Headers) => {
  const path = scrubPath(hit.u!);
  return whyOutsideRoute(site.route_rules, { path, hostname }) ?? whyLeftOut(site.left_out, { path, hostname, address: clientIp(headers), country: () => countryOf(hit, headers) });
};
const countryOf = (hit: BrowserHit, headers: Headers) => placeFor(headers, clientIp(headers)).country ?? countryOfZone(typeof hit.tz === "string" ? hit.tz : undefined);

/** What is called how and happened where, or why it is nothing worth storing. */
function judge(site: Site, hit: BrowserHit, headers: Headers): { name: string; hostname: string } | Exclude<HitResult, "ok"> {
  if (isBot(headers.get("user-agent") || "")) return "bot";
  const name = cleanName(hit.n), hostname = hostOf(hit.u);
  return !name || !hostname ? "invalid" : hostAllowed(site, hostname) ? { name, hostname } : "host";
}

/**
 * Whether a hit is left out: its workspace takes in nothing any more, or one address sends a lot while the month is beyond
 * its plan. The script gets its usual answer all the same, or everybody could read on the page of a customer how that
 * customer stands.
 */
async function leftOut(site: Site, name: string, address: string, now: Date): Promise<boolean> {
  const count = (amount: Amount) => { if (isEvent(name)) countUsage(site.workspace_id, now, amount); return true; };
  if (await refusal(site, "browser", now)) return count({ refused: 1 });
  return name !== "$ping" && (await overPlan(site, now)) && !limits.overPlan.allow(`${site.id} ${addressGroup(address)}`) && count({ slowed: 1 });
}

/** `patient` is given by whoever can wait for a database that is away. */
export async function recordBrowserHit(site: Site, hit: BrowserHit, headers: Headers, now = new Date(), patient: Patience = once): Promise<HitResult> {
  const seen = judge(site, hit, headers);
  if (seen === "host") void signal(site.id, "host", hostOf(hit.u)!, now.getTime());
  if (typeof seen === "string") return seen;
  const { name, hostname } = seen, ua = headers.get("user-agent") || "", address = clientIp(headers);
  // The script gets its usual answer, because nobody on the page has to know what its owner leaves out.
  const why = unwanted(site, hit, hostname, headers);
  if (why) { if (isEvent(name)) countLeftOut(site.id, why, now); return "ok"; }
  if (hosted() && (await patient(() => leftOut(site, name, address, now)))) return "ok";

  const guard = site.privacy_guard;
  const path = scrubPath(hit.u!);
  const { props } = cleanProps(hit.p, guard);
  const sentUser = cleanId(hit.uid, guard).id, sentAccount = cleanId(hit.aid, guard).id;
  // Whoever tries again has to know later whether it is stored already.
  const dedupe = typeof hit.k === "string" && /^[A-Za-z0-9-]{8,40}$/.test(hit.k) ? `b:${hit.k}` : patient === once ? null : `b:${randomUUID()}`;
  const persistent = lastingId(hit.vid), daily = persistent && hit.vn !== 1 ? null : await patient(() => visitorIds(site.id, address, ua, now.getTime()));
  if (daily && !LOCAL.test(hostname)) noteAddress(address, daily.today, now.getTime());
  const visitorId = persistent ?? daily!.today;
  // The same visit can stand under another id: yesterday's just after midnight, or today's when the visitor just agreed to a lasting one.
  const known = [visitorId, ...(daily ? [daily.today, daily.yesterday] : [])].filter(Boolean);
  const referrerHost = hostOf(hit.r);
  // A link between two of your own hostnames is not a referral, and campaign tags on such a link say nothing about where the visitor came from.
  const internal = !!referrerHost && (referrerHost === hostname || (site.hostnames.length > 0 && hostAllowed(site, referrerHost)));
  const outside = referrerHost && !internal && !passedThrough(referrerHost) ? referrerHost : null;
  const given = internal ? {} as BrowserHit : hit;
  const clickId = markOf(given.ci);
  const clickIds = site.keep_click_ids && persistent ? cleanClickIds(given.cid) : null;
  // The mark of an ad says who sent the visitor, also when nobody wrote a source on the link.
  const utm = { source: cleanCampaign(given.us) ?? (clickId ? MARKS[clickId].source : null), medium: cleanCampaign(given.um), content: cleanCampaign(given.ut), term: cleanCampaign(given.ux) };
  const place = placeFor(headers, address), country = place.country ?? countryOfZone(typeof hit.tz === "string" ? hit.tz : undefined);
  const { os, browser, device } = parseUa(ua, typeof hit.w === "number" ? hit.w : undefined);

  await patient(again => storing(site, async db => {
    const gone = await goneAmong(db, site.id, { account: [sentAccount], user: [sentUser] });
    // Someone from an erased account who is still signed in is counted like any stranger.
    const userId = gone("account", sentAccount) || gone("user", sentUser) ? null : sentUser;
    const accountId = gone("account", sentAccount) ? null : sentAccount ?? (userId ? (await db.query("select account_id from frondsight.users where site_id = $1 and id = $2", [site.id, userId])).rows[0]?.account_id ?? null : null);
    if (name === "$identify" && !userId && !accountId) return;
    const campaign = await campaignOf(db, site.id, cleanCampaign(given.uc), cleanCampaignId(given.ui));
    const autoChannel = classify({ referrerHost: outside, source: utm.source, medium: utm.medium, campaign: campaign.name, clickId });
    const channel = ruleFor(site.channel_rules, { utm_source: utm.source, utm_medium: utm.medium, utm_campaign: campaign.name, referrer_host: outside, landing_path: path }) ?? autoChannel;

    // Two beacons from one page can arrive together; without the lock each would open a session.
    await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`${site.id}:${visitorId}`]);
    const running = (await db.query(
      `select id, visitor_id, user_id, account_id, utm_source, utm_medium, utm_campaign, click_id from frondsight.sessions
       where site_id = $1 and visitor_id = any($2) and last_at > $3::timestamptz - interval '${SESSION_GAP}' and started_at <= $3 order by last_at desc limit 1`,
      [site.id, known, now])).rows[0];
    const otherPerson = running && ((accountId && running.account_id && running.account_id !== accountId) || (userId && running.user_id && running.user_id !== userId));
    // Clicking a newsletter or an ad in the middle of a visit starts a new one, or that click would never be credited.
    const otherCampaign = running && name === "$pageview" && ([[utm.source, running.utm_source], [utm.medium, running.utm_medium], [campaign.name, running.utm_campaign], [clickId, running.click_id]].some(([now, before]) => now && now !== before));
    const session = otherPerson || otherCampaign ? undefined : running, sessionId = session?.id ?? randomUUID();

    // The event comes first, because its key says whether the same beacon was here before. Then everything about it was stored with the first one.
    if (isEvent(name) && name !== LEAD && !(await insertEvent(db, {
      siteId: site.id, ts: now, name, source: "browser", visitorId, sessionId, userId, accountId, path, hostname, channel: session ? null : channel, country, device, props, dedupe,
    }))) { if (again) await tallyStored(db, site.id, dedupe!, now); return; }

    if (session && session.visitor_id !== visitorId) {
      // The visit moves to the new id, so it stays one visit and one visitor from here on.
      await db.query("update frondsight.sessions set visitor_id = $3 where site_id = $1 and id = $2", [site.id, session.id, visitorId]);
      for (const table of ["events", "leads"]) await db.query(`update frondsight.${table} set visitor_id = $3 where site_id = $1 and session_id = $2 and visitor_id is distinct from $3`, [site.id, session.id, visitorId]);
    }
    if (name === "$ping") {
      // Time on the last page. It never opens a session of its own.
      if (session) await db.query("update frondsight.sessions set last_at = greatest(last_at, $3) where site_id = $1 and id = $2", [site.id, session.id, now]);
      return;
    }

    const isPage = name === "$pageview", isIdentify = name === "$identify";
    const clickJson = clickIds ? JSON.stringify(clickIds) : null;
    if (!session) {
      await db.query(
        `insert into frondsight.sessions (id, site_id, visitor_id, user_id, account_id, started_at, last_at, pageviews, custom_events, entry_path, exit_path, channel, referrer_host,
           utm_source, utm_medium, utm_campaign, utm_content, utm_term, country, device, browser, os, auto_channel, click_id, campaign_id, auto_campaign, hostname, region, city, lat, lon, click_ids)
         values ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30::jsonb)`,
        [sessionId, site.id, visitorId, userId, accountId, now, isPage ? 1 : 0, isPage || isIdentify ? 0 : 1, path, channel, outside, utm.source, utm.medium, campaign.name, utm.content, utm.term, country, device, browser, os, autoChannel, clickId, campaign.id, campaign.auto, hostname, place.region, place.city, place.lat, place.lon, clickJson]);
      if (isIdentify) tallyRoom(db, VISIT, true);
    } else {
      await db.query(
        `update frondsight.sessions set last_at = greatest(last_at, $3), pageviews = pageviews + $4, custom_events = custom_events + $5, exit_path = $6,
           user_id = coalesce(user_id, $7), account_id = coalesce(account_id, $8),
           click_ids = case when $9::jsonb is null then click_ids else coalesce(click_ids, '{}'::jsonb) || $9::jsonb end where site_id = $1 and id = $2`,
        [site.id, session.id, now, isPage ? 1 : 0, isPage || isIdentify ? 0 : 1, path, userId, accountId, clickJson]);
    }

    if (name === LEAD) await savePageLead(db, site.id, { at: now, props, visitorId, sessionId, userId: userId ?? session?.user_id ?? null, accountId: accountId ?? session?.account_id ?? null, path, hostname }, again);

    if (userId || accountId) {
      const accountProps = isIdentify ? props : {};
      if (accountId) await touchAccount(db, site.id, { id: accountId, first: now, props: accountProps, trusted: false });
      if (userId) await touchUser(db, site.id, { id: userId, accountId, first: now, trusted: false });
      if (!session?.account_id || !session.user_id) await claimVisits(db, site.id, { sessionId, visitorId }, userId, accountId);
    }
    if (accountId && name === site.signup_event) await markCreated(db, site.id, accountId, now);
    if (accountId && (!session?.account_id || name === site.signup_event)) await attributeAccounts(db, site.id, accountId);
  }));
  return "ok";
}

export interface ServerEvent {
  event?: unknown; timestamp?: unknown; accountId?: unknown; userId?: unknown; props?: unknown; revenue?: unknown; currency?: unknown; id?: unknown; path?: unknown; visit?: unknown;
}

export interface ServerResult { accepted: number; duplicates: number; erased: number; errors: { index: number; message: string }[]; droppedProps: string[]; /** Only there when something had no room: why, and the way out. */ refused?: string }

export async function recordServerEvents(site: Site, events: ServerEvent[], now = new Date()): Promise<ServerResult> {
  const result: ServerResult = { accepted: 0, duplicates: 0, erased: 0, errors: [], droppedProps: [] };
  const dropped = new Set<string>();
  const checked: (StoredEvent & { visit: string | null; index: number })[] = [];
  const maxMonths = hosted() ? (await standing(site.workspace_id)).history : null;
  events.forEach((input, index) => {
    const fail = (message: string) => { result.errors.push({ index, message }); };
    if (!input || typeof input !== "object" || Array.isArray(input)) return fail("Each event must be an object.");
    const name = cleanName(input.event);
    if (!name || name.startsWith("$")) return fail("event is required and cannot start with $.");
    const ts = input.timestamp === undefined || input.timestamp === null ? now : readTime(input.timestamp, now);
    if (typeof ts === "string") return fail(`timestamp ${ts}.`);
    const account = cleanId(input.accountId, site.privacy_guard), user = cleanId(input.userId, site.privacy_guard);
    if (account.rejected) return fail("accountId looks like personal data or is too long. Send your own internal id.");
    if (user.rejected) return fail("userId looks like personal data or is too long. Send your own internal id.");
    if (!account.id && !user.id) return fail("Send accountId, userId or both.");
    let revenue: number | null = null, currency: string | null = null;
    if (input.revenue !== undefined && input.revenue !== null) {
      const amount = input.revenue;
      if (typeof amount !== "number" && !(typeof amount === "string" && /^-?\d{1,15}(\.\d+)?$/.test(amount.trim()))) return fail("revenue is not a number. Send 1499.5, not a text with a currency in it.");
      revenue = Number(amount);
      if (!Number.isFinite(revenue) || Math.abs(revenue) >= 1e12) return fail("revenue is too large.");
      if (input.currency !== undefined && input.currency !== null && typeof input.currency !== "string") return fail("currency must be a three letter code.");
      currency = (input.currency || site.currency).toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) return fail("currency must be a three letter code.");
    }
    if (tooOld(site, { ts, name, revenue }, now, maxMonths)) return fail("timestamp is older than this site keeps events. An admin can keep them for longer under Settings, Site.");
    const given = input.id;
    if (given !== undefined && given !== null && typeof given !== "string" && typeof given !== "number") return fail("id must be text or a number.");
    const { props, dropped: left } = cleanProps(input.props, site.privacy_guard);
    left.forEach(key => dropped.add(key));
    checked.push({
      index, siteId: site.id, ts, name, source: "server", accountId: account.id, userId: user.id, props, revenue, currency, visit: visitKey(input.visit),
      path: typeof input.path === "string" ? scrubPath(input.path) : null,
      dedupe: given !== undefined && given !== null && given !== "" ? `s:${dedupeId(String(given))}` : null,
    });
  });

  const full = await refusals(site, "key", checked, event => event.ts), stopped = [...full.values()].find(no => no.reason !== "full");
  // Nothing is looked up for a workspace that has stopped, because a server that was forgotten goes on sending for years.
  if (stopped) { for (const event of checked) countUsage(site.workspace_id, event.ts, { refused: 1 }); return { ...result, refused: stopped.text }; }
  if (checked.length) Object.assign(result, await storing(site, async db => {
    let accepted = 0, duplicates = 0, erased = 0;
    const gone = await goneAmong(db, site.id, { account: checked.map(event => event.accountId), user: checked.map(event => event.userId) });
    const lonely = checked.filter(event => !event.accountId && event.userId).map(event => event.userId);
    const accountOf = new Map(lonely.length ? (await db.query("select id, account_id from frondsight.users where site_id = $1 and id = any($2)", [site.id, lonely])).rows.map(row => [row.id, row.account_id]) : []);
    const touches = new Touches(), created = new Map<string, Date>(), visits: [string, string, string | null][] = [];
    // What is stored already needs no room, such as when a server sends again because it never heard the answer.
    const refused: ServerResult["errors"] = [], ids = [...full.keys()].flatMap(event => event.dedupe ?? []), stored = new Set(ids.length ? (await db.query("select dedupe_key from frondsight.events where site_id = $1 and dedupe_key = any($2)", [site.id, ids])).rows.map(row => row.dedupe_key) : []);
    for (const event of checked) {
      const userId = gone("user", event.userId) ? null : event.userId ?? null, accountId = event.accountId ?? accountOf.get(userId) ?? null;
      if (gone("account", event.accountId) || (!userId && !accountId)) { erased++; continue; }
      const { kind, ...props } = event.props ?? {}, no = full.get(event), lead = event.name === LEAD && event.revenue === null;
      const saved = no && !(lead || stored.has(event.dedupe)) ? { added: false, missing: true }
        : lead ? await saveLead(db, site, { id: event.dedupe ?? null, source: "server", at: event.ts, kind: cleanName(kind), status: null, path: event.path ?? null, props, userId, accountId, visit: event.visit, attribution: null }, now, !!no) : { added: await insertEvent(db, { ...event, userId, accountId }) };
      if (saved.missing) { tally(db, event.ts, { refused: 1 }); refused.push({ index: event.index, message: no!.text }); continue; }
      if (!saved.added) { duplicates++; continue; }
      accepted++;
      if (event.visit && accountId) visits.push([event.visit, accountId, userId]);
      touches.add(accountId, userId, event.ts);
      if (accountId && event.name === site.signup_event) { const known = created.get(accountId); created.set(accountId, known && known < event.ts ? known : event.ts); }
    }
    await touches.save(db, site.id);
    for (const [accountId, at] of created) { await markCreated(db, site.id, accountId, at); await attributeAccounts(db, site.id, accountId); }
    for (const visit of visits) await linkVisit(db, site.id, ...visit);
    return { accepted, duplicates, erased, ...(refused.length ? { errors: inOrder(result.errors, refused), refused: refused[0].message } : {}) };
  }));
  result.droppedProps = [...dropped];
  return result;
}

export interface IdentifyInput { accountId?: unknown; userId?: unknown; accountProps?: unknown; userProps?: unknown; accountCreatedAt?: unknown; attribution?: unknown; visit?: unknown }

/** Sets properties such as plan or vertical, without counting as activity. */
export async function recordIdentify(site: Site, input: IdentifyInput, now = new Date()): Promise<{ error?: string; droppedProps: string[]; /** Nothing is wrong with the message, but there is no room. */ refused?: boolean }> {
  const account = cleanId(input.accountId, site.privacy_guard), user = cleanId(input.userId, site.privacy_guard);
  if (account.rejected || user.rejected) return { error: "An id looks like personal data or is too long. Send your own internal id.", droppedProps: [] };
  if (!account.id && !user.id) return { error: "Send accountId, userId or both.", droppedProps: [] };
  const a = cleanProps(input.accountProps, site.privacy_guard), u = cleanProps(input.userProps, site.privacy_guard);
  const createdAt = input.accountCreatedAt ? readTime(input.accountCreatedAt, now) : null;
  if (typeof createdAt === "string") return { error: `accountCreatedAt ${createdAt}.`, droppedProps: [] };
  const no = await refusal(site, "key", now);
  if (no) return { error: no.text, droppedProps: [], refused: true };
  await storing(site, async db => {
    const gone = await goneAmong(db, site.id, { account: [account.id], user: [user.id] });
    if (gone("account", account.id)) return;
    if (account.id) {
      await touchAccount(db, site.id, { id: account.id, props: a.props, createdAt, trusted: true });
      if (input.attribution && typeof input.attribution === "object") await setAttribution(db, site, account.id, input.attribution as Attribution, "api");
      else if (createdAt) await attributeAccounts(db, site.id, account.id);
    }
    const userId = gone("user", user.id) ? null : user.id, visit = visitKey(input.visit);
    if (userId) await touchUser(db, site.id, { id: userId, accountId: account.id, first: now, props: u.props, trusted: true });
    if (visit && account.id) await linkVisit(db, site.id, visit, account.id, userId);
  });
  return { droppedProps: [...new Set([...a.dropped, ...u.dropped])] };
}
