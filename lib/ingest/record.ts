import { countLeftOut, whyLeftOut } from "./left-out.ts";
import { randomUUID } from "node:crypto";
import { parse } from "../api/http.ts";
import { hosted } from "../core/env.ts";
import { isBusy } from "../core/gate.ts";
import { forgetSite, lastKnown, siteById, type Site } from "../core/sites.ts";
import { isOpenDemo } from "../demo/open.ts";
import { MARKS, markOf } from "../links.ts";
import { checkoutNumber, keepCheckout } from "../payments/checkouts.ts";
import { comeForward, onlyNumber } from "../payments/owner.ts";
import { launching } from "../usage/launch.ts";
import { countUsage, overPlan, refusal, refusals, storing, tally, tallyRoom, type Amount } from "../usage/meter.ts";
import { campaignOf, cleanCampaignId } from "./campaign.ts";
import { classify, passedThrough, ruleFor } from "./channel.ts";
import { placeFor } from "../places/lookup.ts";
import { countryOfZone } from "../places/names.ts";
import { clientIp, isBot, parseUa } from "./client.ts";
import { goneAmong, mark } from "./erase.ts";
import { dedupeId, inOrder, insertEvent, readTime, tallyStored, tooOld, type StoredEvent } from "./event.ts";
import { attributeAccounts, creditFirst, isUnique, itself, KNOWN, lockOf, looking, markCreated, standing, touchAccount, Touches, touchUser, visitorIds } from "./identity.ts";
import { LEAD, saveLead, savePageLead } from "./leads.ts";
import { inHitLine, inTurn, isGone, once, type Patience } from "./lines.ts";
import { hostAllowed, isOwn, LOCAL, setAttribution, staysHere, type Attribution } from "./origin.ts";
import { accountFrom, creditVisit, join, nowShares, sortOut, type Credited } from "./person.ts";
import { cleanCampaign, cleanId, cleanName, cleanProps, hostOf, idsOf, scrubPath, type NamesIds, type Props } from "./privacy.ts";
import { addressGroup, hitLimit, limitKey, limits, warnFull } from "./ratelimit.ts";
import { noteAddress } from "./shared.ts";
import { COMMANDS, type BrowserHit } from "./names.ts";
import { countHeld, goesOn, heldBack, mayOpen, opened, raiseShield, shieldOn, wentOn } from "./shield.ts";
import { skip } from "./skipped.ts";
import { whyApp, whyHost, whyInvalid, whyLeft } from "./why.ts";
import { byAnother, claimVisits, clickIdsOf, goOn, keepClicks, visitKey, visitOf, visitsOf } from "./visit.ts";

const SESSION_GAP = "30 minutes";
/** So much earlier than the visit itself a message can have been sent that belongs to it. Where several processes take them in, one can overtake the other. */
const CROSSED = "5 seconds";
/** What brought a visit. */
const CAME = ["referrer_host", "utm_source", "utm_medium", "utm_campaign", "click_id"] as const, COLUMNS = `id, visitor_id, user_id, account_id, ${CAME.join(", ")}, ended`;
const VISITS = `from frondsight.sessions where site_id = $1 and visitor_id = any($2) and last_at > $3::timestamptz - interval '${SESSION_GAP}' and started_at <= $3::timestamptz + interval '${CROSSED}'`, /** One message can end a visit and begin the next. */ LAST = "order by last_at desc, started_at desc limit 1";
/** The last visit under these ids. */
const RUNNING = `select ${COLUMNS} ${VISITS} ${LAST}`;
/** The last visit under an id that stays, however long ago, and whether it still runs. */
const LATEST = `select ${COLUMNS}, last_at > $3::timestamptz - interval '${SESSION_GAP}' as running from frondsight.sessions where site_id = $1 and visitor_id = $2 and started_at <= $3::timestamptz + interval '${CROSSED}' ${LAST}`;
/** Whether a visit is that of the user or the account who is signed in, $4 and $5. */
const THEIRS = "coalesce(user_id = $4, account_id = $5, false) and (account_id <> $5) is not true";
/** The same for somebody who is signed in, with what is known of them. When the last visit is not theirs, the last one of their own comes after it. It always gives a row. */
const SIGNED_IN = `select v.*, ${KNOWN} from (values (1)) as one (n) ${looking("$4")}
       left join (select distinct on (theirs) * from (select ${COLUMNS}, last_at, started_at, ${THEIRS} as theirs ${VISITS}) s order by theirs, last_at desc, started_at desc) v on true
       order by v.last_at desc, v.started_at desc`;
