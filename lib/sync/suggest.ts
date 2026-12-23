/**
 * Reads the names of tables and columns the way a colleague would, and proposes what to follow. It never decides: every
 * line can be switched off or changed before anything is copied. Runs in the browser too, so it only knows the catalog.
 */
import { LIFECYCLE } from "../ingest/lifecycle.ts";
import { namesPerson } from "../ingest/privacy.ts";
import type { Column, Table } from "./catalog.ts";
import { cameFrom, cursorOf, keep, moneyFrom, one } from "./columns.ts";
import { fullName, linesOf, type AccountStream, type EventStream, type Hop, type LeadStream, type Mapping, type SubscriptionStream } from "./mapping.ts";
import { base, by, CHANGED, CREATED, HAPPENED, isLog, isNumber, isText, isTime, last, NAMED_BY, ORG_IDS, singular, snake, tableOf, theirId, USER_IDS } from "./names.ts";
import { askedIn, asksFor, soldAgain, soldIn } from "./offers.ts";

/* Who the customers are */

const STRONG = new Set("organization organisation org tenant workspace company business team account".split(" "));
const MEDIUM = new Set("customer client merchant shop store venue restaurant clinic hotel salon studio school agency firm brand practice household".split(" "));
const PEOPLE = new Set("user profile member person subscriber player patient student".split(" "));
/** Sign-in libraries keep a table called "accounts" with the tokens of Google and GitHub, and one called "clients". */
const SIGN_IN = /^(provider|provider_id|provider_account_id|access_token|refresh_token|id_token|client_secret|redirect_uris?|password_hash)$/;

/** Who a payment or a subscription is at is called "provider" as well. */
const isSignIn = (table: Table) => !soldAgain(table) && !MONEY.test(singular(base(table.name))) && table.columns.some(column => SIGN_IN.test(snake(column.name)) && !PEOPLE.has(last(singular(base(table.name)))));
const isPeople = (table?: Table) => !!table && PEOPLE.has(last(singular(base(table.name))));

/** The tables that could hold the customers, the most likely one first. One without a score is only there to be picked by hand. */
function scoredTables(tables: Table[]): { table: Table; score: number; /** Its name says that it is about customers. */ named: boolean }[] {
  const seen = (table: Table) => tables.filter(other => other !== table && other.refs.some(ref => ref.table === table.name)).length;
  const scored = tables.filter(table => table.key && !isSignIn(table)).map(table => {
    const name = singular(base(table.name)), word = last(name), refs = seen(table), weight = STRONG.has(word) ? 100 : MEDIUM.has(word) ? 70 : PEOPLE.has(word) ? 45 : 0;
    // A longer name is more often about the customers than the customers themselves: "customer_team", "account_member".
    return { table, named: weight > 0, score: weight ? weight + (name === word ? 15 : 0) + Math.min(40, refs * 5) - (refs ? 0 : 35) - (table.view ? 20 : 0) - (table.rows === 0 ? 10 : 0) : Math.min(30, refs * 3) };
  });
  return scored.sort((a, b) => b.score - a.score);
}
export const customerTables = (tables: Table[]): Table[] => scoredTables(tables).map(item => item.table);
/** The most likely one, when there is any reason to think so. Something that other tables point at and that names a customer itself, such as a subscription, is not one. */
const likelyCustomers = (tables: Table[]) => scoredTables(tables).find(({ table, score, named }) => (named || (score > 0 && !table.columns.some(column => ORG_IDS.includes(snake(column.name))))) && !asksFor(table) && !soldAgain(table))?.table;

function columnFor(table: Table, target: Table | undefined, names: string[]): Column | undefined {
  const linked = target ? table.refs.filter(ref => ref.table === target.name).map(ref => ref.column) : [], word = target && singular(base(target.name));
  const order = [...(word ? [`${word}_id`, `${last(word)}_id`] : []), ...names];
  const pick = (columns: Column[]) => order.map(name => columns.find(column => snake(column.name) === name)).find(Boolean);
  const fits = table.columns.filter(column => /^(uuid|text|character varying|character|smallint|integer|bigint|citext)$/.test(column.type));
  return linked.length ? pick(fits.filter(column => linked.includes(column.name))) ?? fits.find(column => linked.includes(column.name)) : pick(fits);
}

