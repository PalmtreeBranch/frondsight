import pg from "pg";
import { one, sql, tx, quoteIdent as q } from "../core/db.ts";
import { siteById, type Site } from "../core/sites.ts";
import { attributeAccounts, touchAccount, touchUser } from "../ingest/identity.ts";
import { cleanId, cleanName, cleanProps } from "../ingest/privacy.ts";
import { setAttribution } from "../ingest/record.ts";
import { parseMapping, splitTable, type AccountStream, type EventStream, type Mapping, type Where } from "./mapping.ts";

export interface Source { id: string; site_id: string; name: string; url_env: string; mapping: Mapping; enabled: boolean; last_started_at: Date | null; last_ok_at: Date | null; last_error: string | null; warnings: string[]; created_at: Date }
export interface StreamStatus { source_id: string; stream: string; cursor_ts: string | null; rows_synced: number; updated_at: Date }

const PAGE = 1000;
/** Rows committed late can carry an earlier timestamp, so each run reads the last few minutes again. Doubles are ignored. */
const LOOKBACK = "5 minutes";

export const listSources = (siteId: string) => sql<Source>("select * from frondsight.sources where site_id = $1 order by created_at", [siteId]);
export const sourceStatus = (siteId: string) => sql<StreamStatus>("select c.* from frondsight.source_cursors c join frondsight.sources s on s.id = c.source_id where s.site_id = $1 order by c.stream", [siteId]);

/** The address of the source database is read from an environment variable, so it is never stored or shown. */
export function sourceUrl(name: string): string {
  if (!/^SOURCE_[A-Z0-9_]*URL$/.test(name)) throw new Error("The variable name must look like SOURCE_DATABASE_URL: it starts with SOURCE_ and ends with URL.");
  const url = process.env[name];
  if (!url) throw new Error(`${name} is not set on the server. Add it to the environment and restart.`);
  return url;
}

export async function openSource(name: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: sourceUrl(name), connectionTimeoutMillis: 10_000, query_timeout: 60_000, application_name: "frondsight", types: { getTypeParser: (() => (value: string) => value) as any } });
  client.on("error", () => {});
  await client.connect();
  return client;
}

export interface SourceCheck { ok: boolean; problems: string[]; warnings: string[]; counts: { stream: string; table: string; rows: number }[]; rls: boolean }

function condition(where: Where, params: unknown[]): string {
  const column = q(where.column), add = (value: unknown) => { params.push(value); return `$${params.length}`; };
  switch (where.op) {
    case "is_null": return `${column} is null`;
    case "not_null": return `${column} is not null`;
    case "eq": return `${column}::text = ${add(String(where.value))}`;
    case "neq": return `${column}::text is distinct from ${add(String(where.value))}`;
    case "in": return `${column}::text = any(${add((where.value as unknown[]).map(String))}::text[])`;
    case "not_in": return `not (coalesce(${column}::text, '') = any(${add((where.value as unknown[]).map(String))}::text[]))`;
    case "gt": return `${column} > ${add(where.value)}`;
    case "lt": return `${column} < ${add(where.value)}`;
  }
}

