import { REACHES, stillMay } from "../auth/rights.ts";
import { one, Params, sql, tx, type Queryable } from "../core/db.ts";
import { publicUrl } from "../core/env.ts";
import { forgetKept, kept } from "../core/kept.ts";
import { decrypt, encrypt, randomToken, safeEqual, sha256 } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";
import { agreeAddress, inTurn, isSearchProblem, listProperties, readServiceKey, SearchProblem, SEARCH_SAID, takeBack, tokenByCode, tokenByKey, tokenByRefresh, type Access, type Client, type SearchWhy, type ServiceKey } from "./google.ts";
import { chooseProperty, covers, fits, nameOfProperty, readOf, type Property } from "./property.ts";

/**
 * The connection of a site with Google Search Console. A person signs in at Google, or somebody pastes the key of a service
 * account. There is one for a site, and it belongs to the one who made it: Google shows the numbers of a person's account to
 * others only because that person agreed, so the connection ends when they leave.
 */
const SERVICE = "google_search";

/** What the person who connected decides. Everybody who sees the site sees the terms. These two let them out of it. */
export interface Doors { /** Also over the API and for assistants. */ api: boolean; /** Also on pages that are shared with a link. */ shared: boolean }
interface Wait { until: string; times: number; why: SearchWhy }
interface Settings { /** Exactly as Google writes it. */ property?: string; /** The domains that the site had when whoever connected it last had a say. See readOf. */ hosts?: string[]; doors?: Partial<Doors>; why?: SearchWhy; link?: string; wait?: Wait }
export interface Connection { site_id: string; kind: "person" | "key"; secret_enc: string; settings: Settings; key_until: Date | null; created_by: string | null; created_at: Date; asked_at: Date | null; ok_at: Date | null; error: string | null }
export const connectionOf = (siteId: string) => one<Connection>("select * from frondsight.outside where site_id = $1 and service = $2", [siteId, SERVICE]);

// Signing in as a person

/** Google sends people back here. The same address has to stand in the client at Google, to the letter. */
export const RETURN_PATH = "/api/google/search/callback";
/** Names that only a network of one's own knows. Google sends nobody back to one of them. */
const INSIDE = /(^|\.)(local|localhost|localdomain|lan|home|internal|intranet|corp|private|test|invalid|example)$/;
/** The address to come back to, or null when Google would refuse it. It takes https and a real name, and plain http only on the same machine. */
export function returnAddress(): string | null {
  const url = URL.parse(publicUrl());
  if (!url) return null;
  const host = url.hostname, here = host === "localhost" || host === "127.0.0.1", named = host.includes(".") && !/^[\d.]+$/.test(host) && !host.startsWith("[") && !INSIDE.test(host);
  return here || (url.protocol === "https:" && named) ? `${publicUrl()}${RETURN_PATH}` : null;
}
/** The client at Google, or null when signing in is not set up here. Then a key is the only way. */
export function searchClient(): Client | null {
  const id = process.env.GOOGLE_SEARCH_CLIENT_ID?.trim(), secret = process.env.GOOGLE_SEARCH_CLIENT_SECRET?.trim(), back = returnAddress();
  return id && secret && back ? { id, secret, back } : null;
}

const MINUTES = 15;
/** Who is signing in: a member, and the browser they do it in. `session` is the value of their session cookie. */
export interface Who { member: string; session: string }
interface Begun { site: string; member: string; session: string; verifier: string }
const place = (state: string) => `${SERVICE}:${sha256(state)}`;

/**
 * Where to send the browser, for somebody who may change this site. What comes back is good once, for a quarter of an hour, and
 * only in the same browser. It has to be a link and not a form, because our pages let no form lead to another site.
 */
export async function beginSignIn(siteId: string, who: Who): Promise<string> {
  const client = searchClient();
  if (!client) throw new SearchProblem("install");
  const state = randomToken(32), verifier = randomToken(48), begun: Begun = { site: siteId, member: who.member, session: sha256(who.session), verifier };
  await dropOldSignIns();
  // What they gave before is taken back first. Afterwards that would end the new yes together with the old one.
  await revokePending({ member: who.member });
  await sql("insert into frondsight.leases (name, holder, until) values ($1, $2, now() + $3::int * interval '1 minute')", [place(state), encrypt(JSON.stringify(begun)), MINUTES]);
  return agreeAddress(client, state, verifier);
}
export const dropOldSignIns = () => sql("delete from frondsight.leases where name like $1 and until < now()", [`${SERVICE}:%`]);

