import pg from "pg";
import { connect, travelsOpen } from "../core/connect.ts";
import { gatherStatistics, one, sql, tx, quoteIdent as q, type Queryable } from "../core/db.ts";
import { withLease } from "../core/lease.ts";
import { explainDatabaseError } from "../core/pg-errors.ts";
import { siteById, type Site } from "../core/sites.ts";
import { goneAmong } from "../ingest/erase.ts";
import { dedupeId, readTime } from "../ingest/event.ts";
import { attributeAccounts, markCreated, touchAccount, Touches } from "../ingest/identity.ts";
import { setAttribution } from "../ingest/origin.ts";
import { cleanId, cleanName, cleanProps, looksPersonal, namesPerson, type Props } from "../ingest/privacy.ts";
import { readCatalog, readKinds, type Column, type Table } from "./catalog.ts";
import { idColumns, parseMapping, READER, splitTable, type AccountStream, type EventStream, type Hop, type Mapping, type Where } from "./mapping.ts";

export interface Source { id: string; site_id: string; name: string; url_env: string; mapping: Mapping; version: number; enabled: boolean; last_started_at: Date | null; last_ok_at: Date | null; last_error: string | null; warnings: string[]; created_at: Date }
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

/** The user name to put in the address once the setup SQL has run. Some poolers want the project after it, as in "postgres.abcd". */
export function readerLogin(name: string): string {
  try { const user = decodeURIComponent(new URL(sourceUrl(name)).username), dot = user.indexOf("."); return READER + (dot > 0 ? user.slice(dot) : ""); } catch { return READER; }
}

/** The names of the source databases this server knows, so nobody has to remember how they were spelled. */
export const sourceNames = () => Object.keys(process.env).filter(name => /^SOURCE_[A-Z0-9_]*URL$/.test(name) && process.env[name]).sort();

export type Read = <T = Record<string, any>>(text: string, values?: unknown[]) => Promise<T[]>;
/** A connection that can only look. */
export interface Reader {
  /** Several questions in one read-only transaction. */
  look<T>(run: (read: Read) => Promise<T>): Promise<T>;
  read: Read;
  end(): Promise<void>;
  /** The rows cross the internet unencrypted, because the database does not offer anything else. */
  open: boolean;
}

/**
 * Reads only inside transactions that say so. Making the whole session read-only would be shorter, but behind a connection
 * pooler that session is handed to somebody else afterwards, and then your own app could not write any more.
 */
export async function openSource(name: string, limit = 55_000): Promise<Reader> {
  const { client, address } = await connect(sourceUrl(name), { connectionTimeoutMillis: 10_000, query_timeout: limit + 5_000, application_name: "frondsight", types: { getTypeParser: (() => (value: string) => value) as any } });
  const look: Reader["look"] = async run => {
    await client.query(`begin read only; set local statement_timeout = ${limit}`);
    try {
      const result = await run(async (text, values = []) => (await client.query(text, values)).rows as any[]);
      await client.query("commit");
      return result;
    } catch (error) { await client.query("rollback").catch(() => {}); throw error; }
  };
  return { look, read: (text, values) => look(read => read(text, values)) as any, open: travelsOpen(address), end: () => client.end().catch(() => {}) };
}

/** The tables and columns of a database, so that somebody can point at them instead of writing them down. */
export async function exploreSource(urlEnv: string): Promise<{ tables: Table[]; cut: boolean }> {
  let reader: Reader | undefined;
  try {
    reader = await openSource(urlEnv, 20_000);
    const found = await readCatalog(reader);
    await readKinds(reader, found.tables);
    return found;
  } catch (error) { throw new Error(explainDatabaseError(error, urlEnv)); }
  finally { await reader?.end(); }
}

