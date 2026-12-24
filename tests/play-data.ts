/** Who and what is in the service of `tests/play.ts`, and what one of its customers runs. It reads the settings that `play.ts` makes, so it is loaded after them. */
import pg from "pg";
import type { FakeBilling } from "./fake-billing.ts";
import { customer, FakeStripe, invoice, price, subscription } from "./fake-stripe.ts";
import { demo } from "../scripts/demo.ts";
import { invite } from "../lib/accounts/invitations.ts";
import { newMember } from "../lib/accounts/people.ts";
import { cancelPlan, refreshSubscription, startCheckout } from "../lib/billing/billing.ts";
import { setUpBilling } from "../lib/billing/setup.ts";
import { sql, tx } from "../lib/core/db.ts";
import { hashPassword, hmac } from "../lib/core/secret.ts";
import { connectStripe } from "../lib/stripe/connect.ts";
import { addSource } from "../lib/sync/change.ts";
import { parseMapping } from "../lib/sync/mapping.ts";
import { countUsage, sizeOf, written } from "../lib/usage/meter.ts";
import { closeWorkspace } from "../lib/workspace/close.ts";
import { standingOf, WORKSPACE, type WorkspaceRow } from "../lib/workspace/standing.ts";
import { makeWorkspace } from "../lib/workspace/workspaces.ts";

/** Everybody has this one, and so do the users of the customer's database. */
export const PASSWORD = "open-sesame";
interface Place { /** Its admin is admin@<key>.example.com, its viewer viewer@<key>.example.com, and its site <key>-site. */ key: string; name: string; about: string; /** Its age in days. */ age: number; sites?: number }
const PLACES: Place[] = [
  { key: "trial", name: "Trial", about: "In its trial, which ends in 10 days. Its database and its Stripe account are not connected yet, so it has no revenue.", age: 4 },
  { key: "last-days", name: "Last days", about: "In its trial, which ends the day after tomorrow.", age: 12 },
  { key: "active", name: "Active", about: "Pays for Growth by the month. Six people are in here, and the database and Stripe are connected.", age: 60 },
  { key: "two-sites", name: "Two sites", about: "Pays for Scale by the year. What its second site is connected to does not let it in any more. both@example.com is an admin here and a viewer in Active.", age: 60, sites: 2 },
  { key: "cancelled", name: "Cancelled", about: "Its plan is cancelled, and runs until the end of what was paid.", age: 60 },
  { key: "gift", name: "Gift", about: "Has Growth for free, for five more days.", age: 60 },
  { key: "over", name: "Over", about: "Pays for Starter, and has taken in far more than that this month.", age: 60 },
  { key: "full", name: "Full", about: "Pays for Starter. This month is full, so everything is turned away, and nothing is read from its database and from Stripe.", age: 60 },
  { key: "past-due", name: "Past due", about: "Growth, but the last payment did not come through.", age: 60 },
  { key: "ended", name: "Ended", about: "Its trial ended three days ago. The reports are locked, and events are still taken in.", age: 17 },
  { key: "stopped", name: "Stopped", about: "Its plan ended about three weeks ago. The reports are locked, and nothing is taken in.", age: 90 },
  { key: "new", name: "New", about: "The second workspace of somebody who had their trial before, so it waits for a plan.", age: 0, sites: 0 },
  { key: "suspended", name: "Suspended", about: "Suspended by the operator, whose note nobody else may ever see.", age: 30 },
  { key: "open", name: "Open", about: "From before there were plans, so without a limit and without an end.", age: 400 },
  { key: "no-site", name: "No site", about: "In its trial, and nobody has added a site yet.", age: 0, sites: 0 },
  { key: "closed", name: "Closed", about: "Deleted by its admin yesterday. For them it does not exist, and the operator can still bring it back.", age: 30 },
];
const DAY = 86_400_000, daysAgo = (days: number) => new Date(Date.now() - days * DAY);

