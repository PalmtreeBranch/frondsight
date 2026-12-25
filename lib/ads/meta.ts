import { one, sql, type Queryable } from "../core/db.ts";
import { askedToWait, callOut, OutsideProblem } from "../core/outside.ts";
import { decrypt, encrypt } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";
import { cleanCampaign, cleanTag } from "../ingest/privacy.ts";
import { isoDate, localDate } from "../query/range.ts";
import type { Doubled } from "../spend.ts";
import { storing, tally } from "../usage/meter.ts";
import { currencyIn, PLATFORM, totalOf, type Cost } from "./costs.ts";
import { exchange as rates, type Exchange } from "./rates.ts";
import { alone, doubledBy, saveCosts, sourceNames } from "./save.ts";
import { whomToAsk, type Insider } from "../auth/rights.ts";

/**
 * What the ads at Meta cost, read once a day with a token that the customer makes in an app of their own. Such an app needs no
 * review, because it reads nobody's account but its owner's.
 *
 * All of this was built after Meta's pages and tried against a made-up Meta. No real account was ever read with it, and the
 * page that offers it has to say so.
 */
export const META_TEST = "Test version. We have not tried this with a real account yet. Compare the totals, and write to us if they differ.";
const SERVICE = "meta_ads", HOST = "graph.facebook.com";
/** The newest version that is known here. An app may only use the one that was newest when it was made, or a newer one. When Meta has ended it, the next one is tried, up to `LAST`. */
const VERSION = 27, LAST = 32;
const DAYS = 30, MONTHS = 37, ROWS = 500, PAGES = 40, WORTH = 2_500, FIRST_STEP = 3, LONGEST_STEP = 90, KNOWN = 10_000, NAMED = 500;
const DAY = 86_400_000, MINUTE = 60_000;

export type MetaWhy = "none" | "choose" | "token" | "lost" | "right" | "app" | "proof" | "currency" | "busy" | "later" | "large" | "ended" | "wrong";
export const META_SAID: Record<MetaWhy, string> = {
  none: "Meta is not connected.",
  choose: "Choose the ad accounts to read.",
  token: "Meta does not accept this token, or not any more. Make a new one as in step 7, and paste it here.",
  lost: "The stored token cannot be read any more. Paste it once more.",
  right: "This token may not read the ad account. Give its user the account with View performance, as in step 6. If that is done, make a new token and tick ads_read, as in step 7.",
  app: "Meta has stopped your app. Open it at developers.facebook.com. It says there what is missing.",
  proof: "Your app wants a proof with every question, and FrondSight has none. In the app, open App settings, Advanced, Security, and switch off Require App Secret.",
  currency: "The ad account counts in another currency than this site.",
  busy: "Meta asks us to wait. We go on by ourselves.",
  later: "Meta does not answer as it should right now. We try again by ourselves.",
  large: "Meta could not give one day of this ad account, because it is too large.",
  ended: "Meta has ended the version that FrondSight speaks. Update FrondSight.",
  wrong: "Meta refused our question.",
};
/** What only a person can mend. The rest passes by itself. */
export const META_MEND: ReadonlySet<MetaWhy> = new Set(["token", "lost", "right", "app", "proof", "currency", "ended"]);
/** Something that Meta said no to, in words for the page. `minutes` is how long it wants to be left alone. */
export class MetaProblem extends Error {
  readonly why: MetaWhy; readonly minutes?: number;
  constructor(why: MetaWhy, text = META_SAID[why], minutes?: number) { super(text); this.name = "MetaProblem"; this.why = why; if (minutes !== undefined) this.minutes = minutes; }
}

// Questions