/** What one row becomes, after everything that is left out has been left out. */
export interface Example { id: string; at: Date | null; name?: string; account?: string | null; user?: string | null; props: Props; revenue?: number | null; currency?: string | null; excluded?: boolean; from?: string }
export interface SourceCheck {
  ok: boolean; problems: string[]; warnings: string[]; counts: { stream: string; table: string; rows: number }[];
  /** The newest row of each line, as it would be stored. */
  examples: { stream: string; row: Example }[];
  /** Row level security applies, so the user needs a policy too. */
  rls: boolean;
  /** Something is not readable, and the setup SQL would change that. */
  denied: boolean;
  /** Who the address signs in as, and whether that user could change something. */
  user?: string; mighty?: boolean;
  /** The user from the setup SQL is already there. */
  reader?: boolean;
}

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

const MOST_COUNTED = 1_000_000;
/** Two clocks are never quite the same. */
const AHEAD = "interval '10 minutes'", FUTURE = "some rows are dated in the future and left out. For when it happened, use a column that is filled in at that moment, such as created_at.";
/** How many rows there are now, and how many of them are dated later than that. */
async function countRows(reader: Pick<Reader, "read">, stream: AccountStream | EventStream): Promise<{ rows: number; later: number }> {
  const params: unknown[] = [], where = (stream.where ?? []).map(item => condition(item, params));
  const [row] = await reader.read(`select count(*) filter (where later is not true)::text as n, count(*) filter (where later)::text as later from (select ${"time" in stream ? `${q(stream.time)} > now() + ${AHEAD}` : "false"} as later from ${relationOf(stream.table).sql} ${where.length ? `where ${where.join(" and ")}` : ""} limit ${MOST_COUNTED}) t`, params);
  return { rows: Number(row.n), later: Number(row.later) };
}

const plain = (table: string) => table.replace(/^public\./, "");
const relationOf = (table: string) => { const { schema, name } = splitTable(table); return { full: `${schema}.${name}`, sql: `${q(schema)}.${q(name)}` }; };

/** Looks before it reads: missing tables, missing rights, and row level security that would silently return nothing. */
export async function checkSource(urlEnv: string, mapping: Mapping, site?: Site): Promise<SourceCheck> {
  const result: SourceCheck = { ok: false, problems: [], warnings: [], counts: [], examples: [], rls: false, denied: false }, { problems } = result, warnings = new Set<string>();
  let source: Reader | undefined;
  try {
    source = await openSource(urlEnv, 20_000);
    if (source.open) warnings.add("The connection to this database is not encrypted, and the database does not offer it. Turn on SSL there, or put both on a private network.");
    Object.assign(result, await whoami(source));
    const streams = [...(mapping.accounts ?? []), ...(mapping.events ?? [])];
    const hopsOf = (stream: AccountStream | EventStream) => ("through" in stream ? stream.through ?? [] : []);
    const known = new Map((await readCatalog(source, [...new Set(streams.flatMap(stream => [stream, ...hopsOf(stream)]).map(item => relationOf(item.table).full))])).tables.map(table => [table.name, table])), readable: [AccountStream | EventStream, Table][] = [];
    for (const stream of streams) {
      const table = known.get(relationOf(stream.table).full);
      if (!table) { problems.push(`${stream.name}: table ${stream.table} does not exist.`); continue; }
      if (table.guarded) result.rls = true;
      const fine = checkColumns(stream, table, result, warnings, site), leads = hopsOf(stream).map(hop => checkHop(stream.name, hop, known.get(relationOf(hop.table).full), result, warnings)).every(Boolean);
      if (fine && leads) readable.push([stream, table]);
    }
    const givers = new Map<string, string[]>();
    for (const stream of mapping.accounts ?? []) for (const key of Object.keys(stream.props ?? {})) givers.set(key, [...(givers.get(key) ?? []), plain(stream.table)]);
    for (const [key, tables] of givers) if (tables.length > 1) warnings.add(`"${key}" is kept from ${tables.join(" and from ")}, so it says whatever was read last. Untick it in one of them, or give it another name.`);
    // All in one transaction, because every one of them costs a trip to the database. When one line breaks it, each gets its own.
    const one = async (read: Read, [stream, table]: [AccountStream | EventStream, Table]) => checkRows(read, stream, table, warnings, site);
    let rows: Checked[];
    try { rows = await source.look(async read => { const all: Checked[] = []; for (const pair of readable) all.push(await one(read, pair)); return all; }); }
    catch { rows = []; for (const pair of readable) try { rows.push(await source.look(read => one(read, pair))); } catch (error) { problems.push(`${pair[0].name}: ${explainDatabaseError(error, urlEnv)}`); } }
    for (const { count, example, problem } of rows) { result.counts.push(count); if (example) result.examples.push({ stream: count.stream, row: example }); if (problem) { problems.push(problem); result.denied = true; } }
  } catch (error) { problems.push(explainDatabaseError(error, urlEnv)); }
  finally { await source?.end(); }
  result.ok = problems.length === 0; result.warnings = [...warnings];
  return result;
}