/* What a customer runs: the database of a small product, and its account at Stripe. */

const HOME = new URL(process.env.DATABASE_URL!).pathname.slice(1), SHOP = `${HOME}_shop`, OWNER = `${HOME}_owner`, READER = `${HOME}_reader`, GONE = `${HOME}_gone`;
/** Users of Postgres belong to the whole server, so their names say which of these services they are for. */
export const USERS = [OWNER, READER, GONE], SHOP_HOST = "db.example.com", KEY = "rk_live_working1234567890", LOST_KEY = "rk_live_another1234567890";
const address = (user: string) => `postgres://${user}:${PASSWORD}@${SHOP_HOST}:5432/${SHOP}`;
/** What can be pasted into the pages where a database and a Stripe account are connected. */
export const CONNECT = { /** Can do nothing but read, so it is taken. */ reader: address(READER), /** Could change data, so the page gives SQL that makes another user. */ owner: address(OWNER), stripe: KEY };
export async function inShop<T>(work: (shop: pg.Client) => Promise<T>): Promise<T> {
  const shop = new pg.Client({ connectionString: Object.assign(new URL(process.env.DATABASE_URL!), { pathname: `/${SHOP}` }).href });
  await shop.connect();
  try { return await work(shop); } finally { await shop.end(); }
}
/** Runs SQL in the customer's database, as the customer would who got it from a page. The user in it gets the password that everybody has. */
export const asCustomer = (text: string) => inShop(async shop => {
  await shop.query(text.replaceAll("CHANGE_ME", PASSWORD));
  if ((await shop.query("select 1 from pg_roles where rolname = 'frondsight_reader'")).rowCount) await shop.query(`alter role frondsight_reader password '${PASSWORD}'`);
});

