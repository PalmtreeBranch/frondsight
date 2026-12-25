import { OLD_KEYS, type Right, type Role } from "../lib/auth/roles.ts";
import { one, tx, type Queryable } from "../lib/core/db.ts";
import { DEMO, DEMO_HOME } from "../lib/demo/open.ts";
import { several } from "../lib/format.ts";
import { SEEN, SEEN_EVENTS, type Kind } from "../lib/ingest/erase.ts";
import { disconnectProvider } from "../lib/payments/connect.ts";
import { fromProvider } from "../lib/payments/names.ts";
import { disconnectStripe } from "../lib/stripe/connect.ts";
import { removeSource } from "../lib/sync/change.ts";
import { does } from "../lib/workspace/beyond.ts";
import { removeClosed } from "../lib/workspace/close.ts";

/**
 * After a restore to an earlier moment, everything that was taken away since is back: erased people, deleted workspaces,
 * colleagues who were removed, passwords that were stolen. `export` writes down what the newest moment knows about that, and
 * `apply` takes it away from the restored one, before anybody is let in again.
 */

type Say = (line: string) => void;
/**
 * What goes along. `since` names the column of tables where only the latest rows matter. Of the others all rows go along,
 * because a place or a key that was taken away leaves nothing behind but that it is missing.
 */
export const PARTS = {
  removed: { table: "removed", columns: "kind, id, at", since: "at" },
  erased: { table: "erased", columns: "site_id, kind, hash, erased_at", since: "erased_at" },
  notices: { table: "notices", columns: "workspace_id, kind, period, sent_at", since: "sent_at" },
  workspaces: { table: "workspaces", columns: "id, name, trial_ends_at, gift_plan, gift_until, lifted_until, suspended_at, suspended_for, ended_at, closed_at, delete_after, owner_id, self_lifted_at" },
  billing: { table: "billing", columns: "workspace_id, customer_id, subscription_id, checkout_id, plan, interval, events, status, period_end, cancel_at, past_due_since" },
  sites: { table: "sites", columns: "id, workspace_id, name, closed_at, delete_after" },
  members: { table: "members", columns: "id, email, password_hash, session_epoch" },
  places: { table: "workspace_members", columns: "workspace_id, member_id, role, only_sites" },
  keys: { table: "api_keys", columns: "id, hash, old_hash, old_until, expires_at, sites, rights, created_by" },
  apps: { table: "oauth_grants", columns: "id, code_hash, code_expires_at, access_hash, access_expires_at, refresh_hash, refresh_expires_at, old_refresh_hash, turn, turned_at, used, sites, rights" },
  invitations: { table: "invitations", columns: "id, role, only_sites, opens" },
  links: { table: "mail_links", columns: "id" },
  sources: { table: "sources", columns: "id, enabled" },
  former: { table: "former_sources", columns: "id, site_id, url_env, place_hash, mapping" },
  stripe: { table: "stripe_connections", columns: "site_id" },
  // Whatever else somebody can end, narrow or renew. An old address or secret must not work again either.
  shares: { table: "shares", columns: "id, shows, settings, password_hash, expires_at, created_by" },
  hooks: { table: "hooks", columns: "id, url_enc, secret_enc, enabled, created_by" },
  devices: { table: "push_devices", columns: "id" },
  mornings: { table: "mornings", columns: "member_id" },
  logins: { table: "member_logins", columns: "provider, subject, member_id" },
  streams: { table: "note_sources", columns: "id, secret_enc, enabled, created_by" },
  payments: { table: "payment_connections", columns: "id, key_enc, key_end, key_until, secret_enc" },
  outside: { table: "outside", columns: "site_id, service, kind, secret_enc, key_until" },
  addresses: { table: "site_names", columns: "site_id, name, gone_at" },
  // Whoever wants no more mails has to be left alone. These come back in, and none goes.
  stops: { table: "mail_stops", columns: "site_id, kind, address_hash, at" },
} satisfies Record<string, { table: string; columns: string; since?: string }>;
const names = Object.keys(PARTS) as (keyof typeof PARTS)[], partOf = (name: keyof typeof PARTS): { table: string; columns: string; since?: string } => PARTS[name];

