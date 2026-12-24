import { sql, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { billingReady, supportEmail } from "../operator.ts";
import { Wrong } from "../reports/wrong.ts";
import { standingOf, WORKSPACE, type WorkspaceRow } from "./standing.ts";

/** Ceilings against abuse on a hosted install. Whoever uses it as it is meant never sees them. */
export const PER_WORKSPACE = { sites: 50, people: 50, databases: 10, alerts: 200, hooks: 20, segments: 500, names: 20 }, IN_TRIAL = { databases: 2, alerts: 20, hooks: 5, segments: 50, names: 3 };
export const PER_SITE = { databases: 5, keys: 20, funnels: 100, alerts: 50, hooks: 10, links: 1_000, rules: 200, campaigns: 500, shares: 50, segments: 100, names: 3 };
const TABLES = { databases: "sources", keys: "api_keys", funnels: "funnels", alerts: "alert_rules", hooks: "hooks", links: "links", rules: "channel_rules", campaigns: "campaigns", shares: "shares", segments: "segments", names: "site_names" };
const WORDS = { ...TABLES, sites: "sites", people: "people, open invitations included", databases: "databases", keys: "keys", alerts: "alerts", hooks: "addresses for messages", rules: "channel rules", campaigns: "campaigns with a name", shares: "shared links", names: "names of your own" };

/**
 * Throws a sentence when there is no room for one more, or for `more` of them at once. Costs nothing on a self-hosted
 * install. Give it the transaction that adds the row: it then holds the workspace, so two at once cannot both take the last
 * place. What is closed does not count.
 */
export async function roomFor(kind: "sites" | "people", workspaceId: string, db?: Queryable, more?: number): Promise<void>;
export async function roomFor(kind: keyof typeof PER_SITE, siteId: string, db?: Queryable, more?: number): Promise<void>;
export async function roomFor(kind: keyof typeof WORDS, id: string, db?: Queryable, more = 1): Promise<void> {
  if (!hosted()) return;
  const ask = async (text: string) => (db ? (await db.query(text, [id])).rows : await sql(text, [id]))[0];
  const check = async (place: string, most: number, count: string, out = `Remove what you no longer need${supportEmail() ? `, or write to ${supportEmail()}` : ""}.`) => {
    if ((await ask(`select ${count} as n`)).n + more > most) throw new Wrong("full", `${place} has room for ${most.toLocaleString("en")} ${WORDS[kind]}. ${out}`);
  };
  const home = kind === "sites" || kind === "people" ? "$1" : "(select workspace_id from frondsight.sites where id = $1)";
  if (db) await ask(`select 1 from frondsight.workspaces where id = ${home} for no key update`);

  if (kind === "sites") return check("A workspace", PER_WORKSPACE.sites, "(select count(*) from frondsight.sites where workspace_id = $1 and closed_at is null)");
  if (kind === "people") return check("A workspace", PER_WORKSPACE.people, "(select count(*) from frondsight.workspace_members where workspace_id = $1) + (select count(*) from frondsight.invitations where workspace_id = $1 and expires_at > now())");
  // A certificate cannot be given back. So a name that was removed takes its place for a week more, also when its site is closed.
  const later = kind === "names" ? "Remove one that you no longer need. It makes room a week later." : undefined;
  await check("A site", PER_SITE[kind], `(select count(*) from frondsight.${TABLES[kind]} where site_id = $1)`, later);
  if (kind !== "databases" && kind !== "alerts" && kind !== "hooks" && kind !== "segments" && kind !== "names") return;
  const row: WorkspaceRow | undefined = await ask(`${WORKSPACE} where w.id = ${home}`), all = `(select count(*) from frondsight.${TABLES[kind]} x join frondsight.sites s on s.id = x.site_id where s.workspace_id = ${home}${later ? "" : " and s.closed_at is null"})`;
  await (standingOf(row, row, billingReady()).state === "trial" ? check("During the trial a workspace", IN_TRIAL[kind], all, "Choose a plan to add more.") : check("A workspace", PER_WORKSPACE[kind], all, later));
}