/** Whoever had themselves erased can still have the id in their browser. The column is there for ids that stay, and is asked for under the lock that erasing takes too. */
const ERASED = (hash: string) => `exists (select 1 from frondsight.erased where site_id = $1 and hash = ${hash}) as erased`;
/** Others behind the same address can have the same id for the day. So what stands under the other ids in $2 belongs to this visitor only while there is no visit at all under the first: they just agreed, or an id came a moment after their page was counted. */
const FIRST = (statement: string) => statement.replace("visitor_id = any($2)", "visitor_id = any($2) and (visitor_id = ($2::text[])[1] or not exists (select 1 from frondsight.sessions where site_id = $1 and visitor_id = ($2::text[])[1]))");
const RUNNING_ERASED = `select v.*, ${ERASED("$4")} from (values (1)) as one (n) left join lateral (${FIRST(RUNNING)}) v on true`, SIGNED_IN_ERASED = FIRST(SIGNED_IN).replace(" from (values", `, ${ERASED("$6")} from (values`);
/** Ends the visit of the one who signed out, or of whoever was signed in last when the page does not know any more who that was. For strangers it does nothing, also when they paid: many pages say it at every load. */
const SIGN_OUT = `update frondsight.sessions set ended = true, last_at = greatest(last_at, $3) where site_id = $1 and id = (
       select id ${VISITS} and started_at <= $3 and not ended and coalesce(user_id, account_id) is not null and (coalesce($4::text, $5::text) is null or (${THEIRS})) and (user_id is not null or not ${standing("sessions.account_id")}) ${LAST})`;
type Running = Record<"id" | "visitor_id", string> & Record<"user_id" | "account_id" | (typeof CAME)[number], string | null> & { ended: boolean };
/** About how many bytes a visit takes. The room of its events is large enough for it, so it counts only where no event comes along. */
const VISIT = 500;

export type { BrowserHit };
export type HitResult = "ok" | "bot" | "host" | "invalid" | /** Once more, as soon as somebody looks at the page: AGAIN in lib/ingest/names.ts. */ "again";
export type HitAnswer = HitResult | "unknown-site" | "site-full" | "busy";

const hitOf = (text: string): (BrowserHit & { s: string }) | undefined => { const hit = parse(text); return hit && typeof hit === "object" && typeof hit.s === "string" && hit.s.length <= 80 ? hit : undefined; };
const lastingId = (vid: unknown, letter = "p") => (typeof vid === "string" && /^[A-Za-z0-9-]{16,40}$/.test(vid) ? `${letter}${vid}` : null);
/** An app on a phone has no page. It says its own name and that of the screen. */
export const isApp = (hit: BrowserHit) => typeof hit.u === "string" && /^app:\/\//i.test(hit.u);
/** Who somebody is, that they signed out, and that a page is still open, is worth knowing but no event. */
const isEvent = (name: string) => name === "$pageview" || !isCommand(name);
const isCommand = (name: string) => (COMMANDS as readonly string[]).includes(name);
/** A click on a link to another site. The page there is cleaned the way our own pages are. */
const AWAY = "outbound_link_clicked";
const withPath = (given: unknown) => { const path = (given as Record<string, unknown> | undefined)?.path; return typeof path === "string" && path ? { ...given as object, path: scrubPath(path) } : given; };

/**
 * What the script sent, as it came, and what it is answered. With many customers it waits for its turn first. In `told` goes what
 * is wrong with the message, in sentences for whoever is trying it out.
 */
export async function takeHit(text: string, headers: Headers, told: string[] = []): Promise<HitAnswer> {
  const now = new Date(), early = await beforeTheLine(text, headers, now);
  if (early) return early;
  if (!hosted()) { const hit = hitOf(text); return hit ? inTurn(whoSends(hit, headers), () => take(hit, headers, told, now)) : "invalid"; }
  const from = senderOf(text, headers);
  if (!from) return "invalid";
  try { return await inHitLine(from.site, from.visitor, patient => take(hitOf(text)!, headers, told, now, patient)); }
  catch (error) {
    if (!isBusy(error)) throw error;
    sayBusy();
    const site = lastKnown(from.site);
    if (site) missed(site, hitOf(text)!, headers, now);
    return "busy";
  }
}
/**
 * In a rush of made-up visits most of them end here, with what is known of the site, so that they take no turn, no room of the
 * site and no question to the database from the real ones.
 */
async function beforeTheLine(text: string, headers: Headers, now: Date): Promise<HitAnswer | null> {
  const hit = hitOf(text), site = hit && lastKnown(hit.s);
  if (!site || !shieldOn(site, now) || hit.g || isApp(hit)) return null;
  const seen = judge(site, hit, headers);
  if (seen === "bot") return seen;
  if (typeof seen === "string" || unwanted(site, hit, seen.hostname, headers)) return null;
  return heldFor(site, hit, headers, now);
}
/** What the shield says of it. A rush that goes on keeps it on. */
async function heldFor(site: Site, hit: BrowserHit, headers: Headers, now: Date): Promise<"again" | "ok" | null> {
  const held = heldBack(site, hit, headers, isApp(hit), now);
  if (held && goesOn(site, now)) await raiseShield(site, now);
  return held === "drop" ? "ok" : held;
}
/** All that is kept in memory next to the text while it waits. Thousands can wait, and 16 kB of text can become a megabyte of objects. */
function senderOf(text: string, headers: Headers) { const hit = hitOf(text); return hit && { site: hit.s, visitor: whoSends(hit, headers) }; }
/** Messages with the same one go one after the other. */
export const whoSends = (hit: BrowserHit & { s: string }, headers: Headers) => `${hit.s} ${lastingId(hit.vid) ?? `${clientIp(headers)} ${(headers.get("user-agent") ?? "").slice(0, 300)}`}`;
let away = 0;
/** Says it at once, and a minute later how many it were. */
function sayBusy() {
  if (away++) return;
  console.error("[frondsight] page views are turned away, because too many wait or the database does not answer.");
  setTimeout(() => { console.error(`[frondsight] ${away} page views were turned away in the last minute.`); away = 0; }, 60_000).unref();
}