/* What happened */

/** Tables that are about the machinery, or that hold what nobody should follow. */
const MACHINERY = /^(django|ar|laravel|telescope|pulse|oban|flyway|alembic|goose|knex|sequelize|typeorm|prisma|directus|strapi|payload)_|(^|_)(migrations?|schema|sessions?|tokens?|keys?|secrets?|credentials?|passwords?|verifications?|otps?|mfa|factors?|webhooks?|jobs?|queues?|outbox|cache|locks?|leases?|cron|limits?|idempotency|embeddings?|chunks?|vectors?|translations?|permissions?|roles?|polic(?:y|ies)|configs?|configurations?|settings?|preferences?|flags?|backups?|temp|tmp|snapshots?|cursors?|checkpoints?|devices?|items?|lines?|versions?|revisions?|stats?|metrics?|aggregates?|rollups?|daily|hourly|notifications?|errors?|attachments?|tags?|labels?|templates?|counters?|sequences?|attribution|mappings?|links?|failed|deliver(?:y|ies)|sync|syncs|states?|histor(?:y|ies)|archives?|deleted|old|copy|staging)$/;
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
/** Why a line is off, when that is not plain. */
export type Note = "sent" | "logged" | "told" | "stripe" | "unsure" | "prices" | "empty" | "large";
export interface Suggested<T> { stream: T; on: boolean; rows: number | null; note?: Note }
export interface Suggestion { table: string | null; accounts: Suggested<AccountStream>[]; subscriptions: Suggested<SubscriptionStream>[]; leads: Suggested<LeadStream>[]; events: Suggested<EventStream>[] }
export interface Site {
  signup: string; currency: string; /** Event names that already arrive in another way. */ sent: string[];
  /** Stripe or somebody else sends payments. Those that are connected with a key also tell what becomes of every subscription there. */
  stripe: boolean; keys?: string[];
}

/** What a subscription tells by itself, once a line reads it. */
export const toldBySubscription = (event: EventStream["event"]) => typeof event === "string" && ((LIFECYCLE as readonly string[]).includes(event) || event === "subscription_activated");

const MOST_ON = 14, LARGE = 5_000_000;
/** An audit trail that only says that a row changed is not about what people do. */
const CHANGES = /^(create|created|update|updated|delete|deleted|destroy|insert|inserted|read|select|remove|truncate)$/i;

/** Who a row is about: the customer, straight or through other tables, and the person. */
interface Reach { /** The column that names the customer in the table itself. */ owner?: Column; /** The column that names the person. */ member?: Column; link: Pick<EventStream, "account" | "through" | "user"> }

/**
 * Finds that for every table, with what stays the same between them looked up once. `ownerOf` only looks at the table itself.
 * The customers can live in another database, as they do for a billing system. Then only the name of a column tells whose a row is.
 */
function reaching(tables: Table[], customers?: Table): { ownerOf(table: Table): Column | undefined; reach(table: Table): Reach | undefined } {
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
  const reach = (table: Table): Reach | undefined => {
    const owner = ownerOf(table), member = memberOf(table), way = owner ? undefined : bridge && member && table === users ? { column: member, through: [bridge] } : lead(table, 2) ?? (bridge && member ? { column: member, through: [bridge] } : undefined);
    if (!owner && !way && !member) return undefined;
    return { owner, member, link: { ...(owner ? { account: owner.name } : way ? { account: way.column.name, through: way.through } : {}), ...(member && member !== owner ? { user: member.name } : {}) } };
  };
  return { ownerOf, reach };
}

