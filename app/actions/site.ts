"use server";
import { can } from "@/lib/auth/roles.ts";
import { forgetKept } from "@/lib/core/kept.ts";
import { ICON } from "@/lib/chores/icons.ts";
import { runSoon } from "@/lib/chores/soon.ts";
import { forgetScores } from "@/lib/insights/score.ts";
import { forgetLearned, SCORES } from "@/lib/insights/shown.ts";
import { domainToASCII, domainToUnicode } from "node:url";
import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { readAim } from "@/lib/aim.ts";
import { ADDS, mayAddSite, openSite, openWorkspace, outOfLists, refusedText, sitesFor, workspacesFor } from "@/lib/auth/access.ts";
import { createKey as newKey, type KeyKind } from "@/lib/auth/keys.ts";
import { keepPref } from "@/lib/auth/prefs.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { HISTORY_MONTHS } from "@/lib/billing/plans.ts";
import { sql, tx, type Queryable } from "@/lib/core/db.ts";
import { hosted } from "@/lib/core/env.ts";
import { randomId, randomToken } from "@/lib/core/secret.ts";
import { forgetSite } from "@/lib/core/sites.ts";
import { NO_WEBSITE, readable, websiteOf } from "@/lib/core/website.ts";
import { carry } from "@/lib/href.ts";
import { eraseAccount as erase } from "@/lib/ingest/erase.ts";
import { joinDomains } from "@/lib/ingest/joined.ts";
import { amountsOf, countAgain, moneyChanged } from "@/lib/money/counted.ts";
import * as funnels from "@/lib/funnels.ts";
import { endSearch } from "@/lib/search/connection.ts";
import { roomFor } from "@/lib/workspace/caps.ts";
import { closeSite } from "@/lib/workspace/close.ts";
import { idOf, run, word, type Result } from "./run.ts";

