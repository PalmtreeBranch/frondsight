/**
 * What to read from your own database, written as data. There is no place to put SQL: every name is looked up in the
 * catalog and quoted, and only the columns named here are ever selected.
 */
export type WhereOp = "eq" | "neq" | "in" | "not_in" | "is_null" | "not_null" | "gt" | "lt";
export interface Where { column: string; op: WhereOp; value?: string | number | boolean | (string | number)[] }

interface Stream {
  /** Names the stream's place in the sync. Changing it reads the table again from the start. */
  name: string;
  /** "schema.table", or a table in public. */
  table: string;
  /** The column that is unique per row, or the columns that are together. */
  id: string | string[];
  /** Grows whenever a row is added or changed, such as updated_at. Leave out to read the whole table on every run. */
  cursor?: string;
  where?: Where[];
}

export interface AccountStream extends Stream {
  account: string;
  created_at?: string;
  props?: Record<string, string>;
  /** Accounts matching all of these are left out of reports: demos, internal teams. */
  exclude_when?: Where[];
  attribution?: Partial<Record<"utm_source" | "utm_medium" | "utm_campaign" | "referrer" | "landing_path" | "channel", string>>;
}

/** One table on the way from a row to its customer: "messages" name a conversation, and the conversation names the customer. */
export interface Hop { table: string; id: string; account: string }

export interface EventStream extends Stream {
  /** A fixed name, or the column that holds the name, with an optional prefix. */
  event: string | { column: string; prefix?: string };
  time: string;
  account?: string;
  /** For a table that does not name the customer itself. `account` then points into the first of these. */
  through?: Hop[];
  user?: string;
  props?: Record<string, string>;
  revenue?: { amount: string; currency: string | { column: string }; /** 100 when the column is in öre or cents. */ divide_by?: number };
}

export interface Mapping { accounts?: AccountStream[]; events?: EventStream[] }

const fail = (path: string, message: string): never => { throw new Error(`${path}: ${message}`); };
const isRecord = (value: unknown): value is Record<string, any> => !!value && typeof value === "object" && !Array.isArray(value);
const OPS: WhereOp[] = ["eq", "neq", "in", "not_in", "is_null", "not_null", "gt", "lt"];

function text(value: unknown, path: string): string { return typeof value === "string" && value.trim() ? value.trim() : fail(path, "is required and must be text."); }
function optional(value: unknown, path: string): string | undefined { return value === undefined || value === null ? undefined : text(value, path); }

function known(input: Record<string, any>, keys: string[], path: string) {
  for (const key of Object.keys(input)) if (!keys.includes(key)) fail(`${path}.${key}`, `is not a known setting. Known here: ${keys.join(", ")}.`);
}

function wheres(value: unknown, path: string): Where[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return fail(path, "must be a list.");
  return value.map((item, i) => {
    const at = `${path}[${i}]`;
    if (!isRecord(item)) return fail(at, "must be an object.");
    known(item, ["column", "op", "value"], at);
    if (!OPS.includes(item.op)) fail(`${at}.op`, `must be one of ${OPS.join(", ")}.`);
    if (["in", "not_in"].includes(item.op) ? !Array.isArray(item.value) : !["is_null", "not_null"].includes(item.op) && !["string", "number", "boolean"].includes(typeof item.value)) fail(`${at}.value`, `does not fit "${item.op}".`);
    if (!["is_null", "not_null"].includes(item.op) && (Array.isArray(item.value) ? !item.value.length : item.value === "" && !["eq", "neq"].includes(item.op))) fail(`${at}.value`, "needs at least one value.");
    return { column: text(item.column, `${at}.column`), op: item.op, value: item.value };
  });
}

function columns(value: unknown, path: string): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return fail(path, 'must map a property to a column, such as { "plan": "plan_key" }.');
  return Object.fromEntries(Object.entries(value).map(([key, column]) => [key, text(column, `${path}.${key}`)]));
}

