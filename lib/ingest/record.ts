import { randomUUID } from "node:crypto";
import { sql, tx, type Queryable } from "../core/db.ts";
import { sha256 } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";
import { notExcluded } from "../query/filters.ts";
import { MARKS, markOf } from "../links.ts";
import { campaignOf, cleanCampaignId } from "./campaign.ts";
import { channelNamed, classify, passedThrough, ruleFor } from "./channel.ts";
import { countryFromHeaders, countryFromZone, clientIp, isBot, parseUa } from "./client.ts";
import { goneAmong } from "./erase.ts";
import { attributeAccounts, markCreated, touchAccount, Touches, touchUser, visitorIds } from "./identity.ts";
import { cleanCampaign, cleanId, cleanName, cleanProps, cleanTag, hostOf, looksPersonal, scrubPath, type Props } from "./privacy.ts";
import { noteAddress } from "./shared.ts";
import { signal } from "./signals.ts";
import { claimVisits, linkVisit, visitKey } from "./visit.ts";

const SESSION_GAP = "30 minutes";

/** The short keys keep the beacon small. The tracker is the only thing that sends them. */
export interface BrowserHit {
  s?: string; n?: string; u?: string; r?: string; p?: unknown; uid?: unknown; aid?: unknown; vid?: unknown; tz?: string; w?: number; k?: string;
  us?: string; um?: string; uc?: string; ut?: string; ux?: string;
  /** The name of an ad platform's mark, and the campaign's number. */
  ci?: string; ui?: string;
  /** 1 on the page where the visitor just agreed to a lasting id. */
  vn?: number;
}

export type HitResult = "ok" | "bot" | "host" | "invalid";

/** The script is quiet on these unless its tag says data-local, so a visit from one is somebody trying it out. */
const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|[^/]+\.(local|localhost|test))$/;
const listed = (site: Site, host: string) => site.hostnames.length === 0 || site.hostnames.some(entry => host === entry || host.endsWith(`.${entry}`));
const hostAllowed = (site: Site, host: string) => listed(site, host) || LOCAL.test(host);