/** Looks before it reads: missing tables, missing rights, and row level security that would silently return nothing. */
export async function checkSource(urlEnv: string, mapping: Mapping): Promise<SourceCheck> {
  const result: SourceCheck = { ok: false, problems: [], warnings: [], counts: [], rls: false };
  let client: pg.Client | undefined;
  try {
    client = await openSource(urlEnv);
    const user = (await client.query("select current_user as name, (select rolsuper from pg_roles where rolname = current_user)::text as super")).rows[0];
    if (user.super === "true") result.warnings.push(`Connected as "${user.name}", which can do anything in that database. Use the restricted user instead.`);
    for (const stream of [...(mapping.accounts ?? []), ...(mapping.events ?? [])]) {
      const { schema, name } = splitTable(stream.table), relation = `${q(schema)}.${q(name)}`;
      const found = (await client.query("select to_regclass($1)::oid::text as oid", [relation])).rows[0]?.oid;
      if (!found) { result.problems.push(`${stream.name}: table ${stream.table} does not exist, or this user cannot see its schema.`); continue; }
      const wanted = columnsOf(stream);
      const have = new Map((await client.query("select attname, has_column_privilege(attrelid, attnum, 'select')::text as allowed from pg_attribute where attrelid = $1::oid and attnum > 0 and not attisdropped", [found])).rows.map(row => [row.attname, row.allowed === "true"]));
      const missing = wanted.filter(column => !have.has(column)), denied = wanted.filter(column => have.get(column) === false);
      if (missing.length) result.problems.push(`${stream.name}: ${stream.table} has no column ${missing.join(", ")}.`);
      if (denied.length) result.problems.push(`${stream.name}: no right to read ${denied.join(", ")} in ${stream.table}.`);
      if (missing.length || denied.length) continue;
      const types = await columnTypes(client, stream.table);
      const dates: [string, string | undefined, string][] = [["cursor", stream.cursor, " Leave cursor out to read the whole table each time."], ...("time" in stream ? [["time", stream.time, ""] as [string, string, string]] : [["created_at", (stream as AccountStream).created_at, ""] as [string, string | undefined, string]])];
      const wrong = dates.filter(([, column]) => column && !/^(timestamp|date)/.test(types.get(column) ?? ""));
      for (const [setting, column, hint] of wrong) result.problems.push(`${stream.name}: ${setting} points at ${column}, which is ${types.get(column!)}. It has to be a date or timestamp column.${hint}`);
      if (wrong.length) continue;
      const hidden = (await client.query("select row_security_active($1::oid)::text as active", [found])).rows[0].active === "true";
      const params: unknown[] = [], where = (stream.where ?? []).map(item => condition(item, params));
      const rows = Number((await client.query(`select count(*)::text as n from (select 1 from ${relation} ${where.length ? `where ${where.join(" and ")}` : ""} limit 1000000) t`, params)).rows[0].n);
      result.counts.push({ stream: stream.name, table: stream.table, rows });
      if (hidden) {
        result.rls = true;
        const policy = (await client.query("select count(*)::text as n from pg_policy where polrelid = $1::oid and (polroles = '{0}' or exists (select 1 from unnest(polroles) r where r <> 0 and pg_has_role(current_user, r, 'member')))", [found])).rows[0].n;
        if (rows === 0 && policy === "0") result.problems.push(`${stream.name}: row level security on ${stream.table} hides every row from this user. Run the policy lines from the setup SQL.`);
        else if (rows === 0) result.warnings.push(`${stream.name}: 0 rows, and ${stream.table} uses row level security. Check that a policy lets this user read.`);
      }
    }
    result.ok = result.problems.length === 0;
  } catch (error) { result.problems.push(readable(error)); }
  finally { await client?.end().catch(() => {}); }
  return result;
}

const readable = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  // Connection errors can quote the address, and the address holds a password.
  return message.replace(/postgres(ql)?:\/\/\S+/g, "the database address").slice(0, 400) || "The connection failed.";
};

function columnsOf(stream: AccountStream | EventStream): string[] {
  const list = [stream.id, stream.cursor, ...(stream.where ?? []).map(item => item.column), ...Object.values(stream.props ?? {}), "account" in stream ? stream.account : undefined];
  if ("time" in stream) list.push(stream.time, stream.user, typeof stream.event === "string" ? undefined : stream.event.column, stream.revenue?.amount, typeof stream.revenue?.currency === "object" ? stream.revenue.currency.column : undefined);
  else { const s = stream as AccountStream; list.push(s.created_at, ...Object.values(s.attribution ?? {}), ...(s.exclude_when ?? []).map(item => item.column)); }
  return [...new Set(list.filter((column): column is string => !!column))];
}

