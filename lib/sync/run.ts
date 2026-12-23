import { one, sql, tx } from "../core/db.ts";
import { withLease } from "../core/lease.ts";
import { explainDatabaseError } from "../core/pg-errors.ts";
import { siteById } from "../core/sites.ts";
import { goneAmong } from "../ingest/erase.ts";
import { dedupeId } from "../ingest/event.ts";
import { attributeAccounts, markCreated, touchAccount, Touches } from "../ingest/identity.ts";
import { saveLead } from "../ingest/leads.ts";
import { setAttribution } from "../ingest/origin.ts";
import { openSource, type Reader } from "./connection.ts";
import { lineKey, linesOf, parseMapping, type Line } from "./mapping.ts";
import { accountReader, eventReader, leadReader, type Copied, type LeadRow } from "./readers.ts";
import { Changed, cursorOf, Growth, hold, linkPayers, markOf, saveCount, SAVE_CURSOR, type Reading, type Source } from "./reading.ts";
import { columnTypes, countLost, lostRows, pages } from "./rows.ts";
import { syncSubscriptions } from "./subscriptions.ts";

export interface StreamStatus { source_id: string; stream: string; cursor_ts: string | null; rows_synced: number; updated_at: Date }

export const listSources = (siteId: string) => sql<Source>("select * from frondsight.sources where site_id = $1 order by created_at", [siteId]);
export const sourceStatus = (siteId: string) => sql<StreamStatus>("select c.* from frondsight.source_cursors c join frondsight.sources s on s.id = c.source_id where s.site_id = $1 order by c.stream", [siteId]);

/** How many events are new, and how many subscriptions and leads are new or have changed. */
export interface News { events: number; subscriptions: number; leads: number }
export interface SyncResult extends News { warnings: string[]; error?: string; skipped?: boolean }
const nothing = (): News => ({ events: 0, subscriptions: 0, leads: 0 });

