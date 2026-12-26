import { one, quoteIdent as q } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { LIFECYCLE } from "../ingest/lifecycle.ts";
import { cleanName, namesPerson } from "../ingest/privacy.ts";
import { usageOf } from "../usage/meter.ts";
import { standing } from "../workspace/standing.ts";
import type { Place } from "./address.ts";
import { readCatalog, readKinds, type Column, type Table } from "./catalog.ts";
import { allowed, explain, onRequest, openSource, type Read, type Reader } from "./connection.ts";
import { connectedAs, formerIn } from "./known.ts";
import { columnsOf, cursorColumns, fullName, linesOf, lookupsOf, planColumn, priceColumn, READER, startOf, type EventStream, type Line, type Mapping, type SubscriptionStream } from "./mapping.ts";
import { readerOf, UNKNOWN, type Example } from "./readers.ts";
import { dayOf, keptSince } from "./reading.ts";
import { AHEAD, columnOf, condition, countLost, countRows, FUTURE, idOf, lostRows, MOST_COUNTED, NOT_PLAIN, plain, relationOf, short, timeOf } from "./rows.ts";
import { intervalIn, statusIn } from "./worth.ts";

/** A word that a column holds, in how many rows, and what it is taken for. Nothing when nobody can tell. */
export interface Word { word: string; rows: number; means?: string }
export type Worded = "status" | "interval" | "plan";
export interface SourceCheck {
  ok: boolean; problems: string[]; warnings: string[]; counts: { stream: string; table: string; rows: number }[];
  /** The newest row of each line, as it would be stored. */
  examples: { stream: string; row: Example }[];
  /** The words that decide what a subscription is and what it costs. */
  words: { stream: string; about: Worded; column: string; list: Word[] }[];
  /** Row level security applies, so the user needs a policy too. */
  rls: boolean;
  /** Something is not readable, and the setup SQL would change that. */
  denied: boolean;
  /** Who the address signs in as, and whether that user could change something. */
  user?: string; mighty?: boolean;
  /** The user from the setup SQL is already there. */
  reader?: boolean;
  /**
   * Only for a hosted install, and a database it does not know yet: it holds more events and leads from before the workspace
   * was made than there is `room` for. The oldest come first, so the newest of them would be missing. Reading from the day
   * `since` on, with `startFrom`, leaves out more of the old ones. It is not there when a later start would not help.
   */
  past?: { room: number; since?: string };
}

/** How long somebody waits in front of a screen, for one question and for all of them. Counting what is old is not worth more than a few seconds. */
const ONE = 20_000, TO_LOOK = 60_000, TO_CHECK = 120_000, TO_COUNT = 8_000;

/** The tables and columns of a database, so that somebody can point at them instead of writing them down. An address that a customer gave needs the site it is for. */
export async function exploreSource(place: string | Place, site?: Site): Promise<{ tables: Table[]; cut: boolean }> {
  const at = allowed(place);
  return onRequest(at, site, TO_LOOK, async until => {
    let reader: Reader | undefined;
    try {
      reader = await openSource(at, ONE, until);
      const found = await readCatalog(reader);
      await readKinds(reader, found.tables);
      return found;
    } catch (error) { throw new Error(explain(error, at)); }
    finally { await reader?.end(); }
  });
}

/** Who the address signs in as, when nothing but that is asked. An address is only kept for a user who cannot change anything. */
export async function userOf(place: Place, site: Site): Promise<{ user: string; mighty: boolean }> {
  return onRequest(allowed(place), site, TO_LOOK, async until => {
    let reader: Reader | undefined;
    try { reader = await openSource(place, ONE, until); return await whoami(reader); }
    catch (error) { throw new Error(explain(error, place)); }
    finally { await reader?.end(); }
  });
}