/** A moment as people write it, in UTC unless it says otherwise. */
export function moment(text: string): Date {
  const [, day, time = "00:00", sign = "+", hours = "00", minutes = "00"] = /^(\d{4}-\d\d-\d\d)(?:[T ]+(\d\d:\d\d(?::\d\d(?:\.\d+)?)?))?\s*(?:Z|UTC|([+-])(\d\d):?(\d\d)?)?$/i.exec(text.trim()) ?? [];
  const at = new Date(`${day}T${time}${sign}${hours}:${minutes}`);
  // The 31st of February would quietly be a day in March.
  if (Number.isNaN(+at) || new Date(`${day}T00:00Z`).toISOString().slice(0, 10) !== day) throw new Error("Write the moment like this, in UTC: \"2026-12-20 14:00\"");
  return at;
}
const DAY = 86_400_000;
const written = (at: Date) => `${at.toISOString().slice(0, 19).replace("T", " ")} UTC`;

/** The latest trace of anything in this database. The first line is there on every service that runs. */
const LATEST = `select greatest((select max(until) from frondsight.leases where name like 'round:%'), (select received_at from frondsight.events order by id desc limit 1), (select max(at) from frondsight.removed), (select max(erased_at) from frondsight.erased),
  (select max(created_at) from frondsight.workspaces), (select max(created_at) from frondsight.workspace_members), (select max(noted_at) from frondsight.operator_notes), (select max(sent_at) from frondsight.notices)) as at`;

/** Prints one line of JSON. It holds addresses and the hashes of passwords, so it is as secret as the database. */
export async function exportRemovals(since: string, out: Say, note: Say): Promise<void> {
  const from = moment(since), latest = (await one<{ at: Date | null }>(LATEST))?.at;
  if (!latest || latest <= from) throw new Error(`Nothing in this database is newer than ${written(from)}. Run this on the newest moment, and not on the one that was restored.`);
  // Something can be written down with an earlier time than the one at which it counted, so the last day before goes along.
  const list = names.map(name => { const { table, columns, since } = partOf(name); return `'${name}', (select coalesce(json_agg(t), '[]') from (select ${columns} from frondsight.${table}${since ? ` where ${since} >= $1::timestamptz - interval '1 day'` : ""}) t)`; });
  out(await tx(async db => (await db.query(`select json_build_object('frondsight', 'removals', 'since', $1::timestamptz, 'until', $2::timestamptz, ${list.join(", ")})::text as file`, [from, latest])).rows[0].file as string, { slow: true }));
  note(`Everything that was taken away between ${written(from)} and ${written(latest)}. The file is as secret as the database: delete it once it was applied.`);
}

/** Where ids of a customer's customers stand. What is found by its mark in `erased` goes from every one of them. */
export const HOLDS: { kind: Kind; table: string; id: string; only?: string; /** The row stays, and only what leads to a visit goes. */ tie?: true }[] = [
  ...["events", "sessions", "leads", "users", "stripe_customers", "subscriptions", "alert_firings", "sent"].map(table => ({ kind: "account" as const, table, id: "account_id" })), { kind: "account", table: "accounts", id: "id" },
  ...["events", "sessions", "leads", "checkouts"].map(table => ({ kind: "user" as const, table, id: "user_id" })), { kind: "user", table: "users", id: "id" }, { kind: "user", table: "sent", id: "about->'ids'->>'user'" },
  { kind: "customer", table: "events", id: "props->>'customer'", only: "source not in ('browser', 'server', 'sync')" }, { kind: "customer", table: "stripe_customers", id: "customer_id" }, { kind: "customer", table: "subscriptions", id: "customer_id" }, { kind: "customer", table: "checkouts", id: "customer_id" },
  { kind: "lead", table: "leads", id: "id" },
  // A payment that somebody left out for good, and those of whoever was erased.
  { kind: "payment", table: "events", id: "dedupe_key", only: fromProvider("t") },
  { kind: "visitor", table: "events", id: "visitor_id", only: SEEN_EVENTS }, { kind: "visitor", table: "leads", id: "visitor_id", only: SEEN }, { kind: "visitor", table: "sessions", id: "visitor_id" }, { kind: "visitor", table: "sent", id: "about->'ids'->>'visitor'" },
  ...["events", "leads"].map(table => ({ kind: "visitor" as const, table, id: "visitor_id", tie: true as const })),
];

