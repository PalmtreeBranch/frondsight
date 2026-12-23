/**
 * What to read from your own database, written as data. There is no place to put SQL: every name is looked up in the
 * catalog and quoted, and only the columns named here are ever selected.
 */
import type { Status } from "../ingest/subscriptions.ts";

export type WhereOp = "eq" | "neq" | "in" | "not_in" | "is_null" | "not_null" | "gt" | "lt";
export interface Where { column: string; op: WhereOp; value?: string | number | boolean | (string | number)[] }

interface Stream {
  /** Names the stream's place in the sync. Changing it reads the table again from the start. */
  name: string;
  /** "schema.table", or a table in public. */
  table: string;
  /** The column that is unique per row, or the columns that are together. */
  id: string | string[];
  /**
   * Grows whenever a row is added or changed, such as updated_at. Two columns when the first stays empty until the first
   * change: then the second says when the row was added. Leave out to read the whole table on every run.
   */
  cursor?: string | string[];
  where?: Where[];
  /** What to keep, as name and column. */
  props?: Record<string, string>;
}

export type Attributed = Partial<Record<"utm_source" | "utm_medium" | "utm_campaign" | "referrer" | "landing_path" | "channel", string>>;

export interface AccountStream extends Stream {
  account: string;
  created_at?: string;
  /** The customer in Stripe who pays for this account. */
  stripe_customer?: string;
  /** Accounts matching all of these are left out of reports: demos, internal teams. */
  exclude_when?: Where[];
  attribution?: Attributed;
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
  revenue?: { amount: string; currency: string | { column: string }; /** 100 when the column is in öre or cents. */ divide_by?: number };
}

/** What a word in a status column says. "skip" is for a row that never was a subscription, such as a checkout nobody finished. */
export type Means = Status | "skip";
export const MEANS: Means[] = ["trial", "active", "late", "paused", "ended", "skip"];

/** One row for each subscription, with what it is now. What it was worth before is known from the day it is first read. */
export interface SubscriptionStream extends Stream {
  account: string;
  through?: Hop[];
  /** The first day, also when that was a free trial. */
  started: string;
  /** The first day that is paid for, when a column says it. */
  paid_from?: string;
  trial_ends?: string;
  /** When the customer said no, when it will end, and when it did. */
  canceled?: string; ends?: string; ended?: string;
  status?: { column: string; /** What the words mean that are not plain. */ means?: Record<string, Means> };
  /** A table of plans that the row points into. Its columns are then written "plans.name" and "plans.price". */
  plans?: { column: string; table: string; id: string };
  plan?: string;
  /** The column with the price of one period, or the price itself when all of them cost the same. */
  amount?: string | number;
  /** What each plan costs a month, when no column says it. */
  prices?: Record<string, number>;
  divide_by?: number;
  /** The column with the number of seats, when the amount is for one of them. */
  quantity?: string;
  /** A code or a column. The currency of the site when it is left out. */
  currency?: string | { column: string };
  /** How long one period is, such as "month" or "3 months", or the column that says it. A month when it is left out. */
  interval?: string | { column: string; means?: Record<string, string> };
  /** The same subscription in Stripe, so that it never counts twice, and who pays for it there. */
  stripe_subscription?: string;
  stripe_customer?: string;
}

/** One row for each person who raised a hand, such as a form that was sent. */
export interface LeadStream extends Stream {
  /** A fixed name, or the column that holds it, with an optional prefix. */
  kind: string | { column: string; prefix?: string };
  time: string;
  account?: string;
  through?: Hop[];
  user?: string;
  status?: string;
  /** The column that kept the value of the hidden field in your form. It leads to the visit. */
  visit?: string;
  path?: string;
  attribution?: Attributed;
}