/** Six tables with what the made-up product did, taken from its reports. A customer of the demo has a number that Stripe never gives, so that no link leads there. In this shop's Stripe it is one that could be real, or nobody would be known by it. */
const makeShop = (from: string) => inShop(async shop => {
  await shop.query(`
    create table teams (id text primary key, name text not null, email text not null, plan text not null, country text, team_size text, stripe_customer_id text, created_at timestamptz not null, updated_at timestamptz not null);
    create table users (id text primary key, team_id text not null references teams, email text not null, created_at timestamptz not null);
    create table calls (id bigint primary key, team_id text not null references teams, outcome text not null, minutes int not null, answered_at timestamptz not null);
    create table bookings (id bigint primary key, team_id text not null references teams, created_at timestamptz not null);
    create table subscriptions (id text primary key, team_id text not null references teams, stripe_customer_id text not null, plan text not null, billing_interval text not null, price_cents int not null, status text not null,
      started_at timestamptz not null, trial_ends_at timestamptz, canceled_at timestamptz, ends_at timestamptz, ended_at timestamptz, updated_at timestamptz not null);
    create table payments (id text primary key, team_id text not null references teams, subscription_id text not null references subscriptions, plan text not null, amount_cents int not null, currency text not null, paid_at timestamptz not null);
    create index on teams (updated_at); create index on calls (answered_at); create index on bookings (created_at); create index on subscriptions (updated_at)`);
  const add = async (table: string, query: string) => { const [{ rows }] = await sql(`select coalesce(json_agg(x), '[]')::text as rows from (${query}) x`, [from]); await shop.query(`insert into ${table} select * from json_populate_recordset(null::${table}, $1)`, [rows]); };
  await add("teams", `select a.id, 'Restaurant ' || row_number() over (order by a.created_at) as name, 'hello' || row_number() over (order by a.created_at) || '@example.com' as email, a.props ->> 'plan' as plan, a.props ->> 'country' as country, a.props ->> 'team_size' as team_size,
    (select replace(min(s.customer_id), '-', '') from frondsight.subscriptions s where s.site_id = $1 and s.account_id = a.id) as stripe_customer_id, a.created_at, greatest(a.created_at, a.last_seen_at) as updated_at from frondsight.accounts a where a.site_id = $1`);
  await add("users", "select id, account_id as team_id, 'person' || row_number() over (order by first_seen_at) || '@example.com' as email, first_seen_at as created_at from frondsight.users where site_id = $1");
  await add("calls", "select row_number() over (order by ts, id) as id, account_id as team_id, props ->> 'outcome' as outcome, (props ->> 'minutes')::int as minutes, ts as answered_at from frondsight.events where site_id = $1 and name = 'call_answered'");
  await add("bookings", "select row_number() over (order by ts, id) as id, account_id as team_id, ts as created_at from frondsight.events where site_id = $1 and name = 'booking_created'");
  await add("subscriptions", `select id, account_id as team_id, replace(customer_id, '-', '') as stripe_customer_id, plan, props ->> 'interval' as billing_interval, round(monthly * case props ->> 'interval' when 'year' then 1200 else 100 end)::int as price_cents,
    case status when 'trial' then 'trialing' when 'late' then 'past_due' when 'ended' then 'canceled' else 'active' end as status, started_at, trial_ends_at, canceled_at, ends_at, ended_at, greatest(started_at, canceled_at, ended_at) as updated_at from frondsight.subscriptions where site_id = $1`);
  await add("payments", `select 'in_demo' || row_number() over (order by e.ts, e.id) as id, e.account_id as team_id, (select s.id from frondsight.subscriptions s where s.site_id = $1 and s.customer_id = e.props ->> 'customer' and s.started_at <= e.ts order by s.started_at desc limit 1) as subscription_id,
    e.props ->> 'plan' as plan, round(e.revenue * 100)::int as amount_cents, lower(e.currency) as currency, e.ts as paid_at from frondsight.events e where e.site_id = $1 and e.name = 'invoice_paid'`);
  await shop.query(`${USERS.map(user => `create role ${user} login password '${PASSWORD}';`).join(" ")} ${["teams", "users", "calls", "bookings", "subscriptions", "payments"].map(table => `alter table ${table} owner to ${OWNER};`).join(" ")} grant select on all tables in schema public to ${READER}, ${GONE}`);
});
/** The same company at Stripe: what it sells, who buys it, and every invoice so far. */
export const shopStripe = () => inShop(async shop => {
  const stripe = new FakeStripe(), euro = (object: any) => JSON.parse(JSON.stringify(object).replaceAll('"sek"', '"eur"')), prices = new Map<string, any>(), subs = new Map<string, any>(), customers = new Map<string, any>();
  const sold = (plan: string, interval: string, cents: number) => {
    const key = `${plan} ${interval} ${cents}`, product = `prod_${plan.toLowerCase()}`;
    if (!stripe.find(product)) stripe.add("/v1/products", { id: product, object: "product", active: true, created: 1_735_689_600, livemode: true, metadata: {}, name: plan });
    if (!prices.has(key)) prices.set(key, stripe.add("/v1/prices", euro(price(cents, { product, recurring: { interval } }))));
    return prices.get(key);
  };
  const seconds = (at: Date | null) => at && Math.floor(at.getTime() / 1000);
  for (const row of (await shop.query("select s.*, t.name, t.email from subscriptions s join teams t on t.id = s.team_id order by s.started_at, s.id")).rows) {
    const who = customers.get(row.stripe_customer_id) ?? stripe.add("/v1/customers", euro(customer(row.started_at, { account_id: row.team_id }, { id: row.stripe_customer_id, name: row.name, email: row.email })));
    customers.set(who.id, who);
    subs.set(row.id, stripe.add("/v1/subscriptions", euro(subscription(who, [[sold(row.plan, row.billing_interval, row.price_cents)]], row.started_at, { id: row.id, status: row.status, trial_start: row.trial_ends_at && seconds(row.started_at), trial_end: seconds(row.trial_ends_at), canceled_at: seconds(row.canceled_at), cancel_at: seconds(row.ends_at), ended_at: seconds(row.ended_at) }))));
  }
  for (const row of (await shop.query("select p.*, s.billing_interval from payments p join subscriptions s on s.id = p.subscription_id order by p.paid_at, p.id")).rows)
    stripe.add("/v1/invoices", euro(invoice(subs.get(row.subscription_id), [{ amount: row.amount_cents, from: row.paid_at, to: new Date(row.paid_at.getTime() + (row.billing_interval === "year" ? 365 : 30) * DAY).toISOString(), price: sold(row.plan, row.billing_interval, row.amount_cents) }], { id: row.id, paid_at: row.paid_at })));
  return stripe;
});
const READS = parseMapping({
  accounts: [{ name: "teams", table: "public.teams", id: "id", account: "id", created_at: "created_at", cursor: "updated_at", props: { plan: "plan", country: "country", team_size: "team_size" } }],
  events: [{ name: "calls", table: "public.calls", id: "id", cursor: "answered_at", time: "answered_at", event: "call_answered", account: "team_id", props: { minutes: "minutes", outcome: "outcome" } }, { name: "bookings", table: "public.bookings", id: "id", cursor: "created_at", time: "created_at", event: "booking_created", account: "team_id" }],
});

