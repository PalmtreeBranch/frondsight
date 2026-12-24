import { makeLink } from "../accounts/links.ts";
import { HISTORY_MONTHS } from "../billing/plans.ts";
import { one, sql, tx, type Queryable } from "../core/db.ts";
import { publicUrl } from "../core/env.ts";
import { randomId } from "../core/secret.ts";
import { hostedProblems, operator } from "../operator.ts";
import { checkWorkspaceName } from "../workspace/workspaces.ts";

/** What whoever runs a service has in it themselves: a way in before anybody could sign up, and a site that counts the visits to the public pages. */

/** Their workspace. Nobody makes a contract with themselves, so it is the one with an admin and without an agreement, and it has no limit and no end. An install that was for one team before brings it along. */
export interface Own { id: string; name: string; /** The longest there is first. */ admins: { email: string; password: boolean; /** They have signed in before, also without a password. */ came: boolean }[] }
/** Whether `m` has ever signed in. A link by mail leaves a word about it, because nothing else tells that account from one that was made for nobody yet. */
const CAME = "(m.password_hash is not null or m.prefs ? 'came' or exists (select 1 from frondsight.member_logins l where l.member_id = m.id))";
export async function ownWorkspace(db?: Queryable): Promise<Own | undefined> {
  const text = `select w.id, w.name, jsonb_agg(jsonb_build_object('email', m.email, 'password', m.password_hash is not null, 'came', ${CAME}) order by p.created_at, m.email) as admins
    from frondsight.workspaces w join frondsight.workspace_members p on p.workspace_id = w.id and p.role = 'admin' join frondsight.members m on m.id = p.member_id
    where w.closed_at is null and not exists (select 1 from frondsight.agreements a where a.workspace_id = w.id) group by w.id order by w.created_at, w.id limit 1`;
  return (db ? (await db.query(text)).rows : await sql(text))[0];
}

/** As the company is called in the terms, unless that is no name for a workspace. */
function nameOfOwn(): string { try { return checkWorkspaceName([...(operator()?.name ?? "")].slice(0, 60).join("")); } catch { return "FrondSight"; } }

/** What `letIn` has done: made the workspace, or a place in it, and whose place that was before. */
export interface Made { workspace: boolean; place: boolean; instead: string[] }
/**
 * Lets somebody in who runs the service. The first one gets the workspace, and everybody after that joins it, once whoever
 * types this is `sure`. A new account has no password, so `resetLink` leads to choosing one.
 */
export const letIn = (email: string, sure: boolean): Promise<{ own: Own; made: Made }> => tx(async db => {
  // Two at once must not make two.
  await db.query("select pg_advisory_xact_lock(7823, 3)");
  const before = await ownWorkspace(db), inside = !!before?.admins.some(admin => admin.email === email);
  // As long as nobody has ever signed in, another address puts right the one of before. It may be that of a stranger, who could ask for a password by mail.
  const instead = before && !inside && !sure && before.admins.every(admin => !admin.came) ? before.admins.map(admin => admin.email) : [];
  if (before && !inside && !sure && !instead.length) throw new Error(`${before.name} is your own workspace already, and it belongs to ${new Intl.ListFormat("en-GB").format(before.admins.map(admin => admin.email))}. ${email} would read and change everything in it too. If that is right: account ${email} --yes`);
  await db.query("insert into frondsight.members (email) values ($1) on conflict do nothing", [email]);
  const { id: member } = (await db.query("select id from frondsight.members where email = $1 for no key update", [email])).rows[0];
  const workspace: string = before?.id ?? (await db.query("insert into frondsight.workspaces (name, owner_id) values ($1, $2) returning id", [nameOfOwn(), member])).rows[0].id;
  if (!inside) await db.query("insert into frondsight.workspace_members (workspace_id, member_id, role) values ($1, $2, 'admin') on conflict (workspace_id, member_id) do update set role = 'admin', only_sites = null", [workspace, member]);
  if (instead.length) {
    await db.query("update frondsight.workspaces set owner_id = $2 where id = $1", [workspace, member]);
    await db.query("delete from frondsight.workspace_members p using frondsight.members m where m.id = p.member_id and p.workspace_id = $1 and m.email = any($2)", [workspace, instead]);
    await db.query(`delete from frondsight.members m where email = any($1) and not ${CAME} and not exists (select 1 from frondsight.workspace_members p where p.member_id = m.id)`, [instead]);
  }
  return { own: (await ownWorkspace(db))!, made: { workspace: !before, place: !inside, instead } };
});

/** The site for `OWN_SITE`, made on first need. It belongs to the address of the service. */
export async function ownSiteOf(): Promise<{ id: string; made: boolean }> {
  const own = await ownWorkspace(), host = publicUrl() && new URL(publicUrl()).hostname.replace(/^www\./, "");
  if (!host) throw new Error("Set PUBLIC_URL first, because the site is the one at that address.");
  if (!own) throw new Error("A site needs a workspace, and you have none of your own yet. First: account you@example.com");
  return tx(async db => {
    await db.query("select pg_advisory_xact_lock(7823, 3)");
    const [there] = (await db.query("select id from frondsight.sites where workspace_id = $1 and closed_at is null and $2 = any(hostnames) order by created_at, id limit 1", [own.id, host])).rows;
    if (there) return { id: there.id, made: false };
    const id = randomId(12);
    await db.query("insert into frondsight.sites (id, workspace_id, name, hostnames, retention_months) values ($1, $2, $3, $4, $5)", [id, own.id, host.slice(0, 60), [host], HISTORY_MONTHS]);
    return { id, made: true };
  });
}

/** A link to sign up with for one address, also while strangers cannot ask for one. */
export async function inviteLink(email: string): Promise<string> {
  const missing = hostedProblems();
  if (missing.length) throw new Error(`Nobody can sign up as long as something is missing: ${missing.join(" ")}`);
  if (await one("select 1 from frondsight.members where email = $1", [email])) throw new Error(`${email} has an account already. For a new password: link ${email}`);
  return makeLink("signup", email);
}

/** Whether customers are here already. Then nothing is being set up any more, whatever keeps new ones out. Also when nobody can tell. */
export const hasCustomers = async (): Promise<boolean> => { try { return !!(await one("select 1 from frondsight.agreements limit 1")); } catch { return true; } };
/** A service where nobody can sign in yet, not even whoever runs it. */
export const isEmpty = async (): Promise<boolean> => { try { return !(await one(`select 1 from frondsight.members m where ${CAME} limit 1`)); } catch { return false; } };