interface Kinds { accounts: AccountStream; events: EventStream; subscriptions: SubscriptionStream; leads: LeadStream }
export type Kind = keyof Kinds;
export type Mapping = { [K in Kind]?: Kinds[K][] };
export type StreamOf<K extends Kind> = Kinds[K];
/** One line of the mapping, together with what its rows become. */
export type Line<K extends Kind = Kind> = { [P in K]: { kind: P; stream: Kinds[P] } }[K];
export const KINDS: Kind[] = ["accounts", "subscriptions", "events", "leads"];
/** How the ids of everything begin that a database brought, or one line of it. A name never holds a colon. */
export const lineKey = (source: string, name = "") => `y:${source}:${name && `${name}:`}`;
export const linesOf = (mapping: Mapping | undefined): Line[] => KINDS.flatMap(kind => (mapping?.[kind] ?? []).map(stream => ({ kind, stream }) as Line));

type Dated = EventStream | LeadStream;
const isStart = ({ time }: Dated, { column, op, value }: Where) => column === time && op === "gt" && /^\d{4}-\d\d-\d\d$/.test(String(value));
/** The first day, such as "2026-01-31", from which all events and leads are read. Null when one of them is read from its beginning. */
export function startOf(mapping: Mapping): string | null {
  const starts = [...(mapping.events ?? []), ...(mapping.leads ?? [])].map(line => String(line.where?.find(item => isStart(line, item))?.value ?? "")).sort();
  return starts[0] || null;
}
/** Reads events and leads from a day on, as a condition of each line, in place of an earlier start. With null they are read from their beginning. */
export function startFrom(mapping: Mapping, day: string | null): Mapping {
  const from = <T extends Dated>(line: T): T => {
    const { where = [], ...rest } = line, left = [...where.filter(item => !isStart(line, item)), ...(day ? [{ column: line.time, op: "gt", value: day }] : [])];
    return { ...rest, ...(left.length ? { where: left } : {}) } as T;
  };
  return { ...mapping, ...(mapping.events ? { events: mapping.events.map(from) } : {}), ...(mapping.leads ? { leads: mapping.leads.map(from) } : {}) };
}

const fail = (path: string, message: string): never => { throw new Error(`${path}: ${message}`); };
const isRecord = (value: unknown): value is Record<string, any> => !!value && typeof value === "object" && !Array.isArray(value);
const OPS: WhereOp[] = ["eq", "neq", "in", "not_in", "is_null", "not_null", "gt", "lt"];

function text(value: unknown, path: string): string { return typeof value === "string" && value.trim() ? value.trim() : fail(path, "is required and must be text."); }
function optional(value: unknown, path: string): string | undefined { return value === undefined || value === null ? undefined : text(value, path); }
const several = <K extends string>(item: Record<string, any>, keys: readonly K[], path: string) => Object.fromEntries(keys.map(key => [key, optional(item[key], `${path}.${key}`)])) as Partial<Record<K, string>>;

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

function attributed(value: unknown, path: string): Attributed | undefined {
  if (isRecord(value)) known(value, ["utm_source", "utm_medium", "utm_campaign", "referrer", "landing_path", "channel"], path);
  return columns(value, path);
}

/** A fixed name, or the column that every row has its own in. */
const named = (value: unknown, path: string): string | { column: string; prefix?: string } => (typeof value === "string" ? text(value, path) : isRecord(value) ? { column: text(value.column, `${path}.column`), prefix: optional(value.prefix, `${path}.prefix`) } : fail(path, 'must be a name, or { "column": "..." }.'));

function currencyIn(value: unknown, path: string): string | { column: string } {
  const currency = typeof value === "string" ? value.toUpperCase() : isRecord(value) ? { column: text(value.column, `${path}.column`) } : fail(path, 'must be a code such as "SEK", or { "column": "..." }.');
  return typeof currency === "string" && !/^[A-Z]{3}$/.test(currency) ? fail(path, "must be a three letter code.") : currency;
}
function dividedBy(value: unknown, path: string): number {
  const divide = value ?? 1;
  return typeof divide === "number" && divide > 0 ? divide : fail(path, "must be a positive number.");
}