function stream(item: unknown, path: string): Stream & Record<string, any> {
  if (!isRecord(item)) return fail(path, "must be an object.");
  const id = Array.isArray(item.id) && item.id.length > 0 && item.id.length <= 6 ? item.id.map((column, i) => text(column, `${path}.id[${i}]`)) : text(item.id, `${path}.id`);
  return { name: text(item.name, `${path}.name`), table: text(item.table, `${path}.table`), id, cursor: optional(item.cursor, `${path}.cursor`), where: wheres(item.where, `${path}.where`) };
}

function hops(value: unknown, account: unknown, path: string): Hop[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.length || value.length > 3) return fail(path, "must be a list of one to three tables.");
  if (!account) fail(path, 'needs "account", the column that points into the first of them.');
  return value.map((item, i) => {
    const at = `${path}[${i}]`;
    if (!isRecord(item)) return fail(at, "must be an object.");
    known(item, ["table", "id", "account"], at);
    return { table: text(item.table, `${at}.table`), id: text(item.id, `${at}.id`), account: text(item.account, `${at}.account`) };
  });
}

const BASE = ["name", "table", "id", "cursor", "where"];

export function parseMapping(input: unknown): Mapping {
  if (!isRecord(input)) return fail("mapping", 'must be an object with "accounts", "events" or both.');
  known(input, ["accounts", "events"], "mapping");
  const names = new Set<string>();
  const unique = (name: string, path: string) => { if (names.has(name)) fail(`${path}.name`, `"${name}" is used twice.`); if (name.includes(":")) fail(`${path}.name`, "cannot contain a colon."); names.add(name); };

  const accounts = (Array.isArray(input.accounts) ? input.accounts : input.accounts === undefined ? [] : fail("accounts", "must be a list.")).map((item: any, i: number): AccountStream => {
    const path = `accounts[${i}]`, base = stream(item, path);
    unique(base.name, path);
    known(item, [...BASE, "account", "created_at", "props", "exclude_when", "attribution"], path);
    if (item.attribution) known(item.attribution, ["utm_source", "utm_medium", "utm_campaign", "referrer", "landing_path", "channel"], `${path}.attribution`);
    return { ...base, account: text(item.account, `${path}.account`), created_at: optional(item.created_at, `${path}.created_at`), props: columns(item.props, `${path}.props`), exclude_when: wheres(item.exclude_when, `${path}.exclude_when`), attribution: columns(item.attribution, `${path}.attribution`) };
  });

  const events = (Array.isArray(input.events) ? input.events : input.events === undefined ? [] : fail("events", "must be a list.")).map((item: any, i: number): EventStream => {
    const path = `events[${i}]`, base = stream(item, path);
    unique(base.name, path);
    known(item, [...BASE, "event", "time", "account", "through", "user", "props", "revenue"], path);
    const event = typeof item.event === "string" ? text(item.event, `${path}.event`) : isRecord(item.event) ? { column: text(item.event.column, `${path}.event.column`), prefix: optional(item.event.prefix, `${path}.event.prefix`) } : fail(`${path}.event`, 'must be a name, or { "column": "..." }.');
    if (!item.account && !item.user) fail(path, 'needs "account", "user" or both.');
    let revenue: EventStream["revenue"];
    if (item.revenue !== undefined) {
      if (!isRecord(item.revenue)) fail(`${path}.revenue`, "must be an object.");
      known(item.revenue, ["amount", "currency", "divide_by"], `${path}.revenue`);
      const divide = item.revenue.divide_by ?? 1;
      if (typeof divide !== "number" || !(divide > 0)) fail(`${path}.revenue.divide_by`, "must be a positive number.");
      const currency = typeof item.revenue.currency === "string" ? item.revenue.currency.toUpperCase() : isRecord(item.revenue.currency) ? { column: text(item.revenue.currency.column, `${path}.revenue.currency.column`) } : fail(`${path}.revenue.currency`, 'must be a code such as "SEK", or { "column": "..." }.');
      if (typeof currency === "string" && !/^[A-Z]{3}$/.test(currency)) fail(`${path}.revenue.currency`, "must be a three letter code.");
      revenue = { amount: text(item.revenue.amount, `${path}.revenue.amount`), currency, divide_by: divide };
    }
    return { ...base, event, time: text(item.time, `${path}.time`), account: optional(item.account, `${path}.account`), through: hops(item.through, item.account, `${path}.through`), user: optional(item.user, `${path}.user`), props: columns(item.props, `${path}.props`), revenue };
  });
  if (!accounts.length && !events.length) fail("mapping", "has no streams.");
  return { ...(accounts.length ? { accounts } : {}), ...(events.length ? { events } : {}) };
}

