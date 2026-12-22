/**
 * Reads the names of tables and columns the way a colleague would, and proposes what to follow. It never decides: every
 * line can be switched off or changed before anything is copied. Runs in the browser too, so it only knows the catalog.
 */
import { namesPerson } from "../ingest/privacy.ts";
import type { Column, Table } from "./catalog.ts";
import { splitTable, type AccountStream, type EventStream, type Hop, type Mapping } from "./mapping.ts";

/** "organizationId", "OrganizationID" and "organization_id" are the same name to a person. */
export const snake = (name: string) => name.replace(/([a-z\d])([A-Z])/g, "$1_$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").replace(/[^\p{L}\d]+/gu, "_").replace(/^_+|_+$/g, "").toLowerCase();
const ODD: Record<string, string> = { people: "person", children: "child", statuses: "status", movies: "movie", cookies: "cookie", quizzes: "quiz", leaves: "leave", bases: "base", databases: "database", cases: "case", purchases: "purchase", releases: "release", responses: "response", expenses: "expense", courses: "course", houses: "house", licenses: "license", invoices: "invoice", analyses: "analysis" };
export function singular(name: string): string {
  const cut = name.lastIndexOf("_") + 1, before = name.slice(0, cut), word = name.slice(cut);
  const one = ODD[word] ?? (/[^aeiou]ies$/.test(word) && word.length > 4 ? `${word.slice(0, -3)}y` : /(ss|sh|ch|x|s)es$/.test(word) ? word.slice(0, -2) : /(us|is|ss|data|news|media|series)$/.test(word) ? word : word.replace(/s$/, ""));
  return before + one;
}

/** With its schema, the way the catalog writes it. Somebody who writes a mapping by hand may leave "public" out. */
export const fullName = (table: string) => { const { schema, name } = splitTable(table); return `${schema}.${name}`; };
export const tableOf = (tables: Table[], name: string) => tables.find(table => table.name === fullName(name));
/** Django writes the app in front, as in "bookings_booking", and others write "tbl_". */
const base = (table: string) => { const name = snake(table.slice(table.indexOf(".") + 1)).replace(/^(tbl|tb|app|core|public)_(?=.)|^api_(?!(keys?|tokens?|requests?|calls?|logs?|usage)$)(?=.)/, ""), [first, ...rest] = name.split("_"); return rest.length && singular(first) === singular(rest[0]) ? rest.join("_") : name; };
const last = (name: string) => name.slice(name.lastIndexOf("_") + 1);
const isTime = (column: Column) => /^(timestamp|date)/.test(column.type);
const isNumber = (column: Column) => /^(smallint|integer|bigint|numeric|real|double precision|money)/.test(column.type);
const isText = (column: Column) => /^(text|character varying|character|citext)$/.test(column.type) || !!column.values;
const by = (table: Table, names: string[], fits: (column: Column) => boolean = () => true) => { for (const name of names) { const column = table.columns.find(item => snake(item.name) === name && fits(item)); if (column) return column; } };

/* Who the customers are */

const STRONG = new Set("organization organisation org tenant workspace company business team account".split(" "));
const MEDIUM = new Set("customer client merchant shop store venue restaurant clinic hotel salon studio school agency firm brand practice household".split(" "));
const PEOPLE = new Set("user profile member person subscriber player patient student".split(" "));
/** Sign-in libraries keep a table called "accounts" with the tokens of Google and GitHub, and one called "clients". */
const SIGN_IN = /^(provider|provider_id|provider_account_id|access_token|refresh_token|id_token|client_secret|redirect_uris?|password_hash)$/;

const isSignIn = (table: Table) => table.columns.some(column => SIGN_IN.test(snake(column.name)) && !PEOPLE.has(last(singular(base(table.name)))));
const isPeople = (table?: Table) => !!table && PEOPLE.has(last(singular(base(table.name))));

/** The tables that could hold the customers, the most likely one first. */
export function customerTables(tables: Table[]): Table[] {
  const seen = (table: Table) => tables.filter(other => other !== table && other.refs.some(ref => ref.table === table.name)).length;
  const scored = tables.filter(table => table.key && !isSignIn(table)).map(table => {
    const name = singular(base(table.name)), word = last(name), refs = seen(table), weight = STRONG.has(word) ? 100 : MEDIUM.has(word) ? 70 : PEOPLE.has(word) ? 45 : 0;
    // A longer name is more often about the customers than the customers themselves: "customer_team", "account_member".
    return { table, score: weight ? weight + (name === word ? 15 : 0) + Math.min(40, refs * 5) - (refs ? 0 : 35) - (table.view ? 20 : 0) - (table.rows === 0 ? 10 : 0) : Math.min(30, refs * 3) };
  });
  return scored.sort((a, b) => b.score - a.score).map(item => item.table);
}