/** Looks before it reads: missing tables, missing rights, and row level security that would silently return nothing. */
export async function checkSource(place: string | Place, mapping: Mapping, site?: Site): Promise<SourceCheck> {
  const at = allowed(place);
  return onRequest(at, site, TO_CHECK, until => check(at, mapping, site, until));
}
async function check(at: Place, mapping: Mapping, site: Site | undefined, until: number | undefined): Promise<SourceCheck> {
  const result: SourceCheck = { ok: false, problems: [], warnings: [], counts: [], examples: [], words: [], rls: false, denied: false }, { problems } = result, warnings = new Set<string>();
  let source: Reader | undefined;
  try {
    source = await openSource(at, ONE, until);
    if (source.open) warnings.add("The connection to this database is not encrypted, and the database does not offer it. Turn on SSL there, or put both on a private network.");
    const { everybody, ...who } = await whoami(source);
    Object.assign(result, who);
    if (everybody) warnings.add(everybody);
    const lines = linesOf(mapping), needed = [...new Set(lines.flatMap(line => [line.stream.table, ...lookupsOf(line).map(item => item.table)]).map(fullName))];
    const known = new Map((await readCatalog(source, needed)).tables.map(table => [table.name, table])), readable: [Line, Table][] = [];
    for (const line of lines) {
      const table = known.get(fullName(line.stream.table));
      if (!table) { problems.push(`${line.stream.name}: table ${line.stream.table} does not exist.`); continue; }
      if (table.guarded) result.rls = true;
      const fine = checkColumns(line, table, known, result, warnings, site), leads = lookupsOf(line).map(lookup => checkLookup(line.stream.name, lookup, known.get(fullName(lookup.table)), result, warnings)).every(Boolean);
      if (fine && leads) readable.push([line, table]);
    }
    checkTogether(lines, warnings);
    // All in one transaction, because every one of them costs a trip to the database. When one line breaks it, each gets its own.
    const sold = lines.some(line => line.kind === "subscriptions"), one = async (read: Read, [line, table]: [Line, Table]) => checkRows(read, line, table, sold, warnings, site);
    let rows: Checked[];
    try { rows = await source.look(async read => { const all: Checked[] = []; for (const pair of readable) all.push(await one(read, pair)); return all; }); }
    catch { rows = []; for (const pair of readable) try { rows.push(await source.look(read => one(read, pair))); } catch (error) { problems.push(`${pair[0].stream.name}: ${explain(error, at)}`); } }
    for (const { count, example, problem, words } of rows) { result.counts.push(count); result.words.push(...words); if (example) result.examples.push({ stream: count.stream, row: example }); if (problem) { problems.push(problem); result.denied = true; } }
    if (site && !problems.length) result.past = await pastOf(source, at, mapping, result.counts, site);
  } catch (error) { problems.push(explain(error, at)); }
  finally { await source?.end(); }
  result.ok = problems.length === 0; result.warnings = [...warnings];
  return result;
}

/** Whether what is from before the workspace was made has room there. Nothing is said about a database that is known already: some of its rows are stored, and nobody can tell which. */
async function pastOf(source: Reader, place: Place, mapping: Mapping, counts: SourceCheck["counts"], site: Site): Promise<SourceCheck["past"]> {
  const { past, history } = await standing(site.workspace_id), lines = linesOf(mapping).filter(line => line.kind === "events" || line.kind === "leads"), all = counts.filter(count => lines.some(line => line.stream.name === count.stream));
  if (past === null) return undefined;
  const room = Math.max(0, past - (await usageOf(site.workspace_id)).past);
  if (all.every(count => count.rows < MOST_COUNTED) && all.reduce((sum, count) => sum + count.rows, 0) <= room) return undefined;
  if (await connectedAs(site.id, place) !== undefined || await formerIn(site.id, place)) return undefined;
  const made = dayOf((await one<{ created_at: Date }>("select created_at from frondsight.workspaces where id = $1", [site.workspace_id]))!.created_at), kept = keptSince(site, new Date(), history), params: unknown[] = [];
  const from = lines.map(({ kind, stream }) => {
    const time = q(stream.time), where = (stream.where ?? []).map(item => condition(item, params)), add = (value: string) => { params.push(value); return `$${params.length}::timestamptz`; };
    // A date like 1970 stands for none, and `readTime` leaves it out. Money is kept for as long as the site is there, and so are leads.
    return `select 1 from ${relationOf(stream.table).sql} where ${[...where, `${time} >= ${add("2000-01-01T00:00:00Z")}`, `${time} < ${add(made)}`, ...(kept && kind === "events" && !stream.revenue ? [`${time} >= ${add(kept.toISOString())}`] : [])].join(" and ")}`;
  });
  const old = await source.look(async read => {
    await read(`set local statement_timeout = ${TO_COUNT}`);
    return Number((await read<{ n: string }>(`select count(*)::text as n from (select 1 from (${from.join(" union all ")}) a limit ${room + 1}) t`, params))[0].n);
  }).catch(() => 0);
  if (old <= room) return undefined;
  const start = startOf(mapping) ?? "", since = [...(room ? [90, 30, 7] : []), 0].map(days => dayOf(new Date(Date.parse(made) - days * 86_400_000))).find(day => day > start);
  return { room, ...(since ? { since } : {}) };
}