export const syncSource = async (sourceId: string): Promise<SyncResult> => (await withLease(`sync:${sourceId}`, () => run(sourceId))) ?? { ...nothing(), warnings: [], skipped: true };
/** After a change the read that was running stops at its next page, and this one takes over. A paused source stays paused. */
export async function syncSoon(sourceId: string): Promise<void> {
  for (let i = 0; i < 90; i++) {
    if (!(await one("select 1 from frondsight.sources where id = $1 and enabled", [sourceId])) || !(await syncSource(sourceId)).skipped) return;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}

async function run(sourceId: string): Promise<SyncResult> {
  const source = await one<Source>("update frondsight.sources set last_started_at = now() where id = $1 returning *", [sourceId]);
  if (!source) return { ...nothing(), warnings: [], skipped: true };
  const warnings = new Set<string>(), news = nothing();
  let reader: Reader | undefined;
  try {
    const site = await siteById(source.site_id, true);
    if (!site) throw new Error("The site no longer exists.");
    const mapping = parseMapping(source.mapping), growth = new Growth();
    reader = await openSource(source.url_env);
    const read = { reader, site, source, warnings, growth };
    // Accounts first, because the rest is about them. A lead comes last, so that it finds whoever signed up afterwards.
    for (const stream of mapping.accounts ?? []) await syncAccounts(read, { kind: "accounts", stream });
    for (const stream of mapping.subscriptions ?? []) news.subscriptions += await syncSubscriptions(read, { kind: "subscriptions", stream });
    for (const stream of mapping.events ?? []) news.events += await syncEvents(read, { kind: "events", stream });
    for (const stream of mapping.leads ?? []) news.leads += await syncLeads(read, { kind: "leads", stream });
    // Nothing is wrong with what was read when this cannot be answered.
    for (const line of linesOf(mapping)) { const lost = await countLost(reader.read, line).catch(() => 0); if (lost) warnings.add(lostRows(line, lost)); }
    await growth.end();
    await tx(db => attributeAccounts(db, site.id));
    await sql("update frondsight.sources set last_ok_at = now(), last_error = null, warnings = $2 where id = $1", [sourceId, JSON.stringify([...warnings])]);
    return { ...news, warnings: [...warnings] };
  } catch (error) {
    if (error instanceof Changed) return { ...news, warnings: [], skipped: true };
    const message = explainDatabaseError(error, source.url_env);
    await sql("update frondsight.sources set last_error = $2, warnings = $3 where id = $1", [sourceId, message, JSON.stringify([...warnings])]);
    return { ...news, warnings: [...warnings], error: message };
  } finally { await reader?.end(); }
}

async function syncAccounts(reading: Reading, line: Line<"accounts">) {
  const { reader, site, source, warnings } = reading, { stream } = line, types = await columnTypes(reader, stream.table), { select, params, read } = accountReader(site, stream, types, warnings);
  let seen = 0;
  for await (const rows of pages(reader, stream, types, select, params, await cursorOf(source, stream.name))) {
    const now = new Date(), ready = rows.flatMap(row => read(row, now) ?? []);
    ready.sort((a, b) => (a.id < b.id ? -1 : 1));
    await tx(async db => {
      await hold(db, source);
      const gone = await goneAmong(db, site.id, { account: ready.map(item => item.id) }), pairs: [string, string][] = [];
      for (const { id, props, createdAt, excluded, source: from, customer } of ready) {
        if (gone("account", id)) continue;
        await touchAccount(db, site.id, { id, props, createdAt, trusted: true, database: source.id });
        if (excluded !== null) await db.query("update frondsight.accounts set excluded = $3, excluded_by = 'sync' where site_id = $1 and id = $2 and excluded <> $3 and excluded_by is distinct from 'manual'", [site.id, id, excluded]);
        if (from) await setAttribution(db, site, id, from, "sync");
        if (customer) pairs.push([customer, id]);
      }
      await linkPayers(db, reading, line, pairs);
      await db.query(SAVE_CURSOR, [source.id, stream.name, rows[rows.length - 1].__cursor, 0]);
    });
    seen += rows.length;
  }
  if (seen) await saveCount(reading, line);
  return seen;
}

type Keyed = Copied & { key: string };

async function syncEvents({ reader, site, source, warnings, growth }: Reading, { stream }: Line<"events">): Promise<number> {
  const types = await columnTypes(reader, stream.table), { select, read } = eventReader(site, stream, types, warnings), prefix = lineKey(source.id, stream.name);
  let added = 0;
  for await (const rows of pages(reader, stream, types, select, [], await cursorOf(source, stream.name))) {
    const now = new Date(), unique = new Map<string, Keyed>();
    for (const row of rows) { const event = read(row, now), key = prefix + dedupeId(String(row.__id)); if (event) unique.set(key, { ...event, key }); }
    const fresh = await tx(async db => {
      await hold(db, source);
      const events = [...unique.values()], gone = await goneAmong(db, site.id, { account: events.map(event => event.account), user: events.map(event => event.user) });
      const lonely = events.filter(event => !event.account && event.user).map(event => event.user);
      const accountOf = new Map(lonely.length ? (await db.query("select id, account_id from frondsight.users where site_id = $1 and id = any($2)", [site.id, lonely])).rows.map(row => [row.id, row.account_id]) : []);
      const touches = new Touches(), created = new Map<string, Date>(), kept: Keyed[] = [];
      for (const event of events) {
        const user = gone("user", event.user) ? null : event.user, account = event.account ?? accountOf.get(user) ?? null;
        if (gone("account", event.account) || (!user && !account)) continue;
        kept.push({ ...event, user, account });
        touches.add(account, user, event.at);
        if (account && event.name === site.signup_event) { const known = created.get(account); created.set(account, known && known < event.at ? known : event.at); }
      }
      let fresh = 0;
      if (kept.length) {
        const column = (key: keyof Keyed) => kept.map(event => (key === "props" ? JSON.stringify(event.props) : event[key]));
        // A changed row updates its event, so a status or an amount that is filled in later is not lost.
        fresh = (await db.query(
          `insert into frondsight.events as e (site_id, ts, name, source, user_id, account_id, props, revenue, currency, dedupe_key)
           select $1, t.ts, t.name, 'sync', t.user_id, t.account_id, t.props::jsonb, t.revenue, t.currency, t.key
           from unnest($2::timestamptz[], $3::text[], $4::text[], $5::text[], $6::text[], $7::numeric[], $8::text[], $9::text[]) as t (ts, name, user_id, account_id, props, revenue, currency, key)
           on conflict (site_id, dedupe_key) where dedupe_key is not null do update set ts = excluded.ts, name = excluded.name, props = excluded.props, revenue = excluded.revenue, currency = excluded.currency, account_id = excluded.account_id, user_id = excluded.user_id
           where (e.ts, e.name, e.props, e.revenue, e.currency, e.account_id, e.user_id) is distinct from (excluded.ts, excluded.name, excluded.props, excluded.revenue, excluded.currency, excluded.account_id, excluded.user_id)
           returning (xmax = 0) as added`,
          [site.id, column("ts"), column("name"), column("user"), column("account"), column("props"), column("revenue"), column("currency"), column("key")])).rows.filter(row => row.added).length;
      }
      await touches.save(db, site.id, source.id);
      for (const [account, at] of created) await markCreated(db, site.id, account, at);
      await db.query(SAVE_CURSOR, [source.id, stream.name, rows[rows.length - 1].__cursor, fresh]);
      return fresh;
    });
    added += fresh; await growth.add(fresh);
  }
  return added;
}

async function syncLeads(reading: Reading, line: Line<"leads">): Promise<number> {
  const { reader, site, source, warnings, growth } = reading, { stream } = line, types = await columnTypes(reader, stream.table), { select, read } = leadReader(site, stream, types, warnings), prefix = lineKey(source.id, stream.name);
  let seen = 0, changed = 0;
  for await (const rows of pages(reader, stream, types, select, [], await cursorOf(source, stream.name))) {
    const now = new Date(), unique = new Map<string, LeadRow>();
    for (const row of rows) { const lead = read(row, now); if (lead) unique.set(prefix + lead.id, lead); }
    const saved = await tx(async db => {
      await hold(db, source);
      const ids = [...unique.keys()], leads = [...unique.values()], gone = await goneAmong(db, site.id, { lead: ids, account: leads.map(lead => lead.account), user: leads.map(lead => lead.user) });
      const told = new Map((await db.query("select id, told from frondsight.leads where site_id = $1 and id = any($2)", [site.id, ids])).rows.map(row => [row.id as string, row.told as string | null])), accounts = new Set<string>();
      let saved = 0;
      for (const [id, lead] of unique) {
        const mark = markOf(lead), user = gone("user", lead.user) ? null : lead.user;
        if (told.get(id) === mark || gone("lead", id) || gone("account", lead.account) || (lead.user && !user && !lead.account)) continue;
        const { accountId } = await saveLead(db, site, { id, source: "sync", at: lead.at, kind: lead.kind, status: lead.status, path: lead.path, props: lead.props, userId: user, accountId: lead.account, visit: lead.visit, attribution: lead.source, database: source.id, mark }, now);
        if (accountId) accounts.add(accountId);
        saved++;
      }
      for (const id of accounts) await attributeAccounts(db, site.id, id);
      await db.query(SAVE_CURSOR, [source.id, stream.name, rows[rows.length - 1].__cursor, 0]);
      return saved;
    });
    seen += rows.length; changed += saved; await growth.add(saved);
  }
  if (seen) await saveCount(reading, line);
  return changed;
}