/** `siteId` says where the browser belongs, as soon as that is known. `why` is for the address, and the page takes the words for it from SEARCH_SAID. */
export interface Returned { siteId: string | null; why: SearchWhy | null }
/**
 * What Google sent the browser back with. `may` is asked for the site before anything else happens, and gives it only when this
 * member may still change it. Whoever answers the browser sends it on at once: a page here could read the code in its address.
 */
export async function finishSignIn(given: URLSearchParams, who: Who, may: (siteId: string) => Promise<Site | null | undefined>): Promise<Returned> {
  const state = given.get("state") ?? "", [row] = state && state.length <= 200 ? await sql<{ holder: string }>("delete from frondsight.leases where name = $1 and until > now() returning holder", [place(state)]) : [];
  const begun = JSON.parse(decrypt(row?.holder) ?? "null") as Begun | null;
  if (!begun || begun.member !== who.member || !safeEqual(begun.session, sha256(who.session))) return { siteId: null, why: "stale" };
  const site = await may(begun.site), code = given.get("code") ?? "", client = searchClient();
  if (!site || site.id !== begun.site) return { siteId: null, why: "stale" };
  if (given.has("error")) return { siteId: site.id, why: given.get("error") === "access_denied" ? "refused" : "later" };
  try {
    if (!client) throw new SearchProblem("install");
    if (!code || code.length > 2_000) throw new SearchProblem("stale");
    const granted = await inTurn(site.id, () => tokenByCode(client, code, begun.verifier));
    // What Google gave comes first. It is good once, and the list of properties can still be read later.
    await save(site, { kind: "person", secret: granted.refresh, ends: granted.ends, member: who.member });
    await settle(site, granted);
    return { siteId: site.id, why: null };
  } catch (error) {
    if (isSearchProblem(error)) return { siteId: site.id, why: error.why };
    // Somebody took the site from them while Google was asked, see stillMay.
    if (!(await may(site.id))) return { siteId: null, why: "stale" };
    throw error;
  }
}

// Keeping it

const person = (member: string) => `${SERVICE}:${member}`;
/** Puts a connection in place of the one from before. The yes of somebody else whose last one that was is taken back. */
async function save({ id: siteId, hostnames }: Site, { kind, secret, ends, member }: { kind: "person" | "key"; secret: string; ends: string | null; member: string }) {
  await tx(async db => {
    // Google was asked in between, and that can take its time.
    await stillMay(db, siteId, member, "share");
    await db.query("select 1 from frondsight.sites where id = $1 for no key update", [siteId]);
    const old = (await db.query("select kind, created_by, settings from frondsight.outside where site_id = $1 and service = $2", [siteId, SERVICE])).rows[0] as Pick<Connection, "kind" | "created_by" | "settings"> | undefined;
    await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [person(member)]);
    if (old?.kind === "person" && (old.created_by !== member || kind === "key")) await endSearch(db, { sites: [siteId] });
    else await db.query("delete from frondsight.outside where site_id = $1 and service = $2", [siteId, SERVICE]);
    // Their yes from before was to be taken back. That would end this one as well.
    if (kind === "person") await db.query("delete from frondsight.chores where site_id is null and id like $1 and state ->> 'member' = $2", [`${REVOKE}%`, member]);
    // Who may see the terms, and those of which domains, was decided by the one whose account it is. A permission that ran out changes nothing about that, so a domain that waits for them goes on waiting.
    const { property, doors, hosts = hostnames }: Settings = old?.created_by === member ? old.settings : {};
    await db.query("insert into frondsight.outside (site_id, service, kind, secret_enc, settings, key_until, created_by) values ($1, $2, $3, $4, $5, $6, $7)", [siteId, SERVICE, kind, encrypt(secret), { property, doors, hosts }, ends, member]);
  });
  forgetKept(siteId);
}