/** A lead can name the customer it became. A table that cannot do without one holds the leads of your customers, and those are not yours. */
function becameIn(table: Table, ownerOf: (table: Table) => Column | undefined): Column | undefined | "theirs" {
  const became = ownerOf(table) ?? by(table, ORG_IDS.flatMap(name => [`converted_${name}`, `converted_to_${name}`]));
  return became && !became.empty ? "theirs" : became;
}

export function suggest(tables: Table[], site: Site, chosen?: string): Suggestion {
  const picked = chosen === undefined ? undefined : tableOf(tables, chosen), customers = picked?.key ? picked : likelyCustomers(tables), accounts: Suggested<AccountStream>[] = [], subscriptions: Suggested<SubscriptionStream>[] = [], leads: Suggested<LeadStream>[] = [], events: Suggested<EventStream>[] = [], used = new Set<string>();
  const unique = (name: string) => { const free = freeName(name, used); used.add(free); return free; }, { reach, ownerOf } = reaching(tables, customers);
  /** In a product without a single customer yet, every table is empty, and that says nothing about any of them. */
  const early = customers ? customers.rows === 0 : tables.every(table => !table.rows), isEmpty = (table: Table) => table.rows === 0 && !early;

  /* Those who raised a hand. They come from anywhere, so nothing has to lead to a customer */
  const asked = new Set<Table>();
  for (const table of tables) {
    if (table === customers || !table.key || !asksFor(table)) continue;
    const became = becameIn(table, ownerOf), line = became === "theirs" ? undefined : askedIn(table, became), empty = isEmpty(table);
    if (line) { asked.add(table); leads.push({ stream: { name: unique(base(table.name)), table: table.name, id: one(table.key), ...line }, rows: table.rows, on: !empty, ...(empty ? { note: "empty" } : {}) }); }
  }
  const written = new Set(tables.filter(table => table !== customers && isLog(table.name)).flatMap(table => by(table, NAMED_BY, isText)?.values ?? []));
  /** The tables whose subscriptions are read as what they are. Then they tell when one starts and ends, and nothing else has to. */
  const running = new Set<Table>();
  const add = (stream: Omit<EventStream, "name" | "table" | "id">, table: Table, name: string, on: boolean, note?: Note) => {
    const event = typeof stream.event === "string" ? stream.event : "", twice = running.has(table) && toldBySubscription(event) ? "told" : site.sent.includes(event) ? "sent" : written.has(event) ? "logged" : undefined;
    const why = twice ?? note ?? (isEmpty(table) ? "empty" : (table.rows ?? 0) > LARGE ? "large" : undefined);
    events.push({ stream: { name: unique(name), table: table.name, id: one(table.key!), ...stream }, rows: table.rows, on: on && !why, ...(why ? { note: why } : {}) });
  };
  /** A date that is filled in once, when something happens. */
  const moment = (table: Table, column: Column, event: string, link: Reach["link"], on: boolean, extra: Partial<EventStream> = {}) =>
    add({ cursor: cursorOf(table, column)!, time: column.name, event, ...link, where: [{ column: column.name, op: "not_null" }], ...extra }, table, `${base(table.name)}_${snake(column.name)}`, on);

  /* The customers themselves, and the moments written on them */
  /** Two tables can both have a "plan". Kept under one name, it would say whatever was read last. */
  const given = new Set<string>(), apart = (props: Record<string, string> | undefined, word: string) => { const own = Object.entries(props ?? {}).map(([key, column]): [string, string] => [given.has(key) ? `${word}_${key}` : key, column]); own.forEach(([key]) => given.add(key)); return own.length ? { props: Object.fromEntries(own) } : {}; };
  if (customers) {
    const id = one(customers.key!), account = customers.key![0], started = by(customers, CREATED, isTime);
    const demo = customers.columns.find(column => column.type === "boolean" && /^(is_)?(demo|test|internal|sandbox|fake|staff)(_account|_org|_organization|_user)?$/.test(snake(column.name)));
    const sorted = customers.columns.find(column => /^(kind|type|environment)$/.test(snake(column.name)) && column.values?.some(value => /^(demo|test|internal|sandbox)$/i.test(value)));
    const away = demo ? [{ column: demo.name, op: "eq" as const, value: true }] : sorted ? [{ column: sorted.name, op: "in" as const, value: sorted.values!.filter(value => /^(demo|test|internal|sandbox)$/i.test(value)) }] : undefined;
    // Laravel writes the customer at Stripe on the customer itself, as "stripe_id".
    const changed = cursorOf(customers), payer = theirId(customers, "customer", site.keys, true);
    accounts.push({ on: true, rows: customers.rows, stream: { name: unique(base(customers.name)), table: customers.name, id, account, ...(started ? { created_at: started.name } : {}), ...(changed ? { cursor: changed } : {}), ...(payer.column ? { stripe_customer: payer.column } : {}), ...apart(keep(customers, [account, demo?.name], 8).props, ""), ...(away ? { exclude_when: away } : {}), ...cameFrom(customers) } });
    for (const column of payer.more) accounts.push({ on: true, rows: customers.rows, stream: { name: unique(base(customers.name)), table: customers.name, id, account, ...(changed ? { cursor: changed } : {}), stripe_customer: column } });
    if (started) add({ cursor: started.name, time: started.name, event: site.signup, account }, customers, `${base(customers.name)}_created`, true);
    for (const column of customers.columns) { const done = doneBy(column); if (done) moment(customers, column, done, { account }, true); }
  }

  /* Everything that leads to a customer */
  const found: { rank: number; run: () => void }[] = [], later = (rank: number, run: () => void) => { found.push({ rank, run }); };
  for (const table of tables) {
    const way = table === customers || !table.key || isSignIn(table) || asked.has(table) ? undefined : reach(table);
    if (!way) continue;
    const { owner, member, link } = way, taken = [link.account, link.user, owner?.name, member?.name];
    const name = base(table.name), word = singular(name).replace(/_(outcome|record|entry|result|log)$/, ""), short = last(word), time = by(table, CREATED, isTime), far = link.through ? 3.5 : 0;
    const once = !!owner && (table.unique.includes(owner.name) || (table.key!.length === 1 && table.key![0] === owner.name)), source = cameFrom(table), plans = /(^|_)(subscription|billing|plan)$/.test(word), props = keep(table, taken, 6), pays = theirId(table, "customer", site.keys).column;
    const sold = soldAgain(table) ? soldIn(table, tables, link, site.currency, site.keys) : undefined;
    if (sold && (sold.priced || sold.stream.plan)) {
      const note = isEmpty(table) ? "empty" : !sold.priced ? "prices" : !sold.sure ? "unsure" : site.keys?.length && !sold.named ? "stripe" : undefined;
      subscriptions.push({ stream: { name: unique("recurring"), table: table.name, id: one(table.key!), ...sold.stream }, rows: table.rows, on: !note, ...(note ? { note } : {}) });
      if (!note) running.add(table);
    }
    // What is kept about a customer belongs to one, and the first of these lines is always the table with them.
    if (customers && owner && !table.view && (source.attribution || pays || ((plans || once) && props.props && Object.keys(props.props).some(key => /plan|tier|status|source|channel|interval/.test(key))))) {
      const moved = cursorOf(table);
      accounts.push({ on: !isEmpty(table), rows: table.rows, stream: { name: unique(name), table: table.name, id: one(table.key!), account: owner.name, ...(moved ? { cursor: moved } : {}), ...(pays ? { stripe_customer: pays } : {}), ...(plans || once ? apart(props.props, word) : {}), ...source } });
    }
    if (source.attribution) continue;

    // A table called "events" can hold concerts. Then every row has a name of its own.
    // Without a look at the rows, only a name such as "event_type" or loose details next to it tell the two apart.
    const plain = (column: Column) => !!column.values?.length || column.spread !== undefined || !/^(name|type|kind)$/.test(snake(column.name)) || table.columns.some(other => /^jsonb?$/.test(other.type));
    const logged = isLog(table.name) ? by(table, NAMED_BY, column => isText(column) && !(column.spread! > 60) && plain(column)) : undefined;
    if (logged) {
      const at = by(table, HAPPENED, isTime) ?? time, seen = by(table, ["observed_at", "inserted_at", "ingested_at"], isTime) ?? at;
      // What the subscriptions tell themselves would be there twice.
      if (at && !(logged.values?.length && logged.values.every(value => CHANGES.test(value)))) later(far, () => { const twice = running.size ? logged.values?.filter(toldBySubscription) ?? [] : []; add({ cursor: seen!.name, time: at.name, event: { column: logged.name }, ...link, ...(twice.length ? { where: [{ column: logged.name, op: "not_in" as const, value: twice }] } : {}), ...keep(table, [logged.name, ...taken], 5) }, table, name, true); });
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
      if (at) later(1, () => add({ cursor: cursorOf(table, at)!, time: at.name, event, ...link, ...(where ? { where } : {}), ...keep(table, [...taken, money.amount, status?.name, typeof money.currency === "object" ? money.currency.column : undefined], 4), revenue: money }, table, `${name}_paid`, true, site.stripe ? "stripe" : unsure ? "unsure" : undefined));
      if (time && time !== at && /^(order|purchase|sale)$/.test(short)) later(5, () => add({ cursor: time.name, time: time.name, event: `${short}_${ADDED[short] ?? "created"}`, ...link }, table, name, true));
      for (const column of table.columns) { const done = column !== paid && column !== time && doneBy(column); if (done && done !== "paid") later(6, () => moment(table, column, `${short}_${done}`, link, true)); }
      continue;
    }

    const folk = PEOPLE.has(short) || short === "membership";
    // One row per customer is about the customer, and says nothing by being there. A plan that started does.
    if (time && (!once || plans)) later(folk ? -1 : Math.max(2, far), () => add({ cursor: cursorOf(table, time)!, time: time.name, event: `${folk && short !== "membership" ? short : word}_${ADDED[short] ?? "created"}`, ...link, ...props }, table, name, true));
    const trial = plans ? by(table, ["trial_ends_at", "trial_end", "trial_end_at", "trial_end_date", "trial_until"], isTime) : undefined, tried = trial && (by(table, ["trial_started_at", "trial_start", "trial_starts_at", "trial_start_date"], isTime) ?? time);
    if (tried) later(1.5, () => add({ cursor: cursorOf(table, tried)!, time: tried.name, event: "trial_started", ...link, where: [{ column: trial!.name, op: "not_null" }], ...props }, table, `${name}_trials`, true));
    for (const column of table.columns) {
      const done = column !== time && column !== tried && doneBy(column);
      if (done) later(Math.max(3, far + 1), () => moment(table, column, plans && done === "activated" ? "subscription_activated" : done.startsWith(`${short}_`) || done.startsWith("trial_") ? done : `${short}_${done}`, link, !folk, plans ? props : {}));
    }
  }
  found.sort((a, b) => a.rank - b.rank).forEach(item => item.run());
  let on = 0;
  for (const item of events) if (item.on && ++on > MOST_ON) item.on = false;
  return { table: customers?.name ?? null, accounts, subscriptions, leads, events };
}

