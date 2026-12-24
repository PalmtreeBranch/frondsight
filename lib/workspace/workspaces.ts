import { mailKey } from "../auth/rules.ts";
import { TRIAL_DAYS } from "../billing/plans.ts";
import { isUuid, one, sql, tx, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { hmac } from "../core/secret.ts";
import { legalTexts } from "../legal/texts.ts";
import { billingReady, supportEmail } from "../operator.ts";
import { standingOf, WORKSPACE, type WorkspaceRow } from "./standing.ts";

/** One customer: people with a role each, sites, one plan. A self-hosted install has exactly one, and never says so. */
export interface Workspace {
  id: string; name: string; created_at: Date;
  /** Empty for one that is nobody's customer. Such a one never ends. */
  trial_ends_at: Date | null;
  gift_plan: string | null; gift_until: Date | null; lifted_until: Date | null; /** When a launch last made room by itself. */ self_lifted_at: Date | null;
  suspended_at: Date | null; suspended_for: string | null; ended_at: Date | null; closed_at: Date | null; delete_after: Date | null;
}

export const NOT_OFFERED = "This install does not offer that.";
/** A self-hosted install shows everything to everybody, so it must never open a database with several customers in it. */
export const SEVERAL = "This database holds several workspaces, but HOSTED is not on. Without it, everybody would see everything. Set HOSTED=on, together with the other settings of the hosted install it belongs to, or point DATABASE_URL at another database.";

/** The one workspace of a self-hosted install, made on first need. */
export async function homeWorkspace(db?: Queryable): Promise<string> {
  if (hosted()) throw new Error(NOT_OFFERED);
  if (!db) return tx(homeWorkspace);
  const look = async (): Promise<string | undefined> => { const { rows } = await db.query("select id from frondsight.workspaces limit 2"); if (rows.length > 1) throw new Error(SEVERAL); return rows[0]?.id; };
  const there = await look();
  if (there) return there;
  // Two at once must not make two. Whoever comes second waits here, and finds the one of the first.
  await db.query("select pg_advisory_xact_lock(7823, 2)");
  return (await look()) ?? (await db.query("insert into frondsight.workspaces (name) values ('FrondSight') returning id")).rows[0].id;
}

/** Undefined for a closed one, as for one that never was. */
export const workspaceById = async (id: string): Promise<Workspace | undefined> => (isUuid(id) ? one<Workspace>("select * from frondsight.workspaces where id = $1 and closed_at is null", [id]) : undefined);

/** The longest there is first. */
export const adminsOf = (workspaceId: string) => sql<{ id: string; email: string }>("select m.id, m.email from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.workspace_id = $1 and p.role = 'admin' order by p.created_at, m.email", [workspaceId]);

/** One line, whatever was pasted. */
const line = (value: unknown) => (typeof value === "string" ? value.replace(/[\p{C}\p{Z}\s]+/gu, " ").trim() : "");
const long = (text: string, most: number) => [...text].length > most;

/** Names of workspaces stand in mails to people who do not know us, so none may hold an address that a mail program turns into a link. "Acme A/S" is fine. */
export function checkWorkspaceName(value: unknown): string {
  const name = line(value);
  if (!name) throw new Error("Give the workspace a name.");
  if (long(name, 60)) throw new Error("Use at most 60 characters for the name.");
  if (/:\/\/|@|\.\S*\//.test(name.normalize("NFKC"))) throw new Error("Write the name without a web or email address. It also stands in mails.");
  return name;
}
/** Nobody is turned away for what their company is called, so what `checkWorkspaceName` refuses is left out. */
const nameFrom = (company: string) => [...line(company.normalize("NFKC").replace(/:\/\/|@|(?<=\.\S*)\//g, " "))].slice(0, 60).join("").trim() || "Workspace";

/** Who the agreement is with, and who accepted it. */
export interface Party { company: string; country: string; address?: string; number?: string; acceptedBy: string }
/** Each part on one line. With line breaks somebody could write a clause of their own into the agreement that is stored. */
export function checkParty(given: Party): Party {
  const from = Object(given) as Partial<Party>, part = (value: unknown, what: string) => { const text = line(value); if (long(text, 200)) throw new Error(`Use at most 200 characters for ${what}.`); return text; };
  const party = { company: part(from.company, "the name of the company"), country: part(from.country, "the country"), acceptedBy: part(from.acceptedBy, "the name of whoever accepts"), address: part(from.address, "the address"), number: part(from.number, "the company number") };
  if (!party.company) throw new Error("Write the name of your company.");
  if (!party.country) throw new Error("Choose the country of your company.");
  if (!party.acceptedBy) throw new Error("The agreement needs the name or address of whoever accepts it.");
  return { ...party, address: party.address || undefined, number: party.number || undefined };
}

/** Without a running plan, somebody can be admin of so many workspaces at once. */
const FREE = 3;

/**
 * A new workspace of a hosted install, with its first admin, who owns it, and the texts they agreed to. Runs in the transaction of the
 * caller, and throws text for the reader.
 */
export async function makeWorkspace(db: Queryable, given: { memberId: string; email: string; party: Party }): Promise<string> {
  if (!hosted()) throw new Error(NOT_OFFERED);
  const party = checkParty(given.party), { terms, dpa } = legalTexts(party), billing = billingReady();
  // Two at once wait for each other here, or both would count what is there without the other.
  await db.query("select 1 from frondsight.members where id = $1 for no key update", [given.memberId]);
  const mine: WorkspaceRow[] = (await db.query(`${WORKSPACE} where exists (select 1 from frondsight.workspace_members p where p.workspace_id = w.id and p.member_id = $1 and p.role = 'admin')`, [given.memberId])).rows;
  if (mine.some(row => row.suspended_at)) throw new Error(`One of your workspaces is suspended. Write to ${supportEmail() ?? "us"} before you make another one.`);
  if (mine.filter(row => !row.closed_at && standingOf(row, row, billing).state !== "active").length >= FREE) throw new Error(billing ? `You already have ${FREE} workspaces without a plan. Choose a plan for one of them, or delete one, then you can make another.` : `You already have ${FREE} workspaces. Delete one, then you can make another.`);
  // One trial for a person. The address is remembered as a hash that only this install can make, and outlives the account.
  const first = billing && !!(await db.query("insert into frondsight.trials (address_hash) values ($1) on conflict do nothing returning 1", [hmac(mailKey(given.email), "trial")])).rows.length;
  const id: string = (await db.query("insert into frondsight.workspaces (name, trial_ends_at, owner_id) values ($1, now() + $2::int * interval '1 day', $3) returning id", [nameFrom(party.company), billing ? (first ? TRIAL_DAYS : 0) : null, given.memberId])).rows[0].id;
  await db.query("insert into frondsight.workspace_members (workspace_id, member_id, role) values ($1, $2, 'admin')", [id, given.memberId]);
  await db.query("insert into frondsight.agreements (workspace_id, company, country, address, company_number, accepted_by, terms, dpa) values ($1, $2, $3, $4, $5, $6, $7, $8)", [id, party.company, party.country, party.address ?? null, party.number ?? null, party.acceptedBy, terms, dpa]);
  return id;
}