const forGood = (why: SearchWhy) => why === "ended" || why === "key";
/** Writes down how a call went, for the page and for the next call. A connection that was made anew meanwhile stays as it is. */
export async function note(connection: Pick<Connection, "site_id" | "secret_enc" | "settings">, problem: SearchProblem | null, now = new Date()) {
  // Our own line was too long. That says nothing about Google or this connection.
  if (problem?.why === "full") return;
  const mine = "site_id = $1 and service = $2 and secret_enc = $3", ids = [connection.site_id, SERVICE, connection.secret_enc];
  if (!problem) {
    delete connection.settings.wait;
    return void await sql(`update frondsight.outside set asked_at = $4, ok_at = $4, error = null, settings = settings - '{wait,why,link}'::text[] where ${mine}`, [...ids, now]);
  }
  const { why, link } = problem, before = connection.settings.wait, times = before?.why === why ? before.times + 1 : 1;
  // Google's own advice for too many questions is a quarter of an hour, and when that did not help, the day. What is only down is asked sooner, and what a person has to mend not every time somebody looks.
  const minutes = why === "busy" ? (times === 1 ? 15 : 24 * 60) : why === "later" ? Math.min(60, 2 ** (times - 1) / 2) : 10;
  const wait: Wait = { until: new Date(now.getTime() + minutes * 60_000).toISOString(), times, why }, lasting = why !== "busy" && why !== "later";
  // The next question of the same page has to know it too.
  connection.settings = { ...connection.settings, wait };
  if (why === "wrong") console.error("[frondsight] Google did not understand a question about search terms.");
  await sql(`update frondsight.outside set asked_at = $4, error = case when $5::boolean then $6 else error end, settings = (settings - 'link') || $7::jsonb where ${mine}`,
    [...ids, now, lasting, problem.message, { wait, ...(lasting ? { why } : {}), ...(link ? { link } : {}) }]);
}
/** Why nothing is asked right now: the connection has ended, or Google wants to be left alone for a while. */
export function closedFor(connection: Connection, now = new Date()): SearchProblem | null {
  const { why, wait, link } = connection.settings;
  if (connection.error && why && forGood(why)) return new SearchProblem(why, connection.error);
  return wait && new Date(wait.until) > now ? new SearchProblem(wait.why, wait.why === why && connection.error ? connection.error : undefined, link ?? null) : null;
}

/** The connection of a site and its property, ready to be asked. `later` are domains whose terms are not in it, see readOf. Throws a `SearchProblem` that says what is missing. */
export async function openSearch(site: Site): Promise<{ connection: Connection; property: Property; later: string[] }> {
  const connection = await connectionOf(site.id);
  if (!connection) throw new SearchProblem("none");
  const closed = closedFor(connection);
  // After a connection has ended nothing of it is shown any more, not even what was kept.
  if (closed && forGood(closed.why)) throw closed;
  if (!connection.settings.property) throw closed ?? new SearchProblem("choose");
  const { later, ...property } = readOf(connection.settings.property, site.hostnames, connection.settings.hosts);
  return { connection, property, later };
}

/** The right for one call. A new one is asked for when the last has run out, or was refused. Only this process remembers it. */
export async function accessOf(connection: Pick<Connection, "site_id" | "kind" | "secret_enc">, refused: string | null = null, signal?: AbortSignal): Promise<Access> {
  for (let turn = "", tries = 0; ; tries++) {
    const access = await kept(connection.site_id, `google ${sha256(connection.secret_enc)}${turn}`, 3_300, () => newAccess(connection, signal));
    // One after the other: what took the place of a right that has run out can have run out as well.
    if ((access.until > Date.now() && access.token !== refused) || tries > 10) return access;
    turn = `:${sha256(access.token)}`;
  }
}
async function newAccess({ kind, secret_enc }: Pick<Connection, "kind" | "secret_enc">, signal?: AbortSignal): Promise<Access> {
  const secret = decrypt(secret_enc);
  if (secret === null) throw new SearchProblem("ended", "What was saved for this connection cannot be read any more, because APP_SECRET is not the one it was saved with. Connect once more.");
  if (kind === "key") return tokenByKey(JSON.parse(secret) as ServiceKey, signal);
  const client = searchClient();
  if (!client) throw new SearchProblem("install");
  return tokenByRefresh(client, secret, signal);
}
/** Runs a call to Google with the right that goes with it, in this site's turn. One that Google does not take is asked for anew, once. */
export const withAccess = <T>(connection: Pick<Connection, "site_id" | "kind" | "secret_enc">, work: (access: Access) => Promise<T>, signal?: AbortSignal): Promise<T> => inTurn(connection.site_id, async () => {
  const access = await accessOf(connection, null, signal);
  try { return await work(access); } catch (error) { if (!isSearchProblem(error) || error.why !== "ended") throw error; }
  return work(await accessOf(connection, access.token, signal));
});

// The property