/** The same line, but it happened when another column says so. */
export function atTime(stream: EventStream, table: Table, column: string): EventStream {
  const time = table.columns.find(item => item.name === column), only = (stream.where ?? []).filter(item => !(item.op === "not_null" && item.column === stream.time)), where = [...(time?.empty && !CREATED.includes(snake(column)) ? [{ column, op: "not_null" as const }] : []), ...only];
  return { ...stream, time: column, cursor: cursorOf(table, time) ?? column, where: where.length ? where : undefined };
}
/** A table picked by hand, or what it is missing. */
export type Followed<T> = { stream: T } | { missing: "date" | "customer" | "key" };
export interface Followable { table: Table; event: Followed<EventStream>; subscription: Followed<SubscriptionStream>; lead: Followed<LeadStream> }

/** Every table as a line of each kind, for when the suggestions left it out. */
export function followable(tables: Table[], customers: string | null, site: Site): Followable[] {
  const { reach, ownerOf } = reaching(tables, tables.find(item => item.name === customers));
  return tables.map(table => {
    const time = by(table, CREATED, isTime) ?? table.columns.find(isTime), way = reach(table), missing = (needed: unknown) => ({ missing: !table.key ? "key" : !needed ? "customer" : "date" } as const);
    if (!table.key || !time) return { table, event: missing(way), subscription: missing(way?.link.account), lead: missing(true) };
    const named = { name: base(table.name), table: table.name, id: one(table.key) }, word = singular(named.name), money = moneyIn(table, site.currency), sold = way && soldIn(table, tables, way.link, site.currency, site.keys), became = becameIn(table, ownerOf);
    return {
      table, lead: { stream: { ...named, ...askedIn(table, became === "theirs" ? ownerOf(table) : became)! } }, subscription: sold ? { stream: { ...named, name: "recurring", ...sold.stream } } : missing(way?.link.account),
      event: way ? { stream: { ...named, cursor: cursorOf(table, time)!, time: time.name, event: `${word}_${ADDED[last(word)] ?? "created"}`, ...way.link, ...keep(table, [way.link.account, way.link.user, money?.amount], 6), ...(money ? { revenue: money } : {}) } } : missing(way),
    };
  });
}