/** How other tables may name the customer, when no foreign key says it. */
const ORG_IDS = "organization_id organisation_id org_id tenant_id workspace_id company_id business_id team_id account_id".split(" ");
const USER_IDS = "user_id member_id profile_id created_by_id created_by author_id actor_id owner_id performed_by performed_by_id created_by_user_id".split(" ");

function columnFor(table: Table, target: Table | undefined, names: string[]): Column | undefined {
  const linked = target ? table.refs.filter(ref => ref.table === target.name).map(ref => ref.column) : [], word = target && singular(base(target.name));
  const order = [...(word ? [`${word}_id`, `${last(word)}_id`] : []), ...names];
  const pick = (columns: Column[]) => order.map(name => columns.find(column => snake(column.name) === name)).find(Boolean);
  const fits = table.columns.filter(column => /^(uuid|text|character varying|character|smallint|integer|bigint|citext)$/.test(column.type));
  return linked.length ? pick(fits.filter(column => linked.includes(column.name))) ?? fits.find(column => linked.includes(column.name)) : pick(fits);
}

/* What to keep about a row */

const LIKELY = /(^|_)(plan|plan_key|plan_name|tier|package|status|type|kind|category|industry|sector|segment|size|country|country_code|region|language|lang|locale|source|channel|interval|cycle|seats|role|level|stage|platform|method|reason|outcome|result|classification|direction|duration|duration_sec|duration_seconds|duration_minutes|seconds|minutes|quantity|party_size|rating|score|trial|provenance|goal|variant|environment)$/;
const FREE = /(^|_)(title|subject|description|summary|details?|text|html|markdown|bio|url|uri|link|image|avatar|logo|photo|file|filename|path|slug|domain|website|host|hostname|agent|user_agent|hash|signature|salt|checksum|etag|fingerprint|cursor|payload|data|metadata|meta|query|prompt|street|city|zip|zipcode|postal_code|postcode|lat|lng|latitude|longitude|owner|contact|reference|ref|external|sku|code|number|error|stack|config|settings|label|value|color|timezone|tz|headline|quote|reply|answer|question|transcription|recording)$/;
const NOTHING_IN_COMMON = /(^|_)(id|uuid|guid|sid|position|sort|order|sort_order|version|revision|retries|attempts|priority)$/;

export interface Keepable { column: string; key: string; likely: boolean; values?: string[] }
/** The columns that can become a property. What names a person, an id and free text is never offered. */
export function keepable(table: Table, taken: (string | undefined)[] = []): Keepable[] {
  const linked = new Set([...table.refs.map(ref => ref.column), ...(table.key ?? []), ...taken]);
  return table.columns.filter(column => {
    const name = snake(column.name);
    return !linked.has(column.name) && (column.type === "boolean" || isNumber(column) || isText(column)) && !NOTHING_IN_COMMON.test(name) && !FREE.test(name) && !namesPerson(name) && !/^(utm_|stripe_|is_deleted|deleted)/.test(name) && !/(_id|_token|_key|_secret|_url|_count_cache)$/.test(name.replace(/_?plan_key$/, ""));
  }).map(column => {
    const name = snake(column.name), many = isText(column) && !column.values && (column.spread ?? 0) > 60;
    return { column: column.name, key: name, likely: !many && (LIKELY.test(name) || (column.type === "boolean" && /^(is|has)_/.test(name) && !/^is_(demo|test|internal|active|admin|staff|superuser|verified|public|private|default|primary|visible|hidden|archived)$/.test(name))), ...(column.values?.length ? { values: column.values } : {}) };
  });
}
const keep = (table: Table, taken: (string | undefined)[], most: number) => { const found = keepable(table, taken).filter(item => item.likely).slice(0, most); return found.length ? { props: Object.fromEntries(found.map(item => [item.key, item.column])) } : {}; };

/* What happened */