/** Looks up which property belongs to the site. One that was chosen before stays, as long as the account still sees it. */
async function settle(site: Site, access?: Access, signal?: AbortSignal): Promise<string[]> {
  const connection = await connectionOf(site.id);
  if (!connection) throw new SearchProblem("none");
  try {
    const urls = await (access ? inTurn(site.id, () => listProperties(access, signal)) : withAccess(connection, access => listProperties(access, signal), signal)), { property: old, hosts = site.hostnames } = connection.settings;
    await setSettings(connection, { property: old && urls.includes(old) ? old : chooseProperty(urls, hosts)?.siteUrl ?? null, ...(connection.settings.hosts ? {} : { hosts }) });
    await note(connection, null);
    return urls;
  } catch (error) { if (isSearchProblem(error)) await note(connection, error); throw error; }
}
async function setSettings(connection: Pick<Connection, "site_id" | "secret_enc">, change: { property?: string | null; hosts?: string[]; doors?: Doors }) {
  await tx(async db => {
    const { rowCount } = await db.query("update frondsight.outside set settings = jsonb_strip_nulls(settings || $4::jsonb) where site_id = $1 and service = $2 and secret_enc = $3 and settings is distinct from jsonb_strip_nulls(settings || $4::jsonb)", [connection.site_id, SERVICE, connection.secret_enc, change]);
    // An answer about another property would stand under this one.
    if (rowCount && "property" in change) await db.query("delete from frondsight.outside_answers where site_id = $1 and service = $2", [connection.site_id, SERVICE]);
  });
}

export interface Choice { siteUrl: string; name: string; /** It has to do with one of the site's hostnames. */ fits: boolean; chosen: boolean }
/**
 * The properties that can be chosen, asked for anew. The whole list is only for the member who connected. It can name sites of
 * other people that the same Google account looks after, so everybody else sees those that cover a domain of this site, by the
 * domains that it had then. Otherwise a domain more would bring one more of them.
 */
export async function searchProperties(site: Site, member: string): Promise<Choice[]> {
  const urls = await settle(site), connection = await connectionOf(site.id), own = connection?.created_by === member, agreed = connection?.settings.hosts ?? site.hostnames;
  return urls.map(siteUrl => ({ siteUrl, name: nameOfProperty(siteUrl), fits: own ? fits(siteUrl, site.hostnames) : covers(siteUrl, agreed), chosen: connection?.settings.property === siteUrl })).filter(choice => own || choice.fits || choice.chosen)
    .sort((a, b) => Number(b.fits) - Number(a.fits) || (a.name < b.name ? -1 : 1));
}
/** Takes one of the list. What is not in it for this member is refused, whatever a form says. */
export async function setProperty(site: Site, member: string, siteUrl: string): Promise<void> {
  const choices = await searchProperties(site, member), connection = await connectionOf(site.id);
  if (!connection) throw new SearchProblem("none");
  if (!choices.some(choice => choice.siteUrl === siteUrl)) throw new SearchProblem("denied");
  // Whoever connected it agrees to what stands on the page from then on. A domain that waits for them goes on waiting, because this is about something else.
  const agreed = connection.settings.hosts ?? site.hostnames, { hosts } = readOf(siteUrl, site.hostnames, agreed);
  await setSettings(connection, { property: siteUrl, ...(connection.created_by === member ? { hosts: [...new Set([...agreed, ...hosts])] } : {}) });
}
/** Lets the terms of domains in that the site got later. `hosts` are the ones that whoever connected it saw: another can have come while they looked. */
export async function takeIn(site: Site, member: string, hosts: readonly string[]): Promise<void> {
  const connection = await connectionOf(site.id);
  if (!connection) throw new SearchProblem("none");
  if (connection.created_by !== member) throw new Error("Only whoever connected Search Console can do this, because it shows what their account can read.");
  await setSettings(connection, { hosts: [...new Set([...(connection.settings.hosts ?? site.hostnames), ...site.hostnames.filter(host => hosts.includes(host))])] });
}

/** Keeps a pasted key and looks what it can read. A new account can read nothing until somebody adds its address, so none is no mistake yet. Throws a sentence when the key itself is wrong. */
export async function connectSearchKey(site: Site, member: string, text: string): Promise<void> {
  const key = readServiceKey(text);
  // A key that Google does not know is not kept.
  const access = await inTurn(site.id, () => tokenByKey(key));
  await save(site, { kind: "key", secret: JSON.stringify(key), ends: null, member });
  await settle(site, access);
}

// What a page shows of it

