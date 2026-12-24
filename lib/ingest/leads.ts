import { randomUUID } from "node:crypto";
import { waits } from "../alerts/queue.ts";
import { tx, type Queryable } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { comeForward } from "../payments/owner.ts";
import { countUsage, grown, refusals, sizeOf, storing, tally, tallyRoom } from "../usage/meter.ts";
import { forget } from "./erase.ts";
import { dedupeId, dropEvents, inOrder, readTime, tallyEvents, tallyStored, toCount } from "./event.ts";
import { attributeAccounts, creditAnew, touchAccount, touchUser } from "./identity.ts";
import { NO_SOURCE, ORIGIN, originOf, visitOrigin, type Attribution, type Origin } from "./origin.ts";
import { accountFrom, nowShares, sortOut, type People } from "./person.ts";
import { cleanName, cleanProps, idsOf, scrubPath, type NamesIds, type Props } from "./privacy.ts";
import { skip } from "./skipped.ts";
import { byAnother, claimVisits, isTaken, visitKey, visitNow, visitOf } from "./visit.ts";

/**
 * A lead is somebody who raised a hand: they sent a form, booked a demo or tapped a phone number.
 *
 * It is a row of its own, because it changes afterwards: it gets a status, and some day perhaps an account. An event called
 * "lead" goes along with it, so funnels, journeys and timelines know about it too.
 */
export const LEAD = "lead";
const PLAIN = "Lead", SOON = 10 * 60_000;

/** "Demo request" on the page and "demo_request" from the server are one kind. */
export const kindKey = (kind: string) => kind.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "") || "lead";

/** What a lead is called in your own system, when your server or database gave its id. */
export const givenId = (id: string) => /^(?:s:(?![0-9a-f-]{36}:)|y:[^:]+:[^:]+:)(.+)$/s.exec(id)?.[1] ?? null;

/** The page and your server tell of the same form at almost the same moment. Whoever comes second has to see the first. */
const lock = (db: Queryable, name: string) => db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`lead:${name}`]);

/** Writes the event of a lead, or brings it in line with what became of the lead. */
const mirror = async (db: Queryable, siteId: string, id: string, hostname: string | null = null) => { tallyEvents(db, (await db.query(
  `insert into frondsight.events as e (site_id, ts, name, source, visitor_id, session_id, user_id, account_id, path, hostname, channel, country, device, props, dedupe_key)
   select l.site_id, l.at, '${LEAD}', l.source, l.visitor_id, l.session_id, l.user_id, l.account_id, l.path, $3, coalesce(l.channel, s.channel), s.country, s.device, l.props || jsonb_build_object('kind', l.kind), 'l:' || l.id
   from frondsight.leads l left join frondsight.sessions s on s.site_id = l.site_id and s.id = l.session_id where l.site_id = $1 and l.id = $2
   on conflict (site_id, dedupe_key) where dedupe_key is not null do update set ts = excluded.ts, visitor_id = excluded.visitor_id, session_id = excluded.session_id, user_id = excluded.user_id, account_id = excluded.account_id,
     path = excluded.path, channel = excluded.channel, country = coalesce(excluded.country, e.country), device = coalesce(excluded.device, e.device), props = excluded.props
   where (e.ts, e.visitor_id, e.session_id, e.user_id, e.account_id, e.path, e.channel, e.props) is distinct from (excluded.ts, excluded.visitor_id, excluded.session_id, excluded.user_id, excluded.account_id, excluded.path, excluded.channel, excluded.props) ${toCount("e", true)}`, [siteId, id, hostname])).rows);
  await waits(db, { siteId, name: LEAD, ts: new Date(), dedupe: `l:${id}` });
};