interface Session { token: string; /** The number of the version. */ version: number; /** Leave out what is only nice to have, because Meta did not know the name of it. */ plain?: boolean; signal?: AbortSignal }
const WAIT = new Set([4, 17, 341, 613]), LARGE = new Set(["100/1487534", "100/1504018", "2/1504038", "100/1504045", "2/1504045"]);
/** How many minutes Meta wants a pause, by the most that any of its counters says. */
function pauseIn(headers: Headers): number | undefined {
  try {
    const uses = Object.values(JSON.parse(headers.get("x-business-use-case-usage") ?? "{}") as Record<string, { estimated_time_to_regain_access?: number }[]>).flat().map(use => Number(use?.estimated_time_to_regain_access) || 0), most = Math.max(0, ...uses);
    if (most) return most;
  } catch { /* Not in a form that is known. */ }
  const ms = askedToWait(headers);
  return ms === undefined ? undefined : Math.ceil(ms / MINUTE);
}
function troubleOf({ code, sub, message }: { code: number; sub: number; message: string }, status: number, headers: Headers): MetaProblem {
  if (code === 190 || code === 102) return new MetaProblem("token");
  if (/appsecret_proof/i.test(message)) return new MetaProblem("proof");
  if (LARGE.has(`${code}/${sub}`)) return new MetaProblem("large");
  if (WAIT.has(code) || (code >= 80000 && code <= 80014) || status === 429) { const minutes = pauseIn(headers); return new MetaProblem("busy", undefined, minutes && Math.min(24 * 60, minutes)); }
  if (code === 200 && sub >= 5258001 && sub <= 5258009) return new MetaProblem("app");
  if (code === 10 || (code >= 200 && code <= 299) || (code === 100 && (sub === 33 || sub === 3191001))) return new MetaProblem("right");
  if (code === 1 || code === 2 || status >= 500 || !code) return new MetaProblem("later");
  // Its own words can hold parts of the question. The numbers are enough to look it up.
  return new MetaProblem("wrong", `${META_SAID.wrong} It gave the number ${code}${sub ? `/${sub}` : ""}. Write to us with this number.`);
}
/** One question, with the token in a header, so that it stands in no address. */
async function ask(session: Session, path: string, params: Record<string, string> = {}, method: "GET" | "POST" = "GET"): Promise<{ data: any; text: string }> {
  const query = new URLSearchParams(params).toString(), post = method === "POST";
  for (;;) {
    let answer, data: any;
    try {
      answer = await callOut(`https://${HOST}/v${session.version}.0/${path}${query && !post ? `?${query}` : ""}`, {
        ours: true, hosts: [HOST], method, timeout: 10_000, most: 8_000_000, ...(session.signal ? { signal: session.signal } : {}), ...(post ? { body: query } : {}),
        headers: { accept: "application/json", authorization: `Bearer ${session.token}`, ...(post ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
      });
      data = answer.json();
    } catch (error) {
      if (!(error instanceof OutsideProblem)) throw error;
      // A page in HTML, an answer that broke off, or nobody there.
      throw new MetaProblem("later", undefined, answer ? pauseIn(answer.headers) : undefined);
    }
    if (answer.ok && data && typeof data === "object" && !Array.isArray(data) && !data.error) return { data, text: answer.text() };
    const said = data?.error ?? {}, error = { code: Number(said.code) || 0, sub: Number(said.error_subcode) || 0, message: String(said.message ?? "") };
    if (error.code !== 2635) throw troubleOf(error, answer.status, answer.headers);
    if (session.version >= LAST) throw new MetaProblem("ended");
    session.version++;
  }
}
/** All pages of a list. A page can be empty and still have a next one. The address of the next one can hold the token, so only its mark is taken out of it. */
async function* pages(session: Session, path: string, params: Record<string, string>, enough?: () => boolean): AsyncGenerator<Record<string, unknown>[]> {
  const seen = new Set<string>();
  for (let after = "", rows = 0; ;) {
    const { data } = await ask(session, path, after ? { ...params, after } : params);
    if (!Array.isArray(data.data)) throw new MetaProblem("later");
    rows += data.data.length;
    yield data.data.filter((row: unknown) => row && typeof row === "object");
    if (!data.paging?.next || enough?.()) return;
    const next = data.paging.cursors?.after ?? URL.parse(String(data.paging.next))?.searchParams.get("after");
    if (typeof next !== "string" || !next || seen.has(next)) throw new MetaProblem("later");
    // So many full pages are too much for one go. So many empty ones are a list that never ends.
    if (seen.size + 1 >= PAGES) throw new MetaProblem(rows > PAGES * 25 ? "large" : "later");
    seen.add(next); after = next;
  }
}

export interface MetaAccount { id: string; name: string; currency: string; /** Its days begin and end here. */ zone: string }
const zoneOf = (name: unknown) => { try { new Intl.DateTimeFormat("en", { timeZone: String(name) }); return String(name); } catch { return "UTC"; } };
/** The ad accounts that a token can see. */
async function accountsOf(session: Session): Promise<MetaAccount[]> {
  const found: MetaAccount[] = [];
  for await (const rows of pages(session, "me/adaccounts", { fields: "account_id,name,currency,timezone_name", limit: "100" }, () => found.length >= 1_000)) for (const row of rows) {
    const id = String(row.account_id ?? row.id ?? "").replace(/^act_/, ""), currency = currencyIn(row.currency);
    if (/^\d{3,20}$/.test(id) && currency) found.push({ id, name: cleanTag(row.name) ?? `Account ${id}`, currency, zone: zoneOf(row.timezone_name) });
  }
  return found;
}

const STATUS = JSON.stringify([{ field: "campaign.effective_status", operator: "IN", value: ["ACTIVE", "PAUSED", "ARCHIVED", "DELETED", "IN_PROCESS", "WITH_ISSUES"] }]);
const days = (since: string, until: string) => ({ time_increment: "1", time_range: JSON.stringify({ since, until }), limit: String(ROWS) });
/** Archived and deleted campaigns come only when they are asked for by name. The clicks are those that led somewhere, as in Meta's own files. */
const byCampaign = (session: Session, since: string, until: string) => ({ level: "campaign", fields: `account_id,account_currency,campaign_id,campaign_name,spend${session.plain ? "" : ",impressions,inline_link_clicks"}`, filtering: STATUS, ...days(since, until) });
const on = (from: string, days: number) => new Date(Date.parse(from) + days * DAY).toISOString().slice(0, 10);
const whole = (value: unknown) => (/^\d{1,15}$/.test(String(value ?? "")) ? Number(value) : null);
interface Figure { day: string; amount: number; currency: string }
/** One row of an answer. Half a row is worse than none, because what it leaves out would be taken for a day without costs. */
function figure(row: Record<string, unknown>, since: string, until: string): Figure {
  const day = String(row.date_start ?? ""), amount = /^\d+(\.\d+)?$/.test(String(row.spend ?? "")) ? Number(row.spend) : NaN, currency = currencyIn(row.account_currency);
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || day < since || day > until || (row.date_stop !== undefined && row.date_stop !== day) || !Number.isFinite(amount) || !currency) throw new MetaProblem("later");
  return { day, amount: Math.round(amount * 100) / 100, currency };
}
function costOf(row: Record<string, unknown>, since: string, until: string): Cost {
  const { day, amount, currency } = figure(row, since, until), id = String(row.campaign_id ?? "");
  if (!/^\d{3,20}$/.test(id)) throw new MetaProblem("later");
  return { from: day, to: day, channel: PLATFORM.meta.channel, source: PLATFORM.meta.source, campaign: cleanCampaign(row.campaign_name), campaignId: id, amount, currency, impressions: whole(row.impressions), clicks: whole(row.inline_link_clicks) };
}

// The connection

interface Wait { until: string; times: number; why: MetaWhy }
interface Settings {
  accounts?: MetaAccount[]; /** The ones to read. */ chosen?: string[]; version?: number; plain?: boolean;
  /** The campaigns whose costs count. Without it all do, also new ones. */ only?: string[]; /** What the campaigns of each account are called, for whoever chooses. */ names?: Record<string, Record<string, string>>;
  /** The campaigns that came from each account: what is not there any more on a day is taken away, and that is known by these. */ campaigns?: Record<string, string[]>;
  /** The first and the last day that was read of each account. */ first?: Record<string, string>; last?: Record<string, string>;
  /** Somebody asked for older days. */ from?: string; /** When to read again. */ next?: string;
  why?: MetaWhy; wait?: Wait; doubled?: Doubled[];
}
interface Connection { site_id: string; secret_enc: string; settings: Settings; created_by: string | null; key_until: Date | null; created_at: Date; ok_at: Date | null; error: string | null }
const connectionOf = (siteId: string) => one<Connection>("select site_id, secret_enc, settings, created_by, key_until, created_at, ok_at, error from frondsight.outside where site_id = $1 and service = $2", [siteId, SERVICE]);
/** Who is asking: a member, and whether they are in for every site of the workspace. */
type Asking = Pick<Insider, "id" | "all">;
/** A token can see the ad accounts of other customers as well. Their names and numbers are for whoever brought it, and for people who are in for everything here. */
const seesAll = ({ created_by }: Connection, who?: Asking) => !!who && (who.all || who.id === created_by);
export const CHOOSES = "Only whoever connected Meta, or an editor or an admin who is in for every site, can choose the ad accounts.";
const MINE = "site_id = $1 and service = $2 and secret_enc = $3", idsOf = ({ site_id, secret_enc }: Connection) => [site_id, SERVICE, secret_enc];
/** Changes what is known about a connection, as long as it is still the same one. An `error` of null takes away what was wrong. */
async function change(connection: Connection, settings: Partial<Settings>, without: readonly (keyof Settings)[] = [], { error, asked, ok }: { error?: string | null; asked?: Date; ok?: Date } = {}) {
  for (const key of without) delete connection.settings[key];
  Object.assign(connection.settings, settings);
  await sql(`update frondsight.outside set settings = (settings - $4::text[]) || $5::jsonb, error = case when $6::boolean then $7 else error end, asked_at = coalesce($8, asked_at), ok_at = coalesce($9, ok_at) where ${MINE}`,
    [...idsOf(connection), without, settings, error !== undefined, error ?? null, asked ?? null, ok ?? null]);
}
export const META_CHORE = "ads-meta";
/** Lets the next round begin anew, and now instead of tonight. What somebody was told already is not told again because of it. */
const wake = (siteId: string) => sql(`insert into frondsight.chores as c (id, site_id) values ($1, $2) on conflict (id, coalesce(site_id, '')) do update set next_at = least(c.next_at, now()), failed = 0, state = c.state - 'reading'`, [META_CHORE, siteId]);

const tokenIn = (text: string) => { const token = text.trim(); if (!/^[\x21-\x7e]{20,8000}$/.test(token)) throw new Error("Paste the token as Meta shows it, in one piece."); return token; };
/**
 * Connects a site, or gives it a new token. Whoever may change the site may do this. A token that Meta does not know is not
 * kept. `days` is what somebody chose at Meta for how long it holds: 60, or null for ever. Reads for the first time within a
 * minute or two. Throws a `MetaProblem`, or an error with a sentence.
 */
export async function connectMeta(site: Site, member: string, text: string, { days = null, now = new Date() }: { days?: 60 | null; now?: Date } = {}): Promise<void> {
  const session: Session = { token: tokenIn(text), version: VERSION }, before = await connectionOf(site.id);
  const accounts = await accountsOf(session).catch(error => { throw error instanceof MetaProblem && (error.why === "later" || error.why === "busy") ? new MetaProblem(error.why, "Meta does not answer right now, so the token could not be checked. Try again in some minutes.") : error; });
  if (!accounts.length) throw new MetaProblem("right", "The token works, but it can see no ad account. Give the user of the token the account with View performance, as in step 6.");
  const ids = new Set(accounts.map(({ id }) => id)), kept = (before?.settings.chosen ?? []).filter(id => ids.has(id)), chosen = kept.length ? kept : accounts.length === 1 ? [accounts[0].id] : [];
  const { campaigns, first, last, names, only } = before?.settings ?? {}, settings: Settings = { accounts, chosen, version: session.version, ...(campaigns ? { campaigns } : {}), ...(first ? { first } : {}), ...(last ? { last } : {}), ...(names ? { names } : {}), ...(only ? { only } : {}) };
  await sql(`insert into frondsight.outside (site_id, service, kind, secret_enc, settings, key_until, created_by) values ($1, $2, 'key', $3, $4, $5, $6)
    on conflict (site_id, service) do update set secret_enc = excluded.secret_enc, settings = excluded.settings, key_until = excluded.key_until, created_by = excluded.created_by, created_at = now(), asked_at = null, ok_at = null, error = null`,
  [site.id, SERVICE, encrypt(session.token), settings, days ? new Date(now.getTime() + days * DAY) : null, member]);
  await wake(site.id);
}

/** The costs that came from an account: those of its campaigns, from the first day that was read on. Older days came from somebody's own file. */
const FROM_ACCOUNT = "site_id = $1 and ((utm_source = $2 and campaign_id = any($3) and first_day >= $4 and external_id is null) or starts_with(external_id, $5))";
const fromAccount = async (db: Queryable, siteId: string, { campaigns, first }: Settings, id: string) =>
  [siteId, (await sourceNames(db, siteId)).get(PLATFORM.meta.source) ?? PLATFORM.meta.source, campaigns?.[id] ?? [], first?.[id] ?? "9999-12-31", `api:${restOf(id)}`];
/** How many costs came from Meta, for whoever is asked whether they go along when the connection ends. */
export async function countMetaCosts(siteId: string): Promise<number> {
  const settings = (await connectionOf(siteId))?.settings ?? {};
  let count = 0;
  for (const id of Object.keys(settings.campaigns ?? {})) count += (await one<{ n: number }>(`select count(*)::int as n from frondsight.spend where ${FROM_ACCOUNT}`, await fromAccount(alone, siteId, settings, id)))!.n;
  return count;
}
/** Takes them away again. */
async function takeAway(db: Queryable, siteId: string, settings: Settings, accounts: readonly string[]): Promise<number> {
  await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`spend:${siteId}`]);
  let gone = 0, freed = 0;
  for (const id of accounts) {
    const { rows } = await db.query(`delete from frondsight.spend where ${FROM_ACCOUNT} returning 100 + octet_length(concat(auto_channel, utm_source, title, campaign_id, external_id)) as bytes`, await fromAccount(db, siteId, settings, id));
    gone += rows.length; freed += rows.reduce((sum, row) => sum + row.bytes, 0);
  }
  if (freed) tally(db, new Date(), { bytes: -freed });
  return gone;
}
/** The campaigns that somebody can choose from: the chosen ones first, then the newest, whose numbers are the highest. There is room for so many. */
const toChoose = (all: Record<string, string>, only: readonly string[] = []) => Object.fromEntries(Object.entries(all).sort(([a], [b]) => Number(only.includes(b)) - Number(only.includes(a)) || b.length - a.length || (a < b ? 1 : -1)).slice(0, NAMED));
/** What somebody ticked, out of what the accounts in `chosen` have. Nothing may count only for as long as somebody meant it, so an empty choice is none. */
function pickedOf({ names = {} }: Settings, chosen: readonly string[], only: readonly string[] | null): string[] | null {
  const known = new Set(chosen.flatMap(id => Object.keys(names[id] ?? {}))), picked = only && [...new Set(only)].filter(id => known.has(id)).sort();
  if (picked && !picked.length) throw new Error("Choose at least one campaign of the accounts that count, or let all of them count.");
  return picked;
}
/** The campaigns whose costs count: some of them, or with null all, also those that are still to come. Everything that was read is read once more, so that the days before follow as well. */
async function chooseCampaigns(connection: Connection, picked: string[] | null): Promise<void> {
  const { chosen = [], first = {}, only: before } = connection.settings;
  if (picked?.join() === before?.join()) return;
  const from = chosen.flatMap(id => first[id] ?? []).sort()[0];
  await change(connection, { ...(picked ? { only: picked } : {}), ...(from ? { from } : {}) }, ["next", "wait", ...(picked ? [] : ["only" as const])]);
}
/** Which accounts to read. `amounts` also deletes what came from the ones that are not read any more. Whoever chose the account of somebody else first wants that. */
export async function setMetaAccounts(site: Site, who: Asking, ids: readonly string[], { amounts = false, only }: { amounts?: boolean; /** Which campaigns count, or null for all. Left out, that stays as it is. */ only?: readonly string[] | null } = {}): Promise<void> {
  const connection = await connectionOf(site.id);
  if (!connection) throw new MetaProblem("none");
  if (!seesAll(connection, who)) throw new Error(`${CHOOSES}${await whomToAsk(site.workspace_id)}`);
  const { accounts = [], chosen: before = [] } = connection.settings, chosen = accounts.map(({ id }) => id).filter(id => ids.includes(id)), left = before.filter(id => !chosen.includes(id));
  if (!chosen.length) throw new MetaProblem("choose");
  // Before anything is saved, because an account that goes can take the last ticked campaign with it.
  const picked = only === undefined ? undefined : pickedOf(connection.settings, chosen, only);
  // From here on, a round that is still reading the others begins anew.
  await change(connection, { chosen }, ["next", "wait", "why", "doubled"], { error: null });
  if (amounts && left.length) {
    await storing(site, db => takeAway(db, site.id, connection.settings, left), { slow: true });
    const without = <T>(all: Record<string, T> = {}) => Object.fromEntries(Object.entries(all).filter(([id]) => !left.includes(id)));
    await change(connection, { campaigns: without(connection.settings.campaigns), first: without(connection.settings.first), last: without(connection.settings.last), names: without(connection.settings.names) });
  }
  if (picked !== undefined) await chooseCampaigns(connection, picked);
  await wake(site.id);
}
/** Reads once more now: after something was mended at Meta, or with `from` for days that are older than the last thirty. Meta keeps 37 months. */
export async function readMetaSoon(siteId: string, from?: string): Promise<void> {
  const connection = await connectionOf(siteId);
  if (!connection) throw new MetaProblem("none");
  if (from !== undefined && (!/^\d{4}-\d\d-\d\d$/.test(from) || Number.isNaN(Date.parse(from)))) throw new Error("Give the first day as 2026-12-31.");
  // A token that was turned down gets one more chance here, because somebody asked for it.
  await change(connection, from ? { from } : {}, ["next", "wait", "why"], { error: null });
  await wake(siteId);
}
/** Ends the connection. The token is deleted here, and with `amounts` also every cost that came with it. Gives back what to say. */
export async function disconnectMeta(site: Site, { amounts = false }: { amounts?: boolean } = {}): Promise<string> {
  // The row goes first. A round that is just saving holds it, and after that none can save any more.
  const gone = await storing(site, async db => {
    const { rows: [row] } = await db.query("delete from frondsight.outside where site_id = $1 and service = $2 returning settings", [site.id, SERVICE]);
    await db.query("delete from frondsight.chores where id = $1 and site_id = $2", [META_CHORE, site.id]);
    return !row ? null : amounts ? takeAway(db, site.id, row.settings, Object.keys(row.settings.campaigns ?? {})) : 0;
  }, { slow: true });
  if (gone === null) return META_SAID.none;
  return `The token is deleted here. ${amounts ? (gone ? "The costs that came with it are deleted as well." : "No costs had come with it.") : "The costs stay."} At Meta, you can delete the user of the token too, at business.facebook.com/settings, under Users, System users.`;
}