export interface SearchState {
  /** Whether signing in is offered here. Without it, only a key. */ signIn: boolean; /** The address that has to stand in the client at Google, for whoever sets it up. */ returnAddress: string | null;
  connected: boolean; kind: "person" | "key" | null; /** Null when they are gone. A key stays without them. */ by: { id: string; email: string } | null;
  /** The address to add in Search Console, when a key is used. */ address: string | null;
  property: { siteUrl: string; name: string } | null; /** The part of it that is shown, when that is not all. */ part: string[] | null; /** Domains of the site whose terms are left out until whoever connected it lets them in. */ later: string[]; doors: Doors;
  /** What is wrong and what helps. */ problem: { why: SearchWhy; text: string; link: string | null } | null;
  /** When a yes that was given for a time ends. */ until: Date | null; okAt: Date | null;
}
export async function searchState(siteId: string): Promise<SearchState> {
  const row = await one<Connection & { hostnames: string[]; email: string | null }>(`select o.*, s.hostnames, (select m.email from frondsight.members m join frondsight.workspace_members p on p.member_id = m.id where m.id = o.created_by and p.workspace_id = s.workspace_id and ${REACHES}) as email
    from frondsight.outside o join frondsight.sites s on s.id = o.site_id where o.site_id = $1 and o.service = $2`, [siteId, SERVICE]);
  const none: SearchState = { signIn: searchClient() !== null, returnAddress: returnAddress(), connected: false, kind: null, by: null, address: null, property: null, part: null, later: [], doors: { api: false, shared: false }, problem: null, until: null, okAt: null };
  if (!row) return none;
  const { property, hosts, doors, link } = row.settings, read = property ? readOf(property, row.hostnames, hosts) : null, closed = closedFor(row), why = closed?.why ?? (row.error ? row.settings.why : undefined) ?? (property ? undefined : "choose");
  let address: string | null = null;
  if (row.kind === "key") try { address = (JSON.parse(decrypt(row.secret_enc) ?? "null") as ServiceKey | null)?.client_email ?? null; } catch { /* a page without the address is better than none */ }
  return { ...none, connected: true, kind: row.kind, by: row.created_by && row.email ? { id: row.created_by, email: row.email } : null, address, property: property ? { siteUrl: property, name: nameOfProperty(property) } : null, part: read?.narrowed ? read.hosts : null, later: read?.later ?? [], doors: { ...none.doors, ...doors },
    problem: why ? { why, text: closed?.message ?? row.error ?? SEARCH_SAID[why], link: link ?? null } : null, until: row.key_until, okAt: row.ok_at };
}

/** Asks Google again whether everything is in order, for a button that says so, and once a day. */
export async function checkSearch(site: Site, signal?: AbortSignal): Promise<SearchState> {
  await settle(site, undefined, signal).catch(error => { if (!isSearchProblem(error)) throw error; });
  return searchState(site.id);
}

/** Opens the terms for the API or for shared pages, or closes them. Only the member whose account it is can agree to that. */
export async function setDoors(siteId: string, member: string, doors: Doors): Promise<void> {
  const connection = await connectionOf(siteId);
  if (!connection) throw new SearchProblem("none");
  if (connection.kind === "person" && connection.created_by !== member) throw new Error("Only the person who connected Search Console can change this, because it is their Google account.");
  await setSettings(connection, { doors: { api: doors.api === true, shared: doors.shared === true } });
}
/** Whether the terms may be shown there. In the app everybody who may see the reports sees them. They are never in a download. */
export async function mayShow(siteId: string, where: "app" | "api" | "shared" | "download"): Promise<boolean> {
  if (where === "app" || where === "download") return where === "app";
  return (await connectionOf(siteId))?.settings.doors?.[where] === true;
}

// Ending it

/** Chores of the install whose name begins like this hold the yes of a person that Google still has to be told about. */
export const REVOKE = "revoke:";
/** The sites of a workspace whose terms come with the Google account of a person, and who that is. */
export const connectedBy = (workspaceId: string) => sql<{ site: string; by: string }>("select o.site_id as site, o.created_by as by from frondsight.outside o join frondsight.sites s on s.id = o.site_id where s.workspace_id = $1 and s.closed_at is null and o.service = $2 and o.kind = 'person' and o.created_by is not null order by s.created_at, s.id", [workspaceId, SERVICE]);
/**
 * Ends connections in the transaction that ends what they belong to: when a site, a workspace or an account is deleted, or
 * somebody leaves a workspace. It comes before that, because everything goes with a site. When it was the last connection of a
 * person, what Google has to be told goes into a chore, encrypted as it is, because Google cannot be called from in here.
 * A key belongs to nobody who leaves, so it stays until its site goes. `of` are the sites that a member loses, without it all of
 * theirs. Gives back how many connections ended.
 */