/** An account that took its source from this lead, or from the day of its visit, looks for another one, once the lead turns out not to be about it. */
async function letGo(db: Queryable, siteId: string, accountId: string, lead: Origin) {
  await creditAnew(db, siteId, [accountId]);
  const { rowCount } = await db.query(
    `update frondsight.accounts set ${NO_SOURCE}
     where site_id = $1 and id = $2 and attributed_by = 'lead' and (${ORIGIN.join(", ")}) is not distinct from (${ORIGIN.map((_, i) => `$${i + 3}`).join(", ")})`, [siteId, accountId, ...ORIGIN.map(name => lead[name])]);
  if (rowCount) await attributeAccounts(db, siteId, accountId);
}

export interface PageLead { at: Date; props: Props; visitorId: string; sessionId: string; userId: string | null; accountId: string | null; path: string; hostname: string }
/** From the script on a page. The same kind counts once in a visit, so a second click or a form that was sent twice changes nothing. `again` is for a try whose answer got lost. */
export async function savePageLead(db: Queryable, siteId: string, { props: { kind: named, ...props }, ...lead }: PageLead, again = false) {
  const kind = cleanName(named) ?? PLAIN, key = kindKey(kind), id = `${lead.sessionId}:${key}`;
  await lock(db, lead.sessionId);
  const added = await db.query(
    `insert into frondsight.leads as l (site_id, id, source, at, kind, kind_key, visitor_id, session_id, user_id, account_id, path, props)
     select $1, $2, 'browser', $3, $4, $5, $6, $7, $8, $9, $10, $11 where not exists (select 1 from frondsight.leads where site_id = $1 and session_id = $7 and kind_key = $5) on conflict do nothing returning ${grown("leads", "l", "before.id = l.id")}`,
    [siteId, id, lead.at, kind, key, lead.visitorId, lead.sessionId, lead.userId, lead.accountId, lead.path, props]);
  if (!added.rowCount) { if (again) await tallyStored(db, siteId, `l:${id}`, lead.at); return; }
  tallyRoom(db, added.rows[0].grown, true);
  await mirror(db, siteId, id, lead.hostname);
}

/** What your server or your database says about a lead. What is left out stays as it was. */
export interface ToldLead {
  /** The id it goes by. Null when nobody gave it one: then it is the lead of this kind in this visit, or a new one. */
  id: string | null; source: "server" | "sync"; at: Date | null; kind: string | null; status: string | null; path: string | null; props: Props;
  userId: string | null; accountId: string | null; visit: string | null; attribution: Attribution | null;
  /** Which connected database says so, and what its row said, so that one that says the same again costs nothing. */
  database?: string; mark?: string;
}

/** Whether a lead says itself where it came from. Then that counts for its account too, also when nobody has said when the account began. */
export const saysWhence = ({ visit, attribution }: Pick<ToldLead, "visit" | "attribution">) => !!(visit || attribution);