const CREATED = "created_at created created_on date_created creation_date created_date created_time create_time inserted_at date_joined joined_at registered_at occurred_at happened_at event_time timestamp ts logged_at recorded_at submitted_at placed_at sent_at received_at started_at start_time time date at audited_at action_time observed_at".split(" ");
const HAPPENED = "occurred_at happened_at event_time event_at timestamp ts time at logged_at recorded_at completed_at".split(" ");
const CHANGED = "updated_at updated updated_on date_updated modified_at modified modified_on date_modified last_modified last_modified_at changed_at last_updated last_updated_at update_time observed_at".split(" ");
/** Tables that are about the machinery, or that hold what nobody should follow. */
const MACHINERY = /^(django|ar|laravel|telescope|pulse|oban|flyway|alembic|goose|knex|sequelize|typeorm|prisma|directus|strapi|payload)_|(^|_)(migrations?|schema|sessions?|tokens?|keys?|secrets?|credentials?|passwords?|verifications?|otps?|mfa|factors?|webhooks?|jobs?|queues?|outbox|cache|locks?|leases?|cron|limits?|idempotency|embeddings?|chunks?|vectors?|translations?|permissions?|roles?|polic(?:y|ies)|configs?|configurations?|settings?|preferences?|flags?|backups?|temp|tmp|snapshots?|cursors?|checkpoints?|devices?|items?|lines?|versions?|revisions?|stats?|metrics?|aggregates?|rollups?|daily|hourly|notifications?|errors?|attachments?|tags?|labels?|templates?|counters?|sequences?|attribution|mappings?|links?|failed|deliver(?:y|ies)|sync|syncs|states?|histor(?:y|ies)|archives?|deleted|old|copy|staging)$/;
const LOG = /(^|_)(activity|activities|audit|audits|events?|logs?|tracking|actions?|lifecycle|milestones?|steps?|progress|done)(_|$)/;
export const NAMED_BY = "event_name event action activity activity_type event_type step milestone name type kind".split(" ");
export const isLog = (table: string) => LOG.test(base(table)) && !/(^|_)(webhook|http|request|error|email|stripe|cron|job|system|admin)s?(_|$)/.test(base(table));
/** How people say that one of these was added. */
const ADDED: Record<string, string> = { message: "sent", email: "sent", sms: "sent", invitation: "sent", invite: "sent", file: "uploaded", upload: "uploaded", document: "uploaded", comment: "added", member: "added", membership: "added", user: "added", profile: "added", order: "placed", payment: "received", charge: "received", subscription: "started", trial: "started", conversation: "started", chat: "started", visit: "started", report: "created", purchase: "made", booking: "made", reservation: "made", review: "left", call: "started", login: "made" };
const DONE = "activated onboarded completed finished verified paid cancelled canceled accepted confirmed approved rejected declined launched converted churned refunded shipped delivered fulfilled answered closed published signed connected resolved attended won lost redeemed upgraded downgraded paused resumed started ended submitted opened clicked".split(" ");

/** "cancelled_at" on a booking is a moment of its own. "expires_at" is a plan and "last_seen_at" keeps moving. */
function doneBy(column: Column): string | undefined {
  const name = snake(column.name).replace(/_(at|on|date|time)$/, "");
  if (!isTime(column) || name === snake(column.name) || /^(last|next|first|expected|estimated|scheduled|planned|expires?|valid|period|current|due|updated|deleted|archived|synced|read|seen|locked|processed)(_|$)|_(ends?|starts?|until|expires?|due|deadline|reminder)$|^(went|go)_?$/.test(name)) return undefined;
  return DONE.some(word => name === word || name.endsWith(`_${word}`)) || /^(went_live|live|gone_live)$/.test(name) ? name : undefined;
}

const AMOUNT = "amount_paid paid_amount amount_total total_amount amount amount_cents amount_in_cents total_cents total_in_cents total_price total grand_total net_amount gross_amount price price_cents amount_ore total_ore amount_minor sum value_cents".split(" ");
const MONEY = /(^|_)(invoice|payment|charge|order|purchase|receipt|sale|transaction|refund|payout|donation)$/;
const PAID = ["paid", "succeeded", "success", "successful", "completed", "complete", "captured", "settled", "fulfilled"];