export interface MetaState {
  /** META_TEST. */ label: string; connected: boolean;
  /** Whether they choose the accounts. Whoever does not is told of those that are read, and of no other. */ chooses: boolean;
  /** `last` is the last day whose costs are here. */ accounts: (MetaAccount & { chosen: boolean; last: string | null })[];
  /** What there is to choose from, for whoever chooses. */ campaigns: { id: string; name: string; account: string; chosen: boolean }[]; /** All campaigns count, also new ones. */ every: boolean;
  /** What is wrong and what helps. */ problem: { why: MetaWhy; text: string } | null; /** Not everything has been read yet. */ reading: boolean;
  /** When it was connected, when Meta gave everything for the last time, and when it is read again. */ since: Date | null; okAt: Date | null; next: Date | null; /** When the token ends, by what was said about it. */ until: Date | null;
  /** On these days Meta's campaigns add up to less than the account. The rest stands as a cost without a campaign, here in the currency of the site. */ rest: { days: number; amount: number } | null;
  /** Costs from somewhere else for the same ads and days. Both count. */ doubled: Doubled[];
}
/** For the page of `who`, and without them only what anybody may know who is in for the site. Never holds the token. */
export async function metaState(siteId: string, who?: Asking): Promise<MetaState> {
  const connection = await connectionOf(siteId), { accounts = [], chosen = [], last = {}, why, wait, next, doubled = [], names = {}, only } = connection?.settings ?? {}, chooses = !!connection && seesAll(connection, who);
  const rest = connection ? await one<{ days: number; amount: number }>("select count(*)::int as days, coalesce(sum(amount), 0) as amount from frondsight.spend where site_id = $1 and starts_with(external_id, $2)", [siteId, `api:${REST}`]) : null;
  const problem = !connection ? null : connection.error && why ? { why, text: connection.error } : !chosen.length ? { why: "choose" as const, text: chooses ? META_SAID.choose : "No ad account is chosen yet, so no costs come." } : wait ? { why: wait.why, text: META_SAID[wait.why] } : null;
  return {
    label: META_TEST, connected: !!connection, chooses, accounts: accounts.filter(({ id }) => chooses || chosen.includes(id)).map(account => ({ ...account, chosen: chosen.includes(account.id), last: last[account.id] ?? null })), problem,
    campaigns: chooses ? accounts.filter(({ id }) => chosen.includes(id)).flatMap(account => Object.entries(names[account.id] ?? {}).map(([id, name]) => ({ id, name, account: account.name, chosen: !only || only.includes(id) }))).sort((a, b) => a.name.localeCompare(b.name, "en") || (a.id < b.id ? -1 : 1)) : [], every: !only,
    reading: !!connection && chosen.length > 0 && !next && !connection.error, since: connection?.created_at ?? null, next: next ? new Date(next) : null, okAt: connection?.ok_at ?? null, until: connection?.key_until ?? null, rest: rest?.days ? rest : null, doubled,
  };
}

