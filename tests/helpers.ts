import { createHash } from "node:crypto";
import pg from "pg";
import type { Right, Role } from "../lib/auth/roles.ts";
import type { State } from "../lib/workspace/standing.ts";

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const database = new URL(process.env.DATABASE_URL!).pathname.slice(1);
if (!/test/.test(database)) throw new Error("The test database name must contain \"test\", because its data is deleted.");

const { sql, tx, pool, ready } = await import("../lib/core/db.ts");
const { migrations } = await import("../lib/core/migrations.ts");
const { hosted } = await import("../lib/core/env.ts");
const { INDEXES, makeIndexes } = await import("../lib/core/indexes.ts");
const { siteById, forgetSite } = await import("../lib/core/sites.ts");
const { limits } = await import("../lib/ingest/ratelimit.ts");
const { makeKey } = await import("../lib/auth/making.ts");
const { homeWorkspace } = await import("../lib/workspace/workspaces.ts");

/**
 * While a version is being made, its last migration still changes, and a database runs each of them only once. So whoever
 * finds a database that was made from another text begins with an empty one.
 */
const text = createHash("sha256").update(JSON.stringify([migrations, INDEXES])).digest("hex").slice(0, 16);
const [there] = (await pool().query("select obj_description(oid) as text from pg_namespace where nspname = 'frondsight'")).rows;
const old = there?.text === "an old install";
if (there && !old && there.text !== text) await pool().query("drop schema frondsight cascade");
if (!old && there?.text !== text) { await ready(); await makeIndexes(); await pool().query(`comment on schema frondsight is '${text}'`); }

/** The name of a role for a test. Roles belong to the whole server, and other databases are tested on it at the same time. At most 17 letters. */
export const own = (name: string) => `${name}_${database}`;

/** What the process remembers of sites and standings, which is wrong once a test changes the tables or the settings behind it. */
const forgetAll = () => { for (const name of ["__frondsightSites", "__frondsightStandings"]) (globalThis as unknown as Record<string, Map<string, unknown> | undefined>)[name]?.clear(); };

/** Empties every table and forgets what was counted against the limits. */
export async function reset() {
  await ready();
  // An earlier test can still be writing its sums in the background, and one of the two has to give way. A transaction is tried again.
  await tx(db => db.query("truncate frondsight.workspaces, frondsight.members, frondsight.daily_salts, frondsight.leases, frondsight.oauth_clients, frondsight.trials, frondsight.agreements, frondsight.removed, frondsight.operator_notes, frondsight.rates cascade"));
  forgetAll();
  for (const limiter of Object.values(limits)) (limiter as unknown as { buckets: Map<string, unknown> }).buckets.clear();
}

/** One row, with the columns by their names. */
export const insert = async (table: string, row: Record<string, unknown>) => { const names = Object.keys(row); return (await sql(`insert into frondsight.${table} (${names.join(", ")}) values (${names.map((_, i) => `$${i + 1}`).join(", ")}) returning *`, Object.values(row)))[0]; };

/** `extra` are more columns. Without a `workspace_id` it goes into the one workspace of a self-hosted install, and on a hosted one into a workspace of its own. */
export async function makeSite(id = "s1", extra: Record<string, unknown> = {}) {
  await insert("sites", { id, workspace_id: extra.workspace_id ?? (await somewhere()), name: "Test", timezone: "Europe/Stockholm", currency: "SEK", ...extra });
  forgetSite(id);
  return (await siteById(id, true))!;
}
const somewhere = () => (hosted() ? workspaceIn("open") : homeWorkspace());

/**
 * Somebody with a role in a workspace, by default a new one of their own, or the one of a self-hosted install. With null they
 * are in none. An address that is there already gets one more place, and keeps the others. `only` are the sites they are in for,
 * when that is not every one.
 */
export async function makeMember(email = "jo@example.com", role: Role = "admin", workspace?: string | null, only?: string[]) {
  const [member] = await sql<{ id: string; email: string; session_epoch: number }>("insert into frondsight.members as m (email, password_hash) values ($1, 'x') on conflict (email) do update set email = m.email returning id, email, session_epoch", [email]);
  const place = workspace === undefined ? await somewhere() : workspace;
  if (place) await insert("workspace_members", { workspace_id: place, member_id: member.id, role, ...(only ? { only_sites: only } : {}) });
  return { ...member, role, workspace: place! };
}

/** A key with these rights, made by an admin. What a key may do ends where its maker's own rights end, so one that nobody made can hardly do anything. */
export async function keyTo(siteId: string, ...rights: Right[]): Promise<string> {
  const { workspace_id: workspace } = (await siteById(siteId, true))!, { id } = await makeMember(`keys-${siteId}@example.com`, "admin", workspace);
  return (await makeKey({ person: id, role: "admin", sites: null }, workspace, { name: "Program", rights, sites: [siteId] })).key;
}