async function take(hit: BrowserHit & { s: string }, headers: Headers, told: string[], now = new Date(), patient = once): Promise<HitAnswer> {
  // Everybody can read the open demo, so nobody may write on it.
  if (isOpenDemo(hit.s)) return "ok";
  const site = await patient(() => siteById(hit.s));
  if (!site) return "unknown-site";
  const launch = await patient(() => launching(site.workspace_id, now));
  if (hitLimit(launch).allow(limitKey(site))) {
    try { return await recordBrowserHit(site, hit, headers, now, patient, told); }
    catch (error) { if (!isGone(error)) throw error; forgetSite(site.id); return "unknown-site"; }
  }
  warnFull(site.id, now.getTime(), launch);
  missed(site, hit, headers, now);
  return "site-full";
}
/** Too much came at once, and a page sends nothing a second time. So the reports say on which day something is missing. An app sends it again. */
function missed(site: Site, hit: BrowserHit, headers: Headers, now: Date) {
  const seen = isApp(hit) ? "ok" : judge(site, hit, headers);
  if (typeof seen === "object" && isEvent(seen.name) && !unwanted(site, hit, seen.hostname, headers)) countUsage(site.workspace_id, now, { slowed: 1 });
}

/** Why the site does not want to know of it, by the lists in its settings. */
const unwanted = (site: Site, hit: BrowserHit, hostname: string, headers: Headers) => whyLeftOut(site.left_out, { path: scrubPath(hit.u!), hostname, address: clientIp(headers), country: () => countryOf(hit, headers) });
const countryOf = (hit: BrowserHit, headers: Headers) => placeFor(headers, clientIp(headers)).country ?? countryOfZone(typeof hit.tz === "string" ? hit.tz : undefined);

