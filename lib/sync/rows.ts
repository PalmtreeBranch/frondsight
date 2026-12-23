/** How rows are asked for. Every name comes from the mapping and is quoted, and every value is a parameter. */
import { quoteIdent as q } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { cleanProps, type Props } from "../ingest/privacy.ts";
import type { Read, Reader } from "./connection.ts";
import { Fault } from "./faults.ts";
import { cursorColumns, idColumns, planColumn, splitTable, type Hop, type Line, type SubscriptionStream, type Where } from "./mapping.ts";

export const PAGE = 1000;
/** Rows committed late can carry an earlier timestamp, so each run reads the last few minutes again. Doubles are ignored. */
const LOOKBACK = "5 minutes";
/**
 * A time without a zone is what the clock on the wall of the database says, and that is set twice a year. After it is put back in
 * autumn, new rows look older than the last one. In spring it leaves an hour out, and a time from there, which an app that writes
 * down UTC has, comes back as the one an hour later. So this is the earliest time to look at for that moment.
 */
const onTheWall = (moment: string) => { const time = `${moment}::timestamp`, other = `((${moment} - interval '1 hour')::timestamp + interval '1 hour')`; return `least(${other}, ${time} + (${time} - ${other}))`; };
type Stream = Line["stream"];

export const plain = (table: string) => table.replace(/^public\./, "");
export const relationOf = (table: string) => { const { schema, name } = splitTable(table); return { sql: `${q(schema)}.${q(name)}` }; };