export function splitTable(table: string): { schema: string; name: string } {
  const parts = table.split(".");
  if (parts.length > 2 || parts.some(part => !part)) throw new Error(`"${table}" is not a table name.`);
  return parts.length === 2 ? { schema: parts[0], name: parts[1] } : { schema: "public", name: parts[0] };
}

/** The columns that name a row. */
export const idColumns = (stream: { id: string | string[] }) => (Array.isArray(stream.id) ? stream.id : [stream.id]);
const whereColumns = (list?: Where[]) => (list ?? []).map(item => item.column);

/** Every column the sync will read, per table. This is the whole of what the database user needs to see. */
export function neededColumns(mapping: Mapping): Map<string, Set<string>> {
  const needed = new Map<string, Set<string>>();
  const add = (table: string, columns: (string | undefined)[]) => {
    const { schema, name } = splitTable(table), key = `${schema}.${name}`, set = needed.get(key) ?? new Set<string>();
    columns.forEach(column => column && set.add(column));
    needed.set(key, set);
  };
  for (const s of mapping.accounts ?? []) add(s.table, [...idColumns(s), s.cursor, s.account, s.created_at, ...Object.values(s.props ?? {}), ...Object.values(s.attribution ?? {}), ...whereColumns(s.where), ...whereColumns(s.exclude_when)]);
  for (const hop of (mapping.events ?? []).flatMap(stream => stream.through ?? [])) add(hop.table, [hop.id, hop.account]);
  for (const s of mapping.events ?? []) add(s.table, [...idColumns(s), s.cursor, s.time, s.account, s.user, typeof s.event === "string" ? undefined : s.event.column, ...Object.values(s.props ?? {}), s.revenue?.amount, typeof s.revenue?.currency === "object" ? s.revenue.currency.column : undefined, ...whereColumns(s.where)]);
  return needed;
}

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

export const READER = "frondsight_reader";

/**
 * SQL that the owner of the source database runs once. It can read the listed columns and nothing else. A user that somebody
 * else made only gets the right to read, because another program may be signed in as that user and have to write.
 */
export function grantSql(mapping: Mapping, options: { role?: string; rls?: boolean } = {}): string {
  const name = options.role ?? READER, role = q(name), needed = neededColumns(mapping);
  const schemas = [...new Set([...needed.keys()].map(key => splitTable(key).schema))];
  const lines = [
    ...(name.startsWith("frondsight") ? [
      `-- A user for FrondSight alone. Running this again does no harm, and keeps the password.`,
      "do $$ begin", `  if not exists (select 1 from pg_roles where rolname = '${name.replace(/'/g, "''")}') then`, `    create role ${role} login password 'CHANGE_ME' connection limit 3;`, "  end if;", "end $$;",
      `alter role ${role} set default_transaction_read_only = on;`,
      `alter role ${role} set statement_timeout = '30s';`,
    ] : []),
    ...schemas.map(schema => `grant usage on schema ${q(schema)} to ${role};`), "",
  ];
  for (const [key, columns] of needed) { const { schema, name } = splitTable(key); lines.push(`grant select (${[...columns].map(q).join(", ")}) on ${q(schema)}.${q(name)} to ${role};`); }
  if (options.rls) {
    lines.push("", "-- These tables use row level security, which would hide every row from the new user.", "-- The policies below apply to this user only, and the column grants above still limit what it can read.");
    for (const key of needed.keys()) { const { schema, name } = splitTable(key); lines.push(`drop policy if exists frondsight_read on ${q(schema)}.${q(name)};`, `create policy frondsight_read on ${q(schema)}.${q(name)} for select to ${role} using (true);`); }
  }
  return lines.join("\n");
}