/** What changes a lead is no event, so one that is there already can always be changed. `onlyKnown` is for a month that has no room for another one, and gives `missing` when this one would be new. `who` is there when many come at once. */
export async function saveLead(db: Queryable, site: Site, told: ToldLead, now: Date, onlyKnown = false, who?: People): Promise<{ added: boolean; accountId: string | null; missing?: boolean }> {
  who ??= await sortOut(db, site, [{ account: told.accountId, user: told.userId }]);
  if (told.id) await lock(db, `${site.id}:${told.id}`);
  const given = told.visit ? await visitOf(db, site.id, told.visit) : null, wanted = told.kind && kindKey(told.kind);
  // Something kept the page from telling about this visit, such as an ad blocker. Its name still says that two messages are about one lead.
  const unseen = told.visit && !given ? `s:${told.visit}:` : null;
  if (given ?? unseen) await lock(db, given?.sessionId ?? `${site.id}:${unseen}`);
  const find = async (where: string, ...values: unknown[]) => (await db.query(`select * from frondsight.leads where site_id = $1 and ${where} limit 1 for update`, [site.id, ...values])).rows[0];
  let known = told.id ? await find("id = $2", told.id) : undefined;
  // The page was faster. It is one lead, and from here on it goes by the id that your side gave it. One that has such an id already is another lead.
  if (!known && given) known = await find("session_id = $2 and ($3::text is null or kind_key = $3) and ($4 or starts_with(id, session_id::text)) order by at desc", given.sessionId, wanted, !told.id);
  if (!known && unseen) known = await find("starts_with(id, $2) and ($3::text is null or kind_key = $3) order by at desc", unseen, wanted);
  if (!known && onlyKnown) return { added: false, accountId: null, missing: true };

  const visit = known?.session_id ? await visitNow(db, site.id, known.session_id) : given;
  const accountId = who.of(told.accountId, told.userId, known?.account_id ?? accountFrom(visit, told.userId));
  // Many pay first and say who they are after that. Until then a number stood in for their account.
  if (visit?.stands && accountId && visit.accountId !== accountId && !byAnother(visit, told.userId) && (await comeForward(db, site.id, visit, accountId, { sure: true, user: who.made(told.accountId, accountId, told.userId), who: told.userId }))) visit.accountId = accountId;
  const own = !!visit && !isTaken(visit, accountId, told.userId);
  const userId: string | null = told.userId ?? known?.user_id ?? (own ? visit!.userId : null);
  // The visit says where it came from. When that visit is somebody else's, such as a partner who sends you a customer, the lead takes the answer along.
  const origin: Origin | null = visit ? (own ? null : (await db.query(`select ${visitOrigin.map(({ name, value }) => `${value} as ${name}`).join(", ")} from frondsight.sessions s where s.site_id = $1 and s.id = $2`, [site.id, visit.sessionId])).rows[0])
    : (told.attribution && (await originOf(db, site, told.attribution))) ?? known ?? null;
  const kind = told.kind ?? known?.kind ?? PLAIN, id = told.id ?? known?.id ?? (visit ? `${visit.sessionId}:${kindKey(kind)}` : unseen ? unseen + kindKey(kind) : randomUUID());
  // Two clocks that differ by a second must not turn around what happened first.
  const at = known && (!told.at || Math.abs(told.at.getTime() - known.at.getTime()) < SOON) ? known.at : told.at ?? now;
  const row = {
    id, source: told.id ? told.source : known?.source ?? told.source, at, kind, kind_key: kindKey(kind), visitor_id: known?.visitor_id ?? visit?.visitorId ?? null, session_id: known?.session_id ?? visit?.sessionId ?? null, user_id: userId, account_id: accountId,
    path: told.path ?? known?.path ?? given?.path ?? null, status: told.status ?? known?.status ?? null, props: Object.fromEntries(Object.entries({ ...known?.props, ...told.props }).slice(0, 60)), ...Object.fromEntries(ORIGIN.map(name => [name, origin?.[name] ?? null])), ...(told.mark ? { told: told.mark } : {}),
  };
  const columns = Object.keys(row), values = Object.values(row), places = values.map((_, i) => `$${i + 3}`).join(", ");
  const { rows: [stored] } = known ? await db.query(`update frondsight.leads l set (${columns.join(", ")}) = (${places}) where site_id = $1 and id = $2 returning ${grown("leads", "l", "before.id = $2")}`, [site.id, known.id, ...values])
    : await db.query(`insert into frondsight.leads as l (site_id, ${columns.join(", ")}) values ($1, ${values.map((_, i) => `$${i + 2}`).join(", ")}) returning ${grown("leads", "l", "before.id = l.id")}`, [site.id, ...values]);
  tallyRoom(db, stored.grown);
  if (known && known.id !== id) await db.query("update frondsight.events set dedupe_key = 'l:' || $3::text where site_id = $1 and dedupe_key = 'l:' || $2::text", [site.id, known.id, id]);
  await mirror(db, site.id, id);

  if (known?.account_id && known.account_id !== accountId) await letGo(db, site.id, known.account_id, known);
  if (accountId) await touchAccount(db, site.id, { id: accountId, trusted: true, database: told.database, user: who.made(told.accountId, accountId, told.userId), there: who.there(accountId) });
  if (told.userId) await touchUser(db, site.id, { id: told.userId, accountId, first: at, trusted: true });
  if (visit && own && (accountId || userId)) await claimVisits(db, site.id, visit, userId, accountId);
  return { added: !known, accountId };
}