/** Lines that are fine on their own and get in each other's way. */
function checkTogether(lines: Line[], warnings: Set<string>) {
  const givers = new Map<string, string[]>();
  for (const { kind, stream } of lines) if (kind === "accounts") for (const key of Object.keys(stream.props ?? {})) givers.set(key, [...(givers.get(key) ?? []), plain(stream.table)]);
  for (const [key, tables] of givers) if (tables.length > 1) warnings.add(`"${key}" is kept from ${tables.join(" and from ")}, so it says whatever was read last. Untick it in one of them, or give it another name.`);
  const twice = !lines.some(line => line.kind === "subscriptions") ? [] : lines.flatMap(({ kind, stream }) => (kind === "events" && typeof stream.event === "string" && (LIFECYCLE as readonly string[]).includes(stream.event) ? [stream.event] : []));
  if (twice.length) warnings.add(`${twice.join(" and ")} ${twice.length > 1 ? "are" : "is"} also told by the subscriptions, so ${twice.length > 1 ? "they count" : "it counts"} twice. Untick ${twice.length > 1 ? "those events" : "that event"}.`);
}

/**
 * A user that owns tables or may write to them can do more than this needs. What everybody may who can sign in does not
 * count, because another user could do it too: some extensions open tables of their own like this, and those are left out.
 * So is what lies in a schema that the user cannot enter.
 */
async function whoami(source: Reader): Promise<{ user: string; mighty: boolean; reader: boolean; everybody?: string }> {
  const [row] = await source.read<{ name: string; mighty: string; reader: string; open: string; more: string }>(`with rights as (
      select n.nspname || '.' || c.relname as name, pg_has_role(c.relowner, 'usage') as owned, has_table_privilege(c.oid, p) or (p in ('INSERT', 'UPDATE') and has_any_column_privilege(c.oid, p)) as may,
        exists (select 1 from aclexplode(c.relacl) a where a.grantee = 0 and a.privilege_type = p) or exists (select 1 from pg_attribute a, aclexplode(a.attacl) x where a.attrelid = c.oid and x.grantee = 0 and x.privilege_type = p) as everybody
      from pg_class c join pg_namespace n on n.oid = c.relnamespace cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
      where c.relkind in ('r', 'p', 'v', 'f') and n.nspname !~ '^(pg_|information_schema)' and has_schema_privilege(n.oid, 'usage') and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')),
    open as (select distinct name from rights where may and everybody)
    select current_user as name, exists (select 1 from pg_roles where rolname = '${READER}')::text as reader, (r.rolsuper or r.rolcreaterole or exists (select 1 from rights where owned or (may and not everybody)))::text as mighty,
      (select string_agg(name, ', ' order by name) from (select name from open order by name limit 3) o) as open, (select count(*) from open)::text as more from pg_roles r where r.rolname = current_user`);
  const mighty = row?.mighty === "true", more = Number(row?.more) - 3;
  return {
    user: (row?.name ?? "").slice(0, 63), mighty, reader: row?.reader === "true",
    ...(row?.open && !mighty ? { everybody: `Everybody who can sign in to this database may change rows in ${row.open.slice(0, 400)}${more > 0 ? ` and ${more} more` : ""}. FrondSight never does. In psql, \\dp shows who has which right, and a revoke ... from public takes it away.` } : {}),
  };
}