export async function recordBrowserHit(site: Site, hit: BrowserHit, headers: Headers, now = new Date()): Promise<HitResult> {
  const ua = headers.get("user-agent") || "";
  if (isBot(ua)) return "bot";
  const name = cleanName(hit.n);
  const hostname = hostOf(hit.u);
  if (!name || !hostname) return "invalid";
  if (!hostAllowed(site, hostname)) { void signal(site.id, "host", hostname, now.getTime()); return "host"; }

  const guard = site.privacy_guard;
  const path = scrubPath(hit.u!);
  const { props } = cleanProps(hit.p, guard);
  const sentUser = cleanId(hit.uid, guard).id, sentAccount = cleanId(hit.aid, guard).id;
  const persistent = typeof hit.vid === "string" && /^[A-Za-z0-9-]{16,40}$/.test(hit.vid) ? `p${hit.vid}` : null;
  const address = clientIp(headers), daily = persistent && hit.vn !== 1 ? null : await visitorIds(site.id, address, ua, now.getTime());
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
  // The mark of an ad says who sent the visitor, also when nobody wrote a source on the link.
  const utm = { source: cleanCampaign(given.us) ?? (clickId ? MARKS[clickId].source : null), medium: cleanCampaign(given.um), content: cleanCampaign(given.ut), term: cleanCampaign(given.ux) };
  const country = countryFromHeaders(headers) ?? countryFromZone(typeof hit.tz === "string" ? hit.tz : undefined);
  const { os, browser, device } = parseUa(ua, typeof hit.w === "number" ? hit.w : undefined);

  await tx(async db => {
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
    const session = otherPerson || otherCampaign ? undefined : running;

    if (session && session.visitor_id !== visitorId) {
      // The visit moves to the new id, so it stays one visit and one visitor from here on.
      await db.query("update frondsight.sessions set visitor_id = $2 where id = $1", [session.id, visitorId]);
      await db.query("update frondsight.events set visitor_id = $2 where session_id = $1", [session.id, visitorId]);
    }
    if (name === "$ping") {
      // Time on the last page. It never opens a session of its own.
      if (session) await db.query("update frondsight.sessions set last_at = greatest(last_at, $2) where id = $1", [session.id, now]);
      return;
    }

    const isPage = name === "$pageview", isIdentify = name === "$identify";
    const sessionId = session?.id ?? randomUUID();
    if (!session) {
      await db.query(
        `insert into frondsight.sessions (id, site_id, visitor_id, user_id, account_id, started_at, last_at, pageviews, custom_events, entry_path, exit_path, channel, referrer_host,
           utm_source, utm_medium, utm_campaign, utm_content, utm_term, country, device, browser, os, auto_channel, click_id, campaign_id, auto_campaign)
         values ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)`,
        [sessionId, site.id, visitorId, userId, accountId, now, isPage ? 1 : 0, isPage || isIdentify ? 0 : 1, path, channel, outside, utm.source, utm.medium, campaign.name, utm.content, utm.term, country, device, browser, os, autoChannel, clickId, campaign.id, campaign.auto]);
    } else {
      await db.query(
        `update frondsight.sessions set last_at = greatest(last_at, $2), pageviews = pageviews + $3, custom_events = custom_events + $4, exit_path = $5,
           user_id = coalesce(user_id, $6), account_id = coalesce(account_id, $7) where id = $1`,
        [session.id, now, isPage ? 1 : 0, isPage || isIdentify ? 0 : 1, path, userId, accountId]);
    }

    if (!isIdentify) await insertEvent(db, {
      siteId: site.id, ts: now, name, source: "browser", visitorId, sessionId, userId, accountId, path, hostname, channel: null, country, device, props,
      dedupe: typeof hit.k === "string" && /^[A-Za-z0-9-]{8,40}$/.test(hit.k) ? `b:${hit.k}` : null,
    });

    if (userId || accountId) {
      const accountProps = isIdentify ? props : {};
      if (accountId) await touchAccount(db, site.id, { id: accountId, first: now, props: accountProps, trusted: false });
      if (userId) await touchUser(db, site.id, { id: userId, accountId, first: now, trusted: false });
      if (!session?.account_id || !session.user_id) await claimVisits(db, site.id, { sessionId, visitorId }, userId, accountId);
    }
    if (accountId && name === site.signup_event) await markCreated(db, site.id, accountId, now);
    if (accountId && (!session?.account_id || name === site.signup_event)) await attributeAccounts(db, site.id, accountId);
  });
  return "ok";
}

export interface StoredEvent {
  siteId: string; ts: Date; name: string; source: "browser" | "server" | "sync" | "stripe"; visitorId?: string | null; sessionId?: string | null;
  userId?: string | null; accountId?: string | null; path?: string | null; hostname?: string | null; channel?: string | null; country?: string | null; device?: string | null;
  props?: Props; revenue?: number | null; currency?: string | null; dedupe?: string | null;
}

const REPLACE = `update set ts = excluded.ts, name = excluded.name, props = excluded.props, revenue = excluded.revenue, currency = excluded.currency, account_id = coalesce(excluded.account_id, events.account_id)
     where (events.ts, events.name, events.props, events.revenue, events.currency, events.account_id) is distinct from (excluded.ts, excluded.name, excluded.props, excluded.revenue, excluded.currency, coalesce(excluded.account_id, events.account_id))`;

/** Channel is copied from the session, so a breakdown never needs a join. `replace` is for a better record of the same thing. */
export async function insertEvent(db: Queryable, event: StoredEvent, replace = false): Promise<boolean> {
  const result = await db.query(
    `insert into frondsight.events (site_id, ts, name, source, visitor_id, session_id, user_id, account_id, path, hostname, channel, country, device, props, revenue, currency, dedupe_key)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,coalesce($11, (select channel from frondsight.sessions where id = $6)),$12,$13,$14,$15,$16,$17)
     on conflict (site_id, dedupe_key) where dedupe_key is not null do ${replace ? REPLACE : "nothing"}`,
    [event.siteId, event.ts, event.name, event.source, event.visitorId ?? null, event.sessionId ?? null, event.userId ?? null, event.accountId ?? null, event.path ?? null,
      event.hostname ?? null, event.channel ?? null, event.country ?? null, event.device ?? null, event.props ?? {}, event.revenue ?? null, event.currency ?? null, event.dedupe ?? null]);
  return (result.rowCount ?? 0) > 0;
}