/** A user that owns tables or may write to them can do more than this needs. */
async function whoami(source: Reader): Promise<{ user: string; mighty: boolean; reader: boolean }> {
  const [row] = await source.read<{ name: string; mighty: string; reader: string }>(`select current_user as name, exists (select 1 from pg_roles where rolname = '${READER}')::text as reader, (r.rolsuper or exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind in ('r', 'p') and n.nspname !~ '^(pg_|information_schema)'
    and (pg_has_role(c.relowner, 'usage') or has_table_privilege(c.oid, 'insert, update, delete, truncate'))))::text as mighty from pg_roles r where r.rolname = current_user`);
  return { user: row?.name ?? "", mighty: row?.mighty === "true", reader: row?.reader === "true" };
}

/** What the catalog alone can tell about one part of the mapping. */
function checkColumns(stream: AccountStream | EventStream, table: Table, result: SourceCheck, warnings: Set<string>, site?: Site): boolean {
  const { problems } = result, relation = relationOf(stream.table).sql, columns = new Map(table.columns.map(column => [column.name, column]));
  const wanted = columnsOf(stream), missing = wanted.filter(column => !columns.has(column)), denied = wanted.filter(column => columns.get(column)?.allowed === false), before = problems.length;
  if (missing.length) problems.push(`${stream.name}: ${stream.table} has no column ${missing.join(", ")}.`);
  if (denied.length) { problems.push(`${stream.name}: no right to read ${denied.join(", ")} in ${stream.table}.`); result.denied = true; }
  if (missing.length || denied.length) return false;
  const typeOf = (column: string) => columns.get(column)!.type;
  const dates: [string, string | undefined, string][] = [["cursor", stream.cursor, " Leave cursor out to read the whole table each time."], ["time" in stream ? "time" : "created_at", "time" in stream ? stream.time : (stream as AccountStream).created_at, ""]];
  for (const [setting, column, hint] of dates) if (column && !isTime(columns.get(column))) problems.push(`${stream.name}: ${setting} points at ${column}, which is ${typeOf(column)}. It has to be a date or timestamp column.${hint}`);
  const amount = "time" in stream ? stream.revenue?.amount : undefined;
  if (amount && !isNumber(typeOf(amount))) problems.push(`${stream.name}: the amount points at ${amount}, which is ${typeOf(amount)}. It has to be a number.`);
  for (const { column, op, value } of [...(stream.where ?? []), ...("exclude_when" in stream ? stream.exclude_when ?? [] : [])]) if (op === "gt" || op === "lt") {
    const fits = isTime(columns.get(column)) ? !Number.isNaN(Date.parse(String(value))) : isNumber(typeOf(column)) ? value !== "" && Number.isFinite(Number(value)) : undefined;
    if (!fits) problems.push(`${stream.name}: ${column} is compared with "${value}". ${fits === undefined ? `It is ${typeOf(column)}, and only numbers and dates can be more or less than something.` : isTime(columns.get(column)) ? "Write a date, such as 2026-01-31." : "Write a number."}`);
  }
  for (const [key, column] of Object.entries(stream.props ?? {})) {
    if (NOT_PLAIN.test(typeOf(column))) warnings.add(`${stream.name}: ${column} is ${typeOf(column)}, which can hold anything, so "${key}" is left out. Point it at a column with one value.`);
    else if (site?.privacy_guard !== false && namesPerson(key) && !/^(boolean|smallint|integer|bigint|numeric|real|double precision)/.test(typeOf(column))) warnings.add(`${stream.name}: "${key}" sounds like something about a person, so it is never stored. Take it out of the mapping.`);
  }
  if (stream.cursor && (table.rows ?? 0) > 100_000 && !columns.get(stream.cursor)!.indexed) warnings.add(`${stream.name}: ${stream.table} has about ${table.rows!.toLocaleString("en-US")} rows and no index on ${stream.cursor}, so every sync reads all of them. This helps: create index concurrently on ${relation} (${q(stream.cursor)});`);
  return problems.length === before;
}
/** A table on the way to the customer. Rows it hides, or finds twice, would end up with nobody or with the wrong one. */
function checkHop(stream: string, hop: Hop, table: Table | undefined, result: SourceCheck, warnings: Set<string>): boolean {
  if (!table) { result.problems.push(`${stream}: table ${hop.table} does not exist.`); return false; }
  const wanted = [hop.id, hop.account], missing = wanted.filter(name => !table.columns.some(column => column.name === name)), denied = wanted.filter(name => table.columns.find(column => column.name === name)?.allowed === false);
  if (missing.length) result.problems.push(`${stream}: ${hop.table} has no column ${missing.join(", ")}.`);
  if (denied.length) { result.problems.push(`${stream}: no right to read ${denied.join(", ")} in ${hop.table}.`); result.denied = true; }
  if (table.guarded) result.rls = true;
  if (table.guarded && !table.policy) { result.problems.push(`${stream}: row level security on ${hop.table} hides every row from this user. Run the policy lines from the setup SQL.`); result.denied = true; return false; }
  const own = table.columns.find(column => column.name === hop.id);
  if (own && !table.unique.includes(hop.id)) {
    warnings.add(`${stream}: ${plain(hop.table)} can have several rows with the same ${hop.id}, and then the first ${hop.account} counts.`);
    if (!own.indexed && (table.rows ?? 0) > 10_000) warnings.add(`${stream}: ${plain(hop.table)} is searched once for every row, and has no index on ${hop.id}. This helps: create index concurrently on ${relationOf(hop.table).sql} (${q(hop.id)});`);
  }
  return !missing.length && !denied.length;
}
const isTime = (column?: Column) => /^(timestamp|date)/.test(column?.type ?? ""), isNumber = (type: string) => /^(smallint|integer|bigint|numeric|real|double precision|money)/.test(type);