/** Takes back the leads that lines of a database brought, found by how their ids begin. */
export async function dropLeads(db: Queryable, siteId: string, prefixes: string[]): Promise<number> {
  if (!prefixes.length) return 0;
  const { rows } = await db.query(`delete from frondsight.leads where site_id = $1 and source = 'sync' and exists (select 1 from unnest($2::text[]) p where starts_with(id, p)) returning account_id, ${sizeOf("leads")} as bytes`, [siteId, prefixes]);
  tallyRoom(db, -rows.reduce((sum, row) => sum + row.bytes, 0));
  await dropEvents(db, `site_id = $1 and name = '${LEAD}' and exists (select 1 from unnest($2::text[]) p where starts_with(dedupe_key, 'l:' || p))`, [siteId, prefixes]);
  const accounts = [...new Set(rows.flatMap(row => (row.account_id ? [row.account_id as string] : [])))];
  if (accounts.length) {
    await db.query(`update frondsight.accounts set ${NO_SOURCE} where site_id = $1 and id = any($2) and attributed_by = 'lead'`, [siteId, accounts]);
    await attributeAccounts(db, siteId, accounts);
  }
  return rows.length;
}

export interface LeadInput extends NamesIds { id?: unknown; kind?: unknown; timestamp?: unknown; visit?: unknown; status?: unknown; props?: unknown; path?: unknown; attribution?: unknown }
export interface LeadResult { added: number; updated: number; erased: number; errors: { index: number; message: string }[]; droppedProps: string[]; /** Only there when something had no room: why, and the way out. */ refused?: string }

/** From your server. Sending the same id again tells more about the same lead: a status, or the account it became. */
export async function recordLeads(site: Site, leads: LeadInput[], now = new Date()): Promise<LeadResult> {
  const result: LeadResult = { added: 0, updated: 0, erased: 0, errors: [], droppedProps: [] }, dropped = new Set<string>(), checked: (ToldLead & { index: number })[] = [], guard = site.privacy_guard;
  const empty = (value: unknown) => value === undefined || value === null || value === "";
  leads.forEach((input, index) => {
    const fail = (message: string) => { result.errors.push({ index, message }); };
    if (!input || typeof input !== "object" || Array.isArray(input)) return fail("Each lead must be an object.");
    const kind = empty(input.kind) ? null : cleanName(input.kind), status = empty(input.status) ? null : cleanName(input.status), visit = visitKey(input.visit);
    if (!empty(input.kind) && !kind) return fail('kind must be a short text without personal data, such as "Demo request".');
    if (!empty(input.status) && !status) return fail('status must be a short text without personal data, such as "won".');
    if (!empty(input.id) && typeof input.id !== "string" && typeof input.id !== "number") return fail("id must be text or a number.");
    if (empty(input.id) && !kind && !visit) return fail("Send kind, id or visit.");
    const at = empty(input.timestamp) ? null : readTime(input.timestamp, now);
    if (typeof at === "string") return fail(`timestamp ${at}.`);
    const { account, user } = idsOf(input, guard);
    if (account.rejected) return fail("accountId looks like personal data or is too long. Send your own internal id.");
    if (user.rejected) return fail("userId looks like personal data or is too long. Send your own internal id.");
    if (!empty(input.attribution) && (typeof input.attribution !== "object" || Array.isArray(input.attribution))) return fail("attribution must be an object, such as { utm_source, utm_campaign }.");
    const { props, dropped: left } = cleanProps(input.props, guard);
    for (const key of left) { dropped.add(key); skip(site.id, `property:${key}`, now); }
    checked.push({ index, id: empty(input.id) ? null : `s:${dedupeId(String(input.id))}`, source: "server", at, kind, status, path: typeof input.path === "string" ? scrubPath(input.path) : null, props, userId: user.id, accountId: account.id, visit, attribution: (input.attribution as Attribution) || null });
  });
  const when = (lead: ToldLead) => lead.at ?? now, full = await refusals(site, "key", checked, when), stopped = [...full.values()].find(no => no.reason !== "full");
  // Nothing is looked up for a workspace that has stopped, because a server that was forgotten goes on sending for years.
  if (stopped) { for (const lead of checked) countUsage(site.workspace_id, when(lead), { refused: 1 }); return { ...result, refused: stopped.text }; }
  let news = false;
  if (checked.length) Object.assign(result, await storing(site, async db => {
    const who = await sortOut(db, site, checked.map(lead => ({ account: lead.accountId, user: lead.userId })), { leads: checked.map(lead => lead.id) }), accounts = new Map<string, boolean>();
    news = who.news;
    let added = 0, updated = 0, erased = 0; const refused: LeadResult["errors"] = [];
    for (const lead of checked) {
      if (who.erased(lead.accountId, lead.userId) || who.gone("lead", lead.id)) { erased++; continue; }
      const no = full.get(lead), saved = await saveLead(db, site, who.gone("user", lead.userId) ? { ...lead, userId: null } : lead, now, !!no, who);
      if (saved.missing) { tally(db, when(lead), { refused: 1 }); refused.push({ index: lead.index, message: no!.text }); continue; }
      if (saved.added) added++; else updated++;
      if (saved.accountId) accounts.set(saved.accountId, accounts.get(saved.accountId) || saysWhence(lead));
    }
    for (const [id, named] of accounts) await attributeAccounts(db, site.id, id, { named });
    return { added, updated, erased, ...(refused.length ? { errors: inOrder(result.errors, refused), refused: refused[0].message } : {}) };
  }));
  if (news) nowShares(site);
  return { ...result, droppedProps: [...dropped] };
}

