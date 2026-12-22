import pg from "pg";
import { one, sql, tx, quoteIdent as q } from "../core/db.ts";
import { withLease } from "../core/lease.ts";
import { explainDatabaseError } from "../core/pg-errors.ts";
import { siteById, type Site } from "../core/sites.ts";
import { goneAmong } from "../ingest/erase.ts";
import { attributeAccounts, markCreated, touchAccount, Touches } from "../ingest/identity.ts";
import { cleanId, cleanName, cleanProps, type Props } from "../ingest/privacy.ts";
import { dedupeId, readTime, setAttribution } from "../ingest/record.ts";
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
  if (!url) throw new Error(`${name} is not set on the server. Add it to .env and start the app again, with "docker compose up -d" if you use Docker.`);
  return url;
}

/** The names of the source databases this server knows, so nobody has to remember how they were spelled. */
export const sourceNames = () => Object.keys(process.env).filter(name => /^SOURCE_[A-Z0-9_]*URL$/.test(name) && process.env[name]).sort();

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
      for (const [key, column] of Object.entries(stream.props ?? {})) if (NOT_PLAIN.test(types.get(column) ?? "")) result.warnings.push(`${stream.name}: ${column} is ${types.get(column)}, which can hold anything, so "${key}" is left out. Point it at a column with one value.`);
      if (stream.cursor) {
        const [size] = (await client.query("select c.reltuples::bigint::text as rows, exists (select 1 from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0] where i.indrelid = c.oid and a.attname = $2)::text as indexed from pg_class c where c.oid = $1::oid", [found, stream.cursor])).rows;
        if (Number(size?.rows) > 100_000 && size.indexed === "false") result.warnings.push(`${stream.name}: ${stream.table} has about ${Number(size.rows).toLocaleString("en-US")} rows and no index on ${stream.cursor}, so every sync reads all of them. This helps: create index concurrently on ${relation} (${q(stream.cursor)});`);
      }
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
  } catch (error) { result.problems.push(explainDatabaseError(error, urlEnv)); }
  finally { await client?.end().catch(() => {}); }
  return result;
}

function columnsOf(stream: AccountStream | EventStream): string[] {
  const list = [stream.id, stream.cursor, ...(stream.where ?? []).map(item => item.column), ...Object.values(stream.props ?? {}), "account" in stream ? stream.account : undefined];
  if ("time" in stream) list.push(stream.time, stream.user, typeof stream.event === "string" ? undefined : stream.event.column, stream.revenue?.amount, typeof stream.revenue?.currency === "object" ? stream.revenue.currency.column : undefined);
  else { const s = stream as AccountStream; list.push(s.created_at, ...Object.values(s.attribution ?? {}), ...(s.exclude_when ?? []).map(item => item.column)); }
  return [...new Set(list.filter((column): column is string => !!column))];
}