/** A name for a line that no other line has. Names keep the place in the sync, so a new line never takes the name of an old one. */
export function freeName(name: string, taken: Iterable<string>): string { const used = new Set(taken); let free = name; for (let i = 2; used.has(free); i++) free = `${name}_${i}`; return free; }

/** What is already read comes first and stays as it is. Proposals that say the same again are left out. */
export function merge(mapping: Mapping | undefined, suggestion: Suggestion, tables: Table[]): Suggestion {
  if (!mapping) return suggestion;
  /** Except for a line that finds its changes by a date alone that can be empty: the rows without one were never read. */
  const mended = <T extends { table: string; cursor?: string | string[]; time?: string }>(stream: T): T => {
    const table = tableOf(tables, stream.table), changed = table && by(table, CHANGED, isTime);
    return changed?.empty && changed.name === stream.cursor && stream.cursor !== stream.time ? { ...stream, cursor: cursorOf(table!, table!.columns.find(column => column.name === stream.time)) } : stream;
  };
  const names = new Set(linesOf(mapping).map(line => line.stream.name)), sizes = new Map(tables.map(table => [table.name, table.rows]));
  const beside = <T extends { name: string; table: string }>(mine: T[] | undefined, proposed: Suggested<T>[], said: (stream: T) => string = stream => fullName(stream.table)): Suggested<T>[] => {
    const known = new Set(mine?.map(said)), free = (stream: T): T => { const name = freeName(stream.name, names); names.add(name); return { ...stream, name }; };
    return [...(mine ?? []).map(mended).map(stream => ({ stream, on: true, rows: sizes.get(fullName(stream.table)) ?? null })), ...proposed.filter(item => !known.has(said(item.stream))).map(({ note, ...item }) => ({ ...item, stream: free(item.stream), on: false, ...(note && note !== "told" ? { note } : {}) }))];
  };
  return {
    table: mapping.accounts?.[0] ? fullName(mapping.accounts[0].table) : suggestion.table, accounts: beside(mapping.accounts, suggestion.accounts), subscriptions: beside(mapping.subscriptions, suggestion.subscriptions), leads: beside(mapping.leads, suggestion.leads),
    events: beside(mapping.events, suggestion.events, stream => `${fullName(stream.table)} ${stream.time} ${typeof stream.event === "string" ? "" : stream.event.column}`),
  };
}