function moneyIn(table: Table, currency: string): EventStream["revenue"] | undefined {
  if (!MONEY.test(singular(base(table.name))) || /refund|payout/.test(base(table.name))) return undefined;
  const amount = by(table, AMOUNT, isNumber) ?? table.columns.find(column => isNumber(column) && /^(amount|total|price)_[a-z]{3}$/.test(snake(column.name)));
  return amount && moneyFrom(table, amount, currency);
}
/** The amount in a column, and whether it is written in cents. Whole numbers next to a Stripe id, or named the way Stripe does, are. */
export function moneyFrom(table: Table, amount: Column, currency: string): NonNullable<EventStream["revenue"]> {
  const name = snake(amount.name), own = by(table, ["currency", "currency_code"], isText), named = name.match(/^(?:amount|total|price)_([a-z]{3})$/)?.[1]?.toUpperCase();
  const cents = /cents|_ore$|minor|pence/.test(name) || (/^(smallint|integer|bigint)/.test(amount.type) && (/^amount_(paid|total|due)$/.test(name) || table.columns.some(column => snake(column.name).startsWith("stripe_"))));
  return { amount: amount.name, currency: own ? { column: own.name } : named && !/ORE|NET|SUM|ALL|DUE|TAX/.test(named) ? named : currency, ...(cents ? { divide_by: 100 } : {}) };
}

export interface Suggested<T> { stream: T; on: boolean; rows: number | null; /** Why it is off, when that is not plain. */ note?: "sent" | "logged" | "stripe" | "unsure" | "empty" | "large" }
export interface Suggestion { table: string | null; accounts: Suggested<AccountStream>[]; events: Suggested<EventStream>[] }
export interface Site { signup: string; currency: string; /** Event names that already arrive in another way. */ sent: string[]; stripe: boolean }

const MOST_ON = 14, LARGE = 5_000_000;
/** An audit trail that only says that a row changed is not about what people do. */
const CHANGES = /^(create|created|update|updated|delete|deleted|destroy|insert|inserted|read|select|remove|truncate)$/i;

/** The changes since last time are found by a date. Without an index that is a full read, which a small table can take. */
function cursorOf(table: Table, time?: Column): Column | undefined {
  const changed = by(table, CHANGED, isTime), large = (table.rows ?? 0) > 100_000;
  return changed && (!large || changed.indexed || !time?.indexed) ? changed : time;
}
const one = (key: string[]) => (key.length === 1 ? key[0] : key);

/** Who a row is about: the customer, straight or through other tables, and the person. */
interface Reach { /** The column that names the customer in the table itself. */ owner?: Column; /** The column that names the person. */ member?: Column; link: Pick<EventStream, "account" | "through" | "user"> }