const isTime = (type = "") => /^(timestamp|date)/.test(type), isNumber = (type = "") => /^(smallint|integer|bigint|numeric|real|double precision|money)/.test(type);
const missingIn = (table: Table, wanted: string[]) => ({ missing: wanted.filter(name => !table.columns.some(column => column.name === name)), denied: wanted.filter(name => table.columns.find(column => column.name === name)?.allowed === false) });

/** The settings of a line that have to be a date or a number, as setting and column. */
function typesIn({ kind, stream }: Line): { dates: [string, string | undefined][]; numbers: [string, string | undefined][] } {
  switch (kind) {
    case "accounts": return { dates: [["created_at", stream.created_at]], numbers: [] };
    case "events": return { dates: [["time", stream.time]], numbers: [["the amount", stream.revenue?.amount]] };
    case "leads": return { dates: [["time", stream.time]], numbers: [] };
    case "subscriptions": return { dates: (["started", "paid_from", "trial_ends", "canceled", "ends", "ended"] as const).map(name => [name, stream[name]]), numbers: [["the amount", priceColumn(stream)], ["quantity", stream.quantity]] };
  }
}

/** What the catalog alone can tell about one part of the mapping. */
function checkColumns(line: Line, table: Table, tables: Map<string, Table>, result: SourceCheck, warnings: Set<string>, site?: Site): boolean {
  const { stream } = line, { problems } = result, before = problems.length, columns = new Map(table.columns.map(column => [column.name, column])), { missing, denied } = missingIn(table, columnsOf(line));
  if (missing.length) problems.push(`${stream.name}: ${stream.table} has no column ${missing.join(", ")}.`);
  if (denied.length) { problems.push(`${stream.name}: no right to read ${denied.join(", ")} in ${stream.table}.`); result.denied = true; }
  if (missing.length || denied.length) return false;
  // A price can stand in the table of plans.
  const typeOf = (name: string): string | undefined => { const other = line.kind === "subscriptions" ? planColumn(line.stream, name) : null; return (other === null ? columns.get(name) : tables.get(fullName(line.kind === "subscriptions" ? line.stream.plans!.table : ""))?.columns.find(column => column.name === other))?.type; };
  const { dates, numbers } = typesIn(line);
  for (const [setting, column] of [...cursorColumns(stream).map(column => ["cursor", column]), ...dates]) { const type = column && typeOf(column); if (type && !isTime(type)) problems.push(`${stream.name}: ${setting} points at ${column}, which is ${type}. It has to be a date or timestamp column.${setting === "cursor" ? " Leave cursor out to read the whole table each time." : ""}`); }
  for (const [setting, column] of numbers) { const type = column && typeOf(column); if (type && !isNumber(type)) problems.push(`${stream.name}: ${setting} points at ${column}, which is ${type}. It has to be a number.`); }
  for (const { column, op, value } of [...(stream.where ?? []), ...(line.kind === "accounts" ? line.stream.exclude_when ?? [] : [])]) if (op === "gt" || op === "lt") {
    const type = columns.get(column)!.type, fits = isTime(type) ? !Number.isNaN(Date.parse(String(value))) : isNumber(type) ? value !== "" && Number.isFinite(Number(value)) : undefined;
    if (!fits) problems.push(`${stream.name}: ${column} is compared with "${value}". ${fits === undefined ? `It is ${type}, and only numbers and dates can be more or less than something.` : isTime(type) ? "Write a date, such as 2026-01-31." : "Write a number."}`);
  }
  for (const [key, column] of Object.entries(stream.props ?? {})) {
    const { type } = columns.get(column)!;
    if (NOT_PLAIN.test(type)) warnings.add(`${stream.name}: ${column} is ${type}, which can hold anything, so "${key}" is left out. Point it at a column with one value.`);
    else if (site?.privacy_guard !== false && namesPerson(key) && !/^(boolean|smallint|integer|bigint|numeric|real|double precision)/.test(type)) warnings.add(`${stream.name}: "${key}" sounds like something about a person, so it is never stored. Take it out of the mapping.`);
  }
  if ((table.rows ?? 0) > 100_000) for (const cursor of cursorColumns(stream)) if (!columns.get(cursor)!.indexed) warnings.add(`${stream.name}: ${stream.table} has about ${table.rows!.toLocaleString("en-US")} rows and no index on ${cursor}, so every sync reads all of them. This helps: create index concurrently on ${relationOf(stream.table).sql} (${q(cursor)});`);
  return problems.length === before;
}

