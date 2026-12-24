"use server";
import { can } from "@/lib/auth/roles.ts";
import { forgetKept } from "@/lib/core/kept.ts";
import { runSoon } from "@/lib/chores/soon.ts";
import { forgetScores } from "@/lib/insights/score.ts";
import { forgetLearned, SCORES } from "@/lib/insights/shown.ts";
import { domainToUnicode } from "node:url";
import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { readAim } from "@/lib/aim.ts";
import { ADDS, mayAddSite, openSite, openWorkspace, refusedText, sitesFor, workspacesFor } from "@/lib/auth/access.ts";
import { keepPref } from "@/lib/auth/prefs.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { HISTORY_MONTHS } from "@/lib/billing/plans.ts";
import { sql, type Queryable } from "@/lib/core/db.ts";
import { hosted } from "@/lib/core/env.ts";
import { forgetSite } from "@/lib/core/sites.ts";
import { NO_WEBSITE, readable, websiteOf } from "@/lib/core/website.ts";
import { carry } from "@/lib/href.ts";
import { eraseAccount as erase } from "@/lib/ingest/erase.ts";
import { joinDomains } from "@/lib/ingest/joined.ts";
import { amountsOf } from "@/lib/money/counted.ts";
import * as funnels from "@/lib/funnels.ts";
import { addSite, currencyOf, endSite, hostnamesOf, siteName, storeSite, timezoneOf } from "@/lib/workspace/sites.ts";
import { idOf, run, word, type Result } from "./run.ts";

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
    const name = siteName(word(form.get("name"), 60) || (website ? readable(website) : "")), hosts = website ? [website] : hostnamesOf(form.get("hostnames"));
    const twin = !form.has("again") && (await sitesFor(member.id)).find(site => hosts.some(host => site.hostnames.includes(host)));
    if (twin) return { twin: { id: twin.id, name: twin.name, host: readable(hosts.find(host => twin.hostnames.includes(host))!) } };
    id = await addSite(workspace.id, { name, hostnames: hosts, timezone: await timezoneOf(form.get("timezone")), currency: currencyOf(form.get("currency")), noun: word(form.get("account_noun"), 24).toLowerCase() || "account" });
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
  const name = siteName(form.get("name"));
  const months = Math.trunc(Number(form.get("retention_months"))), wanted = months >= 1 && months <= 120 ? months : null, kept = plans ? wanted : site.retention_months;
  // How long data is kept and the guard for personal data belong to whoever looks after the plan. A form without them changes neither.
  if (!plans && form.has("retention_months") && wanted !== kept) throw new Error(await refusedText(site.workspace_id, "plan"));
  // A site from before the install had many customers keeps what it has.
  if (hosted() && (kept ?? Infinity) > HISTORY_MONTHS && kept !== site.retention_months) throw new Error(`Visits and events are kept for at most ${HISTORY_MONTHS} months.`);
  await storeSite(site, {
    name, hostnames: hostnamesOf(form.get("hostnames")), timezone: await timezoneOf(form.get("timezone")), currency: currencyOf(form.get("currency")), account_noun: word(form.get("account_noun"), 24).toLowerCase() || "account", signup_event: word(form.get("signup_event"), 80) || "signup_completed",
    account_label_prop: word(form.get("account_label_prop"), 64) || null, account_link_template: link || null, privacy_guard: hosted() || (plans ? form.get("privacy_guard") === "on" : site.privacy_guard), retention_months: kept, short_days: shortDays(form.get("short_days")), aim: readAim(form.get("aim")), convert: form.get("convert") === "on",
  }, db => shared(form.get("shares"), site.id, db) ?? Promise.resolve());
  refresh();
});
/** How much a change of the currency would count anew, for the question that stands before it. Nobody is asked about a currency that does not exist. */
export const countedAnew = async (siteId: string, code?: string) => run(async () => { const { site } = await openSite(siteId, "manage"); if (code !== undefined) currencyOf(code); return { amounts: await amountsOf(site.id) }; });

/** Shows a site in another currency, or in its own with the others converted, from the sentence that says what is missing. */
export const countIn = async (siteId: string, code: string) => run(async () => { const { site } = await openSite(siteId, "manage"); await storeSite(site, { currency: currencyOf(code), convert: true }); refresh(); });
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
  const { site } = await openSite(siteId, "manage"), { joined, added } = joinDomains(site.hostnames, hostnamesOf(value));
  await sql("update frondsight.sites set joined = $2, hostnames = hostnames || array(select x from unnest($3::text[]) x where x <> all (hostnames)) where id = $1", [site.id, joined, added]);
  forgetSite(site.id); refresh(); return { joined: joined.map(domainToUnicode), added: added.map(domainToUnicode) };
});

/** Lets a domain in that already sends visits. Everything on its subdomains counts too. */
export const acceptHost = async (id: string, host: string) => run(async () => {
  const { site } = await openSite(id, "manage"), [name] = hostnamesOf(host);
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
    await endSite(site, member.email);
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

