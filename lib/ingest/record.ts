import { randomUUID } from "node:crypto";
import { sql, tx, type Queryable } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { classify } from "./channel.ts";
import { countryFromHeaders, countryFromZone, clientIp, isBot, parseUa } from "./client.ts";
import { attributeAccounts, touchAccount, touchUser, visitorIds } from "./identity.ts";
import { cleanId, cleanName, cleanProps, cleanTag, hostOf, scrubPath, type Props } from "./privacy.ts";

const SESSION_GAP = "30 minutes";

/** The short keys keep the beacon small. The tracker is the only thing that sends them. */
export interface BrowserHit {
  s?: string; n?: string; u?: string; r?: string; p?: unknown; uid?: unknown; aid?: unknown; vid?: unknown; tz?: string; w?: number; k?: string;
  us?: string; um?: string; uc?: string; ut?: string; ux?: string; ci?: string;
}

export type HitResult = "ok" | "bot" | "host" | "invalid";

const hostAllowed = (site: Site, host: string) => site.hostnames.length === 0 || site.hostnames.some(entry => host === entry || host.endsWith(`.${entry}`));

export async function recordBrowserHit(site: Site, hit: BrowserHit, headers: Headers, now = new Date()): Promise<HitResult> {
  const ua = headers.get("user-agent") || "";
  if (isBot(ua)) return "bot";
  const name = cleanName(hit.n);
  const hostname = hostOf(hit.u);
  if (!name || !hostname) return "invalid";
  if (!hostAllowed(site, hostname)) return "host";

  const guard = site.privacy_guard;
  const path = scrubPath(hit.u!);
  const { props } = cleanProps(hit.p, guard);
  const userId = cleanId(hit.uid, guard).id, accountId = cleanId(hit.aid, guard).id;
  const persistent = typeof hit.vid === "string" && /^[A-Za-z0-9-]{16,40}$/.test(hit.vid) ? `p${hit.vid}` : null;
  const ids = persistent ? { today: persistent, yesterday: null } : await visitorIds(site.id, clientIp(headers), ua, now.getTime());
  const referrerHost = hostOf(hit.r);
  // A link between two of your own hostnames is not a referral.
  const outside = referrerHost && referrerHost !== hostname && !(site.hostnames.length > 0 && hostAllowed(site, referrerHost)) ? referrerHost : null;
  const utm = { source: cleanTag(hit.us), medium: cleanTag(hit.um), campaign: cleanTag(hit.uc), content: cleanTag(hit.ut), term: cleanTag(hit.ux) };
  const channel = classify({ referrerHost: outside, source: utm.source, medium: utm.medium, campaign: utm.campaign, clickId: hit.ci });
  const country = countryFromHeaders(headers) ?? countryFromZone(typeof hit.tz === "string" ? hit.tz : undefined);
  const { os, browser, device } = parseUa(ua, typeof hit.w === "number" ? hit.w : undefined);

  await tx(async db => {
    // Two beacons from one page can arrive together; without the lock each would open a session.
    await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`${site.id}:${ids.today}`]);
    const running = (await db.query(
      `select id, visitor_id, user_id, account_id from frondsight.sessions
       where site_id = $1 and visitor_id = any($2) and last_at > $3::timestamptz - interval '${SESSION_GAP}' and started_at <= $3 order by last_at desc limit 1`,
      [site.id, [ids.today, ids.yesterday].filter(Boolean), now])).rows[0];
    const otherPerson = running && ((accountId && running.account_id && running.account_id !== accountId) || (userId && running.user_id && running.user_id !== userId));
    const session = otherPerson ? undefined : running;

    if (name === "$ping") {
      // Time on the last page. It never opens a session of its own.
      if (session) await db.query("update frondsight.sessions set last_at = greatest(last_at, $2) where id = $1", [session.id, now]);
      return;
    }

    const isPage = name === "$pageview", isIdentify = name === "$identify";
    const visitorId = ids.today;
    if (session && session.visitor_id !== visitorId) {
      // The visit crossed midnight. It moves to today's id, so it stays one visit and one visitor from here on.
      await db.query("update frondsight.sessions set visitor_id = $2 where id = $1", [session.id, visitorId]);
      await db.query("update frondsight.events set visitor_id = $2 where session_id = $1", [session.id, visitorId]);
    }
    const sessionId = session?.id ?? randomUUID();
    if (!session) {
      await db.query(
        `insert into frondsight.sessions (id, site_id, visitor_id, user_id, account_id, started_at, last_at, pageviews, custom_events, entry_path, exit_path, channel, referrer_host,
           utm_source, utm_medium, utm_campaign, utm_content, utm_term, country, device, browser, os)
         values ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
        [sessionId, site.id, visitorId, userId, accountId, now, isPage ? 1 : 0, isPage || isIdentify ? 0 : 1, path, channel, outside, utm.source, utm.medium, utm.campaign, utm.content, utm.term, country, device, browser, os]);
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
      if (accountId) await touchAccount(db, site.id, { id: accountId, ts: now, props: accountProps });
      if (userId) await touchUser(db, site.id, userId, accountId, now);
      // What the same person did before signing in belongs to them. A daily id can be shared by two people on one network,
      // so only this visit is linked; an id that the person agreed to keep links every visit.
      const scope = persistent ? "visitor_id = $4" : "session_id = $4";
      if (!session || !session.account_id || !session.user_id)
        await db.query(`update frondsight.events set user_id = coalesce(user_id, $2), account_id = coalesce(account_id, $3) where site_id = $1 and ${scope} and (account_id is null or user_id is null)`,
          [site.id, userId, accountId, persistent ? visitorId : sessionId]);
      if (persistent && accountId) await db.query(`update frondsight.sessions set account_id = $3, user_id = coalesce(user_id, $4) where site_id = $1 and visitor_id = $2 and account_id is null`, [site.id, visitorId, accountId, userId]);
    }
    if (accountId && name === site.signup_event) await markCreated(db, site.id, accountId, now);
    if (accountId && (!session?.account_id || name === site.signup_event)) await attributeAccounts(db, site.id, accountId);
  });
  return "ok";
}

const markCreated = (db: Queryable, siteId: string, accountId: string, at: Date) =>
  db.query("update frondsight.accounts set created_at = least(created_at, $3) where site_id = $1 and id = $2", [siteId, accountId, at]);

export interface StoredEvent {
  siteId: string; ts: Date; name: string; source: "browser" | "server" | "sync" | "stripe"; visitorId?: string | null; sessionId?: string | null;
  userId?: string | null; accountId?: string | null; path?: string | null; hostname?: string | null; channel?: string | null; country?: string | null; device?: string | null;
  props?: Props; revenue?: number | null; currency?: string | null; dedupe?: string | null;
}

/** Channel is copied from the session, so a breakdown never needs a join. */
export async function insertEvent(db: Queryable, event: StoredEvent): Promise<boolean> {
  const result = await db.query(
    `insert into frondsight.events (site_id, ts, name, source, visitor_id, session_id, user_id, account_id, path, hostname, channel, country, device, props, revenue, currency, dedupe_key)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,coalesce($11, (select channel from frondsight.sessions where id = $6)),$12,$13,$14,$15,$16,$17)
     on conflict (site_id, dedupe_key) where dedupe_key is not null do nothing`,
    [event.siteId, event.ts, event.name, event.source, event.visitorId ?? null, event.sessionId ?? null, event.userId ?? null, event.accountId ?? null, event.path ?? null,
      event.hostname ?? null, event.channel ?? null, event.country ?? null, event.device ?? null, event.props ?? {}, event.revenue ?? null, event.currency ?? null, event.dedupe ?? null]);
  return (result.rowCount ?? 0) > 0;
}

export interface ServerEvent {
  event?: unknown; timestamp?: unknown; accountId?: unknown; userId?: unknown; props?: unknown; revenue?: unknown; currency?: unknown; id?: unknown; path?: unknown;
}

export interface ServerResult { accepted: number; duplicates: number; errors: { index: number; message: string }[]; droppedProps: string[] }

export async function recordServerEvents(site: Site, events: ServerEvent[], now = new Date()): Promise<ServerResult> {
  const result: ServerResult = { accepted: 0, duplicates: 0, errors: [], droppedProps: [] };
  const dropped = new Set<string>();
  const ready: StoredEvent[] = [];
  events.forEach((input, index) => {
    const fail = (message: string) => { result.errors.push({ index, message }); };
    if (!input || typeof input !== "object") return fail("Each event must be an object.");
    const name = cleanName(input.event);
    if (!name || name.startsWith("$")) return fail("event is required and cannot start with $.");
    const ts = input.timestamp === undefined ? now : new Date(input.timestamp as string);
    if (Number.isNaN(ts.getTime())) return fail("timestamp is not a date.");
    if (ts.getTime() > now.getTime() + 10 * 60_000) return fail("timestamp is in the future.");
    const account = cleanId(input.accountId, site.privacy_guard), user = cleanId(input.userId, site.privacy_guard);
    if (account.rejected) return fail("accountId looks like personal data or is too long. Send your own internal id.");
    if (user.rejected) return fail("userId looks like personal data or is too long. Send your own internal id.");
    if (!account.id && !user.id) return fail("Send accountId, userId or both.");
    let revenue: number | null = null, currency: string | null = null;
    if (input.revenue !== undefined && input.revenue !== null) {
      revenue = Number(input.revenue);
      if (!Number.isFinite(revenue)) return fail("revenue is not a number.");
      currency = String(input.currency || site.currency).toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) return fail("currency must be a three letter code.");
    }
    const { props, dropped: left } = cleanProps(input.props, site.privacy_guard);
    left.forEach(key => dropped.add(key));
    ready.push({
      siteId: site.id, ts, name, source: "server", accountId: account.id, userId: user.id, props, revenue, currency,
      path: typeof input.path === "string" ? scrubPath(input.path) : null,
      dedupe: input.id !== undefined && input.id !== null ? `s:${String(input.id).slice(0, 120)}` : null,
    });
  });

  if (ready.length) await tx(async db => {
    for (const event of ready) {
      if (!event.accountId && event.userId) event.accountId = (await db.query("select account_id from frondsight.users where site_id = $1 and id = $2", [site.id, event.userId])).rows[0]?.account_id ?? null;
      if (!(await insertEvent(db, event))) { result.duplicates++; continue; }
      result.accepted++;
      if (event.accountId) await touchAccount(db, site.id, { id: event.accountId, ts: event.ts });
      if (event.userId) await touchUser(db, site.id, event.userId, event.accountId ?? null, event.ts);
      if (event.accountId && event.name === site.signup_event) {
        await markCreated(db, site.id, event.accountId, event.ts);
        await attributeAccounts(db, site.id, event.accountId);
      }
    }
  });
  result.droppedProps = [...dropped];
  return result;
}

export interface IdentifyInput { accountId?: unknown; userId?: unknown; accountProps?: unknown; userProps?: unknown; accountCreatedAt?: unknown; attribution?: unknown }

/** Sets properties such as plan or vertical, without counting as activity. */
export async function recordIdentify(site: Site, input: IdentifyInput, now = new Date()): Promise<{ error?: string; droppedProps: string[] }> {
  const account = cleanId(input.accountId, site.privacy_guard), user = cleanId(input.userId, site.privacy_guard);
  if (account.rejected || user.rejected) return { error: "An id looks like personal data or is too long. Send your own internal id.", droppedProps: [] };
  if (!account.id && !user.id) return { error: "Send accountId, userId or both.", droppedProps: [] };
  const a = cleanProps(input.accountProps, site.privacy_guard), u = cleanProps(input.userProps, site.privacy_guard);
  const createdAt = input.accountCreatedAt ? new Date(input.accountCreatedAt as string) : null;
  if (createdAt && Number.isNaN(createdAt.getTime())) return { error: "accountCreatedAt is not a date.", droppedProps: [] };
  await tx(async db => {
    if (account.id) {
      await touchAccount(db, site.id, { id: account.id, ts: now, props: a.props, createdAt, seen: false });
      if (input.attribution && typeof input.attribution === "object") await setAttribution(db, site.id, account.id, input.attribution as Attribution, "api");
      else if (createdAt) await attributeAccounts(db, site.id, account.id);
    }
    if (user.id) await touchUser(db, site.id, user.id, account.id, now, u.props);
  });
  return { droppedProps: [...a.dropped, ...u.dropped] };
}

export interface Attribution { utm_source?: unknown; utm_medium?: unknown; utm_campaign?: unknown; referrer?: unknown; landing_path?: unknown; channel?: unknown }

/** Attribution your own signup recorded is better evidence than a cookieless visit, so it replaces one. */
export async function setAttribution(db: Queryable, siteId: string, accountId: string, input: Attribution, by: string) {
  const source = cleanTag(input.utm_source), medium = cleanTag(input.utm_medium), campaign = cleanTag(input.utm_campaign);
  const referrer = typeof input.referrer === "string" ? hostOf(input.referrer.includes("://") ? input.referrer : `https://${input.referrer}`) : null;
  const named = cleanTag(input.channel);
  // A signup record with nothing in it is not proof of a direct visit. Leave the account as unknown.
  if (!named && !source && !medium && !campaign && !referrer) return;
  const channel = named ?? classify({ referrerHost: referrer, source, medium, campaign });
  await db.query(
    `update frondsight.accounts set channel = $3, referrer_host = $4, utm_source = $5, utm_medium = $6, utm_campaign = $7, landing_path = $8, attributed_by = $9 where site_id = $1 and id = $2`,
    [siteId, accountId, channel, referrer, source, medium, campaign, typeof input.landing_path === "string" ? scrubPath(input.landing_path) : null, by]);
}

/** Everything known about one account or user, removed. Used by the interface, the API and nothing else. */
export async function eraseAccount(siteId: string, accountId: string): Promise<number> {
  return tx(async db => {
    const events = await db.query("delete from frondsight.events where site_id = $1 and account_id = $2", [siteId, accountId]);
    await db.query("delete from frondsight.sessions where site_id = $1 and account_id = $2", [siteId, accountId]);
    await db.query("delete from frondsight.users where site_id = $1 and account_id = $2", [siteId, accountId]);
    await db.query("delete from frondsight.alert_firings where site_id = $1 and account_id = $2", [siteId, accountId]);
    await db.query("delete from frondsight.stripe_customers where site_id = $1 and account_id = $2", [siteId, accountId]);
    await db.query("delete from frondsight.accounts where site_id = $1 and id = $2", [siteId, accountId]);
    return events.rowCount ?? 0;
  });
}

export async function eraseUser(siteId: string, userId: string): Promise<number> {
  return tx(async db => {
    const events = await db.query("delete from frondsight.events where site_id = $1 and user_id = $2", [siteId, userId]);
    await db.query("delete from frondsight.sessions where site_id = $1 and user_id = $2", [siteId, userId]);
    await db.query("delete from frondsight.users where site_id = $1 and id = $2", [siteId, userId]);
    return events.rowCount ?? 0;
  });
}

export const eventNames = (siteId: string) => sql<{ name: string; count: number; last: Date }>(
  "select name, count(*) as count, max(ts) as last from frondsight.events where site_id = $1 and name <> '$pageview' group by name order by count(*) desc limit 300", [siteId]);