/** A table on the way to the customer, or the one with the plans. Rows it hides, or finds twice, would end up with nobody or with the wrong one. */
function checkLookup(stream: string, lookup: { table: string; id: string; columns: string[] }, table: Table | undefined, result: SourceCheck, warnings: Set<string>): boolean {
  if (!table) { result.problems.push(`${stream}: table ${lookup.table} does not exist.`); return false; }
  const { missing, denied } = missingIn(table, [...new Set([lookup.id, ...lookup.columns])]);
  if (missing.length) result.problems.push(`${stream}: ${lookup.table} has no column ${missing.join(", ")}.`);
  if (denied.length) { result.problems.push(`${stream}: no right to read ${denied.join(", ")} in ${lookup.table}.`); result.denied = true; }
  if (table.guarded) result.rls = true;
  if (table.guarded && !table.policy) { result.problems.push(`${stream}: row level security on ${lookup.table} hides every row from this user. Run the policy lines from the setup SQL.`); result.denied = true; return false; }
  const own = table.columns.find(column => column.name === lookup.id);
  if (own && !table.unique.includes(lookup.id)) {
    warnings.add(`${stream}: ${plain(lookup.table)} can have several rows with the same ${lookup.id}, and then the first ${lookup.columns[0]} counts.`);
    if (!own.indexed && (table.rows ?? 0) > 10_000) warnings.add(`${stream}: ${plain(lookup.table)} is searched once for every row, and has no index on ${lookup.id}. This helps: create index concurrently on ${relationOf(lookup.table).sql} (${q(lookup.id)});`);
  }
  return !missing.length && !denied.length;
}