export function condition(where: Where, params: unknown[]): string {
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

export const MOST_COUNTED = 1_000_000;
/** Two clocks are never quite the same. */
export const AHEAD = "interval '10 minutes'", FUTURE = "some rows are dated in the future and left out. For when it happened, use a column that is filled in at that moment, such as created_at.";
/** When a row happened, for the lines where that is one moment. */
export const timeOf = ({ kind, stream }: Line) => (kind === "events" || kind === "leads" ? stream.time : undefined);
/** Whether a date says anything. "infinity" is a date to Postgres. As a cursor it would skip everything that comes after. */
const dated = (column: string) => `(${column} is not null and isfinite(${column}))`, undated = (column: string) => `(${column} is null or ${column} = 'infinity' or ${column} = '-infinity')`;
/** How many rows there are now, and how many of them are dated later than that. */
export async function countRows(read: Read, line: Line): Promise<{ rows: number; later: number }> {
  const params: unknown[] = [], where = (line.stream.where ?? []).map(item => condition(item, params)), time = timeOf(line);
  const [row] = await read(`select count(*) filter (where later is not true)::text as n, count(*) filter (where later)::text as later from (select ${time ? `${q(time)} > now() + ${AHEAD}` : "false"} as later from ${relationOf(line.stream.table).sql} ${where.length ? `where ${where.join(" and ")}` : ""} limit ${MOST_COUNTED}) t`, params);
  return { rows: Number(row.n), later: Number(row.later) };
}
const MOST_LOST = 1_000;
/**
 * How many rows have something to say but are never found, because nothing says when they were changed. A date that every row
 * must have costs nothing here, and for any other an index is enough. Without one, every read goes through the whole table anyway.
 */
export async function countLost(read: Read, line: Line): Promise<number> {
  const { stream } = line, table = relationOf(stream.table).sql, cursors = cursorColumns(stream), own = line.kind === "subscriptions" ? line.stream.started : timeOf(line), params: unknown[] = [];
  if (!cursors.length || cursors.includes(own ?? "")) return 0;
  const where = [...(stream.where ?? []).map(item => condition(item, params)), ...cursors.map(column => undated(q(column))), ...(own ? [`${q(own)} is not null`] : [])];
  params.push(table, cursors);
  const [row] = await read(`select count(*)::text as n from (select 1 from ${table} where ${where.join(" and ")} and not exists (select 1 from pg_attribute where attrelid = $${params.length - 1}::regclass and attname::text = any($${params.length}::text[]) and attnotnull) limit ${MOST_LOST}) t`, params);
  return Number(row.n);
}
export function lostRows({ stream }: Line, lost: number): string {
  const cursors = cursorColumns(stream), two = cursors.length > 1;
  return `${stream.name}: ${lost >= MOST_LOST ? "at least " : ""}${lost.toLocaleString("en-US")} ${lost === 1 ? "row is" : "rows are"} never read, because ${cursors.join(" and ")} ${two ? "are" : "is"} empty there. ${two ? "Fill in one of the two." : "Open Change what is read and save it once to add them. In a mapping of your own, name a second date under cursor."}`;
}

/** As much of a text as is looked at, and one character more, so that a text that is too long still shows. Whole documents can stand in a column. */
export const short = (column: string) => `left(${column}::text, 521)`;
/** The same for the address of a page. */
export const shortAddress = (column: string) => `left(${column}::text, 4001)`;

/** What names a row, as one text. */
export const idOf = (stream: { id: string | string[] }) => { const parts = idColumns(stream).map(column => `${q(column)}::text`); return parts.length > 1 ? `concat_ws(' ', ${parts.join(", ")})` : parts[0]; };
/** Who a row is about, looked up from table to table when the row does not say it itself. */
export const accountOf = (stream: { table: string; account?: string; through?: Hop[] }) => (stream.through ?? []).reduce((from, hop, i) => `(select h${i}.${q(hop.account)} from ${relationOf(hop.table).sql} h${i} where h${i}.${q(hop.id)} = ${from} order by 1 limit 1)`, `${relationOf(stream.table).sql}.${q(stream.account!)}`);
/** A column of the row, or of the plan it points to. */
export function columnOf(stream: SubscriptionStream, column: string): string {
  const own = relationOf(stream.table).sql, other = planColumn(stream, column);
  return other === null ? `${own}.${q(column)}` : `(select p.${q(other)} from ${relationOf(stream.plans!.table).sql} p where p.${q(stream.plans!.id)} = ${own}.${q(stream.plans!.column)} limit 1)`;
}
export const iso = (column: string) => `to_char(${column}::timestamptz at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
/** Whole documents and binary data are never copied: nobody can say what is inside them. */
export const NOT_PLAIN = /^(json|jsonb|xml|bytea|hstore|tsvector)$|\[\]$/;

/** One page after the other. After `since` alone, it starts a few minutes earlier. With `behind`, it goes on right behind that row. */
export async function* pages(reader: Reader, stream: Stream, types: Map<string, string>, select: string[], extra: unknown[], since: string | null, behind: string | null = null): AsyncGenerator<Record<string, any>[]> {
  let ts = since, id = behind, first = behind === null, wall: string | null = null;
  const key = idOf(stream), cursors = cursorColumns(stream), table = relationOf(stream.table).sql;
  const ownOf = (name: string) => { const type = types.get(name) ?? ""; return /^timestamp with time zone/.test(type) ? "timestamptz" : /^date/.test(type) ? "date" : "timestamp"; };
  // Without a zone in any of them, the rows are taken in the order of the clock on the wall.
  const local = cursors.length > 0 && cursors.every(name => ownOf(name) !== "timestamptz"), stands = `coalesce(${cursors.map(name => `case when isfinite(${q(name)}) then ${q(name)}::timestamp end`).join(", ")})`, asText = `to_char(${stands}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`;
  // Where that clock was set, a moment does not say which time stood there. The row does.
  if (local && ts && id !== null) wall = (await reader.read(`select ${asText} as wall from ${table} where ${onTheWall("$1::timestamptz")} <> $1::timestamptz::timestamp and (${cursors.map(name => `${q(name)} between ${onTheWall("$1::timestamptz")} and $1::timestamptz::timestamp`).join(" or ")}) and ${stands}::timestamptz = $1::timestamptz and ${key} = $2 limit 1`, [ts, id]))[0]?.wall ?? null;
  for (;;) {
    const params = [...extra], only = (stream.where ?? []).map(item => condition(item, params)), place = (value: unknown) => { params.push(value); return `$${params.length}`; };
    // The cursor stays text the whole way: a JavaScript date would cut microseconds and lose rows.
    const at = cursors.length && ts ? `${place(wall ?? ts)}::${wall ? "timestamp" : "timestamptz"}` : null, after = id !== null ? place(id) : null;
    /** One page, by one of the dates. A second one stands in where the first says nothing, so together they give every row once and in order. */
    const page = (name: string | undefined, before: string[]) => {
      const where = [...only], column = name === undefined ? null : q(name);
      if (column) {
        // Compared in the column's own type, so an index on it can be used.
        const own = ownOf(name!);
        where.push(...before.map(other => undated(q(other))), dated(column));
        if (at && first) where.push(`${column} >= ${own === "timestamp" ? `${onTheWall(at)} - interval '${LOOKBACK}'` : `(${at} - interval '${LOOKBACK}')::${own}`}`);
        // A day next to a time stands for its first moment.
        else if (at) where.push(own === "date" && cursors.length > 1 ? `(${column}::${wall ? "timestamp" : "timestamptz"}, ${key}) > (${at}, ${after})` : `(${column}, ${key}) > (${at}::${own}, ${after})`);
      } else if (after) where.push(`${key} > ${after}`);
      return `select ${[`${key} as __id`, `${column ? iso(column) : "null"} as __cursor`, `${local ? asText : "null"} as __wall`, ...select].join(", ")} from ${table} ${where.length ? `where ${where.join(" and ")}` : ""} order by ${column ? `${column}, ` : ""}${key} limit ${PAGE}`;
    };
    const rows: Record<string, any>[] = await reader.read(cursors.length > 1 ? `select * from (${cursors.map((name, i) => `(${page(name, cursors.slice(0, i))})`).join(" union all ")}) merged order by ${local ? "__wall" : "__cursor"} collate "C", __id limit ${PAGE}` : page(cursors[0], []), params);
    if (rows.length > PAGE) throw new Fault("strange");
    if (rows.length) yield rows;
    if (rows.length < PAGE) return;
    ({ __cursor: ts, __id: id, __wall: wall } = rows[rows.length - 1] as { __cursor: string; __id: string; __wall: string | null }); first = false;
  }
}

/** Numbers and booleans keep their type, so "more than 5" works on a synced property. */
function typed(value: string | null, type: string): string | number | boolean | null {
  if (value === null) return null;
  if (type === "boolean") return value === "true" || value === "t";
  if (/^(smallint|integer|bigint|numeric|real|double precision)/.test(type)) { const number = Number(value); return Number.isFinite(number) ? number : value; }
  return value;
}

export async function columnTypes(reader: Reader, table: string): Promise<Map<string, string>> {
  const rows = await reader.read("select attname, format_type(atttypid, null) as type from pg_attribute where attrelid = to_regclass($1) and attnum > 0 and not attisdropped", [relationOf(table).sql]);
  return new Map(rows.map(row => [row.attname, row.type]));
}

/** The columns that become properties, and a function that reads and cleans them from one row. */
export function propsOf(site: Site, stream: Stream, types: Map<string, string>, warnings: Set<string>) {
  const wanted = Object.entries(stream.props ?? {}).filter(([key, column]) => { const plain = !NOT_PLAIN.test(types.get(column) ?? ""); if (!plain) warnings.add(`${stream.name}: "${key}" points at ${types.get(column)}, which can hold anything, so it was left out.`); return plain; });
  return {
    select: wanted.map(([, column], i) => `${short(q(column))} as p${i}`),
    read(row: Record<string, any>): Props {
      const { props, dropped } = cleanProps(Object.fromEntries(wanted.map(([key, column], i) => [key, typed(row[`p${i}`], types.get(column) ?? "text")])), site.privacy_guard);
      dropped.forEach(key => warnings.add(`${stream.name}: "${key}" held personal data in at least one row and was left out there.`));
      return props;
    },
  };
}