const iso = (column: string) => `to_char(${column}::timestamptz at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
/** Whole documents and binary data are never copied: nobody can say what is inside them. */
const NOT_PLAIN = /^(json|jsonb|xml|bytea|hstore|tsvector)$|\[\]$/;

async function* pages(client: pg.Client, stream: AccountStream | EventStream, types: Map<string, string>, select: string[], extra: unknown[], since: string | null) {
  const { schema, name } = splitTable(stream.table);
  let ts = since, id: string | null = null, first = true;
  // Compared in the column's own type, so an index on it can be used.
  const own = /^timestamp with time zone/.test(types.get(stream.cursor ?? "") ?? "") ? "timestamptz" : /^date/.test(types.get(stream.cursor ?? "") ?? "") ? "date" : "timestamp";
  for (;;) {
    const params = [...extra], where = (stream.where ?? []).map(item => condition(item, params));
    const cursor = stream.cursor ? q(stream.cursor) : null;
    if (cursor) {
      // "infinity" is a date to Postgres. As a cursor it would skip everything that comes after.
      where.push(`${cursor} is not null and isfinite(${cursor})`);
      // The cursor stays text the whole way: a JavaScript date would cut microseconds and lose rows.
      if (ts && first) { params.push(ts); where.push(`${cursor} >= ($${params.length}::timestamptz - interval '${LOOKBACK}')::${own}`); }
      else if (ts) { params.push(ts, id); where.push(`(${cursor}, ${q(stream.id)}::text) > ($${params.length - 1}::timestamptz::${own}, $${params.length})`); }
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

/** The columns that become properties, and a function that reads and cleans them from one row. */
function propsOf(site: Site, stream: AccountStream | EventStream, types: Map<string, string>, warnings: Set<string>) {
  const wanted = Object.entries(stream.props ?? {}).filter(([key, column]) => { const plain = !NOT_PLAIN.test(types.get(column) ?? ""); if (!plain) warnings.add(`${stream.name}: "${key}" points at ${types.get(column)}, which can hold anything, so it was left out.`); return plain; });
  return {
    select: wanted.map(([, column], i) => `${q(column)}::text as p${i}`),
    read(row: Record<string, any>): Props {
      const { props, dropped } = cleanProps(Object.fromEntries(wanted.map(([key, column], i) => [key, typed(row[`p${i}`], types.get(column) ?? "text")])), site.privacy_guard);
      dropped.forEach(key => warnings.add(`${stream.name}: "${key}" held personal data in at least one row and was left out there.`));
      return props;
    },
  };
}

export interface SyncResult { rows: number; warnings: string[]; error?: string; skipped?: boolean }

export const syncSource = async (sourceId: string): Promise<SyncResult> => (await withLease(`sync:${sourceId}`, () => run(sourceId))) ?? { rows: 0, warnings: [], skipped: true };

async function run(sourceId: string): Promise<SyncResult> {
  const source = await one<Source>("update frondsight.sources set last_started_at = now() where id = $1 returning *", [sourceId]);
  if (!source) return { rows: 0, warnings: [], skipped: true };
  const warnings = new Set<string>();
  let total = 0, client: pg.Client | undefined;
  try {
    const site = await siteById(source.site_id, true);
    if (!site) throw new Error("The site no longer exists.");
    const mapping = parseMapping(source.mapping);
    client = await openSource(source.url_env);
    await client.query("set default_transaction_read_only = on");
    for (const stream of mapping.accounts ?? []) total += await syncAccounts(client, site, source, stream, warnings);
    for (const stream of mapping.events ?? []) total += await syncEvents(client, site, source, stream, warnings);
    await tx(db => attributeAccounts(db, site.id));
    await sql("update frondsight.sources set last_ok_at = now(), last_error = null, warnings = $2 where id = $1", [sourceId, JSON.stringify([...warnings])]);
    return { rows: total, warnings: [...warnings] };
  } catch (error) {
    const message = explainDatabaseError(error, source.url_env);
    await sql("update frondsight.sources set last_error = $2, warnings = $3 where id = $1", [sourceId, message, JSON.stringify([...warnings])]);
    return { rows: total, warnings: [...warnings], error: message };
  } finally { await client?.end().catch(() => {}); }
}

const cursorOf = async (source: Source, stream: string) => (await one<{ cursor_ts: string | null }>("select cursor_ts from frondsight.source_cursors where source_id = $1 and stream = $2", [source.id, stream]))?.cursor_ts ?? null;

const SAVE_CURSOR = `insert into frondsight.source_cursors as c (source_id, stream, cursor_ts, rows_synced) values ($1, $2, $3, $4)
  on conflict (source_id, stream) do update set cursor_ts = excluded.cursor_ts, cursor_id = null, rows_synced = c.rows_synced + excluded.rows_synced, updated_at = now()`;

async function syncAccounts(client: pg.Client, site: Site, source: Source, stream: AccountStream, warnings: Set<string>): Promise<number> {
  const types = await columnTypes(client, stream.table), props = propsOf(site, stream, types, warnings);
  const attribution = Object.entries(stream.attribution ?? {}), excludeParams: unknown[] = [];
  const exclude = stream.exclude_when?.length ? `(${stream.exclude_when.map(item => condition(item, excludeParams)).join(" and ")})` : null;
  const select = [`${q(stream.account)}::text as a`, ...(stream.created_at ? [`${iso(q(stream.created_at))} as c`] : []), ...props.select, ...attribution.map(([, column], i) => `${q(column)}::text as t${i}`), ...(exclude ? [`coalesce(${exclude}, false)::text as x`] : [])];
  let read = 0;
  for await (const rows of pages(client, stream, types, select, excludeParams, await cursorOf(source, stream.name))) {
    const now = new Date(), ready: { id: string; row: Record<string, any>; props: Props; createdAt: Date | null }[] = [];
    for (const row of rows) {
      const { id, rejected } = cleanId(row.a, site.privacy_guard);
      if (rejected) warnings.add(`${stream.name}: some account ids look like personal data and were skipped.`);
      if (!id) continue;
      const created = row.c ? readTime(row.c, now) : null;
      if (typeof created === "string") warnings.add(`${stream.name}: a creation date that ${created.split(".")[0]} was left out.`);
      ready.push({ id, row, props: props.read(row), createdAt: created instanceof Date ? created : null });
    }
    ready.sort((a, b) => (a.id < b.id ? -1 : 1));
    await tx(async db => {
      const gone = await goneAmong(db, site.id, { account: ready.map(item => item.id) });
      for (const { id, row, props, createdAt } of ready) {
        if (gone("account", id)) continue;
        await touchAccount(db, site.id, { id, props, createdAt, trusted: true });
        if (exclude) await db.query("update frondsight.accounts set excluded = $3, excluded_by = 'sync' where site_id = $1 and id = $2 and excluded <> $3 and excluded_by is distinct from 'manual'", [site.id, id, row.x === "true"]);
        if (attribution.length) await setAttribution(db, site, id, Object.fromEntries(attribution.map(([key], i) => [key, row[`t${i}`] ?? undefined])), "sync");
      }
      await db.query(SAVE_CURSOR, [source.id, stream.name, rows[rows.length - 1].__cursor, stream.cursor ? rows.length : 0]);
    });
    read += rows.length;
  }
  return read;
}

interface Copied { ts: string; at: Date; name: string; account: string | null; user: string | null; props: string; revenue: number | null; currency: string | null; key: string }

async function syncEvents(client: pg.Client, site: Site, source: Source, stream: EventStream, warnings: Set<string>): Promise<number> {
  const types = await columnTypes(client, stream.table), props = propsOf(site, stream, types, warnings);
  const dynamic = typeof stream.event === "object" ? stream.event : null, revenue = stream.revenue;
  const currencyColumn = typeof revenue?.currency === "object" ? revenue.currency.column : null;
  const select = [`${iso(q(stream.time))} as ts`, ...(stream.account ? [`${q(stream.account)}::text as a`] : []), ...(stream.user ? [`${q(stream.user)}::text as u`] : []), ...(dynamic ? [`${q(dynamic.column)}::text as e`] : []),
    ...props.select, ...(revenue ? [`${q(revenue.amount)}::text as r`] : []), ...(currencyColumn ? [`${q(currencyColumn)}::text as cur`] : [])];

  const read = (row: Record<string, any>, now: Date): Copied | null => {
    if (!row.ts) return null;
    const at = readTime(row.ts, now);
    if (typeof at === "string") { warnings.add(`${stream.name}: rows whose time ${at.split(".")[0]} were skipped.${at.includes("future") ? " Point time at the column that says when it happened, such as created_at." : ""}`); return null; }
    const account = cleanId(row.a, site.privacy_guard), user = cleanId(row.u, site.privacy_guard);
    if (account.rejected || user.rejected) warnings.add(`${stream.name}: some ids look like personal data and were skipped.`);
    const name = cleanName(dynamic ? `${dynamic.prefix ?? ""}${row.e ?? ""}` : stream.event);
    if (!name || name.startsWith("$") || (!account.id && !user.id)) return null;
    let amount: number | null = null, currency: string | null = null;
    if (revenue && row.r !== null && row.r !== undefined) {
      amount = Number(row.r) / (revenue.divide_by ?? 1);
      currency = String(currencyColumn ? row.cur ?? site.currency : revenue.currency).trim().toUpperCase();
      if (!Number.isFinite(amount) || Math.abs(amount) >= 1e12) { warnings.add(`${stream.name}: an amount that is not a usable number was left out.`); amount = currency = null; }
      else if (!/^[A-Z]{3}$/.test(currency)) { warnings.add(`${stream.name}: an amount was left out because its currency is not a three letter code.`); amount = currency = null; }
    }
    return { ts: row.ts, at, name, account: account.id, user: user.id, props: JSON.stringify(props.read(row)), revenue: amount, currency, key: `y:${source.id}:${stream.name}:${dedupeId(String(row.__id))}` };
  };

  let added = 0;
  for await (const rows of pages(client, stream, types, select, [], await cursorOf(source, stream.name))) {
    const now = new Date(), unique = new Map<string, Copied>();
    for (const row of rows) { const event = read(row, now); if (event) unique.set(event.key, event); }
    added += await tx(async db => {
      const events = [...unique.values()], gone = await goneAmong(db, site.id, { account: events.map(event => event.account), user: events.map(event => event.user) });
      const lonely = events.filter(event => !event.account && event.user).map(event => event.user);
      const accountOf = new Map(lonely.length ? (await db.query("select id, account_id from frondsight.users where site_id = $1 and id = any($2)", [site.id, lonely])).rows.map(row => [row.id, row.account_id]) : []);
      const touches = new Touches(), created = new Map<string, Date>(), kept: Copied[] = [];
      for (const event of events) {
        const user = gone("user", event.user) ? null : event.user, account = event.account ?? accountOf.get(user) ?? null;
        if (gone("account", event.account) || (!user && !account)) continue;
        kept.push({ ...event, user, account });
        touches.add(account, user, event.at);
        if (account && event.name === site.signup_event) { const known = created.get(account); created.set(account, known && known < event.at ? known : event.at); }
      }
      let fresh = 0;
      if (kept.length) {
        const column = (key: keyof Copied) => kept.map(event => event[key]);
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
      await touches.save(db, site.id);
      for (const [account, at] of created) await markCreated(db, site.id, account, at);
      await db.query(SAVE_CURSOR, [source.id, stream.name, rows[rows.length - 1].__cursor, fresh]);
      return fresh;
    });
  }
  return added;
}