function hostnames(value: unknown): string[] {
  const hosts = String(value ?? "").split(/[\s,]+/).filter(Boolean).map(host => host.replace(/^https?:\/\//i, "").replace(/[/:].*$/, "").replace(/^www\./i, "").toLowerCase());
  // Browsers write å, ä and ö in a domain as xn--, so that is how it is kept and compared.
  const kept = hosts.map(host => { const plain = domainToASCII(host); if (!/^[a-z0-9.-]+$/.test(plain)) throw new Error(`"${host}" is not a domain.`); return plain; });
  return [...new Set(kept)].slice(0, 20);
}
/** What this runtime calls a time zone. Every name of the same one gives the same. */
const zoneCalled = (name: string): string | undefined => { try { return new Intl.DateTimeFormat("en", { timeZone: name }).resolvedOptions().timeZone; } catch { return undefined; } };
/**
 * A time zone by a name that the database knows, because retention, accounts and others work out their days there. Browsers go on calling some by
 * the old name, such as Asia/Calcutta for all of India, and the lists of many servers only have the new one, Asia/Kolkata.
 */
async function timezone(value: unknown): Promise<string> {
  const zone = word(value, 60) || "UTC", called = zoneCalled(zone);
  if (!called) throw new Error(`"${zone}" is not a time zone. Write it like Europe/Stockholm.`);
  const known = (await sql<{ name: string }>("select name from pg_timezone_names where name !~ '^(posix|right)/' order by name")).map(({ name }) => name), found = known.includes(zone) ? zone : known.find(name => zoneCalled(name) === called);
  if (!found) throw new Error(`The database does not know the time zone "${zone}". Choose another one with the same clock.`);
  return found;
}
function currency(value: unknown): string {
  const code = word(value, 3).toUpperCase();
  try { new Intl.NumberFormat("en", { style: "currency", currency: code }); return code; } catch { throw new Error("Write the currency as three letters, such as EUR."); }
}

/* Sites */

/** Where a new site goes: into the workspace that was chosen, or into the only one where somebody may add a site. */
async function placeFor(memberId: string, chosen: unknown): Promise<string> {
  if (chosen) return String(chosen);
  const [first, second] = (await workspacesFor(memberId)).filter(mayAddSite);
  if (!first) throw new Error(ADDS);
  if (second) throw new Error("Choose the workspace that the site belongs to.");
  return first.id;
}

/** A site that somebody has already, for the domain that they add once more. */
export interface Twin { id: string; name: string; host: string }
/**
 * The address of the website is enough: the site is called after it, and counts visits there and nowhere else. Whoever opened
 * the other fields sends a name and the domains instead. For a domain that is there already the site comes back, and `again`
 * makes a second one all the same.
 */
export async function createSite(_: unknown, form: FormData): Promise<Result<{ twin?: Twin }>> {
  let id = "";
  const result = await run<{ twin?: Twin }>(async () => {
    const member = await requireMember(), { workspace } = await openWorkspace(await placeFor(member.id, form.get("workspace")), "manage");
    const website = form.has("website") ? websiteOf(form.get("website")) : undefined;
    if (form.has("website") && !website) throw new Error(NO_WEBSITE);
    const name = word(form.get("name"), 60) || (website ? readable(website).slice(0, 60) : ""), hosts = website ? [website] : hostnames(form.get("hostnames"));
    if (!name) throw new Error("Give the site a name.");
    const twin = !form.has("again") && (await sitesFor(member.id)).find(site => hosts.some(host => site.hostnames.includes(host)));
    if (twin) return { twin: { id: twin.id, name: twin.name, host: readable(hosts.find(host => twin.hostnames.includes(host))!) } };
    // The id stands on every page of the website, so with many customers it says nothing about them.
    id = hosted() ? randomId(12) : `${name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "site"}-${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, "x")}`;
    const values = [id, workspace.id, name, hosts, await timezone(form.get("timezone")), currency(form.get("currency")), word(form.get("account_noun"), 24).toLowerCase() || "account", hosted() ? HISTORY_MONTHS : null];
    await tx(async db => {
      await roomFor("sites", workspace.id, db);
      await db.query("insert into frondsight.sites (id, workspace_id, name, hostnames, timezone, currency, account_noun, retention_months, convert) values ($1, $2, $3, $4, $5, $6, $7, $8, true)", values);
    });
    await runSoon(ICON, id);
  });
  if (result.ok && !result.twin) redirect(`/${id}`);
  return result;
}

/** Switches on or off that accounts are rated by how likely they are to pay. Off, nothing that was worked out stays. */
export const rateAccounts = async (siteId: string, on: boolean) => run(async () => {
  const { site } = await openSite(siteId, "manage");
  await sql("update frondsight.sites set score = $2 where id = $1", [site.id, on === true]); forgetSite(site.id);
  if (on === true) await runSoon(SCORES, site.id); else { await forgetScores(site.id); await forgetLearned(site.id); }
  refresh();
});

/** Whether visits may be looked at one by one, on the pages and by assistants. */
export const showVisits = async (siteId: string, on: boolean) => run(async () => {
  const { site } = await openSite(siteId, "manage");
  await sql("update frondsight.sites set single_visits = $2 where id = $1", [site.id, on === true]); forgetSite(site.id); forgetKept(site.id); refresh();
});

/** Whether several people share an account. By itself it goes by whether somebody is in one that goes by another id. A form from before an update does not ask. */
const shared = (value: unknown, siteId: string, db: Queryable) => (["auto", "shared", "user"].includes(String(value)) ? db.query(`update frondsight.sites s set accounts_fixed = $2 <> 'auto',
  own_accounts = case $2 when 'shared' then true when 'user' then false else (own_accounts and not accounts_fixed) or exists (select 1 from frondsight.users u where u.site_id = s.id and u.account_id <> u.id) end where id = $1`, [siteId, value]) : undefined);
const shortDays = (value: unknown) => { const days = Math.trunc(Number(value)); return days >= 1 && days <= 90 ? days : 0; };

export const saveSite = async (id: string, form: FormData) => run(async () => {
  const { member, site } = await openSite(id, "manage"), plans = can(member.role, "plan");
  const link = word(form.get("account_link_template"), 300);
  if (link && (!/^https?:\/\//.test(link) || !link.includes("{id}"))) throw new Error("The account link must start with https:// and contain {id}.");
  const name = word(form.get("name"), 60);
  if (!name) throw new Error("Give the site a name.");
  const months = Math.trunc(Number(form.get("retention_months"))), wanted = months >= 1 && months <= 120 ? months : null, kept = plans ? wanted : site.retention_months;
  // How long data is kept and the guard for personal data belong to whoever looks after the plan. A form without them changes neither.
  if (!plans && form.has("retention_months") && wanted !== kept) throw new Error(await refusedText(site.workspace_id, "plan"));
  // A site from before the install had many customers keeps what it has.
  if (hosted() && (kept ?? Infinity) > HISTORY_MONTHS && kept !== site.retention_months) throw new Error(`Visits and events are kept for at most ${HISTORY_MONTHS} months.`);
  const unit = currency(form.get("currency")), convert = form.get("convert") === "on";
  const values = [site.id, name, hostnames(form.get("hostnames")), await timezone(form.get("timezone")), unit, word(form.get("account_noun"), 24).toLowerCase() || "account", word(form.get("signup_event"), 80) || "signup_completed", word(form.get("account_label_prop"), 64) || null, link || null, hosted() || (plans ? form.get("privacy_guard") === "on" : site.privacy_guard), kept, shortDays(form.get("short_days")), readAim(form.get("aim")), convert];
  const counts = await tx(async db => {
    const { rows: [was] } = await db.query("select currency, convert from frondsight.sites where id = $1 for update", [site.id]);
    await db.query("update frondsight.sites set name = $2, hostnames = $3, timezone = $4, currency = $5, account_noun = $6, signup_event = $7, account_label_prop = $8, account_link_template = $9, privacy_guard = $10, retention_months = $11, short_days = $12, aim = $13, convert = $14 where id = $1", values);
    await shared(form.get("shares"), site.id, db);
    if (was.currency === unit && was.convert === convert) return false;
    await moneyChanged(db, site.id, was.currency, unit); return true;
  });
  forgetSite(site.id);
  if ((values[2] as string[])[0] !== site.hostnames[0]) await runSoon(ICON, site.id);
  // A small site is right at once. The rest of a large one follows in the background.
  if (counts) await recounted(site.id, convert);
  refresh();
});
/** After a change of the currency or of the switch. */
async function recounted(siteId: string, convert: boolean) { if (convert) await runSoon("rates", null); await countAgain(siteId, { forMs: 3_000 }); await runSoon("money", siteId); forgetKept(siteId); }

/** How much a change of the currency would count anew, for the question that stands before it. Nobody is asked about a currency that does not exist. */
export const countedAnew = async (siteId: string, code?: string) => run(async () => { const { site } = await openSite(siteId, "manage"); if (code !== undefined) currency(code); return { amounts: await amountsOf(site.id) }; });

/** Shows a site in another currency, or in its own with the others converted, from the sentence that says what is missing. */
export const countIn = async (siteId: string, code: string) => run(async () => {
  const { site } = await openSite(siteId, "manage"), unit = currency(code);
  const counts = await tx(async db => {
    const { rows: [was] } = await db.query("select currency, convert from frondsight.sites where id = $1 for update", [site.id]);
    if (was.currency === unit && was.convert) return false;
    await db.query("update frondsight.sites set currency = $2, convert = true where id = $1", [site.id, unit]);
    await moneyChanged(db, site.id, was.currency, unit); return true;
  });
  forgetSite(site.id);
  if (counts) await recounted(site.id, true);
  refresh();
});
/** Somebody was asked whether the site should show what it sells in, and wants it to stay. They are not asked again. */
export const keepCurrency = async (siteId: string) => run(async () => { const { site, member } = await openSite(siteId, "manage"); await keepPref(member.id, `currency:${site.id}`, site.currency); refresh(); });

/** Subscriptions that ended within so many days are a mistake or a test, and not a customer who left. */
export const leaveOutShort = async (id: string, days: number) => run(async () => {
  const { site } = await openSite(id, "manage");
  await sql("update frondsight.sites set short_days = $2 where id = $1", [site.id, shortDays(days)]);
  forgetSite(site.id); refresh();
});

/** The domains between which the id of a visitor who agreed goes along. Visits on all of them are let in. */
export const joinHosts = async (siteId: string, value: string) => run(async () => {
  const { site } = await openSite(siteId, "manage"), { joined, added } = joinDomains(site.hostnames, hostnames(value));
  await sql("update frondsight.sites set joined = $2, hostnames = hostnames || array(select x from unnest($3::text[]) x where x <> all (hostnames)) where id = $1", [site.id, joined, added]);
  forgetSite(site.id); refresh(); return { joined: joined.map(domainToUnicode), added: added.map(domainToUnicode) };
});

/** Lets a domain in that already sends visits. Everything on its subdomains counts too. */
export const acceptHost = async (id: string, host: string) => run(async () => {
  const { site } = await openSite(id, "manage"), [name] = hostnames(host);
  if (!name) throw new Error("Choose a domain.");
  const [now] = await sql<{ in: boolean }>("update frondsight.sites set hostnames = case when cardinality(hostnames) between 1 and 19 and $2 <> all (hostnames) then array_append(hostnames, $2) else hostnames end where id = $1 returning hostnames = '{}' or $2 = any (hostnames) as in", [site.id, name]);
  if (now && !now.in) throw new Error("A site can have 20 domains at most. Take one off the list first, under Settings, Site.");
  forgetSite(site.id); refresh();
});
export const hideSetup = async (id: string, hidden: boolean) => run(async () => { const { site } = await openSite(id, "manage"); await sql("update frondsight.sites set setup_hidden = $2 where id = $1", [site.id, hidden === true]); forgetSite(site.id); refresh(); });

export async function deleteSite(id: string, typed: string) {
  const result = await run(async () => {
    const { member, site } = await openSite(id, "delete", { locked: "fine" });
    if (word(typed, 100) !== site.name) throw new Error(`Write "${site.name}" to confirm.`);
    // A service keeps it for some days, in case it was a mistake.
    if (hosted()) return closeSite(site.id, member.email);
    await tx(async db => { await outOfLists(db, [site.id]); await endSearch(db, { sites: [site.id] }); await db.query("delete from frondsight.sites where id = $1", [site.id]); }); forgetSite(site.id);
  });
  if (result.ok) redirect("/");
  return result;
}

/* Funnels */

/** `along` is the search part of the page that it is done on, so the period and the filters stay as they are. */
export async function saveFunnel(siteId: string, id: string | null, input: unknown, along?: string) {
  let saved = id;
  const result = await run(async () => {
    const { site } = await openSite(siteId, "manage"), row = id ? await funnels.changeFunnel(site, id, input) : await funnels.addFunnel(site, input);
    if ("id" in row) saved = String(row.id);
  });
  if (result.ok) redirect(carry(`/${siteId}/funnels/${saved}`, new URLSearchParams(String(along ?? ""))));
  return result;
}
export async function deleteFunnel(siteId: string, id: string, along?: string) {
  // One that somebody else has deleted a moment ago is gone as well.
  const result = await run(async () => { const { site } = await openSite(siteId, "manage"); await funnels.deleteFunnel(site, id).catch(error => { if (error.message !== funnels.FUNNEL_GONE) throw error; }); });
  if (result.ok) redirect(carry(`/${siteId}/funnels`, new URLSearchParams(String(along ?? ""))));
  return result;
}
export const switchFunnel = async (siteId: string, id: string, on: boolean) => run(async () => { const { site } = await openSite(siteId, "manage"); await funnels.switchFunnel(site, id, on); refresh(); });
export const orderFunnels = async (siteId: string, ids: string[]) => run(async () => { const { site } = await openSite(siteId, "manage"); await funnels.orderFunnels(site, ids); refresh(); });

/* Accounts */

export const setExcluded = async (siteId: string, accountId: string, excluded: boolean) => run(async () => {
  const { site } = await openSite(siteId, "manage");
  await sql("update frondsight.accounts set excluded = $3, excluded_by = 'manual' where site_id = $1 and id = $2", [site.id, String(accountId), excluded === true]); forgetKept(site.id);
  refresh();
});
export async function eraseAccount(siteId: string, accountId: string) {
  const result = await run(async () => { const { site } = await openSite(siteId, "erase", { locked: "fine" }); await erase(site.id, String(accountId)); });
  if (result.ok) redirect(`/${siteId}/accounts`);
  return result;
}

/* Keys */

export const createKey = async (siteId: string, name: string, kind: KeyKind) => run(async () => {
  const { member, site } = await openSite(siteId, "keys");
  if (kind !== "read" && kind !== "write") throw new Error("Choose what the key may do.");
  const key = await tx(async db => { await roomFor("keys", site.id, db); return newKey(site.id, word(name, 60), kind, member.id, db); }); refresh();
  return { key };
});
export const deleteKey = async (siteId: string, id: string) => run(async () => { const { site } = await openSite(siteId, "keys", { locked: "fine" }); await sql("delete from frondsight.api_keys where site_id = $1 and id = $2", [site.id, idOf(id)]); refresh(); });