/** So many days from now, before now with a minus. */
export const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);

const bought = { plan: "growth", interval: "month", events: 500_000, period_end: inDays(20) };
const STATES: Record<State, [daysOld: number, workspace: Record<string, unknown>, subscription?: Record<string, unknown>]> = {
  open: [40, {}],
  trial: [4, { trial_ends_at: inDays(10) }],
  // It has had its launch of this year already, so a month that is full stays full, however much room there is on the disk of whoever runs the tests.
  active: [40, { trial_ends_at: inDays(-26), self_lifted_at: inDays(-39) }, { ...bought, status: "active" }],
  past_due: [40, { trial_ends_at: inDays(-26) }, { ...bought, status: "past_due", past_due_since: inDays(-3) }],
  ended: [40, { trial_ends_at: inDays(-26), ended_at: inDays(-3) }],
  new: [1, { trial_ends_at: inDays(-1), ended_at: inDays(-1) }],
  suspended: [4, { trial_ends_at: inDays(10), suspended_at: inDays(-1), suspended_for: "Test" }],
  closed: [4, { closed_at: inDays(-1), delete_after: inDays(6) }],
};
let made = 0;
/**
 * A workspace that stands like this on a hosted install with billing, and gives back its id. `extra` and `subscription` change
 * columns, such as `workspaceIn("ended", { ended_at: inDays(-20) })` for one where collecting has stopped too. Of two that are
 * equally old, the one that was asked for first is the older one.
 */
export async function workspaceIn(state: State, extra: Record<string, unknown> = {}, subscription: Record<string, unknown> = {}): Promise<string> {
  const n = ++made, [daysOld, workspace, plan] = STATES[state], { id } = await insert("workspaces", { name: "Acme", created_at: new Date(inDays(-daysOld).getTime() + n * 1_000), ...workspace, ...extra });
  if (plan || Object.keys(subscription).length) await insert("billing", { workspace_id: id, ...(plan ? { customer_id: `cus_${n}`, subscription_id: `sub_${n}`, ...plan } : {}), ...subscription });
  return id;
}

/** Every setting of a hosted install that lacks nothing. No address in it leads anywhere, so nothing is ever really sent or charged. */
const SERVICE: Record<string, string | undefined> = {
  HOSTED: "on", PUBLIC_URL: "https://stats.example.com", SMTP_URL: "smtp://127.0.0.1:1", MAIL_FROM: "FrondSight <stats@example.com>",
  OPERATOR_NAME: "Acme AB", OPERATOR_ADDRESS: "Example Street 1, 111 22 Stockholm, Sweden", OPERATOR_NUMBER: "556000-0000, Swedish Companies Registration Office", OPERATOR_VAT: "SE556000000001", OPERATOR_LAW: "Sweden",
  SUPPORT_EMAIL: "support@example.com", DATA_REGION: "Germany", SUBPROCESSORS: "Example Hosting GmbH | Germany | Servers and backups", BACKUP_DAYS: "35", OUTGOING_IP: undefined, OWN_SITE: undefined,
  BILLING_STRIPE_KEY: "sk_test_fake", BILLING_STRIPE_WEBHOOK_SECRET: "whsec_fake", BILLING_TAX: undefined, BILLING_STRIPE_ADDRESS: "http://127.0.0.1:1",
};
/** Turns this process into a hosted install, and gives back what turns it into what it was. So `beforeAll(() => hostedOn())` is enough. `over` changes settings, and undefined takes one away. */
export function hostedOn(over: Record<string, string | undefined> = {}): () => void {
  const set = (settings: Record<string, string | undefined>) => {
    for (const [name, value] of Object.entries(settings)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    forgetAll();
  };
  const wanted = { ...SERVICE, ...over }, before = Object.fromEntries(Object.keys(wanted).map(name => [name, process.env[name]]));
  set(wanted);
  return () => set(before);
}

export const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
export const from = (ip = "1.2.3.4", ua = UA) => new Headers({ "user-agent": ua, "x-forwarded-for": ip });
export const at = (text: string) => new Date(text);
export const admin = async (text: string) => { const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await client.connect(); try { return await client.query(text); } finally { await client.end(); } };
export const stop = () => pool().end();
export { sql };

/** No test may ask a real server. The lists of bots, and on a service the rates of the bank, are read without any setting, so both have to wait here. After `reset()`. */
export const ASK_ALONE = ["bot-lists", "rates"];
export const keepInside = () => sql("insert into frondsight.chores (id, next_at) select id, '2100-01-01' from unnest($1::text[]) id", [ASK_ALONE]);
