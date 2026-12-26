import { sql, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { billingReady, supportEmail } from "../operator.ts";
import { standingOf, WORKSPACE, type WorkspaceRow } from "./standing.ts";

/** Ceilings against abuse on a hosted install. Whoever uses a paid plan as it is meant never sees them. */
export const PER_WORKSPACE = { sites: 50, people: 50, databases: 10, alerts: 200, hooks: 20 }, IN_TRIAL = { databases: 2, alerts: 20, hooks: 5 }, IN_FREE = { sites: 2, people: 2, databases: 1, alerts: 5, hooks: 2 };
export const PER_SITE = { databases: 5, keys: 20, funnels: 100, alerts: 50, hooks: 10, links: 1_000, rules: 200, campaigns: 500, shares: 50 };
const TABLES = { databases: "sources", keys: "api_keys", funnels: "funnels", alerts: "alert_rules", hooks: "hooks", links: "links", rules: "channel_rules", campaigns: "campaigns", shares: "shares" };
const WORDS = { ...TABLES, sites: "sites", people: "people, open invitations included", databases: "databases", keys: "keys", alerts: "alerts", hooks: "addresses for messages", rules: "channel rules", campaigns: "campaigns with a name", shares: "shared links" };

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
    const label = most === 1 && kind === "databases" ? "database" : WORDS[kind];
    if ((await ask(`select ${count} as n`)).n + more > most) throw new Error(`${place} has room for ${most.toLocaleString("en")} ${label}. ${out}`);
  };
  const home = kind === "sites" || kind === "people" ? "$1" : "(select workspace_id from frondsight.sites where id = $1)";
  if (db) await ask(`select 1 from frondsight.workspaces where id = ${home} for no key update`);

  const stateOf = async () => { const row: WorkspaceRow | undefined = await ask(`${WORKSPACE} where w.id = ${home}`); return standingOf(row, row, billingReady()).state; };
  if (kind === "sites") {
    const count = "(select count(*) from frondsight.sites where workspace_id = $1 and closed_at is null)";
    return (await stateOf()) === "free" ? check("On the Free plan a workspace", IN_FREE.sites, count, "Choose a paid plan to add more.") : check("A workspace", PER_WORKSPACE.sites, count);
  }
  if (kind === "people") {
    const count = "(select count(*) from frondsight.workspace_members where workspace_id = $1) + (select count(*) from frondsight.invitations where workspace_id = $1 and expires_at > now())";
    return (await stateOf()) === "free" ? check("On the Free plan a workspace", IN_FREE.people, count, "Choose a paid plan to add more.") : check("A workspace", PER_WORKSPACE.people, count);
  }
  await check("A site", PER_SITE[kind], `(select count(*) from frondsight.${TABLES[kind]} where site_id = $1)`);
  if (kind !== "databases" && kind !== "alerts" && kind !== "hooks") return;
  const state = await stateOf(), all = `(select count(*) from frondsight.${TABLES[kind]} x join frondsight.sites s on s.id = x.site_id where s.workspace_id = ${home} and s.closed_at is null)`;
  if (state === "free") await check("On the Free plan a workspace", IN_FREE[kind], all, "Choose a paid plan to add more.");
  else if (state === "trial") await check("During the trial a workspace", IN_TRIAL[kind], all, "Choose a plan to add more.");
  else await check("A workspace", PER_WORKSPACE[kind], all);
}