export interface ServerEvent {
  event?: unknown; timestamp?: unknown; accountId?: unknown; userId?: unknown; props?: unknown; revenue?: unknown; currency?: unknown; id?: unknown; path?: unknown; visit?: unknown;
}

export interface ServerResult { accepted: number; duplicates: number; erased: number; errors: { index: number; message: string }[]; droppedProps: string[] }

const OLDEST = Date.UTC(2000, 0, 1);
/** Reads a time the way people send it: ISO text, or a number in seconds or in milliseconds. */
export function readTime(value: unknown, now: Date): Date | string {
  const number = typeof value === "number" ? value : typeof value === "string" && /^\d{10,13}(\.\d+)?$/.test(value.trim()) ? Number(value) : null;
  if (number === null && typeof value !== "string") return "is not a date";
  // Seconds have ten digits until the year 2286, and milliseconds have had more than eleven since 1973.
  const at = number === null ? new Date((value as string).slice(0, 60)) : new Date(number >= 1e9 && number < 1e11 ? number * 1000 : number);
  if (Number.isNaN(at.getTime())) return "is not a date";
  if (at.getTime() < OLDEST) return "is before the year 2000. Send ISO 8601 text, or a number in seconds or milliseconds";
  if (at.getTime() > now.getTime() + 10 * 60_000) return "is in the future";
  return at;
}

/** Any id that is safe to keep. A long one, or one that names a person, is replaced by its hash and still tells doubles apart. */
export const dedupeId = (id: string) => (id.length > 120 || /[\p{Cc}]/u.test(id) || looksPersonal(id, true) ? sha256(id) : id);

export async function recordServerEvents(site: Site, events: ServerEvent[], now = new Date()): Promise<ServerResult> {
  const result: ServerResult = { accepted: 0, duplicates: 0, erased: 0, errors: [], droppedProps: [] };
  const dropped = new Set<string>();
  const checked: (StoredEvent & { visit: string | null })[] = [];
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
    const given = input.id;
    if (given !== undefined && given !== null && typeof given !== "string" && typeof given !== "number") return fail("id must be text or a number.");
    const { props, dropped: left } = cleanProps(input.props, site.privacy_guard);
    left.forEach(key => dropped.add(key));
    checked.push({
      siteId: site.id, ts, name, source: "server", accountId: account.id, userId: user.id, props, revenue, currency, visit: visitKey(input.visit),
      path: typeof input.path === "string" ? scrubPath(input.path) : null,
      dedupe: given !== undefined && given !== null && given !== "" ? `s:${dedupeId(String(given))}` : null,
    });
  });

  if (checked.length) Object.assign(result, await tx(async db => {
    let accepted = 0, duplicates = 0, erased = 0;
    const gone = await goneAmong(db, site.id, { account: checked.map(event => event.accountId), user: checked.map(event => event.userId) });
    const lonely = checked.filter(event => !event.accountId && event.userId).map(event => event.userId);
    const accountOf = new Map(lonely.length ? (await db.query("select id, account_id from frondsight.users where site_id = $1 and id = any($2)", [site.id, lonely])).rows.map(row => [row.id, row.account_id]) : []);
    const touches = new Touches(), created = new Map<string, Date>(), visits: [string, string, string | null][] = [];
    for (const event of checked) {
      const userId = gone("user", event.userId) ? null : event.userId ?? null, accountId = event.accountId ?? accountOf.get(userId) ?? null;
      if (gone("account", event.accountId) || (!userId && !accountId)) { erased++; continue; }
      if (!(await insertEvent(db, { ...event, userId, accountId }))) { duplicates++; continue; }
      accepted++;
      if (event.visit && accountId) visits.push([event.visit, accountId, userId]);
      touches.add(accountId, userId, event.ts);
      if (accountId && event.name === site.signup_event) { const known = created.get(accountId); created.set(accountId, known && known < event.ts ? known : event.ts); }
    }
    await touches.save(db, site.id);
    for (const [accountId, at] of created) { await markCreated(db, site.id, accountId, at); await attributeAccounts(db, site.id, accountId); }
    for (const visit of visits) await linkVisit(db, site.id, ...visit);
    return { accepted, duplicates, erased };
  }));
  result.droppedProps = [...dropped];
  return result;
}