export async function endSearch(db: Queryable, which: { sites: readonly string[] } | { member: string; of?: readonly string[] }): Promise<number> {
  const params = new Params(), service = params.add(SERVICE), mine = "sites" in which ? `o.site_id = any(${params.add([...which.sites])}::text[])`
    : `o.kind = 'person' and o.created_by = ${params.add(which.member)}::uuid${which.of === undefined ? "" : ` and o.site_id = any(${params.add([...which.of])}::text[])`}`;
  // Two who end the last two connections of one person at the same moment would each see the other's still there.
  const people = (await db.query(`select distinct o.created_by::text as member from frondsight.outside o where o.service = ${service} and o.kind = 'person' and o.created_by is not null and ${mine} order by 1`, params.values)).rows;
  for (const { member } of people) await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [person(member)]);
  const { rowCount } = await db.query(
    `with gone as (delete from frondsight.outside o where o.service = ${service} and ${mine} returning o.site_id, o.kind, o.secret_enc, o.created_by, o.created_at)
     insert into frondsight.chores (id, state) select '${REVOKE}' || gen_random_uuid(), jsonb_build_object('token', g.secret_enc, 'member', g.created_by) from (
       select distinct on (coalesce(created_by::text, site_id)) * from gone where kind = 'person' order by coalesce(created_by::text, site_id), created_at desc) g
     where g.created_by is null or not exists (select 1 from frondsight.outside o where o.service = ${service} and o.kind = 'person' and o.created_by = g.created_by and not exists (select 1 from gone where gone.site_id = o.site_id))`, params.values);
  return rowCount ?? 0;
}
/**
 * Tells Google about every yes that has to be taken back, or about those of one member, and gives back how many that were. What
 * Google answers changes nothing: a yes that it does not know any more is gone as well. When it does not answer, it is told
 * again later, for two days.
 */
export async function revokePending({ member, signal }: { member?: string; signal?: AbortSignal } = {}): Promise<number> {
  for (let done = 0; ; done++) {
    if (signal?.aborted) return done;
    const [row] = await sql<{ id: string; state: { token?: string; member?: string }; failed: number }>(`delete from frondsight.chores where id = (select id from frondsight.chores where site_id is null and id like $1 and next_at <= now()
      and ($2::text is null or state ->> 'member' = $2) order by next_at, id limit 1 for update skip locked) and site_id is null returning id, state, failed`, [`${REVOKE}%`, member ?? null]);
    if (!row) return done;
    const token = decrypt(row.state.token);
    // Without APP_SECRET as it was nobody can read it. And whoever has connected again in the meantime wants to keep that.
    if (token === null || (row.state.member && await one("select 1 from frondsight.outside where service = $1 and kind = 'person' and created_by::text = $2", [SERVICE, row.state.member]))) continue;
    try { await takeBack(token, signal); } catch (error) {
      if (!isSearchProblem(error)) throw error;
      if (row.failed < 9) await sql("insert into frondsight.chores (id, state, failed, next_at, error) values ($1, $2, $3, now() + $4::int * interval '1 minute', $5) on conflict do nothing", [row.id, row.state, row.failed + 1, 5 * 2 ** row.failed, error.message]);
      return done;
    }
  }
}
/** Where a person sees and ends what they have agreed to. It is read in a message, so it stands there short. */
const PERMISSIONS = "myaccount.google.com/permissions";
/** Takes the connection of a site away, with every answer that was kept. Gives back what to tell `member`: whether the account behind it is used elsewhere is for whoever it belongs to, because that can be in a workspace that nobody else here knows of. */
export async function disconnectSearch(siteId: string, member?: string): Promise<string> {
  const connection = await connectionOf(siteId);
  if (!connection) return "Search Console was not connected.";
  const revoked = await tx(db => endSearch(db, { sites: [siteId] }));
  forgetKept(siteId);
  if (connection.kind === "key") return "The key and the terms are deleted here. Delete the key in Google Cloud as well, and take its address out of Search Console, under Settings, Users and permissions.";
  if (connection.created_by !== member) return "The terms of this site are deleted. The permission at Google ends as well, unless whoever gave it uses it for another site.";
  return revoked ? "The terms are deleted, and Google is told in a moment that the permission has ended."
    : `The terms of this site are deleted. The permission at Google stays, because another site uses it. You can take it back at ${PERMISSIONS}, and then it ends for all of them.`;
}