const iso = (column: string) => `to_char(${column}::timestamptz at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

async function* pages(client: pg.Client, stream: AccountStream | EventStream, select: string[], extra: unknown[], from: { ts: string | null; id: string | null }) {
  const { schema, name } = splitTable(stream.table);
  let ts = from.ts, id: string | null = null, first = true;
  for (;;) {
    const params = [...extra], where = (stream.where ?? []).map(item => condition(item, params));
    // The cursor stays text the whole way: a JavaScript date would cut microseconds and lose rows.
    const cursor = stream.cursor ? `${q(stream.cursor)}::timestamptz` : null;
    if (cursor) {
      where.push(`${q(stream.cursor!)} is not null`);
      if (ts && first) { params.push(ts); where.push(`${cursor} >= $${params.length}::timestamptz - interval '${LOOKBACK}'`); }
      else if (ts) { params.push(ts, id); where.push(`(${cursor}, ${q(stream.id)}::text) > ($${params.length - 1}::timestamptz, $${params.length})`); }
    } else if (id !== null) { params.push(id); where.push(`${q(stream.id)}::text > $${params.length}`); }
    const rows: Record<string, any>[] = (await client.query(`select ${q(stream.id)}::text as __id, ${cursor ? iso(cursor) : "null"} as __cursor${select.length ? `, ${select.join(", ")}` : ""}
      from ${q(schema)}.${q(name)} ${where.length ? `where ${where.join(" and ")}` : ""} order by ${cursor ? `${cursor}, ` : ""}${q(stream.id)}::text limit ${PAGE}`, params)).rows;
    if (rows.length) yield rows;
    if (rows.length < PAGE) return;
    ts = rows[rows.length - 1].__cursor; id = rows[rows.length - 1].__id; first = false;
  }
}

/** Numbers and booleans keep their type, so "more than 5" works on a synced property. */
function typed(value: string | null, type: string): string | number | boolean | null {
  if (value === null) return null;
  if (type === "boolean") return value === "true" || value === "t";
  if (/^(smallint|integer|bigint|numeric|real|double precision)/.test(type)) { const number = Number(value); return Number.isFinite(number) ? number : value; }
  return value;
}

async function columnTypes(client: pg.Client, table: string): Promise<Map<string, string>> {
  const { schema, name } = splitTable(table);
  const rows = (await client.query("select attname, format_type(atttypid, null) as type from pg_attribute where attrelid = to_regclass($1) and attnum > 0 and not attisdropped", [`${q(schema)}.${q(name)}`])).rows;
  return new Map(rows.map(row => [row.attname, row.type]));
}

export interface SyncResult { rows: number; warnings: string[]; error?: string; skipped?: boolean }

export async function syncSource(sourceId: string): Promise<SyncResult> {
  // A run that never finished (a restart) stops blocking after ten minutes.
  const claimed = await one<Source>(`update frondsight.sources set last_started_at = now() where id = $1 and (last_started_at is null or last_started_at < now() - interval '10 minutes' or last_started_at <= greatest(last_ok_at, 'epoch') or last_error is not null) returning *`, [sourceId]);
  if (!claimed) return { rows: 0, warnings: [], skipped: true };
  const warnings = new Set<string>();
  let total = 0, client: pg.Client | undefined;
  try {
    const site = await siteById(claimed.site_id, true);
    if (!site) throw new Error("The site no longer exists.");
    await sql("update frondsight.sources set last_error = null where id = $1", [sourceId]);
    const mapping = parseMapping(claimed.mapping);
    client = await openSource(claimed.url_env);
    await client.query("set default_transaction_read_only = on");
    for (const stream of mapping.accounts ?? []) total += await syncAccounts(client, site, claimed, stream, warnings);
    for (const stream of mapping.events ?? []) total += await syncEvents(client, site, claimed, stream, warnings);
    await tx(db => attributeAccounts(db, site.id));
    await sql("update frondsight.sources set last_ok_at = now(), last_error = null, warnings = $2 where id = $1", [sourceId, JSON.stringify([...warnings])]);
    return { rows: total, warnings: [...warnings] };
  } catch (error) {
    const message = readable(error);
    await sql("update frondsight.sources set last_error = $2, warnings = $3 where id = $1", [sourceId, message, JSON.stringify([...warnings])]);
    return { rows: total, warnings: [...warnings], error: message };
  } finally { await client?.end().catch(() => {}); }
}

const cursorOf = async (source: Source, stream: string) => {
  const row = await one("select cursor_ts, cursor_id from frondsight.source_cursors where source_id = $1 and stream = $2", [source.id, stream]);
  return { ts: (row?.cursor_ts as string) ?? null, id: (row?.cursor_id as string) ?? null };
};

const SAVE_CURSOR = `insert into frondsight.source_cursors as c (source_id, stream, cursor_ts, cursor_id, rows_synced) values ($1, $2, $3, $4, $5)
  on conflict (source_id, stream) do update set cursor_ts = excluded.cursor_ts, cursor_id = excluded.cursor_id, rows_synced = c.rows_synced + excluded.rows_synced, updated_at = now()`;

async function syncAccounts(client: pg.Client, site: Site, source: Source, stream: AccountStream, warnings: Set<string>): Promise<number> {
  const types = await columnTypes(client, stream.table);
  const props = Object.entries(stream.props ?? {}), attribution = Object.entries(stream.attribution ?? {});
  const excludeParams: unknown[] = [];
  const exclude = stream.exclude_when?.length ? `(${stream.exclude_when.map(item => condition(item, excludeParams)).join(" and ")})` : null;
  const select = [`${q(stream.account)}::text as a`, ...(stream.created_at ? [`${iso(q(stream.created_at))} as c`] : []), ...props.map(([, column], i) => `${q(column)}::text as p${i}`), ...attribution.map(([, column], i) => `${q(column)}::text as t${i}`), ...(exclude ? [`coalesce(${exclude}, false)::text as x`] : [])];
  let changed = 0;
  for await (const rows of pages(client, stream, select, excludeParams, await cursorOf(source, stream.name))) {
    await tx(async db => {
      for (const row of rows) {
        const { id, rejected } = cleanId(row.a, site.privacy_guard);
        if (rejected) warnings.add(`${stream.name}: some account ids look like personal data and were skipped.`);
        if (!id) continue;
        const cleaned = cleanProps(Object.fromEntries(props.map(([key, column], i) => [key, typed(row[`p${i}`], types.get(column) ?? "text")])), site.privacy_guard);
        cleaned.dropped.forEach(key => warnings.add(`${stream.name}: "${key}" held personal data in at least one row and was left out there.`));
        await touchAccount(db, site.id, { id, ts: new Date(), props: cleaned.props, createdAt: row.c ? new Date(row.c) : null, seen: false });
        if (exclude) await db.query("update frondsight.accounts set excluded = $3, excluded_by = 'sync' where site_id = $1 and id = $2 and excluded <> $3 and excluded_by is distinct from 'manual'", [site.id, id, row.x === "true"]);
        if (attribution.length) await setAttribution(db, site.id, id, Object.fromEntries(attribution.map(([key], i) => [key, row[`t${i}`] ?? undefined])), "sync");
      }
      const last = rows[rows.length - 1];
      await db.query(SAVE_CURSOR, [source.id, stream.name, last.__cursor, last.__id, stream.cursor ? rows.length : 0]);
    });
    changed += rows.length;
  }
  return changed;
}

async function syncEvents(client: pg.Client, site: Site, source: Source, stream: EventStream, warnings: Set<string>): Promise<number> {
  const types = await columnTypes(client, stream.table);
  const props = Object.entries(stream.props ?? {}), dynamic = typeof stream.event === "object" ? stream.event : null;
  const currencyColumn = typeof stream.revenue?.currency === "object" ? stream.revenue.currency.column : null;
  const select = [`${iso(q(stream.time))} as ts`, ...(stream.account ? [`${q(stream.account)}::text as a`] : []), ...(stream.user ? [`${q(stream.user)}::text as u`] : []), ...(dynamic ? [`${q(dynamic.column)}::text as e`] : []),
    ...props.map(([, column], i) => `${q(column)}::text as p${i}`), ...(stream.revenue ? [`${q(stream.revenue.amount)}::text as r`] : []), ...(currencyColumn ? [`${q(currencyColumn)}::text as cur`] : [])];
  let added = 0;
  for await (const rows of pages(client, stream, select, [], await cursorOf(source, stream.name))) {
    let fresh = 0;
    await tx(async db => {
      const latest = new Map<string, { first: Date; last: Date; user: string | null }>();
      for (const row of rows) {
        if (!row.ts) continue;
        const account = cleanId(row.a, site.privacy_guard), user = cleanId(row.u, site.privacy_guard);
        if (account.rejected || user.rejected) warnings.add(`${stream.name}: some ids look like personal data and were skipped.`);
        const name = cleanName(dynamic ? `${dynamic.prefix ?? ""}${row.e ?? ""}` : stream.event);
        if (!name || (!account.id && !user.id)) continue;
        if (new Date(row.ts) > new Date()) { warnings.add(`${stream.name}: rows with a time in the future were skipped.`); continue; }
        const cleaned = cleanProps(Object.fromEntries(props.map(([key, column], i) => [key, typed(row[`p${i}`], types.get(column) ?? "text")])), site.privacy_guard);
        cleaned.dropped.forEach(key => warnings.add(`${stream.name}: "${key}" held personal data in at least one row and was left out there.`));
        const amount = stream.revenue && row.r !== null && row.r !== undefined ? Number(row.r) / (stream.revenue.divide_by ?? 1) : null;
        const currency = stream.revenue ? String(currencyColumn ? row.cur ?? site.currency : stream.revenue.currency).toUpperCase() : null;
        const ts = new Date(row.ts);
        // A changed row updates its event, so a status or an amount that is filled in later is not lost.
        const result = await db.query(
          `insert into frondsight.events (site_id, ts, name, source, user_id, account_id, props, revenue, currency, dedupe_key) values ($1,$2,$3,'sync',$4,$5,$6,$7,$8,$9)
           on conflict (site_id, dedupe_key) where dedupe_key is not null do update set ts = excluded.ts, name = excluded.name, props = excluded.props, revenue = excluded.revenue, currency = excluded.currency, account_id = excluded.account_id, user_id = excluded.user_id
           returning (xmax = 0) as added`,
          [site.id, row.ts, name, user.id, account.id, cleaned.props, amount !== null && Number.isFinite(amount) ? amount : null, amount !== null ? currency : null, `y:${source.id}:${stream.name}:${row.__id}`]);
        if (result.rows[0]?.added) fresh++;
        if (account.id) {
          const seen = latest.get(account.id);
          latest.set(account.id, { first: seen && seen.first < ts ? seen.first : ts, last: seen && seen.last > ts ? seen.last : ts, user: null });
          if (name === site.signup_event) await db.query("update frondsight.accounts set created_at = least(created_at, $3) where site_id = $1 and id = $2", [site.id, account.id, ts]);
        }
        if (user.id) await touchUser(db, site.id, user.id, account.id, ts);
      }
      for (const [id, { first, last }] of latest) { await touchAccount(db, site.id, { id, ts: first }); await touchAccount(db, site.id, { id, ts: last }); }
      const last = rows[rows.length - 1];
      await db.query(SAVE_CURSOR, [source.id, stream.name, last.__cursor, last.__id, fresh]);
    });
    added += fresh;
  }
  return added;
}