interface Checked { count: { stream: string; table: string; rows: number }; example?: Example; problem?: string }
/** How many rows there are, and what the newest of them becomes. In a table with millions of rows, only what an index can answer. */
async function checkRows(read: Read, stream: AccountStream | EventStream, table: Table, warnings: Set<string>, site?: Site): Promise<Checked> {
  const huge = (table.rows ?? 0) > MOST_COUNTED, { rows, later } = huge ? { rows: table.rows!, later: 0 } : await countRows({ read }, stream), result: Checked = { count: { stream: stream.name, table: stream.table, rows } };
  if (table.guarded && rows === 0) {
    if (!table.policy) return { ...result, problem: `${stream.name}: row level security on ${stream.table} hides every row from this user. Run the policy lines from the setup SQL.` };
    // Often no row fits the conditions yet. Only a table that looks empty altogether is a reason to check the policy.
    const [any] = await read<{ seen: string }>(`select exists (select 1 from ${relationOf(stream.table).sql})::text as seen`);
    if (any?.seen !== "true") warnings.add(`${stream.name}: 0 rows, and ${stream.table} uses row level security. Check that a policy lets this user read.`);
  }
  if (later) warnings.add(`${stream.name}: ${FUTURE}`);
  if (!site || !rows) return result;
  const types = new Map(table.columns.map(column => [column.name, column.type])), newest = "time" in stream ? stream.time : (stream as AccountStream).created_at ?? stream.cursor, now = new Date();
  const reads = "time" in stream ? eventReader(site, stream, types, warnings) : accountReader(site, stream as AccountStream, types, warnings), values = [...reads.params];
  const only = [...(stream.where ?? []).map(item => condition(item, values)), ...(newest ? [`${q(newest)} is not null and isfinite(${q(newest)})`, `${q(newest)} <= now() + ${AHEAD}`] : [])];
  const sorted = newest && (!huge || table.columns.find(column => column.name === newest)?.indexed);
  for (const row of await read(`select ${[`${idOf(stream)} as __id`, ...reads.select].join(", ")} from ${relationOf(stream.table).sql} ${only.length ? `where ${only.join(" and ")}` : ""} ${sorted ? `order by ${q(newest)} desc` : ""} limit 5`, values)) {
    const example = reads.example(row, now);
    if (example) return { ...result, example };
  }
  return result;
}