/** Finds that for every table, with what stays the same between them looked up once. */
function reaching(tables: Table[], customers: Table) {
  const people = isPeople(customers), users = people ? undefined : customerTables(tables).find(isPeople), names = people ? USER_IDS.concat("customer_id") : ORG_IDS;
  const named = new Map(tables.map(table => [table.name, table])), direct = new Map<Table, Column | undefined>();
  const ownerOf = (table: Table) => { if (!direct.has(table)) direct.set(table, table === customers ? table.columns.find(column => column.name === table.key?.[0]) : columnFor(table, customers, names)); return direct.get(table); };
  /** Where the ids of other things in this table lead, by foreign key or by name. */
  const links = (table: Table) => table.columns.flatMap(column => {
    const ref = table.refs.find(item => item.column === column.name), word = snake(column.name).replace(/_id$/, "");
    const to = ref ? named.get(ref.table) : word !== snake(column.name) ? tables.find(other => other !== table && other.key?.length === 1 && singular(base(other.name)) === word && other.columns.find(item => item.name === other.key![0])?.type === column.type) : undefined;
    const id = ref?.to ?? to?.key?.[0];
    return to && to !== table && id && (to.unique.includes(id) || one(to.key ?? []) === id) ? [{ column, to, id }] : [];
  });
  const memberOf = (table: Table) => (people ? undefined : table === users ? table.columns.find(column => column.name === table.key?.[0]) : columnFor(table, users, USER_IDS));
  /** Often a person belongs to a customer through a table of its own, such as memberships. It is asked for every row, so it has to be quick. */
  const bridge = users && !ownerOf(users) ? tables.flatMap(table => {
    const owner = table === customers || table === users ? undefined : ownerOf(table), member = owner && memberOf(table);
    if (!owner || !member || owner === member || !(member.indexed || (table.rows ?? Infinity) < 2000)) return [];
    const pair = table.key?.length === 2 && table.key.includes(owner.name) && table.key.includes(member.name), said = /^(membership|member|seat|user|role)$/.test(last(singular(base(table.name))));
    return pair || said ? [{ sure: Number(pair) + Number(said), hop: { table: table.name, id: member.name, account: owner.name } }] : [];
  }).sort((a, b) => b.sure - a.sure)[0]?.hop : undefined;
  const lead = (table: Table, deep: number): { column: Column; through: Hop[] } | undefined => {
    // What the thing belongs to says more than who touched it, so people come last.
    const next = links(table).sort((a, b) => Number(isPeople(a.to)) - Number(isPeople(b.to)));
    for (const { column, to, id } of next) { const owner = ownerOf(to); if (owner && to !== customers) return { column, through: [{ table: to.name, id, account: owner.name }] }; }
    if (deep > 1) for (const { column, to, id } of next) { const on = lead(to, deep - 1); if (on) return { column, through: [{ table: to.name, id, account: on.column.name }, ...on.through] }; }
    if (bridge) for (const { column, to, id } of next) { const member = to !== users && memberOf(to); if (member) return { column, through: [{ table: to.name, id, account: member.name }, bridge] }; }
  };
  return (table: Table): Reach | undefined => {
    const owner = ownerOf(table), member = memberOf(table), way = owner ? undefined : bridge && member && table === users ? { column: member, through: [bridge] } : lead(table, 2) ?? (bridge && member ? { column: member, through: [bridge] } : undefined);
    if (!owner && !way && !member) return undefined;
    return { owner, member, link: { ...(owner ? { account: owner.name } : way ? { account: way.column.name, through: way.through } : {}), ...(member && member !== owner ? { user: member.name } : {}) } };
  };
}

