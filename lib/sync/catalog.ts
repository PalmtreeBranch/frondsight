import { quoteIdent as q } from "../core/db.ts";
import type { Reader } from "./connection.ts";
import { Fault } from "./faults.ts";
import { isLog, NAMED_BY, snake } from "./names.ts";
import { soldAgain } from "./offers.ts";

/** A column that the database describes. No row has been read to know this, except for `values`. */
export interface Column {
  name: string; type: string;
  /** Whether the user in the address may read it. */
  allowed: boolean;
  /** Comes first in an index, so reading in its order is cheap. */
  indexed: boolean;
  /** A row can leave it empty, so a date in it is a moment that some rows have not reached. */
  empty: boolean;
  /** What it can say, for a status or a kind. */
  values?: string[];
  /** How many different values the database expects, when it has counted. */
  spread?: number;
}
export interface Table {
  /** With its schema. */
  name: string; view: boolean;
  /** About how many rows, or null when nobody has counted. */
  rows: number | null;
  /** The columns that name one row. */
  key: string[] | null;
  /** Columns that never repeat a value on their own. */
  unique: string[];
  columns: Column[];
  refs: { column: string; table: string; to: string }[];
  /** Row level security applies to this user, and whether a policy lets it through. */
  guarded: boolean; policy: boolean;
}

/** Schemas that belong to the database host or to a tool, never to the product. */
const NOT_YOURS = "^(pg_.*|information_schema|frondsight|auth|storage|realtime|_realtime|vault|extensions|graphql|graphql_public|supabase_.*|_supabase|_analytics|pgsodium.*|net|cron|pgbouncer|pgmq|pgtle|dbdev|hdb_.*|pgboss.*|graphile_.*|timescaledb_.*|_timescaledb_.*|partman|topology|tiger.*|drizzle|neon.*|repack|google_vacuum_mgmt|rdsadmin|aws_.*)$";
const MOST_TABLES = 400;
/** Only columns that sort rows into kinds are looked into, and only when they are short text. */
const SORTS = /(^|_)(status|state|type|kind|action|event|event_name|event_type|activity|activity_type|environment|stage)$/;
/** In a table of subscriptions, also what decides how much one is worth. */
const PRICES = /(^|_)(plan|plan_name|plan_key|plan_code|plan_slug|tier|package|product|interval|period|cycle|frequency)$/;

/** A column with more different values than this does not sort anything. */
const MANY = 40;

type Row = Record<string, string | null>;
/** A list of texts that the database writes as JSON. Whoever stands behind the address of a customer can write anything. */
function listed(text: string | null): string[] {
  let list: unknown;
  try { list = JSON.parse(text ?? "null") ?? []; } catch { /* Then it is none. */ }
  if (!Array.isArray(list) || !list.every(item => typeof item === "string")) throw new Fault("strange", "A list was expected.");
  return list;
}
const group = <T extends Row>(rows: T[]) => { const map = new Map<string, T[]>(); for (const row of rows) { const list = map.get(row.oid!); if (list) list.push(row); else map.set(row.oid!, [row]); } return map; };