/* The service */

/** Fills an empty database. `open` starts what the customers connect to, once there is something in it. */
export async function fill(billing: FakeBilling, open: () => Promise<FakeStripe>): Promise<void> {
  const app = process.env.PUBLIC_URL;
  // The made-up product belongs to an install of one's own, which is what this one is for a moment.
  delete process.env.HOSTED;
  const { id: from } = await demo(), [{ workspace_id: home }] = await sql("select workspace_id from frondsight.sites where id = $1", [from]);
  process.env.HOSTED = "on";
  await makeShop(from);

  const password = await hashPassword(PASSWORD), ids: Record<string, string> = {}, change = (key: string, set: string, values: unknown[] = []) => sql(`update frondsight.workspaces set ${set} where id = $1`, [ids[key], ...values]);
  const person = async (email: string, workspace: string, role: "admin" | "viewer", since: Date) => {
    const { id } = (await sql("select id from frondsight.members where email = $1", [email]))[0] ?? await tx(db => newMember(db, email, password));
    await sql("insert into frondsight.workspace_members (workspace_id, member_id, role, created_at) values ($1, $2, $3, $4) on conflict do nothing", [workspace, id, role, since]);
  };
  for (const { key, name, age } of PLACES) {
    const email = `admin@${key}.example.com`, admin = (await tx(db => newMember(db, email, password))).id, since = daysAgo(age);
    const id = (ids[key] = await tx(db => makeWorkspace(db, { memberId: admin, email, party: { company: name, country: "Sweden", address: "Example Street 2, 111 22 Stockholm", number: "556000-0001", acceptedBy: email } })));
    await change(key, "created_at = $2::timestamptz, trial_ends_at = $2::timestamptz + interval '14 days'", [since]);
    await sql("update frondsight.workspace_members set created_at = $2 where workspace_id = $1", [id, since]); await sql("update frondsight.agreements set accepted_at = $2 where workspace_id = $1", [id, since]);
    await person(`viewer@${key}.example.com`, id, "viewer", since);
  }
  await person("both@example.com", ids["two-sites"], "admin", daysAgo(20)); await person("both@example.com", ids.active, "viewer", daysAgo(10));
  for (const [i, someone] of ["anna", "berit", "carl"].entries()) await person(`${someone}@example.com`, ids.active, i ? "viewer" : "admin", daysAgo(9 - i));

  // Each site gets a copy of what the made-up product has, with ids of its own. A new table comes along by itself, as long as it names its site.
  const columns = await sql<{ table: string; into: string; values: string }>(`select c.table_name as table, string_agg(quote_ident(c.column_name), ', ' order by c.ordinal_position) as into,
      string_agg(case when c.column_name = 'site_id' then '$1' when c.udt_name = 'uuid' then format('md5(%I::text || $1)::uuid', c.column_name) else quote_ident(c.column_name) end, ', ' order by c.ordinal_position) as values
    from information_schema.columns c join pg_class t on t.relname = c.table_name and t.relnamespace = 'frondsight'::regnamespace where c.table_schema = 'frondsight' and c.is_identity = 'NO' and coalesce(c.column_default, '') not like 'nextval%'
      and exists (select 1 from information_schema.columns s where s.table_schema = 'frondsight' and s.table_name = c.table_name and s.column_name = 'site_id') group by 1`), filled: typeof columns = [];
  for (const table of columns) if ((await sql(`select 1 from frondsight.${table.table} where site_id = $1 limit 1`, [from])).length) filled.push(table);
  /** What only a database and Stripe could tell. */
  const told: Record<string, string> = { events: " and source not in ('sync', 'stripe')", subscriptions: " and false", subscription_changes: " and false" }, connected = ["trial-site", "active-site", "full-site", "two-sites-site-2"];
  const site = (id: string, workspace: string, name: string, since: Date) => tx(async db => {
    await db.query("insert into frondsight.sites (id, workspace_id, name, hostnames, timezone, currency, account_label_prop, setup_hidden, own_accounts, retention_months, created_at) select $1, $2, $3, hostnames, timezone, currency, account_label_prop, setup_hidden, own_accounts, 24, $4 from frondsight.sites where id = $5", [id, workspace, name, since, from]);
    // So the order of the tables does not matter.
    await db.query("set local session_replication_role = replica");
    for (const { table, into, values } of filled) await db.query(`insert into frondsight.${table} (${into}) select ${values} from frondsight.${table} where site_id = $2${(connected.includes(id) && told[table]) || ""}`, [id, from]);
  }, { slow: true });
  const wanted = PLACES.flatMap(({ key, name, age, sites = 1 }) => Array.from({ length: sites }, (_, i) => () => site(i ? `${key}-site-${i + 1}` : `${key}-site`, ids[key], i ? `${name}, the second` : name, daysAgo(age))));
  await Promise.all([1, 2, 3].map(async () => { for (let next; (next = wanted.shift());) await next(); }));
  await sql("delete from frondsight.workspaces where id = $1", [home]);
  await sql(`insert into frondsight.usage (workspace_id, day, events, browser, bytes, browser_bytes) select s.workspace_id, (e.ts at time zone 'UTC')::date, count(*), count(*) filter (where e.source = 'browser'), sum(${sizeOf("events", "e")}), coalesce(sum(${sizeOf("events", "e")}) filter (where e.source = 'browser'), 0)
    from frondsight.events e join frondsight.sites s on s.id = e.site_id group by 1, 2`);

  // What was bought, in the order of its age, because time passes for everybody at once. Stripe only sends its news to an address on the internet, so there is one for as long as that is set up.
  process.env.PUBLIC_URL = "https://stats.example.com"; await setUpBilling(() => {}); process.env.PUBLIC_URL = app;
  const buy = async (key: string, plan: "starter" | "growth" | "scale", interval: "month" | "year" = "month") => billing.pay(await startCheckout(ids[key], plan, interval, `admin@${key}.example.com`));
  await buy("stopped", "starter"); await refreshSubscription(ids.stopped); await cancelPlan(ids.stopped); billing.pass(17);
  billing.card((await buy("past-due", "growth")).customer, "declined"); billing.pass(21);
  for (const key of ["active", "cancelled"]) await buy(key, "growth"); for (const key of ["over", "full"]) await buy(key, "starter"); await buy("two-sites", "scale", "year"); billing.pass(12);
  for (const key of ["stopped", "past-due", "active", "cancelled", "over", "full", "two-sites"]) await refreshSubscription(ids[key]);
  await cancelPlan(ids.cancelled); await sql("update frondsight.billing set past_due_since = $2 where workspace_id = $1", [ids["past-due"], daysAgo(3)]);

  // What some of them have connected. The app reads it as soon as it runs.
  const stripe = await open(), database = (user: string) => ({ name: "Our database", mapping: READS, place: { address: address(user) } });
  for (const id of ["active-site", "full-site"]) { await addSource(id, database(READER)); await connectStripe(id, KEY); }
  await addSource("two-sites-site-2", database(GONE)); await connectStripe("two-sites-site-2", LOST_KEY);
  await inShop(shop => shop.query(`alter role ${GONE} password 'another-one'`)); stripe.keys.delete(LOST_KEY);

  await change("stopped", "ended_at = $2", [daysAgo(20)]); await change("ended", "ended_at = $2", [daysAgo(3)]); await change("new", "trial_ends_at = created_at, ended_at = created_at"); await change("open", "trial_ends_at = null");
  await change("gift", "gift_plan = 'growth', gift_until = $2", [daysAgo(-5)]); await change("suspended", "suspended_at = $2, suspended_for = 'A note of the operator that no page and no mail may show'", [daysAgo(1)]);
  const now = new Date(), lately = [0, 1, 2].map(daysAgo).filter(day => day.getUTCMonth() === now.getUTCMonth());
  countUsage(ids.over, now, { events: 180_000, browser: 170_000, bytes: 45e6, browserBytes: 42e6 }); countUsage(ids.full, now, { events: 620_000, browser: 290_000, bytes: 155e6, browserBytes: 72e6 });
  for (const day of lately) { countUsage(ids.full, day, { refused: 4_321, slowed: 210 }); countUsage(ids.stopped, day, { refused: 1_234 }); }
  await written(true);
  await invite((await sql("select id from frondsight.members where email = 'admin@active.example.com'"))[0].id, ids.active, { email: "invited@example.com", role: "viewer", sites: null });
  await closeWorkspace(ids.closed, "admin@closed.example.com"); await change("closed", "closed_at = closed_at - interval '1 day', delete_after = delete_after - interval '1 day'");
}