export function suggest(tables: Table[], site: Site, chosen?: string): Suggestion {
  const picked = chosen === undefined ? undefined : tableOf(tables, chosen), customers = picked?.key ? picked : customerTables(tables)[0];
  if (!customers) return { table: null, accounts: [], events: [] };
  const reach = reaching(tables, customers), accounts: Suggested<AccountStream>[] = [], events: Suggested<EventStream>[] = [], used = new Set<string>();
  const unique = (name: string) => { let free = name; for (let i = 2; used.has(free); i++) free = `${name}_${i}`; used.add(free); return free; };
  const id = one(customers.key!), account = customers.key![0], started = by(customers, CREATED, isTime);
  const written = new Set(tables.filter(table => table !== customers && isLog(table.name)).flatMap(table => by(table, NAMED_BY, isText)?.values ?? []));
  const add = (stream: Omit<EventStream, "name" | "table" | "id">, table: Table, name: string, on: boolean, note?: Suggested<EventStream>["note"]) => {
    const event = typeof stream.event === "string" ? stream.event : "", twice = site.sent.includes(event) ? "sent" : written.has(event) ? "logged" : undefined;
    // In a product without a single customer yet, every table is empty, and that says nothing about any of them.
    const why = twice ?? note ?? (table.rows === 0 && customers.rows !== 0 ? "empty" : (table.rows ?? 0) > LARGE ? "large" : undefined);
    events.push({ stream: { name: unique(name), table: table.name, id: one(table.key!), ...stream }, rows: table.rows, on: on && !why, ...(why ? { note: why } : {}) });
  };
  /** A date that is filled in once, when something happens. */
  const moment = (table: Table, column: Column, event: string, link: Reach["link"], on: boolean, extra: Partial<EventStream> = {}) =>
    add({ cursor: cursorOf(table, column)!.name, time: column.name, event, ...link, where: [{ column: column.name, op: "not_null" }], ...extra }, table, `${base(table.name)}_${snake(column.name)}`, on);

  /* The customers themselves, and the moments written on them */
  /** Two tables can both have a "plan". Kept under one name, it would say whatever was read last. */
  const given = new Set<string>(), apart = (props: Record<string, string> | undefined, word: string) => { const own = Object.entries(props ?? {}).map(([key, column]): [string, string] => [given.has(key) ? `${word}_${key}` : key, column]); own.forEach(([key]) => given.add(key)); return own.length ? { props: Object.fromEntries(own) } : {}; };
  const demo = customers.columns.find(column => column.type === "boolean" && /^(is_)?(demo|test|internal|sandbox|fake|staff)(_account|_org|_organization|_user)?$/.test(snake(column.name)));
  const sorted = customers.columns.find(column => /^(kind|type|environment)$/.test(snake(column.name)) && column.values?.some(value => /^(demo|test|internal|sandbox)$/i.test(value)));
  const away = demo ? [{ column: demo.name, op: "eq" as const, value: true }] : sorted ? [{ column: sorted.name, op: "in" as const, value: sorted.values!.filter(value => /^(demo|test|internal|sandbox)$/i.test(value)) }] : undefined;
  const changed = by(customers, CHANGED, isTime);
  accounts.push({ on: true, rows: customers.rows, stream: { name: unique(base(customers.name)), table: customers.name, id, account, ...(started ? { created_at: started.name } : {}), ...(changed ? { cursor: changed.name } : {}), ...apart(keep(customers, [account, demo?.name], 8).props, ""), ...(away ? { exclude_when: away } : {}), ...cameFrom(customers) } });
  if (started) add({ cursor: started.name, time: started.name, event: site.signup, account }, customers, `${base(customers.name)}_created`, true);
  for (const column of customers.columns) { const done = doneBy(column); if (done) moment(customers, column, done, { account }, true); }

  /* Everything that leads to a customer */
  const found: { rank: number; run: () => void }[] = [], later = (rank: number, run: () => void) => { found.push({ rank, run }); };
  for (const table of tables) {
    const way = table === customers || !table.key || isSignIn(table) ? undefined : reach(table);
    if (!way) continue;
    const { owner, member, link } = way, taken = [link.account, link.user, owner?.name, member?.name];
    const name = base(table.name), word = singular(name).replace(/_(outcome|record|entry|result|log)$/, ""), short = last(word), time = by(table, CREATED, isTime), far = link.through ? 3.5 : 0;
    const once = !!owner && (table.unique.includes(owner.name) || (table.key!.length === 1 && table.key![0] === owner.name)), source = cameFrom(table), plans = /(^|_)(subscription|billing|plan)$/.test(word), props = keep(table, taken, 6);
    if (owner && !table.view && (source.attribution || ((plans || once) && props.props && Object.keys(props.props).some(key => /plan|tier|status|source|channel|interval/.test(key))))) {
      const moved = by(table, CHANGED, isTime);
      accounts.push({ on: table.rows !== 0 || customers.rows === 0, rows: table.rows, stream: { name: unique(name), table: table.name, id: one(table.key!), account: owner.name, ...(moved ? { cursor: moved.name } : {}), ...(plans || once ? apart(props.props, word) : {}), ...source } });
    }
    if (source.attribution) continue;

    // A table called "events" can hold concerts. Then every row has a name of its own.
    // Without a look at the rows, only a name such as "event_type" or loose details next to it tell the two apart.
    const plain = (column: Column) => !!column.values?.length || column.spread !== undefined || !/^(name|type|kind)$/.test(snake(column.name)) || table.columns.some(other => /^jsonb?$/.test(other.type));
    const logged = isLog(table.name) ? by(table, NAMED_BY, column => isText(column) && !(column.spread! > 60) && plain(column)) : undefined;
    if (logged) {
      const at = by(table, HAPPENED, isTime) ?? time, seen = by(table, ["observed_at", "inserted_at", "ingested_at"], isTime) ?? at;
      if (at && !(logged.values?.length && logged.values.every(value => CHANGES.test(value)))) later(far, () => add({ cursor: seen!.name, time: at.name, event: { column: logged.name }, ...link, ...keep(table, [logged.name, ...taken], 5) }, table, name, true));
      continue;
    }
    if (MACHINERY.test(name)) continue;

    const money = moneyIn(table, site.currency);
    if (money) {
      const paid = by(table, ["paid_at", "paid_on", "payment_date", "succeeded_at", "captured_at", "completed_at"], isTime), status = by(table, ["status", "state", "payment_status"], isText), good = status?.values?.filter(value => PAID.includes(value.toLowerCase())), at = paid ?? time;
      const event = /^(payment|charge|transaction|receipt)$/.test(short) ? "payment_received" : /^(sale|purchase|donation)$/.test(short) ? `${short}_made` : `${short}_paid`;
      const where = good?.length ? [{ column: status!.name, op: "in" as const, value: good }] : paid ? [{ column: paid.name, op: "not_null" as const }] : undefined;
      // An order that nobody has paid yet is not revenue. When only a status could tell, and what it says is not known, a person has to.
      const unsure = !where && !!status;
      if (at) later(1, () => add({ cursor: cursorOf(table, at)!.name, time: at.name, event, ...link, ...(where ? { where } : {}), ...keep(table, [...taken, money.amount, status?.name, typeof money.currency === "object" ? money.currency.column : undefined], 4), revenue: money }, table, `${name}_paid`, true, site.stripe ? "stripe" : unsure ? "unsure" : undefined));
      if (time && time !== at && /^(order|purchase|sale)$/.test(short)) later(5, () => add({ cursor: time.name, time: time.name, event: `${short}_${ADDED[short] ?? "created"}`, ...link }, table, name, true));
      for (const column of table.columns) { const done = column !== paid && column !== time && doneBy(column); if (done && done !== "paid") later(6, () => moment(table, column, `${short}_${done}`, link, true)); }
      continue;
    }

    const folk = PEOPLE.has(short) || short === "membership";
    // One row per customer is about the customer, and says nothing by being there. A plan that started does.
    if (time && (!once || plans)) later(folk ? -1 : Math.max(2, far), () => add({ cursor: cursorOf(table, time)!.name, time: time.name, event: `${folk && short !== "membership" ? short : word}_${ADDED[short] ?? "created"}`, ...link, ...props }, table, name, true));
    const trial = plans ? by(table, ["trial_ends_at", "trial_end", "trial_end_at", "trial_end_date", "trial_until"], isTime) : undefined, tried = trial && (by(table, ["trial_started_at", "trial_start", "trial_starts_at", "trial_start_date"], isTime) ?? time);
    if (tried) later(1.5, () => add({ cursor: cursorOf(table, tried)!.name, time: tried.name, event: "trial_started", ...link, where: [{ column: trial!.name, op: "not_null" }], ...props }, table, `${name}_trials`, true));
    for (const column of table.columns) {
      const done = column !== time && column !== tried && doneBy(column);
      if (done) later(Math.max(3, far + 1), () => moment(table, column, plans && done === "activated" ? "subscription_activated" : done.startsWith(`${short}_`) || done.startsWith("trial_") ? done : `${short}_${done}`, link, !folk, plans ? props : {}));
    }
  }
  found.sort((a, b) => a.rank - b.rank).forEach(item => item.run());
  let on = 0;
  for (const item of events) if (item.on && ++on > MOST_ON) item.on = false;
  return { table: customers.name, accounts, events };
}