// Reading

/** What Meta counts for the whole account and for none of its campaigns, on one day. The id keeps two accounts apart. */
const REST = "meta:", restOf = (account: string, day = "") => `${REST}${account}:${day}`;
/** Where a round stopped, for the next one. An account can be too large for one. */
export interface Reading {
  /** Everything that this reading is about. When that changes, a new one begins. */ chosen: string[]; /** The campaigns that count, when they were chosen. */ only?: string; /** Still to read, the first one now. */ accounts: string[]; /** The first and the last day of it that are still to read. */ since?: string; until?: string;
  /** Older days that somebody asked for. */ from?: string; /** How many days to ask for at once. */ step: number; /** More than so many were too much for this account. */ most?: number; /** How often the time was up in the middle of a single day. */ late?: number;
  /** What Meta works out by itself, because it was too much to wait for. */ report?: { id: string; asked: string; tries: number };
  /** Accounts that could not be read. */ failed?: { why: MetaWhy; text: string }[]; doubled?: Doubled[];
}
const yesterday = (now: Date, zone: string) => on(isoDate(now, zone), -1);
/** In the night after the day is over, a few hours into it, and not everybody at the same moment. Meta's figures for a day are not ready when it ends. */
export function nextNight(now: Date, zone: string, siteId: string): Date {
  const spread = [...siteId].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 120, 7);
  for (let at = Math.ceil(now.getTime() / 3_600_000) * 3_600_000; ; at += 3_600_000) if (localDate(new Date(at), zone).hour === 3) return new Date(at + spread * MINUTE);
}