type Counts = [n: number, one: string, many?: string][];
interface Result { /** Taken away again, by what it is. */ gone: Counts; /** From the newest moment. */ taken: Counts; /** What the restored moment does not have, and what somebody has to look after. */ lost: string[]; sources: { id: string; site_id: string; forget: boolean }[]; stripe: string[]; providers: { site_id: string; provider: string }[]; delete: boolean }

async function work(db: Queryable, file: Record<string, unknown[]>, since: Date): Promise<Result> {
  const latest = (await db.query(LATEST)).rows[0].at as Date | null;
  if (latest && +latest < +since - DAY) throw new Error(`This database ends at ${written(latest)}, and the file begins later. What was taken away in between would stay. Make the file again: removals export "${written(latest)}"`);
  const run = async (text: string, values: unknown[] = []) => (await db.query(text, values)).rowCount ?? 0;
  const rows = async <T>(text: string, values: unknown[] = []) => (await db.query(text, values)).rows as T[];
  const number = async (text: string) => (await rows<{ n: number }>(`select count(*)::int as n ${text}`))[0].n;
  for (const name of names) {
    const { table, columns } = partOf(name);
    await db.query(`create temporary table newest_${name} on commit drop as select ${columns} from frondsight.${table} with no data`);
    await db.query(`insert into newest_${name} select ${columns} from json_populate_recordset(null::frondsight.${table}, $1::json)`, [JSON.stringify(file[name])]);
    await db.query(`analyze newest_${name}`);
  }
  const gone: Counts = [], taken: Counts = [], lost: string[] = [];
  // The open demo is made anew every night, so what differs there says nothing. It comes back by itself in a few minutes.
  await db.query(`delete from newest_workspaces n where n.id in (select s.workspace_id from newest_sites s where s.id = '${DEMO}') and not exists (select 1 from newest_places p where p.workspace_id = n.id)`);
  await db.query("delete from newest_sites s where not exists (select 1 from newest_workspaces n where n.id = s.workspace_id)");
  await db.query(`delete from frondsight.workspaces w where ${DEMO_HOME}`);

  // What somebody deleted. Its people leave at once, so nobody gets a second mail about it, and removeClosed does the rest.
  const deleted = (kind: string) => `in (select id from newest_removed where kind = '${kind}')`;
  for (const [n, kind, many] of [[await number(`from frondsight.workspaces where id::text ${deleted("workspace")}`), "workspace"], [await number(`from frondsight.sites where id ${deleted("site")}`), "site"], [await number(`from frondsight.members where id::text ${deleted("member")}`), "person", "people"]] as const) gone.push([n, `${kind} deleted`, `${many ?? `${kind}s`} deleted`]);
  await db.query("insert into frondsight.removed (kind, id, at) select kind, id, at from newest_removed on conflict do nothing");
  await db.query(`delete from frondsight.members where id::text ${deleted("member")}`);
  await db.query(`delete from frondsight.workspace_members where workspace_id::text ${deleted("workspace")}`);
  for (const table of ["workspace", "site"]) await db.query(`update frondsight.${table}s set closed_at = coalesce(closed_at, now()), delete_after = now() - interval '1 day' where id::text ${deleted(table)}`);

  // Only the marks of what was erased are known, so every id is looked at.
  const sites = (await rows<{ site_id: string }>("select distinct site_id from newest_erased where site_id in (select id from frondsight.sites)")).map(row => row.site_id);
  await db.query("insert into frondsight.erased (site_id, kind, hash, erased_at) select site_id, kind, hash, erased_at from newest_erased where site_id = any($1) on conflict do nothing", [sites]);
  await db.query("create temporary table erased_now (site_id text, kind text, id text) on commit drop");
  await db.query(`insert into erased_now select found.* from (${HOLDS.map(({ kind, table, id, only = "true" }) => `select site_id, '${kind}' as kind, ${id} as id from frondsight.${table} t where site_id = any($1) and ${id} is not null and ${only}`).join(" union ")}) found
    join newest_erased n on n.site_id = found.site_id and n.kind = found.kind and n.hash = encode(sha256(convert_to(found.site_id || ':' || found.kind || ':' || found.id, 'UTF8')), 'hex')`, [sites]);
  await db.query("analyze erased_now");
  for (const [kind, name, many] of [["account", "account erased", "accounts erased"], ["user", "user erased", "users erased"], ["customer", "Stripe customer erased", "Stripe customers erased"], ["lead", "lead erased", "leads erased"], ["payment", "payment kept out", "payments kept out"], ["visitor", "visitor erased", "visitors erased"]]) gone.push([await number(`from erased_now where kind = '${kind}'`), name, many]);
  let events = await run("delete from frondsight.events e using erased_now g where g.kind = 'lead' and e.site_id = g.site_id and e.dedupe_key = 'l:' || g.id");
  // What was given back of a payment goes with it, or it would stand there as a loss.
  await db.query(`insert into erased_now select b.site_id, 'payment', b.dedupe_key from erased_now g join frondsight.events p on p.site_id = g.site_id and p.dedupe_key = g.id join frondsight.events b on b.site_id = p.site_id and b.source = p.source and b.name = 'refund' and b.props->>'payment' = coalesce(p.props->>'payment', p.dedupe_key) where g.kind = 'payment'`);
  // Pages of their visits that do not say who is signed in. Their visits still have to be there for that.
  const unnamed = "t.account_id is null and t.user_id is null and t.session_id in (select v.id from frondsight.sessions v join erased_now g on g.site_id = v.site_id and (g.kind = 'account' and v.account_id = g.id or g.kind = 'user' and v.user_id = g.id))";
  events += await run(`delete from frondsight.events t where ${unnamed}`); await run(`delete from frondsight.leads t where ${unnamed}`);
  for (const { kind, table, id, only, tie } of HOLDS) {
    const theirs = `erased_now g where g.kind = '${kind}' and t.site_id = g.site_id and t.${id} = g.id${only ? ` and ${only}` : ""}`;
    if (tie) await run(`update frondsight.${table} t set visitor_id = null, session_id = null from ${theirs}`);
    else { const n = await run(`delete from frondsight.${table} t using ${theirs}`); if (table === "events") events += n; }
  }
  // One message can name several accounts.
  await run("delete from frondsight.sent t using erased_now g where g.kind = 'account' and t.site_id = g.site_id and t.about->'accounts' ? g.id");
  gone.push([events, "event of theirs erased", "events of theirs erased"]);
  // Which payment a page view came back from says nothing any more once the page view is gone.
  await run("delete from frondsight.checkouts c where c.site_id = any($1) and c.visit is not null and not exists (select 1 from frondsight.events e where e.site_id = c.site_id and e.dedupe_key = 'b:' || c.visit)", [sites]);

  // How a workspace stands, and what was bought, come from the newest moment. What is closed or locked there stays so.
  gone.push([await number("from frondsight.workspaces w join newest_workspaces n on n.id = w.id where n.closed_at is not null and w.closed_at is null"), "workspace closed", "workspaces closed"]);
  gone.push([await number("from frondsight.sites s join newest_sites n on n.id = s.id where n.closed_at is not null and s.closed_at is null"), "site closed", "sites closed"]);
  gone.push([await number("from frondsight.workspaces w join newest_workspaces n on n.id = w.id where n.suspended_at is not null and w.suspended_at is null"), "workspace suspended", "workspaces suspended"]);
  const from = (columns: string[]) => columns.map(column => `${column} = n.${column}`).join(", ");
  /** Everything after the first `keys` columns of a part, taken from the newest moment. Returns how many rows were different. */
  const renew = (name: keyof typeof PARTS, keys = 1) => {
    const { table, columns } = partOf(name), all = columns.split(", "), own = all.slice(keys);
    return run(`update frondsight.${table} t set ${from(own)} from newest_${name} n where ${all.slice(0, keys).map(key => `n.${key} = t.${key}`).join(" and ")} and (${own.map(column => `t.${column}`).join(", ")}) is distinct from (${own.map(column => `n.${column}`).join(", ")})`);
  };
  await db.query(`update frondsight.workspaces w set ${from(["trial_ends_at", "gift_plan", "gift_until", "lifted_until", "suspended_at", "suspended_for", "ended_at", "closed_at", "delete_after", "self_lifted_at"])}, owner_id = (select m.id from frondsight.members m where m.id = n.owner_id) from newest_workspaces n where n.id = w.id`);
  await db.query(`update frondsight.sites s set ${from(["closed_at", "delete_after"])} from newest_sites n where n.id = s.id`);
  const bought = PARTS.billing.columns.split(", ").slice(1);
  taken.push([await number(`from newest_billing n join frondsight.workspaces w on w.id = n.workspace_id left join frondsight.billing b on b.workspace_id = w.id where (${bought.map(column => `b.${column}`)}) is distinct from (${bought.map(column => `n.${column}`)})`), "plan as it was bought", "plans as they were bought"]);
  // Nobody heard what Stripe has said since. A row that was never looked at is asked about first.
  await db.query(`insert into frondsight.billing (workspace_id, ${bought.join(", ")}, checked_at) select n.workspace_id, ${bought.map(column => `n.${column}`).join(", ")}, 'epoch' from newest_billing n join frondsight.workspaces w on w.id = n.workspace_id on conflict (workspace_id) do update set ${bought.map(column => `${column} = excluded.${column}`).join(", ")}, checked_at = excluded.checked_at`);
  await db.query("insert into frondsight.notices (workspace_id, kind, period, sent_at) select n.workspace_id, n.kind, n.period, n.sent_at from newest_notices n join frondsight.workspaces w on w.id = n.workspace_id on conflict do nothing");

  // Whoever or whatever is missing with its whole workspace, site or person was not taken away by anybody. That is the damage.
  const inSite = "exists (select 1 from newest_sites s where s.id = t.site_id)", inPlace = "exists (select 1 from newest_workspaces w where w.id = t.workspace_id) and exists (select 1 from newest_members m where m.id = t.member_id)";
  const missing = (table: string, name: string, where: string) => run(`delete from frondsight.${table} t where not exists (select 1 from newest_${name} n where n.id = t.id) and ${where}`);
  // When somebody was removed, what was kept of theirs went on in the name of whoever removed them. A key does what its maker may do, so the name goes along. Somebody who came since then is not here: their keys belong to nobody then, and do what they did in the newest moment and no more.
  const strange = "n.created_by is not null and not exists (select 1 from frondsight.members m where m.id = n.created_by)";
  for (const key of await rows<{ id: string; kind: string; site_id: string | null; sites: string[] | null; rights: Right[] | null; role: Role | null; only_sites: string[] | null }>(`select n.id, k.kind, k.site_id, n.sites, n.rights, p.role, p.only_sites from newest_keys n join frondsight.api_keys k on k.id = n.id left join frondsight.sites s on s.id = k.site_id
    left join newest_places p on p.workspace_id = coalesce(k.workspace_id, s.workspace_id) and p.member_id = n.created_by where ${strange}`)) {
    const did = key.role && does({ sites: key.site_id === null ? key.sites : [key.site_id], rights: key.rights ?? [...OLD_KEYS[key.kind as keyof typeof OLD_KEYS] ?? []] }, { role: key.role, sites: key.only_sites });
    if (did) await db.query("update newest_keys set rights = $2, sites = $3 where id = $1", [key.id, did.rights, key.site_id === null ? did.sites : key.sites]); else await db.query("delete from newest_keys where id = $1", [key.id]);
  }
  for (const name of ["keys", "shares", "hooks", "streams"]) await db.query(`update newest_${name} n set created_by = null where ${strange}`);
  gone.push([await missing("api_keys", "keys", `(${inSite} or exists (select 1 from newest_workspaces w where w.id = t.workspace_id))`), "API key deleted", "API keys deleted"]);
  taken.push([await renew("keys"), "API key as it is now", "API keys as they are now"]);
  gone.push([await missing("oauth_grants", "apps", `${inPlace} and (t.site_id is null or ${inSite})`), "connected app disconnected", "connected apps disconnected"]);
  gone.push([await missing("invitations", "invitations", "exists (select 1 from newest_workspaces w where w.id = t.workspace_id) and exists (select 1 from newest_members m where m.id = t.invited_by)"), "invitation withdrawn or used", "invitations withdrawn or used"]);
  await renew("invitations");
  gone.push([await missing("mail_links", "links", "(t.member_id is null or exists (select 1 from newest_members m where m.id = t.member_id))"), "link in a mail used", "links in mails used"]);
  gone.push([await run(`delete from frondsight.workspace_members t where not exists (select 1 from newest_places n where n.workspace_id = t.workspace_id and n.member_id = t.member_id) and ${inPlace}`), "person removed from a workspace", "people removed from a workspace"]);
  taken.push([await renew("places", 2), "role"]);
  // Which sites somebody sees stands in the same place, and a sign-in or a phone is known to belong to somebody.
  const theirs = "exists (select 1 from newest_members m where m.id = t.member_id)";
  gone.push([await run(`delete from frondsight.member_logins t where not exists (select 1 from newest_logins n where n.provider = t.provider and n.subject = t.subject and n.member_id = t.member_id) and ${theirs}`), "way to sign in taken away", "ways to sign in taken away"]);
  gone.push([await missing("push_devices", "devices", theirs), "device for messages removed", "devices for messages removed"]);
  gone.push([await run(`delete from frondsight.mornings t where not exists (select 1 from newest_mornings n where n.member_id = t.member_id) and ${theirs}`), "message of every morning ended", "messages of every morning ended"]);
  taken.push([await number("from frondsight.members m join newest_members n on n.id = m.id where n.password_hash is distinct from m.password_hash"), "password"]);
  await db.query("update frondsight.members m set password_hash = n.password_hash, session_epoch = n.session_epoch from newest_members n where n.id = m.id");
  // Two may have swapped their addresses, so all of them let go of the old one first.
  const free = "not exists (select 1 from frondsight.members c where c.email = n.email and not exists (select 1 from newest_members x where x.id = c.id))", differ = "from frondsight.members m join newest_members n on n.id = m.id where n.email <> m.email";
  for (const row of await rows<{ old: string; email: string }>(`select m.email as old, n.email ${differ} and not ${free}`)) lost.push(`${row.old} is ${row.email} by now. That address belongs to somebody else here, so it was not changed.`);
  taken.push([await run(`update frondsight.members m set email = m.id::text from newest_members n where n.id = m.id and n.email <> m.email and ${free}`), "address", "addresses"]);
  await db.query("update frondsight.members m set email = n.email from newest_members n where n.id = m.id and m.email = m.id::text");
  // The tokens of an app change every hour. With the old ones it would have to be connected again, and a stolen old one would work.
  const tokens = PARTS.apps.columns.split(", ").slice(1);
  await db.query(`update frondsight.oauth_grants g set ${tokens.filter(column => /_hash$/.test(column)).map(column => `${column} = null`).join(", ")} from newest_apps n where n.id = g.id`);
  await db.query(`update frondsight.oauth_grants g set ${from(tokens)} from newest_apps n where n.id = g.id`);

  // For the functions that disconnect, a closed site no longer exists. What it brought in goes with it, so here only the way to it goes.
  const closed = "not exists (select 1 from frondsight.sites s join frondsight.workspaces w on w.id = s.workspace_id where s.id = t.site_id and s.closed_at is null and w.closed_at is null)";
  await db.query(`insert into frondsight.former_sources (${PARTS.former.columns}) select ${PARTS.former.columns.split(", ").map(column => `n.${column}`).join(", ")} from newest_former n join frondsight.sources t on t.id = n.id where ${closed} on conflict do nothing`);
  const closedPayments = await missing("payment_connections", "payments", `${inSite} and ${closed}`), closedSources = await missing("sources", "sources", `${inSite} and ${closed}`), closedStripe = await run(`delete from frondsight.stripe_connections t where not exists (select 1 from newest_stripe n where n.site_id = t.site_id) and ${inSite} and ${closed}`);
  const sources = await rows<Result["sources"][number]>(`select t.id, t.site_id, not exists (select 1 from newest_former f where f.id = t.id) as forget from frondsight.sources t where not exists (select 1 from newest_sources n where n.id = t.id) and ${inSite}`);
  const stripe = (await rows<{ site_id: string }>(`select t.site_id from frondsight.stripe_connections t where not exists (select 1 from newest_stripe n where n.site_id = t.site_id) and ${inSite}`)).map(row => row.site_id);
  const providers = await rows<Result["providers"][number]>(`select t.site_id, t.provider from frondsight.payment_connections t where not exists (select 1 from newest_payments n where n.id = t.id) and ${inSite}`);
  gone.push([closedSources + sources.length, "database disconnected", "databases disconnected"], [closedStripe + stripe.length, "Stripe account disconnected", "Stripe accounts disconnected"], [closedPayments + providers.length, "payment provider disconnected", "payment providers disconnected"]);
  gone.push([await run("update frondsight.sources s set enabled = false from newest_sources n where n.id = s.id and s.enabled and not n.enabled"), "database switched off", "databases switched off"]);

  // What else leads out of a site or into it.
  for (const [name, one, many, change] of [["shares", "link to a page ended", "links to pages ended", "link to a page"], ["hooks", "address for messages removed", "addresses for messages removed", "address for messages"], ["streams", "source of notes removed", "sources of notes removed", "source of notes"]] as const) {
    gone.push([await missing(partOf(name).table, name, inSite), one, many]);
    taken.push([await renew(name), change, change.replace(/^(\S+)/, word => (word === "address" ? "addresses" : `${word}s`))]);
  }
  // Another key can be one for another shop, so everything is asked for once more.
  await run("update frondsight.payment_connections t set again_at = now() from newest_payments n where n.id = t.id and n.key_enc is distinct from t.key_enc");
  taken.push([await renew("payments"), "key of a payment provider", "keys of payment providers"]);
  gone.push([await run(`delete from frondsight.outside t where not exists (select 1 from newest_outside n where n.site_id = t.site_id and n.service = t.service) and ${inSite}`), "service outside disconnected", "services outside disconnected"]);
  taken.push([await renew("outside", 2), "sign-in at a service outside", "sign-ins at services outside"]);
  gone.push([await run(`delete from frondsight.site_names t where not exists (select 1 from newest_addresses n where n.site_id = t.site_id and n.name = t.name) and ${inSite}`) + await run("update frondsight.site_names t set gone_at = n.gone_at from newest_addresses n where n.site_id = t.site_id and n.name = t.name and n.gone_at is not null and t.gone_at is null"), "address of somebody's own taken away", "addresses of somebody's own taken away"]);
  taken.push([await run(`insert into frondsight.mail_stops (${PARTS.stops.columns}) select ${PARTS.stops.columns.split(", ").map(column => `n.${column}`).join(", ")} from newest_stops n join frondsight.sites s on s.id = n.site_id on conflict do nothing`), "mail that somebody does not want any more", "mails that somebody does not want any more"]);

  for (const row of await rows<{ name: string; id: string; customer: string | null; admins: string | null }>(`select n.id, n.name, b.customer_id as customer, (select string_agg(m.email, ', ' order by m.email) from newest_places p join newest_members m on m.id = p.member_id where p.workspace_id = n.id and p.role = 'admin') as admins
    from newest_workspaces n left join newest_billing b on b.workspace_id = n.id where not exists (select 1 from frondsight.workspaces w where w.id = n.id) order by n.name`)) lost.push(`The workspace ${row.name} (${row.id}) was made since then. Its admins: ${row.admins ?? "nobody"}.${row.customer ? ` It pays, as ${row.customer} at Stripe.` : ""}`);
  for (const row of await rows<{ email: string; id: string; name: string; owns: boolean }>(`select m.email, w.id, w.name, exists (select 1 from newest_workspaces o where o.id = w.id and o.owner_id = m.id) as owns from newest_places n join newest_members m on m.id = n.member_id join frondsight.workspaces w on w.id = n.workspace_id where w.closed_at is null and not exists (select 1 from frondsight.workspace_members p where p.workspace_id = n.workspace_id and p.member_id = n.member_id) order by w.name, m.email`)) lost.push(`${row.email} came to ${row.name} since then, and has to be invited again.${row.owns ? ` It was theirs by then, so once they are an admin there: owner ${row.id} ${row.email} --yes` : ""}`);
  for (const row of await rows<{ id: string; name: string }>("select w.id, w.name from frondsight.workspaces w join newest_workspaces n on n.id = w.id where w.closed_at is null and not exists (select 1 from frondsight.workspace_members p where p.workspace_id = w.id and p.role = 'admin') and exists (select 1 from newest_places p where p.workspace_id = w.id and p.role = 'admin') order by w.name")) lost.push(`${row.name} has no admin any more, because all of them came since then. Once one of them has signed up again: admin ${row.id} <email> --yes`);
  for (const [n, one, many] of [[await number("from frondsight.workspaces w where not exists (select 1 from newest_workspaces n where n.id = w.id)" + ` and w.id::text not ${deleted("workspace")}`), "workspace"], [await number("from frondsight.sites s where not exists (select 1 from newest_sites n where n.id = s.id)" + ` and s.id not ${deleted("site")}`), "site"], [await number("from frondsight.members m where not exists (select 1 from newest_members n where n.id = m.id)" + ` and m.id::text not ${deleted("member")}`), "person", "people"]] as [number, string, string?][]) if (n) lost.push(`${several(n, one, many)} ${n === 1 ? "is" : "are"} missing in the newest moment without having been deleted by anybody. ${n === 1 ? "It stays" : "They stay"} here, with everything that belongs to ${n === 1 ? "it" : "them"}.`);
  return { gone, taken, lost, sources, stripe, providers, delete: gone[0][0] + gone[1][0] > 0 };
}