/** Where a customer came from, when the product wrote it down itself. */
function cameFrom(table: Table): Pick<AccountStream, "attribution"> {
  const parts = { utm_source: ["utm_source"], utm_medium: ["utm_medium"], utm_campaign: ["utm_campaign"], referrer: ["referrer", "referer", "initial_referrer", "referrer_url", "http_referrer"], landing_path: ["landing_path", "landing_page", "landing_url", "first_page", "entry_page"] };
  const found = Object.entries(parts).flatMap(([key, names]) => { const column = by(table, names, isText); return column ? [[key, column.name]] : []; });
  return found.some(([key]) => key !== "landing_path") ? { attribution: Object.fromEntries(found) } : {};
}

/** The same line, but it happened when another column says so. */
export function atTime(stream: EventStream, table: Table, column: string): EventStream {
  const time = table.columns.find(item => item.name === column), only = (stream.where ?? []).filter(item => !(item.op === "not_null" && item.column === stream.time)), where = [...(time?.empty && !CREATED.includes(snake(column)) ? [{ column, op: "not_null" as const }] : []), ...only];
  return { ...stream, time: column, cursor: cursorOf(table, time)?.name ?? column, where: where.length ? where : undefined };
}
export const dateColumns = (table: Table) => table.columns.filter(column => column.allowed && isTime(column));
export const currencyColumns = (table: Table) => table.columns.filter(column => isText(column) && /(^|_)currency(_code)?$/.test(snake(column.name)));
/** Columns that say what kind of thing happened, so every row can have a name of its own. */
export const nameColumns = (table: Table) => table.columns.filter(column => isText(column) && (!!column.values?.length || NAMED_BY.includes(snake(column.name))));
/** Columns that could name a customer or a person. */
export const linkColumns = (table: Table) => table.columns.filter(column => /^(uuid|text|character varying|character|smallint|integer|bigint|citext)$/.test(column.type) && (table.refs.some(ref => ref.column === column.name) || /(^|_)(id|uuid|guid|key|slug)$/.test(snake(column.name)) || USER_IDS.includes(snake(column.name))));
/** Columns that a row can be picked by, first the ones that say what kind of row it is, and the ids last. */
export const testColumns = (table: Table) => {
  const rank = (column: Column) => (column.values?.length ? 0 : column.type === "boolean" ? 1 : table.key?.includes(column.name) || table.refs.some(ref => ref.column === column.name) || /(^|_)(id|uuid|guid)$/.test(snake(column.name)) ? 4 : isText(column) || isNumber(column) ? 2 : 3);
  return table.columns.filter(column => column.type === "boolean" || isTime(column) || isNumber(column) || isText(column) || /^uuid$/.test(column.type)).sort((a, b) => rank(a) - rank(b));
};
/** Numbers that could be money: anything but an id. */
export const amountColumns = (table: Table) => table.columns.filter(column => isNumber(column) && !NOTHING_IN_COMMON.test(snake(column.name)) && !/_id$/.test(snake(column.name)) && !table.key?.includes(column.name) && !table.refs.some(ref => ref.column === column.name));