/** The days of one account, by day and campaign, with the rest that no campaign stands for. */
async function readDays(session: Session, account: MetaAccount, since: string, until: string, report?: string): Promise<{ costs: Cost[]; totals: Map<string, number>; /** The campaigns by number, with their names as Meta writes them. */ called: Record<string, string> }> {
  const place = `act_${account.id}/insights`, totals = new Map<string, number>(), costs: Cost[] = [], called: Record<string, string> = {};
  // The sum comes first. Whatever is added while the campaigns are read does not look like a rest then.
  for await (const rows of pages(session, place, { level: "account", fields: "account_id,account_currency,spend", ...days(since, until) })) for (const row of rows) { const { day, amount } = figure(row, since, until); totals.set(day, (totals.get(day) ?? 0) + amount); }
  try { for await (const rows of pages(session, report ? `${report}/insights` : place, report ? { limit: String(ROWS) } : byCampaign(session, since, until))) for (const row of rows) { const cost = costOf(row, since, until); costs.push(cost); called[cost.campaignId!] = cleanTag(row.campaign_name) ?? cost.campaignId!; } }
  catch (error) {
    // A name that a later version does not know would stop everything, for something that is only nice to have.
    if (!(error instanceof MetaProblem) || error.why !== "wrong" || session.plain || report) throw error;
    session.plain = true;
    return readDays(session, account, since, until);
  }
  return { costs, totals, called };
}
/** Asks Meta to work it out by itself. The number of the report can be longer than a number may be here, so it is taken from the text. */
async function startReport(session: Session, account: MetaAccount, day: string): Promise<string> {
  const { text } = await ask(session, `act_${account.id}/insights`, byCampaign(session, day, day), "POST"), id = /"report_run_id"\s*:\s*"?(\d{3,25})/.exec(text)?.[1];
  if (!id) throw new MetaProblem("later");
  return id;
}
async function reportDone(session: Session, id: string): Promise<boolean | "failed"> {
  const { data } = await ask(session, id, { fields: "async_status,async_percent_completion" }), status = String(data.async_status ?? "");
  return /^Job (Failed|Skipped)$/i.test(status) ? "failed" : /^Job Completed$/i.test(status) && Number(data.async_percent_completion) === 100;
}