/** What is called how and happened where, or why it is nothing worth storing. */
function judge(site: Site, hit: BrowserHit, headers: Headers): { name: string; hostname: string } | Exclude<HitResult, "ok"> {
  if (isBot(headers.get("user-agent") || "")) return "bot";
  const name = cleanName(hit.n), hostname = hostOf(hit.u);
  return !name || !hostname || (name.startsWith("$") && !isCommand(name)) ? "invalid" : hostAllowed(site, hostname) ? { name, hostname } : "host";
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
export async function recordBrowserHit(site: Site, hit: BrowserHit, headers: Headers, now = new Date(), patient: Patience = once, told: string[] = []): Promise<HitResult> {
  const seen = judge(site, hit, headers), guard = site.privacy_guard;
  if (seen === "host" && isEvent(cleanName(hit.n)!)) skip(site.id, `refused:${hostOf(hit.u)}`, now);
  if (seen === "invalid") told.push(whyInvalid(hit)); else if (seen === "host") told.push(whyHost(hostOf(hit.u)!));
  if (typeof seen === "string") return seen;
  const { name, hostname } = seen, ua = headers.get("user-agent") || "", address = clientIp(headers), isIdentify = name === "$identify", app = isApp(hit), wrong = app && whyApp(hit, isEvent(name));
  if (wrong) { told.push(wrong); return "invalid"; }
  const about = cleanProps(name === AWAY ? withPath(hit.p) : hit.p, guard), person = cleanProps(isIdentify ? hit.up : undefined, guard), user = cleanId(hit.uid, guard), account = cleanId(hit.aid, guard);
  // Said before anything of the site is looked at, or everybody could tell from it what the site leaves out and how its customer stands.
  told.push(...whyLeft(about, person, user, account));
  if (name === AWAY && staysHere(site, hostname, hostOf(`https://${about.props.to}`) ?? "")) return "ok";
  // The script gets its usual answer, because nobody on the page has to know what its owner leaves out.
  const why = unwanted(site, hit, hostname, headers);
  if (why) { if (isEvent(name)) countLeftOut(site.id, why, now); return "ok"; }
  // No reason stands beside it, or whoever sends made-up visits could read how to get through.
  const held = await heldFor(site, hit, headers, now);
  if (held) return held;
  if (hosted() && (await patient(() => leftOut(site, name, address, now)))) return "ok";
  if (isEvent(name) || isIdentify) for (const what of [...about.why?.keys() ?? [], ...person.why?.keys() ?? [], ...(user.rejected ? ["userId"] : []), ...(account.rejected ? ["accountId"] : [])]) skip(site.id, `property:${what}`, now);

  // Whoever asks not to be recognised, or was erased, is counted by the day like any stranger, also when the script or a program of somebody else sends an id.
  const at = app ? new Date(now.getTime() - ((hit.ago as number | undefined) ?? 0)) : now;
  const rush = { noticed: false }, store = (persistent: string | null) => storeHit(site, hit, headers, { name, hostname, ua, address, app, props: about.props, own: person.props, user: user.id, account: account.id, persistent }, at, patient, rush);
  const lasting = headers.get("sec-gpc") === "1" ? null : lastingId(hit.vid, app && hit.yes !== 1 ? "a" : "p");
  if (!(await store(lasting))) await store(null);
  if (rush.noticed) await raiseShield(site, now);
  return "ok";
}

interface Checked { name: string; hostname: string; ua: string; address: string; app: boolean; props: Props; /** What an `identify` says about the person, next to what it says about the account. */ own: Props; user: string | null; account: string | null; persistent: string | null }
/** Stores what happened at `now`. False when nothing was stored, because the visitor with this id was erased. */
async function storeHit(site: Site, hit: BrowserHit, headers: Headers, { name, hostname, ua, address, app, props, own, user: sentUser, account: sentAccount, persistent }: Checked, now: Date, patient: Patience, rush: { noticed: boolean }): Promise<boolean> {
  const path = scrubPath(hit.u!), isIdentify = name === "$identify";
  // Whoever tries again has to know later whether it is stored already.
  const dedupe = typeof hit.k === "string" && /^[A-Za-z0-9-]{8,40}$/.test(hit.k) ? `b:${hit.k}` : patient === once ? null : `b:${randomUUID()}`;
  // The id of a day comes from the address and the browser, and in an app from the one it sends: phones are never told apart by what they are.
  const late = hit.vn === 2 && !app && !!persistent, daily = persistent && (app || (hit.vn !== 1 && !late)) ? null : await patient(() => visitorIds(site.id, app ? "app" : address, app ? hit.vid as string : ua, now.getTime()));
  if (daily && !app && !LOCAL.test(hostname)) noteAddress(address, daily.today, now.getTime());
  const visitorId = persistent ?? daily!.today;
  // The same visit can stand under another id: yesterday's just after midnight, today's when the visitor just agreed to a lasting one, or that of an app from before the yes.
  const days = daily ? [daily.today, daily.yesterday] : [], known = (late ? [...days, visitorId] : [visitorId, ...(persistent && hit.yes === 1 ? [`a${persistent.slice(1)}`] : []), ...days]).filter(Boolean);
  const referrerHost = hostOf(hit.r);
  // A link between two of your own hostnames is not a referral, and campaign tags on such a link say nothing about where the visitor came from.
  const internal = !!referrerHost && (referrerHost === hostname || isOwn(site, referrerHost));
  const outside = referrerHost && !internal && !passedThrough(referrerHost) ? referrerHost : null;
  const given = internal ? {} as BrowserHit : hit;
  const clickId = markOf(given.ci);
  // The mark of an ad says who sent the visitor, also when nobody wrote a source on the link.
  const utm = { source: cleanCampaign(given.us) ?? (clickId ? MARKS[clickId].source : null), medium: cleanCampaign(given.um), content: cleanCampaign(given.ut), term: cleanCampaign(given.ux) };
  const place = placeFor(headers, address), country = place.country ?? countryOfZone(typeof hit.tz === "string" ? hit.tz : undefined);
  const { os, browser, device } = { ...parseUa(ua, typeof hit.w === "number" ? hit.w : undefined), ...(app && { browser: "App" }) };
  const clicks = persistent?.startsWith("p") && site.keep_click_ids ? clickIdsOf(hit.ids) : null;

  const stored = await patient(again => storing(site, async (db): Promise<boolean> => {
    const gone = await goneAmong(db, site.id, { account: [sentAccount, sentUser], user: [sentUser] });
    // Someone from an erased account who is still signed in is counted like any stranger.
    const userId = gone("account", sentAccount) || gone("user", sentUser) || (!site.own_accounts && gone("account", sentUser)) ? null : sentUser, named = gone("account", sentAccount) ? null : sentAccount;
    if ((isIdentify || (name === "$reset" && (sentUser || sentAccount))) && !userId && !named) return true;
    // Two beacons from one page can arrive together; without the lock each would open a session. An id that is new here takes over what stands under that of the day. And nobody else says in this moment who is signed in there, see `holdPeople`.
    const alone = () => db.query("select pg_advisory_xact_lock(hashtextextended(id, 0)) from unnest($1::text[]) as id", [[...[visitorId, ...(persistent && daily ? [daily.today] : [])].map(id => `${site.id}:${id}`), ...(userId ? [lockOf(site.id, userId)] : [])]]);
    if (name === "$reset") {
      await alone();
      if (persistent && (await goneAmong(db, site.id, { visitor: [persistent] }))("visitor", persistent)) return false;
      await db.query(SIGN_OUT, [site.id, known, now, userId, named]); return true;
    }
    const campaign = await campaignOf(db, site.id, cleanCampaign(given.uc), cleanCampaignId(given.ui));
    const autoChannel = classify({ referrerHost: outside, source: utm.source, medium: utm.medium, campaign: campaign.name, clickId });
    const channel = ruleFor(site.channel_rules, { utm_source: utm.source, utm_medium: utm.medium, utm_campaign: campaign.name, referrer_host: outside, landing_path: path }) ?? autoChannel;

    await alone();
    const signedIn = userId || named, statement = persistent ? (signedIn ? SIGNED_IN_ERASED : RUNNING_ERASED) : signedIn ? SIGNED_IN : RUNNING;
    const [found, next] = (await db.query(statement, [site.id, known, now, ...(signedIn ? [userId, named] : []), ...(persistent ? [mark(site.id, "visitor", persistent)] : [])])).rows;
    if (found?.erased) return false;
    const isOther = (visit: Running, account: string | null) => !!((account && visit.account_id && visit.account_id !== account) || (userId && visit.user_id && visit.user_id !== userId));
    const theirs: Running | undefined = found?.theirs ? undefined : next;
    let running: Running | undefined = found?.id ? found : undefined;
    let home: string | null = named ?? found?.home ?? null;
    // An account that the page names itself is one of yours, also when somebody in there goes by the same number.
    let stays = false;
    const made = (account: string) => ((!named || stays) && account === userId) || undefined;
    // Somebody who was an account by themself until now is in one from here on. That is no other person. A company can go by the very same number, and only a long id says by itself that it is them.
    if (named && userId && found.alone && (named !== userId || !isUnique(named))) {
      if (await join(db, site.id, userId, named, false)) { for (const visit of [running, theirs]) if (visit?.account_id === userId) visit.account_id = named; }
      // Whoever paid stays where they are, until somebody of yours says the same.
      else { home = userId; stays = true; }
    }
    const before = running?.account_id ?? null;
    // Many pay first and sign up after that. Until then a number stands in for their account, and it gives way as soon as they say who they are. A colleague under the same id for the day has a visit of their own.
    const another = byAnother({ userId: running?.user_id ?? null }, userId);
    let stands = !!before && before !== home && !another && (!!signedIn && (!!persistent || !theirs) || (hit.end === 1 && !signedIn && !running!.user_id)) && (await onlyNumber(db, site.id, before));
    const real = home ?? (userId && (stands || !before) ? itself(site, userId, found) : null);
    if (real && (stands || (persistent && before !== real)) && (await comeForward(db, site.id, { accountId: another ? null : before, visitorId }, real, { user: made(real), who: userId }))) { running!.account_id = real; stands = false; }
    // A colleague can have the same id for the day. Each of them goes on with a visit of their own.
    if (theirs && isOther(running!, home)) { running = theirs; stands = false; }
    // Whoever signed out left the visit behind. What follows is another one, until the same person signs in again.
    else if (running?.ended && !found.theirs) running = undefined;
    else if (running && hit.end === 1 && !signedIn && !stands && (running.user_id || running.account_id)) {
      // It ended a moment before this page, or two visits would be the last one.
      await db.query(SIGN_OUT, [site.id, [running.visitor_id], new Date(now.getTime() - 1), running.user_id, running.account_id]); running = undefined;
    }
    // Many pages say "reset" at every load, and a moment later who is there. So whoever signs in again without having come from anywhere goes on where they were.
    else if (theirs?.ended && name !== "$ping" && !CAME.some(column => running![column])) { await goOn(db, site.id, running!.id, theirs.id); running = theirs; stands = false; }

    let accountId = home;
    if (named && !userId && !stands && running?.account_id && running.account_id !== named && (await join(db, site.id, running.account_id, named, false))) running.account_id = named;
    // The page may have named the account before. Else the user is one, where people do not share accounts.
    if (userId && !accountId) accountId = (!stands && (running?.user_id ?? userId) === userId && running?.account_id) || itself(site, userId, found);
    const otherPerson = running && isOther(running, accountId);
    // Clicking a newsletter or an ad in the middle of a visit starts a new one, or that click would never be credited.
    const otherCampaign = running && name === "$pageview" && ([[utm.source, running.utm_source], [utm.medium, running.utm_medium], [campaign.name, running.utm_campaign], [clickId, running.click_id]].some(([now, before]) => now && now !== before));
    let session = otherPerson || otherCampaign ? undefined : running, sessionId = session?.id ?? randomUUID();
    if (session) wentOn(site.id, sessionId);
    else if (name !== "$ping" && shieldOn(site, now) && !mayOpen(site.id, address, now)) { if (name === "$pageview") countHeld(site.id, now); return true; }
    // Inside a product a link leads to a room, a chat or a file, and its address can open it.
    if (name === AWAY && (userId || accountId || session?.user_id || session?.account_id)) delete props.path;

    // The event comes first, because its key says whether the same beacon was here before. Then everything about it was stored with the first one.
    if (isEvent(name) && name !== LEAD && !(await insertEvent(db, {
      siteId: site.id, ts: now, name, source: "browser", visitorId, sessionId, userId, accountId, path, hostname, channel: session ? null : channel, country, device, props, dedupe,
    }))) { if (again) await tallyStored(db, site.id, dedupe!, now); return true; }

    if (session && session.visitor_id !== visitorId) {
      const { user_id, account_id } = session, before: (Running & { running: boolean }) | undefined = late ? (await db.query(LATEST, [site.id, visitorId, now])).rows[0] : undefined;
      if (before?.running && !before.ended && !CAME.some(column => session![column]) && !(before.user_id && user_id && before.user_id !== user_id) && !(before.account_id && account_id && before.account_id !== account_id)) {
        // The id from another domain can come a moment after the first page here was counted. That page goes on with the visit which the id has already.
        await goOn(db, site.id, sessionId, before.id);
        sessionId = before.id; session = { ...before, user_id: before.user_id ?? user_id, account_id: before.account_id ?? account_id };
      } else {
        // The visit moves to the new id, so it stays one visit and one visitor from here on.
        await db.query("update frondsight.sessions set visitor_id = $3 where site_id = $1 and id = $2", [site.id, sessionId, visitorId]);
        for (const table of ["events", "leads"]) await db.query(`update frondsight.${table} set visitor_id = $3 where site_id = $1 and session_id = $2 and visitor_id is distinct from $3`, [site.id, sessionId, visitorId]);
      }
      // Whoever had said by then who they are had been here before.
      if (before && (user_id || account_id)) { await claimVisits(db, site.id, { sessionId, visitorId }, user_id, account_id); if (account_id) await creditFirst(db, site.id, account_id, now); }
    }
    if (name === "$ping") {
      // Time on the last page. It never opens a session of its own.
      if (session) await db.query("update frondsight.sessions set last_at = greatest(last_at, $3) where site_id = $1 and id = $2", [site.id, session.id, now]);
      if (session && clicks) await keepClicks(db, site.id, session.id, clicks);
      return true;
    }

    const isPage = name === "$pageview";
    if (!session) {
      rush.noticed = opened(site, sessionId, utm.source ?? outside ?? "", new Date()) || rush.noticed;
      await db.query(
        `insert into frondsight.sessions (id, site_id, visitor_id, user_id, account_id, started_at, last_at, pageviews, custom_events, entry_path, exit_path, channel, referrer_host,
           utm_source, utm_medium, utm_campaign, utm_content, utm_term, country, device, browser, os, auto_channel, click_id, campaign_id, auto_campaign, hostname, region, city, lat, lon)
         values ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29)`,
        [sessionId, site.id, visitorId, userId, accountId, now, isPage ? 1 : 0, isPage || isIdentify ? 0 : 1, path, channel, outside, utm.source, utm.medium, campaign.name, utm.content, utm.term, country, device, browser, os, autoChannel, clickId, campaign.id, campaign.auto, hostname, place.region, place.city, place.lat, place.lon]);
      if (isIdentify) tallyRoom(db, VISIT, true);
    } else {
      const { rows: [visit] } = await db.query(
        `update frondsight.sessions set ended = false, started_at = least(started_at, $3), last_at = greatest(last_at, $3), pageviews = pageviews + $4, custom_events = custom_events + $5, exit_path = case when last_at <= $3 then $6 else exit_path end,
           user_id = coalesce(user_id, $7), account_id = coalesce(account_id, $8) where site_id = $1 and id = $2 returning account_id as "accountId"`,
        [site.id, session.id, now, isPage ? 1 : 0, isPage || isIdentify ? 0 : 1, path, userId, accountId]);
      // A payment was written down in this very moment, and named the visit.
      if (accountId && visit && visit.accountId !== accountId) await comeForward(db, site.id, { accountId: visit.accountId, visitorId }, accountId, { user: made(accountId), who: userId });
    }
    if (clicks) await keepClicks(db, site.id, sessionId, clicks);

    if (name === LEAD) await savePageLead(db, site.id, { at: now, props, visitorId, sessionId, userId: userId ?? session?.user_id ?? null, accountId: accountId ?? session?.account_id ?? null, path, hostname }, again);

    if (userId || accountId) {
      if (accountId) await touchAccount(db, site.id, { id: accountId, first: now, props: isIdentify ? { ...(accountId === userId ? own : {}), ...props } : {}, trusted: false, user: made(accountId) });
      if (userId) await touchUser(db, site.id, { id: userId, accountId, first: now, props: own, trusted: false });
      if (!session?.account_id || !session.user_id) await claimVisits(db, site.id, { sessionId, visitorId }, userId, accountId);
    }
    if (accountId && name === site.signup_event) await markCreated(db, site.id, accountId, now);
    if (accountId && (!session?.account_id || name === site.signup_event)) await attributeAccounts(db, site.id, accountId);
    return true;
  }));
  // After that and on its own, because a payment that is just written down may need the same rows.
  const checkout = stored && name === "$pageview" && dedupe ? checkoutNumber(hit.co) : null;
  if (checkout) await patient(() => keepCheckout(site, checkout, dedupe!.slice(2)));
  return stored;
}

export interface ServerEvent extends NamesIds {
  event?: unknown; timestamp?: unknown; props?: unknown; revenue?: unknown; currency?: unknown; id?: unknown; path?: unknown; visit?: unknown; refunded?: unknown; renewal?: unknown;
}

export interface ServerResult { accepted: number; duplicates: number; erased: number; /** Events that named a visit which is not here. */ unknownVisits: number; errors: { index: number; message: string }[]; droppedProps: string[]; /** Only there when something had no room: why, and the way out. */ refused?: string }

/** Other tools have a word for what a payment is, beside the event or among its properties. */
const says = (input: ServerEvent, word: "refunded" | "renewal") => [input[word], (input.props as Record<string, unknown> | null | undefined)?.[word]].some(value => value === true || value === "true");
const NO_VISIT = "visit is not known here. Send what frondsight.visit says on the page, or an accountId or userId.";

export async function recordServerEvents(site: Site, events: ServerEvent[], now = new Date()): Promise<ServerResult> {
  const result: ServerResult = { accepted: 0, duplicates: 0, erased: 0, unknownVisits: 0, errors: [], droppedProps: [] };
  const dropped = new Set<string>();
  const checked: (StoredEvent & { /** What names the visit, and "" when that is no name at all. */ visit: string | null; index: number })[] = [];
  events.forEach((input, index) => {
    const fail = (message: string) => { result.errors.push({ index, message }); };
    if (!input || typeof input !== "object" || Array.isArray(input)) return fail("Each event must be an object.");
    const name = cleanName(input.event);
    if (!name || name.startsWith("$")) return fail("event is required and cannot start with $.");
    const ts = input.timestamp === undefined || input.timestamp === null ? now : readTime(input.timestamp, now);
    if (typeof ts === "string") return fail(`timestamp ${ts}.`);
    const { account, user } = idsOf(input, site.privacy_guard), visit = input.visit === undefined || input.visit === null || input.visit === "" ? null : visitKey(input.visit) ?? "";
    if (account.rejected) return fail("accountId looks like personal data or is too long. Send your own internal id.");
    if (user.rejected) return fail("userId looks like personal data or is too long. Send your own internal id.");
    if (!account.id && !user.id && visit === null) return fail("Send accountId, userId or visit.");
    let revenue: number | null = null, currency: string | null = null;
    if (input.revenue !== undefined && input.revenue !== null) {
      const amount = input.revenue;
      if (typeof amount !== "number" && !(typeof amount === "string" && /^-?\d{1,15}(\.\d+)?$/.test(amount.trim()))) return fail("revenue is not a number. Send 1499.5, not a text with a currency in it.");
      revenue = Number(amount);
      if (!Number.isFinite(revenue) || Math.abs(revenue) >= 1e12) return fail("revenue is too large.");
      if (input.currency !== undefined && input.currency !== null && typeof input.currency !== "string") return fail("currency must be a three letter code.");
      currency = (input.currency || site.currency).toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) return fail("currency must be a three letter code.");
      if (revenue > 0 && says(input, "refunded")) return fail(`Send revenue as -${revenue}, or send the refund to /api/v1/payments.`);
    }
    if (tooOld(site, { ts, name, revenue }, now)) return fail("timestamp is older than this site keeps events. An admin can keep them for longer under Settings, Site.");
    const given = input.id;
    if (given !== undefined && given !== null && typeof given !== "string" && typeof given !== "number") return fail("id must be text or a number.");
    const { props, dropped: left } = cleanProps(input.props, site.privacy_guard);
    for (const key of left) { dropped.add(key); skip(site.id, `property:${key}`, now); }
    checked.push({
      index, siteId: site.id, ts, name, source: "server", accountId: account.id, userId: user.id, props: revenue !== null && says(input, "renewal") ? { reason: "renewal", ...props } : props, revenue, currency, visit,
      path: typeof input.path === "string" ? scrubPath(input.path) : null,
      dedupe: given !== undefined && given !== null && given !== "" ? `s:${dedupeId(String(given))}` : null,
    });
  });

  const full = await refusals(site, "key", checked, event => event.ts), stopped = [...full.values()].find(no => no.reason !== "full");
  // Nothing is looked up for a workspace that has stopped, because a server that was forgotten goes on sending for years.
  if (stopped) { for (const event of checked) countUsage(site.workspace_id, event.ts, { refused: 1 }); return { ...result, refused: stopped.text }; }
  let news = false;
  if (checked.length) Object.assign(result, await storing(site, async db => {
    let accepted = 0, duplicates = 0, erased = 0, unknownVisits = 0;
    const isLead = (event: StoredEvent) => event.name === LEAD && event.revenue === null;
    const who = await sortOut(db, site, checked.map(event => ({ account: event.accountId, user: event.userId })), { leads: checked.flatMap(event => (isLead(event) ? event.dedupe ?? [] : [])) });
    const visits = await visitsOf(db, site.id, [...new Set(checked.flatMap(event => event.visit || []))]);
    const touches = new Touches(), created = new Map<string, Date>(), credits: [key: string, account: string | null, user: string | null, named: boolean][] = [], leads = new Map<string, boolean>(), strange: ServerResult["errors"] = [];
    // What is stored already needs no room, such as when a server sends again because it never heard the answer.
    const refused: ServerResult["errors"] = [], ids = [...full.keys()].flatMap(event => event.dedupe ?? []), stored = new Set(ids.length ? (await db.query("select dedupe_key from frondsight.events where site_id = $1 and dedupe_key = any($2)", [site.id, ids])).rows.map(row => row.dedupe_key) : []);
    for (const event of checked) {
      const sent = event.accountId ?? event.userId, visit = event.visit ? visits.get(event.visit) : undefined, lead = isLead(event);
      if (who.erased(event.accountId, event.userId) || (lead && who.gone("lead", event.dedupe))) { erased++; continue; }
      const userId = (sent ? !who.gone("user", event.userId) && event.userId : visit?.userId) || null;
      let accountId = who.of(event.accountId, sent ? userId : null, accountFrom(visit, userId, sent));
      if (event.visit !== null && !visit) unknownVisits++;
      // A lead can be about a visit that its page could not tell of.
      if (!sent && !visit && !(lead && event.visit)) { strange.push({ index: event.index, message: NO_VISIT }); continue; }
      const { kind, ...props } = event.props ?? {}, no = full.get(event);
      const saved: Awaited<ReturnType<typeof saveLead>> = no && !(lead || stored.has(event.dedupe)) ? { added: false, accountId, missing: true }
        : lead ? await saveLead(db, site, { id: event.dedupe ?? null, source: "server", at: event.ts, kind: cleanName(kind), status: null, path: event.path ?? null, props, userId: sent ? userId : null, accountId: event.accountId ?? null, visit: event.visit || null, attribution: null }, now, !!no, who)
          : { accountId, added: await insertEvent(db, { ...event, userId, accountId, sessionId: visit?.sessionId, visitorId: visit?.visitorId, country: visit?.country, device: visit?.device, hostname: visit?.hostname }) };
      if (saved.missing) { tally(db, event.ts, { refused: 1 }); refused.push({ index: event.index, message: no!.text }); continue; }
      if (!saved.added) { duplicates++; continue; }
      accepted++;
      if (lead) { accountId = saved.accountId; if (accountId) leads.set(accountId, leads.get(accountId) || !!event.visit); }
      else if (visit && sent) credits.push([event.visit!, accountId, userId, event.revenue !== null]);
      if (sent) touches.add(accountId, userId, event.ts, who.made(event.accountId, accountId, userId));
      // Who is behind the visit was said by a browser, so this ties nobody to an account.
      else { touches.add(accountId, null, event.ts); touches.add(null, userId, event.ts); }
      if (accountId && event.name === site.signup_event) { const known = created.get(accountId); created.set(accountId, known && known < event.ts ? known : event.ts); }
    }
    // A number that stands in for whoever paid gives way as soon as they say who they are.
    const numbers = new Set([...visits.values()].flatMap(({ stands, accountId }) => (stands && accountId ? accountId : [])));
    await touches.save(db, site.id, { there: account => who.there(account) || numbers.has(account) });
    for (const [accountId, at] of created) { await markCreated(db, site.id, accountId, at); await attributeAccounts(db, site.id, accountId); }
    for (const [accountId, named] of leads) await attributeAccounts(db, site.id, accountId, { named });
    for (const credit of credits) await creditVisit(db, site.id, ...credit);
    news = who.news;
    return { accepted, duplicates, erased, unknownVisits, errors: inOrder(result.errors, refused, strange), ...(refused.length ? { refused: refused[0].message } : {}) };
  }));
  if (news) nowShares(site);
  if (result.unknownVisits) skip(site.id, "property:visit", now, result.unknownVisits);
  result.droppedProps = [...dropped];
  return result;
}