/** A table picked by hand, or what it is missing. */
export type Followed = { stream: EventStream; rows: number | null } | { missing: "date" | "customer" | "key" };

/** Every other table as an event of its own, for when the suggestions left it out. */
export function followable(tables: Table[], customers: string | null, site: Site): Map<string, Followed> {
  const target = tables.find(item => item.name === customers);
  if (!target) return new Map();
  const reach = reaching(tables, target);
  return new Map(tables.map((table): [string, Followed] => {
    const time = by(table, CREATED, isTime) ?? table.columns.find(isTime), way = reach(table);
    if (!table.key) return [table.name, { missing: "key" }];
    if (!way) return [table.name, { missing: "customer" }];
    if (!time) return [table.name, { missing: "date" }];
    const word = singular(base(table.name)), money = moneyIn(table, site.currency);
    return [table.name, { rows: table.rows, stream: { name: base(table.name), table: table.name, id: one(table.key), cursor: cursorOf(table, time)!.name, time: time.name, event: `${word}_${ADDED[last(word)] ?? "created"}`, ...way.link, ...keep(table, [way.link.account, way.link.user, money?.amount], 6), ...(money ? { revenue: money } : {}) } }];
  }));
}

/** A name for a line that no other line has. Names keep the place in the sync, so a new line never takes the name of an old one. */
export function freeName(name: string, taken: Iterable<string>): string { const used = new Set(taken); let free = name; for (let i = 2; used.has(free); i++) free = `${name}_${i}`; return free; }

/** What is already read comes first and stays as it is. Proposals that say the same again are left out. */
export function merge(mapping: Mapping | undefined, suggestion: Suggestion, tables: Table[]): Suggestion {
  if (!mapping) return suggestion;
  const mine = mapping.accounts ?? [], events = mapping.events ?? [], names = new Set([...mine, ...events].map(stream => stream.name));
  const free = <T extends { name: string }>(stream: T): T => { const name = freeName(stream.name, names); names.add(name); return { ...stream, name }; };
  const sizes = new Map(tables.map(table => [table.name, table.rows])), rowsIn = (stream: { table: string }) => sizes.get(fullName(stream.table)) ?? null;
  const said = (stream: EventStream) => `${fullName(stream.table)} ${stream.time} ${typeof stream.event === "string" ? "" : stream.event.column}`, known = new Set(events.map(said));
  return {
    table: mine[0] ? fullName(mine[0].table) : suggestion.table,
    accounts: [...mine.map(stream => ({ stream, on: true, rows: rowsIn(stream) })), ...suggestion.accounts.filter(item => !mine.some(stream => fullName(stream.table) === item.stream.table)).map(item => ({ ...item, stream: free(item.stream), on: false }))],
    events: [...events.map(stream => ({ stream, on: true, rows: rowsIn(stream) })), ...suggestion.events.filter(item => !known.has(said(item.stream))).map(item => ({ ...item, stream: free(item.stream), on: false }))],
  };
}