/** Every table of the product, or only the ones named, from the catalog that every user of a database can read. */
export async function readCatalog(reader: Reader, only?: string[]): Promise<{ tables: Table[]; cut: boolean }> {
  return reader.look(async read => {
    const found = await read<Row>(`select c.oid::text as oid, n.nspname || '.' || c.relname as name, (c.relkind in ('v', 'm'))::text as view, c.reltuples::bigint::text as rows, row_security_active(c.oid)::text as guarded,
        exists (select 1 from pg_policy p where p.polrelid = c.oid and (p.polroles = '{0}' or exists (select 1 from unnest(p.polroles) r where r <> 0 and pg_has_role(current_user, r, 'member'))))::text as policy
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p', 'v', 'm', 'f') and ${only ? "n.nspname || '.' || c.relname = any($1::text[])" : "not c.relispartition and n.nspname !~ $1 and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')"}
      order by n.nspname <> 'public', c.reltuples desc, c.relname limit ${MOST_TABLES + 1}`, [only ?? NOT_YOURS]);
    const cut = found.length > MOST_TABLES, kept = found.slice(0, MOST_TABLES), ids = `{${kept.map(row => row.oid).join(",")}}`;
    if (!kept.length) return { tables: [], cut };
    const columns = group(await read(`select a.attrelid::text as oid, a.attname as name, format_type(a.atttypid, null) as type, has_column_privilege(a.attrelid, a.attnum, 'select')::text as allowed, (not a.attnotnull)::text as empty, case when t.typtype = 'e' then t.oid::text end as labels
      from pg_attribute a join pg_type t on t.oid = a.atttypid where a.attrelid = any($1::oid[]) and a.attnum > 0 and not a.attisdropped order by a.attrelid, a.attnum`, [ids]));
    const indexes = group(await read(`select i.indrelid::text as oid, i.indisprimary::text as main, (i.indisunique and i.indpred is null and i.indexprs is null)::text as single, (select json_agg(a.attname order by k.at) from unnest(i.indkey::int2[]) with ordinality k(num, at) join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.num where k.at <= i.indnkeyatts)::text as columns
      from pg_index i where i.indrelid = any($1::oid[]) and i.indisvalid order by i.indrelid, i.indisprimary desc, i.indnkeyatts, i.indexrelid`, [ids]));
    const refs = group(await read(`select c.conrelid::text as oid, a.attname as "column", n.nspname || '.' || r.relname as "table", b.attname as "to"
      from pg_constraint c join pg_class r on r.oid = c.confrelid join pg_namespace n on n.oid = r.relnamespace join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1] join pg_attribute b on b.attrelid = c.confrelid and b.attnum = c.confkey[1]
      where c.contype = 'f' and array_length(c.conkey, 1) = 1 and c.conrelid = any($1::oid[]) order by c.conrelid, c.conname`, [ids]));
    const labels = new Map<string, string[]>(), kinds = [...new Set([...columns.values()].flat().map(column => column.labels).filter(Boolean))];
    if (kinds.length) for (const row of await read<Row>("select enumtypid::text as oid, enumlabel as label from pg_enum where enumtypid = any($1::oid[]) order by enumtypid, enumsortorder", [`{${kinds.join(",")}}`])) labels.set(row.oid!, [...(labels.get(row.oid!) ?? []), row.label!]);
    const spread = new Map((await read<Row>("select schemaname || '.' || tablename || '.' || attname as name, n_distinct::text as spread from pg_stats where schemaname || '.' || tablename = any($1::text[])", [kept.map(row => row.name)])).map(row => [row.name!, Number(row.spread)]));

    return { cut, tables: kept.map((row): Table => {
      const own = columns.get(row.oid!) ?? [], known = (indexes.get(row.oid!) ?? []).map(index => ({ single: index.single === "true", columns: listed(index.columns) })), rows = Number(row.rows);
      const single = known.filter(index => index.single && index.columns.length > 0), first = new Set(known.map(index => index.columns[0]));
      return {
        name: row.name!, view: row.view === "true", rows: rows < 0 || (rows === 0 && row.view === "true") ? null : rows, guarded: row.guarded === "true", policy: row.policy === "true",
        // A view has no key of its own. By far the most have a column called id.
        key: single[0]?.columns ?? (own.some(column => column.name === "id") ? ["id"] : null),
        unique: single.filter(index => index.columns.length === 1).map(index => index.columns[0]),
        refs: (refs.get(row.oid!) ?? []).map(ref => ({ column: ref.column!, table: ref.table!, to: ref.to! })),
        columns: own.map((column): Column => {
          const share = spread.get(`${row.name}.${column.name}`);
          return { name: column.name!, type: column.type!, allowed: column.allowed === "true", indexed: first.has(column.name!), empty: column.empty === "true", ...(column.labels ? { values: labels.get(column.labels) ?? [] } : {}),
            // Postgres counts a value that grows with the table as a share of its rows.
            ...(share === undefined || share === 0 ? {} : { spread: share > 0 ? share : Math.round(-share * Math.max(0, rows)) }) };
        }),
      };
    }) };
  });
}

/**
 * What a status or a kind can say, from a few thousand rows, and the size of tables that Postgres never counted.
 * This helps a suggestion and nothing depends on it, so a database that is slow or strict simply gives less.
 */
export async function readKinds(reader: Reader, tables: Table[]): Promise<void> {
  const relation = (name: string) => name.split(".").map(q).join("."), wanted: { table: Table; column: Column }[] = [], unsized: Table[] = [];
  for (const table of tables) {
    if (table.guarded && !table.policy) continue;
    if (table.rows === null && !table.view && table.columns.some(column => column.allowed)) unsized.push(table);
    if (!table.view) for (const column of table.columns) if (column.allowed && !column.values && (SORTS.test(snake(column.name)) || (isLog(table.name) && NAMED_BY.includes(snake(column.name))) || (soldAgain(table) && PRICES.test(snake(column.name)))) && /^(text|character varying|character|citext)$/.test(column.type)) wanted.push({ table, column });
  }
  await reader.look(async read => {
    const asked = wanted.slice(0, 40), sized = unsized.slice(0, 80);
    if (asked.length) {
      const [row] = await read<Row>(`select ${asked.map(({ table, column }, i) => `(select json_agg(v) from (select distinct left(x::text, 60) as v from (select ${q(column.name)} as x from ${relation(table.name)} limit 3000) s where x is not null limit ${MANY}) d)::text as v${i}`).join(", ")}`);
      asked.forEach(({ column }, i) => { const values = row[`v${i}`] && listed(row[`v${i}`]); if (values && values.length < MANY) column.values = values.sort(); else if (values) column.spread = Math.max(column.spread ?? 0, MANY * 10); });
    }
    if (sized.length) {
      const [row] = await read<Row>(`select ${sized.map((table, i) => `(select count(*) from (select 1 from ${relation(table.name)} limit 10000) s)::text as n${i}`).join(", ")}`);
      sized.forEach((table, i) => { table.rows = Number(row[`n${i}`]); });
    }
  }).catch(() => {});
}