export interface IdentifyInput { accountId?: unknown; userId?: unknown; accountProps?: unknown; userProps?: unknown; accountCreatedAt?: unknown; attribution?: unknown; visit?: unknown }

/** Sets properties such as plan or vertical, without counting as activity. */
export async function recordIdentify(site: Site, input: IdentifyInput, now = new Date()): Promise<{ error?: string; droppedProps: string[] }> {
  const account = cleanId(input.accountId, site.privacy_guard), user = cleanId(input.userId, site.privacy_guard);
  if (account.rejected || user.rejected) return { error: "An id looks like personal data or is too long. Send your own internal id.", droppedProps: [] };
  if (!account.id && !user.id) return { error: "Send accountId, userId or both.", droppedProps: [] };
  const a = cleanProps(input.accountProps, site.privacy_guard), u = cleanProps(input.userProps, site.privacy_guard);
  const createdAt = input.accountCreatedAt ? readTime(input.accountCreatedAt, now) : null;
  if (typeof createdAt === "string") return { error: `accountCreatedAt ${createdAt}.`, droppedProps: [] };
  await tx(async db => {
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

export interface Attribution { utm_source?: unknown; utm_medium?: unknown; utm_campaign?: unknown; utm_content?: unknown; utm_term?: unknown; referrer?: unknown; landing_path?: unknown; channel?: unknown }

/** Attribution your own signup recorded is better evidence than a cookieless visit, so it replaces one. */
export async function setAttribution(db: Queryable, site: Site, accountId: string, input: Attribution, by: string) {
  const source = cleanCampaign(input.utm_source), medium = cleanCampaign(input.utm_medium), content = cleanCampaign(input.utm_content), term = cleanCampaign(input.utm_term);
  const { name: campaign, id: campaignId, auto: number } = await campaignOf(db, site.id, cleanCampaign(input.utm_campaign), null);
  const given = typeof input.referrer === "string" ? hostOf(input.referrer.includes("://") ? input.referrer : `https://${input.referrer}`) : null;
  const referrer = given && !passedThrough(given) && !(site.hostnames.length > 0 && hostAllowed(site, given)) ? given : null;
  const named = channelNamed(cleanTag(input.channel), site.channel_rules), landing = typeof input.landing_path === "string" ? scrubPath(input.landing_path) : null;
  // A signup record with nothing in it is not proof of a direct visit. Leave the account as unknown.
  if (!named && !source && !medium && !campaign && !referrer) return;
  const auto = named ?? classify({ referrerHost: referrer, source, medium, campaign });
  const channel = ruleFor(site.channel_rules, { utm_source: source, utm_medium: medium, utm_campaign: campaign, referrer_host: referrer, landing_path: landing }) ?? auto;
  await db.query(
    `update frondsight.accounts set channel = $3, auto_channel = $4, referrer_host = $5, utm_source = $6, utm_medium = $7, utm_campaign = $8, utm_content = $9, utm_term = $10, landing_path = $11, attributed_by = $12, campaign_id = $13
     where site_id = $1 and id = $2 and (channel, auto_channel, referrer_host, utm_source, utm_medium, utm_campaign, utm_content, utm_term, landing_path, attributed_by, campaign_id) is distinct from ($3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [site.id, accountId, channel, auto, referrer, source, medium, campaign, content, term, landing, by, number ? campaignId : null]);
}