export interface IdentifyInput extends NamesIds { accountProps?: unknown; userProps?: unknown; accountCreatedAt?: unknown; attribution?: unknown; visit?: unknown }

/** Whom a server has just described: the ids they go by here, both empty for somebody who was erased. `created` says that the account is new. */
export interface Identified { account: string | null; user: string | null; visit: Credited | null; created: boolean }
const NOBODY: Identified = { account: null, user: null, visit: null, created: false };

/** Sets properties such as plan or vertical, without counting as activity. */
export async function recordIdentify(site: Site, input: IdentifyInput, now = new Date()): Promise<{ error?: string; droppedProps: string[]; /** Nothing is wrong with the message, but there is no room. */ refused?: boolean } & Partial<Identified>> {
  const { account, user } = idsOf(input, site.privacy_guard);
  if (account.rejected || user.rejected) return { error: "An id looks like personal data or is too long. Send your own internal id.", droppedProps: [] };
  if (!account.id && !user.id) return { error: "Send accountId, userId or both.", droppedProps: [] };
  const a = cleanProps(input.accountProps, site.privacy_guard), u = cleanProps(input.userProps, site.privacy_guard);
  const createdAt = input.accountCreatedAt ? readTime(input.accountCreatedAt, now) : null;
  if (typeof createdAt === "string") return { error: `accountCreatedAt ${createdAt}.`, droppedProps: [] };
  const no = await refusal(site, "key", now);
  if (no) return { error: no.text, droppedProps: [], refused: true };
  let news = false;
  const told = await storing(site, async (db): Promise<Identified> => {
    const who = await sortOut(db, site, [{ account: account.id, user: user.id }]);
    if (who.erased(account.id, user.id)) return NOBODY;
    const key = visitKey(input.visit), userId = who.gone("user", user.id) ? null : user.id, accountId = who.of(account.id, userId, key && !account.id ? accountFrom(await visitOf(db, site.id, key), userId) : null);
    let created = false; news = who.news;
    if (accountId) {
      // Whoever is an account by themself is described by both.
      created = await touchAccount(db, site.id, { id: accountId, props: accountId === userId ? { ...u.props, ...a.props } : a.props, createdAt, trusted: true, user: who.made(account.id, accountId, userId), there: who.there(accountId) });
      if (input.attribution && typeof input.attribution === "object") await setAttribution(db, site, accountId, input.attribution as Attribution, "api");
      else if (createdAt) await attributeAccounts(db, site.id, accountId);
    }
    if (userId) await touchUser(db, site.id, { id: userId, accountId, first: now, props: u.props, trusted: true });
    const visit = key ? await creditVisit(db, site.id, key, accountId, userId) : input.visit ? "unknown" : null;
    return { account: accountId, user: userId, visit, created };
  });
  if (news) nowShares(site);
  const droppedProps = [...new Set([...a.dropped, ...u.dropped])];
  for (const what of [...droppedProps, ...(told.visit === "unknown" ? ["visit"] : [])]) skip(site.id, `property:${what}`, now);
  return { ...told, droppedProps };
}