function stream(item: unknown, path: string): Stream & Record<string, any> {
  if (!isRecord(item)) return fail(path, "must be an object.");
  const id = Array.isArray(item.id) && item.id.length > 0 && item.id.length <= 6 ? item.id.map((column, i) => text(column, `${path}.id[${i}]`)) : text(item.id, `${path}.id`);
  const cursor = !Array.isArray(item.cursor) ? optional(item.cursor, `${path}.cursor`) : item.cursor.length === 2 ? item.cursor.map((column, i) => text(column, `${path}.cursor[${i}]`)) : fail(`${path}.cursor`, "must be one column, or two when the first can be empty.");
  return { name: text(item.name, `${path}.name`), table: text(item.table, `${path}.table`), id, cursor, where: wheres(item.where, `${path}.where`), props: columns(item.props, `${path}.props`) };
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

/** A column and what its words mean: "status", or { "column": "status", "means": { "betald": "active" } }. */
function meant<T extends string>(value: unknown, path: string, fits: (word: string) => word is T, hint: string): { column: string; means?: Record<string, T> } {
  if (!isRecord(value)) return fail(path, 'must be { "column": "..." }.');
  known(value, ["column", "means"], path);
  if (value.means !== undefined && !isRecord(value.means)) fail(`${path}.means`, `must say what each word means, such as ${hint}.`);
  const means = Object.entries(value.means ?? {}).map(([word, meaning]): [string, T] => [word, typeof meaning === "string" && fits(meaning) ? meaning : fail(`${path}.means.${word}`, `must be a word such as ${hint}.`)]);
  return { column: text(value.column, `${path}.column`), ...(means.length ? { means: Object.fromEntries(means) as Record<string, T> } : {}) };
}
const isMeans = (word: string): word is Means => (MEANS as string[]).includes(word);
/** "month", "3 months", or "once" for what is paid a single time. */
const isInterval = (word: string): word is string => /^(once|(\d{1,3} )?(day|week|month|year)s?)$/.test(word);

const BASE = ["name", "table", "id", "cursor", "where", "props"];
const DATES = ["paid_from", "trial_ends", "canceled", "ends", "ended"] as const;

export function parseMapping(input: unknown): Mapping {
  if (!isRecord(input)) return fail("mapping", 'must be an object with "accounts", "events", "subscriptions" or "leads".');
  known(input, KINDS, "mapping");
  const names = new Set<string>();
  const read = <K extends Kind>(kind: K, parse: (item: Record<string, any>, path: string, base: Stream) => Kinds[K]): Kinds[K][] => (Array.isArray(input[kind]) ? input[kind] : input[kind] === undefined ? [] : fail(kind, "must be a list.")).map((item: any, i: number) => {
    const path = `${kind}[${i}]`, base = stream(item, path);
    if (names.has(base.name)) fail(`${path}.name`, `"${base.name}" is used twice.`);
    if (base.name.includes(":")) fail(`${path}.name`, "cannot contain a colon.");
    names.add(base.name);
    return parse(item, path, base);
  });

  const mapping: Mapping = {
    accounts: read("accounts", (item, path, base) => {
      known(item, [...BASE, "account", "created_at", "stripe_customer", "exclude_when", "attribution"], path);
      return { ...base, account: text(item.account, `${path}.account`), ...several(item, ["created_at", "stripe_customer"], path), exclude_when: wheres(item.exclude_when, `${path}.exclude_when`), attribution: attributed(item.attribution, `${path}.attribution`) };
    }),

    events: read("events", (item, path, base) => {
      known(item, [...BASE, "event", "time", "account", "through", "user", "revenue"], path);
      if (!item.account && !item.user) fail(path, 'needs "account", "user" or both.');
      let revenue: EventStream["revenue"];
      if (item.revenue !== undefined) {
        if (!isRecord(item.revenue)) fail(`${path}.revenue`, "must be an object.");
        known(item.revenue, ["amount", "currency", "divide_by"], `${path}.revenue`);
        revenue = { amount: text(item.revenue.amount, `${path}.revenue.amount`), currency: currencyIn(item.revenue.currency, `${path}.revenue.currency`), divide_by: dividedBy(item.revenue.divide_by, `${path}.revenue.divide_by`) };
      }
      return { ...base, event: named(item.event, `${path}.event`), time: text(item.time, `${path}.time`), through: hops(item.through, item.account, `${path}.through`), ...several(item, ["account", "user"], path), revenue };
    }),

    subscriptions: read("subscriptions", (item, path, base) => {
      known(item, [...BASE, "account", "through", "started", "paid_from", "trial_ends", "canceled", "ends", "ended", "status", "plans", "plan", "amount", "prices", "divide_by", "quantity", "currency", "interval", "stripe_subscription", "stripe_customer"], path);
      let plans: SubscriptionStream["plans"];
      if (item.plans !== undefined) {
        if (!isRecord(item.plans)) fail(`${path}.plans`, 'must be { "column": "...", "table": "...", "id": "..." }.');
        known(item.plans, ["column", "table", "id"], `${path}.plans`);
        plans = { column: text(item.plans.column, `${path}.plans.column`), table: text(item.plans.table, `${path}.plans.table`), id: text(item.plans.id, `${path}.plans.id`) };
      }
      if (item.amount !== undefined && item.prices !== undefined) fail(path, 'needs either "amount" or "prices", not both.');
      if (item.amount === undefined && item.prices === undefined) fail(path, 'needs "amount", which is the column with the price or the price itself, or "prices", which says what each plan costs a month.');
      let prices: SubscriptionStream["prices"];
      if (item.prices !== undefined) {
        if (!isRecord(item.prices)) fail(`${path}.prices`, 'must say what each plan costs a month, such as { "pro": 49 }.');
        if (!item.plan) fail(`${path}.prices`, 'needs "plan", the column that says which plan it is.');
        for (const [plan, price] of Object.entries(item.prices)) if (typeof price !== "number" || !(price >= 0)) fail(`${path}.prices.${plan}`, "must be a number.");
        prices = item.prices as Record<string, number>;
      }
      const interval = typeof item.interval === "string" ? (isInterval(item.interval) ? item.interval : fail(`${path}.interval`, 'must be a period such as "month", "3 months" or "year", or { "column": "..." }.')) : item.interval === undefined ? undefined : meant(item.interval, `${path}.interval`, isInterval, '{ "monthly": "month" }');
      const found: SubscriptionStream = {
        ...base, account: text(item.account, `${path}.account`), through: hops(item.through, item.account, `${path}.through`), started: text(item.started, `${path}.started`), ...several(item, DATES, path),
        status: item.status === undefined ? undefined : typeof item.status === "string" ? { column: text(item.status, `${path}.status`) } : meant(item.status, `${path}.status`, isMeans, '{ "paid": "active" }'),
        plans, ...several(item, ["plan", "quantity", "stripe_subscription", "stripe_customer"], path), amount: typeof item.amount !== "number" ? optional(item.amount, `${path}.amount`) : item.amount >= 0 ? item.amount : fail(`${path}.amount`, "cannot be less than nothing."), prices, divide_by: item.divide_by === undefined ? undefined : dividedBy(item.divide_by, `${path}.divide_by`),
        currency: item.currency === undefined ? undefined : currencyIn(item.currency, `${path}.currency`), interval,
      };
      if (!plans && worthColumns(found).some(column => column.startsWith(PLANS))) fail(path, 'names a column of "plans", but has no "plans".');
      return found;
    }),

    leads: read("leads", (item, path, base) => {
      known(item, [...BASE, "kind", "time", "account", "through", "user", "status", "visit", "path", "attribution"], path);
      return { ...base, kind: named(item.kind, `${path}.kind`), time: text(item.time, `${path}.time`), through: hops(item.through, item.account, `${path}.through`), ...several(item, ["account", "user", "status", "visit", "path"], path), attribution: attributed(item.attribution, `${path}.attribution`) };
    }),
  };
  if (!names.size) fail("mapping", "has no streams.");
  return Object.fromEntries(Object.entries(mapping).filter(([, list]) => list.length));
}

export function splitTable(table: string): { schema: string; name: string } {
  const parts = table.split(".");
  if (parts.length > 2 || parts.some(part => !part)) throw new Error(`"${table}" is not a table name.`);
  return parts.length === 2 ? { schema: parts[0], name: parts[1] } : { schema: "public", name: parts[0] };
}

/** With its schema, the way the catalog writes it. Somebody who writes a mapping by hand may leave "public" out. */
export const fullName = (table: string) => { const { schema, name } = splitTable(table); return `${schema}.${name}`; };

/* Which columns are read */

/** The columns that name a row. */
export const idColumns = (stream: { id: string | string[] }) => (Array.isArray(stream.id) ? stream.id : [stream.id]);
/** The dates that say when a row was last changed. The first one that is filled in counts. */
export const cursorColumns = ({ cursor }: { cursor?: string | string[] }): string[] => (cursor === undefined ? [] : Array.isArray(cursor) ? cursor : [cursor]);
/** The column behind a setting that is either fixed or read from one. */
export const columnIn = (value: string | { column: string } | undefined) => (typeof value === "object" ? value.column : undefined);

/** Where the price of a subscription stands, when a column says it. */
export const priceColumn = ({ amount }: SubscriptionStream) => (typeof amount === "string" ? amount : undefined);
const PLANS = "plans.";
const present = (list: (string | undefined)[]) => [...new Set(list.filter((column): column is string => !!column))];
/** What a subscription costs can stand in its own row, or in the plan it points to. */
const worthColumns = (stream: SubscriptionStream) => present([stream.plan, priceColumn(stream), columnIn(stream.currency), columnIn(stream.interval)]);
/** "plans.price" is the column "price" of the table of plans. Any other name is a column of the row itself. */
export const planColumn = (stream: SubscriptionStream, column: string) => (stream.plans && column.startsWith(PLANS) ? column.slice(PLANS.length) : null);
export const plansColumn = (column: string) => PLANS + column;

/** Every column that a line reads from its own table. */
export function columnsOf({ kind, stream }: Line): string[] {
  const whereColumns = (list?: Where[]) => (list ?? []).map(item => item.column), common = [...idColumns(stream), ...cursorColumns(stream), stream.account];
  const own = kind === "accounts" ? [stream.created_at, stream.stripe_customer, ...Object.values(stream.attribution ?? {}), ...whereColumns(stream.exclude_when)]
    : kind === "events" ? [stream.time, stream.user, columnIn(stream.event), stream.revenue?.amount, columnIn(stream.revenue?.currency)]
    : kind === "leads" ? [stream.time, stream.user, columnIn(stream.kind), stream.status, stream.visit, stream.path, ...Object.values(stream.attribution ?? {})]
    : [stream.started, ...DATES.map(name => stream[name]), stream.status?.column, stream.plans?.column, ...worthColumns(stream).filter(column => planColumn(stream, column) === null), stream.quantity, stream.stripe_subscription, stream.stripe_customer];
  return present([...common, ...own, ...Object.values(stream.props ?? {}), ...whereColumns(stream.where)]);
}

/** Other tables that a line looks something up in, one row at a time: the way to the customer, and the plan. */
export function lookupsOf({ kind, stream }: Line): { table: string; id: string; columns: string[] }[] {
  const hops = (kind === "accounts" ? undefined : stream.through) ?? [], plans = kind === "subscriptions" ? stream.plans : undefined;
  return [...hops.map(hop => ({ table: hop.table, id: hop.id, columns: [hop.account] })), ...(plans ? [{ table: plans.table, id: plans.id, columns: worthColumns(stream as SubscriptionStream).flatMap(column => planColumn(stream as SubscriptionStream, column) ?? []) }] : [])];
}

/** Every column the sync will read, per table. This is the whole of what the database user needs to see. */
export function neededColumns(mapping: Mapping): Map<string, Set<string>> {
  const needed = new Map<string, Set<string>>();
  const add = (table: string, columns: string[]) => {
    const { schema, name } = splitTable(table), key = `${schema}.${name}`, set = needed.get(key) ?? new Set<string>();
    columns.forEach(column => set.add(column));
    needed.set(key, set);
  };
  for (const line of linesOf(mapping)) { add(line.stream.table, columnsOf(line)); for (const { table, id, columns } of lookupsOf(line)) add(table, [id, ...columns]); }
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