function columnsOf(stream: AccountStream | EventStream): string[] {
  const list = [...idColumns(stream), stream.cursor, ...(stream.where ?? []).map(item => item.column), ...Object.values(stream.props ?? {}), "account" in stream ? stream.account : undefined];
  if ("time" in stream) list.push(stream.time, stream.user, typeof stream.event === "string" ? undefined : stream.event.column, stream.revenue?.amount, typeof stream.revenue?.currency === "object" ? stream.revenue.currency.column : undefined);
  else { const s = stream as AccountStream; list.push(s.created_at, ...Object.values(s.attribution ?? {}), ...(s.exclude_when ?? []).map(item => item.column)); }
  return [...new Set(list.filter((column): column is string => !!column))];
}

/** What names a row, as one text. */
const idOf = (stream: { id: string | string[] }) => { const parts = idColumns(stream).map(column => `${q(column)}::text`); return parts.length > 1 ? `concat_ws(' ', ${parts.join(", ")})` : parts[0]; };
/** Who a row is about, looked up from table to table when the row does not say it itself. */
const accountOf = (stream: EventStream) => (stream.through ?? []).reduce((from, hop, i) => `(select h${i}.${q(hop.account)} from ${relationOf(hop.table).sql} h${i} where h${i}.${q(hop.id)} = ${from} order by 1 limit 1)`, `${relationOf(stream.table).sql}.${q(stream.account!)}`);
const iso = (column: string) => `to_char(${column}::timestamptz at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
/** Whole documents and binary data are never copied: nobody can say what is inside them. */
const NOT_PLAIN = /^(json|jsonb|xml|bytea|hstore|tsvector)$|\[\]$/;

async function* pages(reader: Reader, stream: AccountStream | EventStream, types: Map<string, string>, select: string[], extra: unknown[], since: string | null) {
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
      else if (ts) { params.push(ts, id); where.push(`(${cursor}, ${idOf(stream)}) > ($${params.length - 1}::timestamptz::${own}, $${params.length})`); }
    } else if (id !== null) { params.push(id); where.push(`${idOf(stream)} > $${params.length}`); }
    const rows: Record<string, any>[] = await reader.read(`select ${idOf(stream)} as __id, ${cursor ? iso(cursor) : "null"} as __cursor${select.length ? `, ${select.join(", ")}` : ""}
      from ${relationOf(stream.table).sql} ${where.length ? `where ${where.join(" and ")}` : ""} order by ${cursor ? `${cursor}, ` : ""}${idOf(stream)} limit ${PAGE}`, params);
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

async function columnTypes(reader: Reader, table: string): Promise<Map<string, string>> {
  const rows = await reader.read("select attname, format_type(atttypid, null) as type from pg_attribute where attrelid = to_regclass($1) and attnum > 0 and not attisdropped", [relationOf(table).sql]);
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

export interface SyncResult { rows: number; /** How many events are new. */ events: number; warnings: string[]; error?: string; skipped?: boolean }

export const syncSource = async (sourceId: string): Promise<SyncResult> => (await withLease(`sync:${sourceId}`, () => run(sourceId))) ?? { rows: 0, events: 0, warnings: [], skipped: true };
/** After a change the read that was running stops at its next page, and this one takes over. A paused source stays paused. */
export async function syncSoon(sourceId: string): Promise<void> {
  for (let i = 0; i < 90; i++) {
    if (!(await one("select 1 from frondsight.sources where id = $1 and enabled", [sourceId])) || !(await syncSource(sourceId)).skipped) return;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}

async function run(sourceId: string): Promise<SyncResult> {
  const source = await one<Source>("update frondsight.sources set last_started_at = now() where id = $1 returning *", [sourceId]);
  if (!source) return { rows: 0, events: 0, warnings: [], skipped: true };
  const warnings = new Set<string>();
  let total = 0, events = 0, reader: Reader | undefined;
  try {
    const site = await siteById(source.site_id, true);
    if (!site) throw new Error("The site no longer exists.");
    const mapping = parseMapping(source.mapping);
    reader = await openSource(source.url_env);
    for (const stream of mapping.accounts ?? []) total += await syncAccounts(reader, site, source, stream, warnings);
    const growth = new Growth();
    for (const stream of mapping.events ?? []) events += await syncEvents(reader, site, source, stream, warnings, growth);
    await growth.end();
    await tx(db => attributeAccounts(db, site.id));
    await sql("update frondsight.sources set last_ok_at = now(), last_error = null, warnings = $2 where id = $1", [sourceId, JSON.stringify([...warnings])]);
    return { rows: total + events, events, warnings: [...warnings] };
  } catch (error) {
    if (error instanceof Changed) return { rows: total + events, events, warnings: [], skipped: true };
    const message = explainDatabaseError(error, source.url_env);
    await sql("update frondsight.sources set last_error = $2, warnings = $3 where id = $1", [sourceId, message, JSON.stringify([...warnings])]);
    return { rows: total + events, events, warnings: [...warnings], error: message };
  } finally { await reader?.end(); }
}

const cursorOf = async (source: Source, stream: string) => (await one<{ cursor_ts: string | null }>("select cursor_ts from frondsight.source_cursors where source_id = $1 and stream = $2", [source.id, stream]))?.cursor_ts ?? null;

/** The mapping was changed or removed while it was being read. Whoever changed it starts a new read. */
class Changed extends Error {}
/** Each page is stored only while the mapping is still the one it was read with. First in the transaction, like whoever changes it. */
async function hold(db: Queryable, source: Source) {
  if (!(await db.query("select 1 from frondsight.sources where id = $1 and version = $2 for share", [source.id, source.version])).rowCount) throw new Changed();
}
const SAVE_CURSOR = `insert into frondsight.source_cursors as c (source_id, stream, cursor_ts, rows_synced) values ($1, $2, $3, $4)
  on conflict (source_id, stream) do update set cursor_ts = excluded.cursor_ts, cursor_id = null, rows_synced = c.rows_synced + excluded.rows_synced, updated_at = now()`;

interface Known { id: string; props: Props; createdAt: Date | null; excluded: boolean | null; source: Record<string, string | undefined> | null }

/** Which columns to ask for, and what one row says about an account. */
function accountReader(site: Site, stream: AccountStream, types: Map<string, string>, warnings: Set<string>) {
  const props = propsOf(site, stream, types, warnings), attribution = Object.entries(stream.attribution ?? {}), params: unknown[] = [];
  const exclude = stream.exclude_when?.length ? `(${stream.exclude_when.map(item => condition(item, params)).join(" and ")})` : null;
  const select = [`${q(stream.account)}::text as a`, ...(stream.created_at ? [`${iso(q(stream.created_at))} as c`] : []), ...props.select, ...attribution.map(([, column], i) => `${q(column)}::text as t${i}`), ...(exclude ? [`coalesce(${exclude}, false)::text as x`] : [])];
  const read = (row: Record<string, any>, now: Date): Known | null => {
    const { id, rejected } = cleanId(row.a, site.privacy_guard);
    if (rejected) warnings.add(`${stream.name}: some account ids look like personal data and were skipped.`);
    if (!id) return null;
    const created = row.c ? readTime(row.c, now) : null;
    if (typeof created === "string") warnings.add(`${stream.name}: a creation date that ${created.split(".")[0]} was left out.`);
    return { id, props: props.read(row), createdAt: created instanceof Date ? created : null, excluded: exclude ? row.x === "true" : null, source: attribution.length ? Object.fromEntries(attribution.map(([key], i) => [key, row[`t${i}`] ?? undefined])) : null };
  };
  const example = (row: Record<string, any>, now: Date): Example | null => { const known = read(row, now); return known && { id: known.id, at: known.createdAt, props: known.props, ...(known.excluded ? { excluded: true } : {}), ...(known.source ? { from: [known.source.channel, known.source.utm_source, known.source.utm_medium, known.source.utm_campaign].filter(part => part && !looksPersonal(part)).join(", ") } : {}) }; };
  return { select, params, read, example };
}

async function syncAccounts(reader: Reader, site: Site, source: Source, stream: AccountStream, warnings: Set<string>): Promise<number> {
  const types = await columnTypes(reader, stream.table), { select, params, read } = accountReader(site, stream, types, warnings);
  let seen = 0;
  for await (const rows of pages(reader, stream, types, select, params, await cursorOf(source, stream.name))) {
    const now = new Date(), ready = rows.flatMap(row => read(row, now) ?? []);
    ready.sort((a, b) => (a.id < b.id ? -1 : 1));
    await tx(async db => {
      await hold(db, source);
      const gone = await goneAmong(db, site.id, { account: ready.map(item => item.id) });
      for (const { id, props, createdAt, excluded, source: from } of ready) {
        if (gone("account", id)) continue;
        await touchAccount(db, site.id, { id, props, createdAt, trusted: true, database: source.id });
        if (excluded !== null) await db.query("update frondsight.accounts set excluded = $3, excluded_by = 'sync' where site_id = $1 and id = $2 and excluded <> $3 and excluded_by is distinct from 'manual'", [site.id, id, excluded]);
        if (from) await setAttribution(db, site, id, from, "sync");
      }
      await db.query(SAVE_CURSOR, [source.id, stream.name, rows[rows.length - 1].__cursor, 0]);
    });
    seen += rows.length;
  }
  // The last rows are read again every time, so adding them up would say nothing. This is how many the table has.
  if (seen) await sql("update frondsight.source_cursors set rows_synced = $3 where source_id = $1 and stream = $2", [source.id, stream.name, (await countRows(reader, stream)).rows]);
  return seen;
}

interface Copied { ts: string; at: Date; name: string; account: string | null; user: string | null; props: Props; revenue: number | null; currency: string | null; key: string }

/** Which columns to ask for, and the event one row becomes. */
function eventReader(site: Site, stream: EventStream, types: Map<string, string>, warnings: Set<string>) {
  const props = propsOf(site, stream, types, warnings);
  const dynamic = typeof stream.event === "object" ? stream.event : null, revenue = stream.revenue;
  const currencyColumn = typeof revenue?.currency === "object" ? revenue.currency.column : null;
  const select = [`${iso(q(stream.time))} as ts`, ...(stream.account ? [`${accountOf(stream)}::text as a`] : []), ...(stream.user ? [`${q(stream.user)}::text as u`] : []), ...(dynamic ? [`${q(dynamic.column)}::text as e`] : []),
    ...props.select, ...(revenue ? [`${q(revenue.amount)}::text as r`] : []), ...(currencyColumn ? [`${q(currencyColumn)}::text as cur`] : [])];

  const read = (row: Record<string, any>, now: Date): Omit<Copied, "key"> | null => {
    if (!row.ts) return null;
    const at = readTime(row.ts, now);
    if (typeof at === "string") { warnings.add(`${stream.name}: ${at.includes("future") ? FUTURE : `rows whose time ${at.split(".")[0]} were left out.`}`); return null; }
    const account = cleanId(row.a, site.privacy_guard), user = cleanId(row.u, site.privacy_guard);
    if (account.rejected || user.rejected) warnings.add(`${stream.name}: some ids look like personal data and were skipped.`);
    const name = cleanName(dynamic ? `${dynamic.prefix ?? ""}${row.e ?? ""}` : stream.event);
    if (!name || name.startsWith("$")) { warnings.add(`${stream.name}: rows without a usable event name are left out.`); return null; }
    if (!account.id && !user.id) {
      if (!account.rejected && !user.rejected) warnings.add(`${stream.name}: rows that lead to no ${stream.account && stream.user ? "account and no user" : stream.account ? "account" : "user"} are left out.`);
      return null;
    }
    let amount: number | null = null, currency: string | null = null;
    if (revenue && row.r !== null && row.r !== undefined) {
      amount = Number(row.r) / (revenue.divide_by ?? 1);
      currency = String(currencyColumn ? row.cur ?? site.currency : revenue.currency).trim().toUpperCase();
      if (!Number.isFinite(amount) || Math.abs(amount) >= 1e12) { warnings.add(`${stream.name}: an amount that is not a usable number was left out.`); amount = currency = null; }
      else if (!/^[A-Z]{3}$/.test(currency)) { warnings.add(`${stream.name}: an amount was left out because its currency is not a three letter code.`); amount = currency = null; }
    }
    return { ts: row.ts, at, name, account: account.id, user: user.id, props: props.read(row), revenue: amount, currency };
  };
  const example = (row: Record<string, any>, now: Date): Example | null => { const event = read(row, now); return event && { id: String(row.__id), at: event.at, name: event.name, account: event.account, user: event.user, props: event.props, revenue: event.revenue, currency: event.currency }; };
  return { select, params: [] as unknown[], read, example };
}

/** Asks Postgres to look at many new rows on the way, so the pages are quick while a first read still runs. */
class Growth {
  private rows = 0;
  private seen = 0;
  async add(rows: number) { this.rows += rows; if (this.rows >= 5_000 && this.rows >= this.seen * 4) await this.look(); }
  async end() { if (this.rows >= 5_000 && this.rows > this.seen) await this.look(); }
  private async look() { this.seen = this.rows; await gatherStatistics(["events", "accounts", "users"]); }
}

async function syncEvents(reader: Reader, site: Site, source: Source, stream: EventStream, warnings: Set<string>, growth: Growth): Promise<number> {
  const types = await columnTypes(reader, stream.table), { select, read } = eventReader(site, stream, types, warnings);
  let added = 0;
  for await (const rows of pages(reader, stream, types, select, [], await cursorOf(source, stream.name))) {
    const now = new Date(), unique = new Map<string, Copied>();
    for (const row of rows) { const event = read(row, now), key = `y:${source.id}:${stream.name}:${dedupeId(String(row.__id))}`; if (event) unique.set(key, { ...event, key }); }
    const fresh = await tx(async db => {
      await hold(db, source);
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
        const column = (key: keyof Copied) => kept.map(event => (key === "props" ? JSON.stringify(event.props) : event[key]));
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