/** What the transaction found out, on its way out of one that must not count. */
class OnlyLooking extends Error { result: Result; constructor(result: Result) { super(); this.result = result; } }

/**
 * Without `sure` it does everything and takes it back, so the numbers it shows are those of what would happen. It can be run
 * again after it was stopped half way.
 */
export async function applyRemovals(text: string, sure: boolean, say: Say): Promise<void> {
  let file: Record<string, unknown[]> & { frondsight?: unknown; since?: unknown; until?: unknown };
  try { file = JSON.parse(text); } catch { file = {}; }
  if (file?.frondsight !== "removals" || names.some(name => !Array.isArray(file[name]))) throw new Error("This is not a whole file from removals export.");
  const since = new Date(String(file.since));
  say(`Taken away between ${written(since)} and ${written(new Date(String(file.until)))}:`);
  const result = await tx(async db => { const found = await work(db, file, since); if (!sure) throw new OnlyLooking(found); return found; }, { slow: true }).catch(error => { if (error instanceof OnlyLooking) return error.result; throw error; });
  const list = (counts: Counts) => counts.filter(([n]) => n).map(([n, one, many]) => `  ${several(n, one, many)}`);
  const gone = list(result.gone), taken = list(result.taken);
  for (const line of gone.length ? gone : ["  nothing that is still here"]) say(line);
  if (taken.length) { say("From the newest moment:"); taken.forEach(say); }
  if (result.lost.length) { say(""); result.lost.forEach(say); }
  say("");
  if (!sure) { say("Nothing was changed yet. The newest moment may be the damaged one, so compare these numbers with what you know."); say("To do it: the same command with --yes"); return; }
  for (const source of result.sources) await removeSource(source.site_id, source.id, source.forget);
  for (const site of result.stripe) await disconnectStripe(site);
  // Its subscriptions go as well, because nobody would say any more when one ends. It is told over there too, and whoever does not answer is left alone.
  for (const { site_id, provider } of result.providers) await disconnectProvider(site_id, provider);
  if (result.delete) await removeClosed(new Date());
  // It goes on when one of them cannot be deleted, such as while Stripe does not answer. That one stays closed.
  const { workspaces, sites: single } = (await one<{ workspaces: number; sites: number }>("select (select count(*)::int from frondsight.workspaces where delete_after < now()) as workspaces, (select count(*)::int from frondsight.sites where delete_after < now()) as sites"))!;
  const left = [...(workspaces ? [several(workspaces, "workspace")] : []), ...(single ? [several(single, "site")] : [])];
  say(left.length ? `Done, except for ${left.join(" and ")} that could not be deleted yet. The background work tries that again every few minutes.` : "Done. Everything else is as it was at the restored moment.");
}
