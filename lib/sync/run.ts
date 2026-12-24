import { waits } from "../alerts/queue.ts";
import { countedAll } from "../money/counted.ts";
import { one, sql, tx, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { withLease } from "../core/lease.ts";
import { siteById, type Site } from "../core/sites.ts";
import { dedupeId, tallyEvents, toCount } from "../ingest/event.ts";
import { attributeAccounts, markCreated, touchAccount, Touches } from "../ingest/identity.ts";
import { LEAD, saveLead, saysWhence } from "../ingest/leads.ts";
import { nowShares, sortOut, type People } from "../ingest/person.ts";
import { LIFECYCLE } from "../ingest/lifecycle.ts";
import { setAttribution } from "../ingest/origin.ts";
import { leftOut, ownPayments } from "../payments/own.ts";
import type { Other } from "../payments/types.ts";
import { storing } from "../usage/meter.ts";
import { standing } from "../workspace/standing.ts";
import type { Place } from "./address.ts";
import { awaited, explain, locate, openSource, type Reader } from "./connection.ts";
import { noRoom } from "./left.ts";
import { cursorColumns, lineKey, linesOf, parseMapping, type Line, type Mapping } from "./mapping.ts";
import { isPeople, ORG_IDS, snake } from "./names.ts";
import { accountReader, eventReader, leadReader, type Copied, type LeadRow } from "./readers.ts";
import { Changed, dayOf, Enough, fullDays, Growth, hold, keptSince, linkPayers, markOf, open, payersOf, room, turn, type News, type Reading, type Source } from "./reading.ts";
import { columnTypes, countLost, lostRows } from "./rows.ts";
import { ASKED, askForRead, UNFINISHED } from "./status.ts";
import { syncSubscriptions } from "./subscriptions.ts";

export { listSources, sourceStatus, type StreamStatus } from "./status.ts";

export interface SyncResult extends News { warnings: string[]; error?: string; skipped?: boolean }
const nothing = (): News => ({ events: 0, subscriptions: 0, leads: 0 });

const MINUTE = 60_000;
/** On a hosted install a read makes room for others after so long, at the end of a page. What is not done in the time after that is broken off. */
export const TURN = 2 * MINUTE;
const TO_END = 3 * MINUTE, ONE = 55_000;

/** Reads a database now. The pages of a hosted install only ask for it, and its background work reads. */
export async function syncSource(sourceId: string): Promise<SyncResult> {
  if (!hosted()) return readSource(sourceId);
  const source = await one<{ site_id: string }>("select site_id from frondsight.sources where id = $1", [sourceId]);
  if (source) await askForRead(source.site_id, sourceId);
  return { ...nothing(), warnings: [], skipped: true };
}
/** Reads a database to its end, or on a hosted install for as long as its turn is. The next turn goes on from there. */
export const readSource = async (sourceId: string, forMs = hosted() ? TURN : Infinity): Promise<SyncResult> => (await withLease(`sync:${sourceId}`, () => run(sourceId, forMs))) ?? { ...nothing(), warnings: [], skipped: true };
/** After a change the read that was running stops at its next page, and this one takes over. A paused source stays paused. */
export async function syncSoon(sourceId: string): Promise<void> {
  // There the change itself has asked for it.
  if (hosted()) return;
  for (let i = 0; i < 90; i++) {
    if (!(await one("select 1 from frondsight.sources where id = $1 and enabled", [sourceId])) || !(await syncSource(sourceId)).skipped) return;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}

/** A round goes through all lines. One that had to stop goes on, unless it came upon an error: then the lines before that one are not kept waiting. */
const SOURCE = `select s.*, ${ASKED} as asked, s.last_started_at is not null and s.last_error is null and ${UNFINISHED} as goes_on from frondsight.sources s where s.id = $1`;

async function run(sourceId: string, forMs: number): Promise<SyncResult> {
  const source = await one<Source>(SOURCE, [sourceId]), site = source && await siteById(source.site_id, true), news = nothing();
  if (!source || !site) return { ...news, warnings: [], skipped: true };
  // Where the month is full, what stopped are the events. Accounts and subscriptions still go on, so every read begins with those.
  if (source.goes_on && await noRoom(site, "events")) source.goes_on = false;
  await sql("update frondsight.sources set last_started_at = now() where id = $1", [sourceId]);
  const warnings = new Set<string>(source.goes_on ? source.warnings : []), began = Date.now();
  /** Whoever changed the source in the meantime does not hear what this read came upon. */
  const end = async (error?: string, change = ""): Promise<SyncResult> => {
    await sql(`update frondsight.sources set ${change} last_error = $4, warnings = $3 where id = $1 and version = $2`, [sourceId, source.version, JSON.stringify([...warnings]), error ?? null]);
    return { ...news, warnings: [...warnings], ...(error === undefined ? {} : { error }) };
  };
  let place: Place, mapping: Mapping, reader: Reader | undefined, line: Line | undefined;
  // Both say in words what is wrong.
  try { place = locate(source); mapping = parseMapping(source.mapping); } catch (error) { return end((error as Error).message); }
  try {
    const growth = new Growth(), todo = await linesToRead(source, site, mapping);
    // Where nothing would be taken in, the database of a customer is left alone too.
    line = todo[0]; await room(site, line?.kind ?? "accounts");
    const from = reader = await openSource(place, ONE, hosted() ? began + forMs + TO_END : undefined);
    // Whoever connects another one meanwhile ends this read, and the next one knows.
    const providers = new Set((await sql<{ provider: Other }>("select provider from frondsight.payment_connections where site_id = $1", [site.id])).map(row => row.provider));
    const reading: Reading = { reader, site, source, warnings, news, growth, providers, people: arePeople(mapping), enough: () => Date.now() - began > forMs || from.low() || awaited(site) };
    for (line of todo) {
      if (line !== todo[0] && reading.enough()) throw new Enough();
      switch (line.kind) {
        case "accounts": await syncAccounts(reading, line); break;
        case "subscriptions": await syncSubscriptions(reading, line); break;
        case "events": await syncEvents(reading, line); break;
        case "leads": await syncLeads(reading, line);
      }
    }
    // Nothing is wrong with what was read when this cannot be answered.
    for (const line of linesOf(mapping)) { const lost = await countLost(reader.read, line).catch(() => 0); if (lost) warnings.add(lostRows(line, lost)); }
    await growth.end();
    await storing(site, db => attributeAccounts(db, site.id), { together: true });
    return await end(undefined, "last_ok_at = now(),");
  } catch (error) {
    if (error instanceof Changed) return { ...news, warnings: [], skipped: true };
    // Nothing is wrong, but the round is not complete either, so the alerts wait. It goes on with this line at the latest.
    if (error instanceof Enough) { const name = line?.stream.name; if (name) await tx(db => open(db, source.id, [name])); return end(); }
    return end(explain(error, place));
  } finally { await reader?.end(); }
}

/** Accounts first, because the rest is about them. A lead comes last, so that it finds whoever signed up afterwards. */
async function linesToRead(source: Source, site: Site, mapping: Mapping): Promise<Line[]> {
  const lines = linesOf(mapping), whole = hosted();
  if (whole) {
    const { past } = await standing(site.workspace_id), { full_at, asked } = source;
    // There is more room now than when rows were left out, so those lines are read once more from the start.
    if (full_at !== null && (past === null || past > full_at)) await tx(async db => {
      await hold(db, source);
      await db.query("update frondsight.source_cursors set cursor_ts = null, cursor_id = '' where source_id = $1 and coalesce(left_out->'days', '{}') <> '{}'", [source.id]);
      await db.query("update frondsight.sources set full_at = null where id = $1", [source.id]);
    });
    // Somebody asked for it, so nothing is skipped.
    if (asked) await tx(async db => { await hold(db, source); await open(db, source.id); });
  }
  const places = new Map((await sql<{ stream: string; cursor_id: string | null; fresh: boolean }>("select stream, cursor_id, updated_at > now() - interval '1 hour' as fresh from frondsight.source_cursors where source_id = $1", [source.id])).map(row => [row.stream, row]));
  const isOpen = ({ stream }: Line) => places.get(stream.name)?.cursor_id !== null;
  // A table without a cursor is read whole every time, and that often enough once an hour.
  return lines.slice(source.goes_on ? Math.max(0, lines.findIndex(isOpen)) : 0).filter(line => !whole || cursorColumns(line.stream).length || isOpen(line) || !places.get(line.stream.name)?.fresh);
}

/**
 * Where the accounts come from a table of people, each of them is a user, and so is everybody whom another line names alone.
 * Nothing in there says that people share accounts. The first of these lines is the one with the accounts, and those after it
 * say more about them: also a table of people can say something about the company they are in.
 */
const arePeople = ({ accounts: [first] = [] }: Mapping) => !!first && isPeople(first.table) && !ORG_IDS.includes(snake(first.account));

async function syncAccounts(reading: Reading, line: Line<"accounts">) {
  const { reader, site, source, warnings, people } = reading, { stream } = line, types = await columnTypes(reader, stream.table), { select, params, read } = accountReader(site, stream, types, warnings);
  for await (const page of turn(reading, line, types, select, params)) {
    const now = new Date(), ready = page.rows.flatMap(row => read(row, now) ?? []);
    ready.sort((a, b) => (a.id < b.id ? -1 : 1));
    let who: People | undefined;
    await page.store(async db => {
      who = await sortOut(db, site, ready.map(({ id }) => ({ account: id, user: null })), { people });
      const { gone } = who, pairs: [string, string][] = [];
      for (const { id, props, createdAt, excluded, source: from, customer } of ready) {
        if (gone("account", id)) continue;
        await touchAccount(db, site.id, { id, props, createdAt, trusted: true, database: source.id, user: people });
        if (excluded !== null) await db.query("update frondsight.accounts set excluded = $3, excluded_by = 'sync' where site_id = $1 and id = $2 and excluded <> $3 and excluded_by is distinct from 'manual'", [site.id, id, excluded]);
        if (from) await setAttribution(db, site, id, from, "sync");
        for (const payer of payersOf(reading, customer)) pairs.push([payer, id]);
      }
      await linkPayers(db, reading, line, pairs);
      return 0;
    });
    if (who?.news) nowShares(site);
  }
}

type Keyed = Copied & { id: string; key: string };

const LASTING = new Set<string>([LEAD, ...LIFECYCLE]);

/**
 * The rows whose amount is left out, because a provider tells of the same payment. Tables without a time of their last change are
 * read whole again and again, so a row that is here keeps what was decided when it came, and only a new amount goes by the
 * setting of now.
 */
async function amountsLeftOut(db: Queryable, siteId: string, rows: Keyed[]): Promise<Set<string>> {
  const paid = rows.filter(row => row.revenue !== null).map(row => row.key), { once, leaves } = paid.length ? await ownPayments(db, siteId) : { once: false, leaves: false };
  if (!once) return new Set();
  const here = new Map((await db.query(`select e.dedupe_key as key, ${leftOut("e")} as out from frondsight.events e where e.site_id = $1 and e.dedupe_key = any($2) and (e.revenue is not null or e.was is not null)`, [siteId, paid])).rows.map(row => [row.key as string, row.out as boolean]));
  return new Set(paid.filter(key => here.get(key) ?? leaves));
}

async function syncEvents(reading: Reading, line: Line<"events">) {
  const { reader, site, source, warnings } = reading, { stream } = line, types = await columnTypes(reader, stream.table), { select, read } = eventReader(site, stream, types, warnings), prefix = lineKey(source.id, stream.name), people = reading.people && !stream.user;
  for await (const page of turn(reading, line, types, select)) {
    const now = new Date(), since = keptSince(site, now), unique = new Map<string, Keyed>();
    for (const row of page.rows) {
      const event = read(row, now), id = dedupeId(String(row.__id));
      if (!event) continue;
      if (since && event.at < since && event.revenue === null && !LASTING.has(event.name)) { warnings.add(`${stream.name}: rows from before ${dayOf(since)} are left out, because this site keeps its events for ${site.retention_months} months.`); continue; }
      unique.set(id, { ...event, id, key: prefix + id });
    }
    const full = await fullDays(site, [...unique.values()].map(event => event.at));
    let who: People | undefined;
    reading.news.events += await page.store(async (db, leave) => {
      const events = [...unique.values()], late = full.size ? events.filter(event => full.has(dayOf(event.at))).map(event => event.key) : [];
      who = await sortOut(db, site, events.map(({ account, user }) => ({ account, user })), { people });
      const turnedAway = new Set(late), touches = new Touches(), created = new Map<string, Date>(), kept: Keyed[] = [];
      // What is there already takes no more room.
      if (late.length) for (const { key } of (await db.query("select dedupe_key as key from frondsight.events where site_id = $1 and dedupe_key = any($2)", [site.id, late])).rows) turnedAway.delete(key);
      for (const event of events) {
        const user = who.gone("user", event.user) ? null : event.user, account = who.of(event.account, user);
        if (who.erased(event.account, event.user) || (!user && !account)) continue;
        if (turnedAway.has(event.key)) { leave(event.at, event.id); continue; }
        kept.push({ ...event, user, account });
        touches.add(account, user, event.at, who.made(event.account, account, user));
        if (account && event.name === site.signup_event) { const known = created.get(account); created.set(account, known && known < event.at ? known : event.at); }
      }
      let fresh = 0;
      if (kept.length) {
        const money = await countedAll(db, site.id, kept.map(event => ({ amount: event.revenue, currency: event.currency, at: event.ts }))), out = await amountsLeftOut(db, site.id, kept);
        const column = (key: keyof Keyed) => kept.map(event => (key === "props" ? JSON.stringify(event.props) : event[key]));
        const amounts = kept.map((event, i) => (out.has(event.key) ? [null, null, event.revenue, event.currency] : [money[i]?.amount ?? event.revenue, money[i]?.currency ?? event.currency, money[i]?.was ?? null, money[i]?.wasCurrency ?? null]));
        // A changed row updates its event, so a status or an amount that is filled in later is not lost.
        const { rows } = await db.query(
          `insert into frondsight.events as e (site_id, ts, name, source, user_id, account_id, props, revenue, currency, dedupe_key, was, was_currency)
           select $1, t.ts, t.name, 'sync', t.user_id, t.account_id, t.props::jsonb, t.revenue, t.currency, t.key, t.was, t.was_currency
           from unnest($2::timestamptz[], $3::text[], $4::text[], $5::text[], $6::text[], $7::numeric[], $8::text[], $9::text[], $10::numeric[], $11::text[]) as t (ts, name, user_id, account_id, props, revenue, currency, key, was, was_currency)
           on conflict (site_id, dedupe_key) where dedupe_key is not null do update set ts = excluded.ts, name = excluded.name, props = excluded.props, revenue = excluded.revenue, currency = excluded.currency, was = excluded.was, was_currency = excluded.was_currency, account_id = excluded.account_id, user_id = excluded.user_id
           where (e.ts, e.name, e.props, e.revenue, e.currency, e.was, e.was_currency, e.account_id, e.user_id) is distinct from (excluded.ts, excluded.name, excluded.props, excluded.revenue, excluded.currency, excluded.was, excluded.was_currency, excluded.account_id, excluded.user_id)
           ${toCount("e", true) || "returning case when xmax <> 0 then 1 end as before"}`,
          [site.id, column("ts"), column("name"), column("user"), column("account"), column("props"), amounts.map(([revenue]) => revenue), amounts.map(([, currency]) => currency), column("key"), amounts.map(([,, was]) => was), amounts.map(([,,, currency]) => currency)]);
        tallyEvents(db, hosted() ? rows : []);
        await waits(db, ...kept.map(event => ({ siteId: site.id, name: event.name, ts: event.at, revenue: event.revenue, dedupe: event.key })));
        fresh = rows.filter(row => row.before === null).length;
      }
      await touches.save(db, site.id, { database: source.id, there: who.there });
      for (const [account, at] of created) await markCreated(db, site.id, account, at);
      return fresh;
    });
    if (who?.news) nowShares(site);
  }
}

async function syncLeads(reading: Reading, line: Line<"leads">) {
  const { reader, site, source, warnings } = reading, { stream } = line, types = await columnTypes(reader, stream.table), { select, read } = leadReader(site, stream, types, warnings), prefix = lineKey(source.id, stream.name), people = reading.people && !stream.user;
  for await (const page of turn(reading, line, types, select)) {
    const now = new Date(), unique = new Map<string, LeadRow>();
    for (const row of page.rows) { const lead = read(row, now); if (lead) unique.set(prefix + lead.id, lead); }
    const full = await fullDays(site, [...unique.values()].map(lead => lead.at));
    let who: People | undefined;
    reading.news.leads += await page.store(async (db, leave) => {
      const ids = [...unique.keys()], leads = [...unique.values()];
      who = await sortOut(db, site, leads.map(({ account, user }) => ({ account, user })), { leads: ids, people });
      const told = new Map((await db.query("select id, told from frondsight.leads where site_id = $1 and id = any($2)", [site.id, ids])).rows.map(row => [row.id as string, row.told as string | null])), accounts = new Map<string, boolean>();
      let saved = 0;
      for (const [id, lead] of unique) {
        const mark = markOf(lead), user = who.gone("user", lead.user) ? null : lead.user;
        if (told.get(id) === mark || who.gone("lead", id) || who.erased(lead.account, lead.user)) continue;
        if (!told.has(id) && full.has(dayOf(lead.at))) { leave(lead.at, lead.id); continue; }
        const { accountId } = await saveLead(db, site, { id, source: "sync", at: lead.at, kind: lead.kind, status: lead.status, path: lead.path, props: lead.props, userId: user, accountId: lead.account, visit: lead.visit, attribution: lead.source, database: source.id, mark }, now, false, who);
        if (accountId) accounts.set(accountId, accounts.get(accountId) || saysWhence({ visit: lead.visit, attribution: lead.source }));
        saved++;
      }
      for (const [id, named] of accounts) await attributeAccounts(db, site.id, id, { named });
      return saved;
    });
    if (who?.news) nowShares(site);
  }
}