const some = (sum: number, count: number) => Math.max(.01 * Math.max(1, count), sum / 1_000);
/** What the campaigns leave open for each day. A campaign that Meta does not list any more, because somebody deleted it, keeps the costs that it had. */
async function withRest(site: Site, account: MetaAccount, known: readonly string[], costs: Cost[], totals: Map<string, number>): Promise<Cost[]> {
  const byDay = Map.groupBy(costs, ({ from }) => from), open = [...totals].map(([day, total]) => { const mine = byDay.get(day) ?? []; return { day, total, rest: total - totalOf(mine), mine }; }).filter(({ total, rest, mine }) => rest > some(total, mine.length));
  if (!open.length) return costs;
  const before = known.length ? await sql<{ day: string; id: string; title: string | null; amount: number; impressions: number | null; clicks: number | null }>(
    `select first_day as day, campaign_id as id, title, coalesce(was, amount) as amount, impressions, clicks from frondsight.spend
     where site_id = $1 and first_day = last_day and first_day = any($2::date[]) and campaign_id = any($3) and external_id is null and coalesce(was, amount) > 0 and coalesce(was_currency, $4) = $4 order by amount desc`, [site.id, open.map(({ day }) => day), known, account.currency]) : [];
  const all = [...costs];
  for (const { day, total, rest, mine } of open) {
    const listed = new Set(mine.map(({ campaignId }) => campaignId));
    let left = rest;
    for (const { id, title, amount, impressions, clicks } of before.filter(old => old.day === day && !listed.has(old.id))) {
      if (amount > left + some(total, 1)) continue;
      left -= amount;
      all.push({ from: day, to: day, channel: PLATFORM.meta.channel, source: PLATFORM.meta.source, campaign: title === id ? null : title, campaignId: id, amount, currency: account.currency, impressions, clicks });
    }
    if (left > some(total, mine.length)) all.push({ id: restOf(account.id, day), from: day, to: day, channel: PLATFORM.meta.channel, source: PLATFORM.meta.source, campaign: null, amount: Math.round(left * 100) / 100, currency: account.currency, impressions: null, clicks: null });
  }
  return all;
}