/** How everything stands at this moment. */
export async function look() {
  const app = process.env.PUBLIC_URL, rows = await sql<WorkspaceRow>(WORKSPACE), sites = await sql("select id, workspace_id from frondsight.sites order by created_at, id"), people = await sql("select p.workspace_id, p.role, m.email from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id order by p.created_at, m.email");
  const described = rows.map(row => ({ row, at: PLACES.findIndex(place => place.name === row.name) })).sort((a, b) => (a.at + 100) % 100 - (b.at + 100) % 100 || +a.row.created_at - +b.row.created_at);
  return described.map(({ row, at }) => {
    const { state, plan } = standingOf(row, row, true), who = (role: string) => people.filter(person => person.workspace_id === row.id && person.role === role).map(person => person.email as string);
    return { name: row.name, about: PLACES[at]?.about ?? "Made since then.", state, plan, id: row.id, address: `${app}/workspace/${row.id}`, /** Its page at the made-up Stripe, once something was bought. */ payments: row.customer_id && `${process.env.BILLING_STRIPE_ADDRESS}/portal/${row.customer_id}?back=${encodeURIComponent(`${app}/workspace/${row.id}?tab=plan`)}`, sites: sites.filter(site => site.workspace_id === row.id).map(site => `${app}/${site.id}`), admins: who("admin"), viewers: who("viewer") };
  });
}
/** Whoever has this cookie is signed in. It has to look as `startSession` in lib/auth/session.ts makes it. */
export async function sessionOf(email: string): Promise<string | undefined> {
  const [member] = await sql("select id, session_epoch from frondsight.members where email = $1", [email]);
  if (!member) return undefined;
  const body = Buffer.from(JSON.stringify({ m: member.id, e: member.session_epoch, x: Date.now() + 30 * DAY })).toString("base64url");
  return `frondsight_session=${body}.${hmac(body, "session")}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`;
}