interface Checked { count: SourceCheck["counts"][number]; words: SourceCheck["words"]; example?: Example; problem?: string }
/** How many rows there are, and what the newest of them becomes. In a table with millions of rows, only what an index can answer. */
async function checkRows(read: Read, line: Line, table: Table, sold: boolean, warnings: Set<string>, site?: Site): Promise<Checked> {
  const { stream } = line, huge = (table.rows ?? 0) > MOST_COUNTED, { rows, later } = huge ? { rows: table.rows!, later: 0 } : await countRows(read, line), result: Checked = { count: { stream: stream.name, table: stream.table, rows }, words: [] };
  if (table.guarded && rows === 0) {
    if (!table.policy) return { ...result, problem: `${stream.name}: row level security on ${stream.table} hides every row from this user. Run the policy lines from the setup SQL.` };
    // Often no row fits the conditions yet. Only a table that looks empty altogether is a reason to check the policy.
    const [any] = await read<{ seen: string }>(`select exists (select 1 from ${relationOf(stream.table).sql})::text as seen`);
    if (any?.seen !== "true") warnings.add(`${stream.name}: 0 rows, and ${stream.table} uses row level security. Check that a policy lets this user read.`);
  }
  if (later) warnings.add(`${stream.name}: ${FUTURE}`);
  const lost = !huge || cursorColumns(stream).every(name => table.columns.find(column => column.name === name)?.indexed) ? await countLost(read, line) : 0;
  if (lost) warnings.add(lostRows(line, lost));
  if (sold && rows && !huge && line.kind === "events") for (const name of await toldIn(read, line.stream)) warnings.add(`${stream.name}: ${name} is also told by the subscriptions, so it counts twice. Add a condition that leaves it out.`);
  if (!site || !rows) return result;
  if (line.kind === "subscriptions" && !huge) {
    result.words = await wordsIn(read, line.stream);
    for (const { about, list } of result.words) for (const { word } of list.filter(item => item.means === undefined).slice(0, 5)) warnings.add(`${stream.name}: ${UNKNOWN[about](word)}`);
  }
  const types = new Map(table.columns.map(column => [column.name, column.type])), [moved] = cursorColumns(stream), newest = timeOf(line) ?? (line.kind === "accounts" ? line.stream.created_at ?? moved : line.kind === "subscriptions" ? line.stream.started : moved), now = new Date();
  const reads = readerOf(site, line, types, warnings), values = [...reads.params];
  const only = [...(stream.where ?? []).map(item => condition(item, values)), ...(newest ? [`${q(newest)} is not null and isfinite(${q(newest)})`, `${q(newest)} <= now() + ${AHEAD}`] : [])];
  const sorted = newest && (!huge || table.columns.find(column => column.name === newest)?.indexed);
  for (const row of await read(`select ${[`${idOf(stream)} as __id`, ...reads.select].join(", ")} from ${relationOf(stream.table).sql} ${only.length ? `where ${only.join(" and ")}` : ""} ${sorted ? `order by ${q(newest)} desc` : ""} limit 5`, values)) {
    const example = reads.example(row, now);
    if (example) return { ...result, example };
  }
  return result;
}

/** A log can hold what the subscriptions tell by themselves. */
async function toldIn(read: Read, { table, event, where }: EventStream): Promise<string[]> {
  if (typeof event === "string") return [];
  const { column, prefix = "" } = event, params: unknown[] = [], only = (where ?? []).map(item => condition(item, params));
  params.push(LIFECYCLE.flatMap(name => (name.startsWith(prefix) ? [name.slice(prefix.length)] : [])));
  return (await read<{ name: string }>(`select distinct ${q(column)}::text as name from ${relationOf(table).sql} where ${[...only, `${q(column)}::text = any($${params.length})`].join(" and ")} order by 1`, params)).map(({ name }) => prefix + name);
}

const MOST_WORDS = 30;
/** Every word that stands for a status, a period or a price, and what it is taken for. A wrong guess here would be a wrong total. */
async function wordsIn(read: Read, stream: SubscriptionStream): Promise<SourceCheck["words"]> {
  const asked: { about: Worded; column: string; means: (word: string) => string | undefined }[] = [];
  if (stream.status) asked.push({ about: "status", column: stream.status.column, means: word => statusIn(word, stream.status!.means) });
  if (typeof stream.interval === "object" && !stream.prices) { const { column, means } = stream.interval; asked.push({ about: "interval", column, means: word => intervalIn(word, means) }); }
  if (stream.prices && stream.plan) asked.push({ about: "plan", column: stream.plan, means: word => (Object.hasOwn(stream.prices!, word) ? String(stream.prices![word]) : undefined) });
  const found: SourceCheck["words"] = [];
  for (const { about, column, means } of asked) {
    const params: unknown[] = [], where = (stream.where ?? []).map(item => condition(item, params));
    const rows = await read<{ word: string; n: string }>(`select word, count(*)::text as n from (select ${short(columnOf(stream, column))} as word from ${relationOf(stream.table).sql} ${where.length ? `where ${where.join(" and ")}` : ""}) t where word is not null and word <> '' group by 1 order by count(*) desc, 1 limit ${MOST_WORDS}`, params);
    // A column with a name or an address in it is not a status, and none of that is shown.
    found.push({ stream: stream.name, about, column, list: rows.flatMap(({ word, n }) => { const taken = means(word); return cleanName(word) ? [{ word, rows: Number(n), ...(taken === undefined ? {} : { means: taken }) }] : []; }) });
  }
  return found;
}