export interface ReadOptions { reading?: Reading | null; now?: Date; signal?: AbortSignal; /** How long to begin something new, in milliseconds. */ forMs?: number; exchange?: Exchange }
/**
 * Reads as much as fits into one round, the newest days first, and saves every piece as soon as it is there. `reading` is where
 * to go on, or null when all is read. `minutes` is how long to wait before that.
 */
export async function readMeta(site: Site, { reading, now = new Date(), signal, forMs = 9_000, exchange = rates }: ReadOptions = {}): Promise<{ reading: Reading | null; minutes?: number; problem: MetaProblem | null }> {
  const connection = await connectionOf(site.id), settings = connection?.settings ?? {}, chosen = (settings.accounts ?? []).filter(({ id }) => settings.chosen?.includes(id));
  if (!connection) return { reading: null, problem: new MetaProblem("none") };
  if (!chosen.length) return { reading: null, problem: new MetaProblem("choose") };
  // A token that Meta has turned down is not tried again. A new one makes a new connection.
  if (connection.error && (settings.why === "token" || settings.why === "lost")) return { reading: null, problem: new MetaProblem(settings.why) };
  if (settings.wait && Date.parse(settings.wait.until) > now.getTime()) return { reading: reading ?? null, minutes: Math.ceil((Date.parse(settings.wait.until) - now.getTime()) / MINUTE), problem: new MetaProblem(settings.wait.why) };
  const token = decrypt(connection.secret_enc), byId = new Map(chosen.map(account => [account.id, account])), started = Date.now(), all = chosen.map(({ id }) => id), same = (a: readonly string[], b: readonly string[]) => a.join() === b.join();
  const only = settings.only?.join(), plan: Reading = reading?.accounts?.length && same(reading.chosen ?? [], all) && reading.only === only ? structuredClone(reading) : { chosen: all, ...(only === undefined ? {} : { only }), accounts: [...all], step: FIRST_STEP, ...(settings.from ? { from: settings.from } : {}) }, begins = plan.accounts.length === all.length && !plan.until;
  const session: Session = { token: token ?? "", version: Math.max(VERSION, settings.version ?? 0), ...(settings.plain ? { plain: true } : {}), ...(signal ? { signal } : {}) };
  const stop = async (problem: MetaProblem) => { const minutes = await trouble(connection, problem, now); return { reading: problem.why === "token" || problem.why === "lost" ? null : plan, minutes, problem }; };
  if (!token) return stop(new MetaProblem("lost"));
  const nextAccount = () => { plan.accounts.shift(); delete plan.since; delete plan.until; delete plan.report; delete plan.late; delete plan.most; plan.step = FIRST_STEP; };
  // Once for each reading, so that an account that somebody just gave to the user of the token can be chosen, and a new name shows.
  if (begins) {
    try {
      const seen = await accountsOf(session), ids = new Set(seen.map(({ id }) => id)), fresh = [...seen, ...chosen.filter(({ id }) => !ids.has(id))];
      for (const account of seen) if (byId.has(account.id)) byId.set(account.id, account);
      if (JSON.stringify(fresh) !== JSON.stringify(settings.accounts)) await change(connection, { accounts: fresh, version: session.version });
    } catch (error) {
      if (signal?.aborted) return { reading: plan, minutes: 0, problem: null };
      if (!(error instanceof MetaProblem)) throw error;
      return stop(error);
    }
  }

  while (plan.accounts.length) {
    if (signal?.aborted || Date.now() - started > forMs) return { reading: plan, minutes: 0, problem: null };
    const account = byId.get(plan.accounts[0])!, last = yesterday(now, account.zone), oldest = on(isoDate(new Date(new Date(now).setUTCMonth(now.getUTCMonth() - MONTHS)), account.zone), 2);
    plan.until ??= last;
    plan.since ??= [plan.from && plan.from < on(last, 1 - DAYS) ? plan.from : on(last, 1 - DAYS), oldest].sort()[1];
    const until = plan.until, since = [plan.since, on(until, 1 - plan.step)].sort()[1], known = settings.campaigns?.[account.id] ?? [];
    try {
      if (account.currency !== site.currency && !site.convert) throw new MetaProblem("currency", `The ad account ${account.name} counts in ${account.currency}, and this site in ${site.currency}. Let this site count other currencies as well, in its settings, and the costs come.`);
      if (plan.report) {
        const done = await reportDone(session, plan.report.id);
        if (done === "failed" || (!done && now.getTime() - Date.parse(plan.report.asked) > 30 * MINUTE)) {
          if (plan.report.tries >= 3) throw new MetaProblem("large");
          plan.report = { id: await startReport(session, account, since), asked: now.toISOString(), tries: plan.report.tries + 1 };
          return { reading: plan, minutes: 1, problem: null };
        }
        if (!done) return { reading: plan, minutes: 1, problem: null };
      }
      const { costs, totals, called } = await readDays(session, account, since, until, plan.report?.id), found = await withRest(site, account, known, costs, totals), silent = !costs.length && !totals.size, campaigns = [...new Set([...found.flatMap(({ campaignId }) => campaignId ?? []), ...known])].slice(0, KNOWN);
      // What does not count is left out here, and so taken away where it was. Nobody knows whose the rest is, so it goes too.
      const rows = settings.only ? found.filter(({ campaignId }) => campaignId && settings.only!.includes(campaignId)) : found;
      // A rest that is gone has to go here too, and so has one that was never there.
      for (let day = since; day <= until; day = on(day, 1)) if (!rows.some(({ id }) => id === restOf(account.id, day))) rows.push({ id: restOf(account.id, day), from: day, to: day, channel: PLATFORM.meta.channel, source: PLATFORM.meta.source, campaign: null, amount: 0, currency: account.currency });
      // An answer with nothing in it is what an account without ads gives. What was paid before does not vanish because of it.
      const saved = await saveCosts(site.id, silent ? [] : rows, { ...(silent ? {} : { window: { from: since, to: until, source: PLATFORM.meta.source, campaigns } }), exchange, only: async db => !!(await db.query(`select 1 from frondsight.outside where ${MINE} for share`, idsOf(connection))).rows.length });
      if (saved.stopped) return { reading: null, minutes: 0, problem: null };
      const doubled = await doubledBy(site.id, rows.filter(({ amount }) => amount > 0));
      const first = settings.first?.[account.id];
      await change(connection, {
        campaigns: { ...settings.campaigns, [account.id]: campaigns }, first: { ...settings.first, [account.id]: first && first < since ? first : since }, version: session.version, ...(session.plain ? { plain: true } : {}),
        names: { ...settings.names, [account.id]: toChoose({ ...settings.names?.[account.id], ...called }, settings.only) },
        ...(until === last ? { last: { ...settings.last, [account.id]: last } } : {}),
      }, ["wait"]);
      plan.doubled = [...new Map([...plan.doubled ?? [], ...doubled].map(one => [JSON.stringify([one.channel, one.source, one.campaign]), one])).values()].slice(0, 3);
      // So many days at once that the answer has a few pages. Most accounts are read whole in the second go.
      const asked = (Date.parse(until) - Date.parse(since)) / DAY + 1;
      plan.step = Math.max(1, Math.min(plan.most ?? LONGEST_STEP, Math.floor(WORTH / Math.max(1, costs.length / asked))));
      delete plan.report; delete plan.late;
      if (since <= plan.since) nextAccount(); else plan.until = on(since, -1);
    } catch (error) {
      if (signal?.aborted) {
        // The time was up in the middle of a question. What was saved is saved, and the rest is asked for again in smaller pieces.
        if (plan.step > 1) plan.step >>= 1;
        else if ((plan.late = (plan.late ?? 0) + 1) >= 5) { plan.failed = [...plan.failed ?? [], { why: "large", text: META_SAID.large }]; nextAccount(); }
        return { reading: plan, minutes: 0, problem: null };
      }
      if (!(error instanceof MetaProblem)) throw error;
      if (error.why === "large" && !plan.report) {
        const asked = (Date.parse(until) - Date.parse(since)) / DAY + 1;
        if (asked > 1) { plan.most = plan.step = asked >> 1; continue; }
        try { plan.report = { id: await startReport(session, account, since), asked: now.toISOString(), tries: 1 }; return { reading: plan, minutes: 1, problem: null }; }
        catch (second) { if (!(second instanceof MetaProblem)) throw second; if (second.why !== "large") return stop(second); }
      }
      if (["right", "currency", "wrong", "large"].includes(error.why)) { plan.failed = [...plan.failed ?? [], { why: error.why, text: error.message }]; nextAccount(); continue; }
      // What did not come in time may come in smaller pieces.
      if (error.why === "later") plan.step = Math.max(1, plan.step >> 1);
      return stop(error);
    }
  }
  // Somebody can have chosen other accounts or asked for older days in the meantime. Then there is more to do.
  const [failed] = plan.failed ?? [], problem = failed ? new MetaProblem(failed.why, failed.text) : null, { from, chosen: wanted = [], only: picked } = (await connectionOf(site.id))?.settings ?? {}, done = same(wanted.filter(id => byId.has(id)), all) && wanted.length === all.length && (!from || from === plan.from) && picked?.join() === only;
  await change(connection, { doubled: plan.doubled ?? [], ...(done ? { next: nextNight(now, byId.get(all[0])!.zone, site.id).toISOString() } : {}), ...(failed ? { why: failed.why } : {}) }, ["wait", ...(done ? ["from" as const] : []), ...(failed ? [] : ["why" as const])],
    { asked: now, error: failed?.text ?? null, ...(failed ? {} : { ok: now }) });
  return { reading: null, ...(done ? {} : { minutes: 0 }), problem };
}
/** Writes down what went wrong, and gives back how many minutes to leave Meta alone. */
async function trouble(connection: Connection, problem: MetaProblem, now: Date): Promise<number> {
  const before = connection.settings.wait, times = before?.why === problem.why ? before.times + 1 : 1, lasting = META_MEND.has(problem.why) || problem.why === "wrong";
  const minutes = lasting ? 24 * 60 : problem.minutes ?? Math.min(120, 5 * 2 ** (times - 1)), wait: Wait = { until: new Date(now.getTime() + minutes * MINUTE).toISOString(), times, why: problem.why };
  if (problem.why === "wrong") console.error(`[frondsight] Meta did not understand a question about costs. ${problem.message.replace(/^.*It gave/, "It gave")}`);
  await change(connection, { wait, ...(lasting ? { why: problem.why } : {}) }, [], { asked: now, ...(lasting ? { error: problem.message } : {}) });
  return minutes;
}