/**
 * For a lead whose account only you know, such as somebody who called and signed up a week later on another computer. Null goes
 * back to what the visit says. The visit itself stays as it is, so the lead takes along where that came from.
 */
export async function tieLead(site: Site, id: string, accountId: string | null): Promise<void> {
  await tx(async db => {
    const [lead] = (await db.query("select l.*, s.account_id as visitor from frondsight.leads l left join frondsight.sessions s on s.site_id = l.site_id and s.id = l.session_id where l.site_id = $1 and l.id = $2 for update of l", [site.id, id])).rows;
    if (!lead) throw new Error("This lead no longer exists.");
    if (accountId && !(await db.query("select 1 from frondsight.accounts where site_id = $1 and id = $2", [site.id, accountId])).rowCount) throw new Error(`There is no ${site.account_noun} with this id.`);
    const now = accountId ?? lead.visitor ?? null;
    if (lead.session_id && lead.channel === null && lead.visitor !== now) await db.query(`update frondsight.leads l set ${visitOrigin.map(({ name, value }) => `${name} = ${value}`).join(", ")} from frondsight.sessions s where l.site_id = $1 and l.id = $2 and s.site_id = l.site_id and s.id = l.session_id`, [site.id, id]);
    await db.query("update frondsight.leads set account_id = $3 where site_id = $1 and id = $2", [site.id, id, now]);
    await mirror(db, site.id, id);
    if (lead.account_id && lead.account_id !== now) await letGo(db, site.id, lead.account_id, lead);
    if (now) await attributeAccounts(db, site.id, now, { named: !!accountId });
  });
}

/** For a lead that was only a test. It is remembered, so that it comes back neither with the next message of your server or database nor with a backup. */
export async function removeLead(siteId: string, id: string): Promise<boolean> {
  return tx(async db => {
    const [lead] = (await db.query("delete from frondsight.leads where site_id = $1 and id = $2 returning *", [siteId, id])).rows;
    if (!lead) return false;
    await db.query("delete from frondsight.events where site_id = $1 and dedupe_key = 'l:' || $2::text", [siteId, id]);
    if (lead.account_id) await letGo(db, siteId, lead.account_id, lead);
    await forget(db, siteId, "lead", [id]);
    return true;
  });
}
