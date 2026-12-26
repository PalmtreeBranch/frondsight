"use server";
import { forgetKept } from "@/lib/core/kept.ts";
import { runSoon } from "@/lib/chores/soon.ts";
import { forgetScores } from "@/lib/insights/score.ts";
import { forgetLearned, SCORES } from "@/lib/insights/shown.ts";
import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { readAim } from "@/lib/aim.ts";
import { countMatches, parseRule, type Rule } from "@/lib/alerts/rules.ts";
import { openSite, openWorkspace, workspacesFor } from "@/lib/auth/access.ts";
import { createKey as newKey, type KeyKind } from "@/lib/auth/keys.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { HISTORY_MONTHS } from "@/lib/billing/plans.ts";
import { sql, tx } from "@/lib/core/db.ts";
import { hosted } from "@/lib/core/env.ts";
import { forgetSite } from "@/lib/core/sites.ts";
import { createProductPair, defaultAimForSurface, makeSiteId, parseCurrency as currency, parseHostnames as hostnames, parseTimezone as timezone, readSurface } from "@/lib/core/surfaces.ts";
import { eraseAccount as erase } from "@/lib/ingest/erase.ts";
import { readRouteRules } from "@/lib/ingest/left-out.ts";
import { countAgain, moneyChanged } from "@/lib/money/counted.ts";
import { parseFunnel } from "@/lib/query/funnels.ts";
import { endSearch } from "@/lib/search/connection.ts";
import { roomFor } from "@/lib/workspace/caps.ts";
import { closeSite } from "@/lib/workspace/close.ts";
import { standing } from "@/lib/workspace/standing.ts";
import { idOf, run, word } from "./run.ts";

/* Sites */

/** Where a new site goes: into the workspace that was chosen, or into the only one where somebody may add a site. */
async function placeFor(memberId: string, chosen: unknown): Promise<string> {
  if (chosen) return String(chosen);
  const [first, second] = (await workspacesFor(memberId)).filter(place => place.role === "admin");
  if (!first) throw new Error("Only an admin can do this.");
  if (second) throw new Error("Choose the workspace that the site belongs to.");
  return first.id;
}

export async function createSite(_: unknown, form: FormData) {
  let id = "";
  const result = await run(async () => {
    const member = await requireMember(), { workspace } = await openWorkspace(await placeFor(member.id, form.get("workspace")), "admin");
    const name = word(form.get("name"), 60);
    if (!name) throw new Error("Give the site a name.");
    // The id stands on every page of the website, so with many customers it says nothing about them.
    id = makeSiteId(name);
    const surface = readSurface(form.get("surface"));
    const productGroup = word(form.get("product_group"), 60) || null;
    const rules = readRouteRules({ includeHosts: form.get("include_hosts"), includePaths: form.get("include_paths"), excludePaths: form.get("exclude_paths") });
    const aim = readAim(form.get("aim")) ?? defaultAimForSurface(surface);
    const values = [id, workspace.id, name, hostnames(form.get("hostnames")), timezone(form.get("timezone")), currency(form.get("currency")), word(form.get("account_noun"), 24).toLowerCase() || "account", hosted() ? HISTORY_MONTHS : null, surface, productGroup, JSON.stringify(rules), aim];
    await tx(async db => {
      await roomFor("sites", workspace.id, db);
      await db.query("insert into frondsight.sites (id, workspace_id, name, hostnames, timezone, currency, account_noun, retention_months, surface, product_group, route_rules, aim) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12)", values);
    });
    forgetSite(id);
  });
  if (result.ok) redirect(`/${id}`);
  return result;
}

/** Creates a paired Marketing site + Product Portal site atomically in one transaction. */
export async function createProductSites(_: unknown, form: FormData) {
  let target = "";
  const result = await run(async () => {
    const member = await requireMember(), { workspace } = await openWorkspace(await placeFor(member.id, form.get("workspace")), "admin");
    const split = form.get("split") === "path" ? "path" : "subdomain";
    const pair = await createProductPair({
      workspaceId: workspace.id,
      productGroup: form.get("product_group"),
      split,
      marketingHostnames: split === "path" ? form.get("shared_hostnames") ?? form.get("marketing_hostnames") : form.get("marketing_hostnames"),
      productHostnames: form.get("product_hostnames"),
      productPaths: form.get("product_paths"),
      timezone: form.get("timezone"),
      currency: form.get("currency"),
      accountNoun: form.get("account_noun"),
    });
    target = `/${pair.marketingSiteId}/settings?tab=install&paired=${encodeURIComponent(pair.productSiteId)}`;
  });
  if (result.ok) redirect(target);
  return result;
}

/** Switches on or off that accounts are rated by how likely they are to pay. Off, nothing that was worked out stays. */
export const rateAccounts = async (siteId: string, on: boolean) => run(async () => {
  const { site } = await openSite(siteId, "admin");
  await sql("update frondsight.sites set score = $2 where id = $1", [site.id, on === true]); forgetSite(site.id);
  if (on === true) await runSoon(SCORES, site.id); else { await forgetScores(site.id); await forgetLearned(site.id); }
  refresh();
});

/** Whether visits may be looked at one by one, on the pages and by assistants. */
export const showVisits = async (siteId: string, on: boolean) => run(async () => {
  const { site } = await openSite(siteId, "admin");
  await sql("update frondsight.sites set single_visits = $2 where id = $1", [site.id, on === true]); forgetSite(site.id); forgetKept(site.id); refresh();
});

const shortDays = (value: unknown) => { const days = Math.trunc(Number(value)); return days >= 1 && days <= 90 ? days : 0; };

export const saveSite = async (id: string, form: FormData) => run(async () => {
  const { site } = await openSite(id, "admin");
  const link = word(form.get("account_link_template"), 300);
  if (link && (!/^https?:\/\//.test(link) || !link.includes("{id}"))) throw new Error("The account link must start with https:// and contain {id}.");
  const name = word(form.get("name"), 60);
  if (!name) throw new Error("Give the site a name.");
  const months = Math.trunc(Number(form.get("retention_months"))), kept = months >= 1 && months <= 120 ? months : null;
  const maxRetention = hosted() ? ((await standing(site.workspace_id)).history ?? HISTORY_MONTHS) : null;
  // A site from before the install had many customers keeps what it has.
  if (maxRetention && (kept ?? Infinity) > maxRetention && kept !== site.retention_months) throw new Error(`Visits and events are kept for at most ${maxRetention} months.`);
  const unit = currency(form.get("currency")), convert = form.get("convert") === "on", keepClickIds = form.get("keep_click_ids") === "on";
  const surface = form.has("surface") ? readSurface(form.get("surface")) : site.surface;
  const productGroup = form.has("product_group") ? (word(form.get("product_group"), 60) || null) : site.product_group;
  const hasRules = form.has("include_hosts") || form.has("include_paths") || form.has("exclude_paths");
  const routeRules = hasRules ? readRouteRules({ includeHosts: form.get("include_hosts"), includePaths: form.get("include_paths"), excludePaths: form.get("exclude_paths") }) : (site.route_rules ?? {});
  const values = [site.id, name, hostnames(form.get("hostnames")), timezone(form.get("timezone")), unit, word(form.get("account_noun"), 24).toLowerCase() || "account", word(form.get("signup_event"), 80) || "signup_completed", word(form.get("account_label_prop"), 64) || null, link || null, hosted() || form.get("privacy_guard") === "on", kept, shortDays(form.get("short_days")), readAim(form.get("aim")), convert, keepClickIds, surface, productGroup, JSON.stringify(routeRules)];
  const counts = await tx(async db => {
    const { rows: [was] } = await db.query("select currency, convert from frondsight.sites where id = $1 for update", [site.id]);
    await db.query("update frondsight.sites set name = $2, hostnames = $3, timezone = $4, currency = $5, account_noun = $6, signup_event = $7, account_label_prop = $8, account_link_template = $9, privacy_guard = $10, retention_months = $11, short_days = $12, aim = $13, convert = $14, keep_click_ids = $15, surface = $16, product_group = $17, route_rules = $18::jsonb where id = $1", values);
    if (was.currency === unit && was.convert === convert) return false;
    await moneyChanged(db, site.id, was.currency, unit); return true;
  });
  forgetSite(site.id);
  // A small site is right at once. The rest of a large one follows in the background.
  if (counts) { if (convert) await runSoon("rates", null); await countAgain(site.id, { forMs: 3_000 }); await runSoon("money", site.id); forgetKept(site.id); }
  refresh();
});

/** Subscriptions that ended within so many days are a mistake or a test, and not a customer who left. */
export const leaveOutShort = async (id: string, days: number) => run(async () => {
  const { site } = await openSite(id, "admin");
  await sql("update frondsight.sites set short_days = $2 where id = $1", [site.id, shortDays(days)]);
  forgetSite(site.id); refresh();
});

/** Lets a domain in that already sends visits. Everything on its subdomains counts too. */
export const acceptHost = async (id: string, host: string) => run(async () => {
  const { site } = await openSite(id, "admin"), [name] = hostnames(host);
  if (!name) throw new Error("Choose a domain.");
  await sql("update frondsight.sites set hostnames = array_append(hostnames, $2) where id = $1 and not ($2 = any(hostnames)) and cardinality(hostnames) between 1 and 19", [site.id, name]);
  await sql("delete from frondsight.signals where site_id = $1 and kind = 'host' and detail = $2", [site.id, String(host)]);
  forgetSite(site.id); refresh();
});
export const hideSetup = async (id: string, hidden: boolean) => run(async () => { const { site } = await openSite(id, "admin"); await sql("update frondsight.sites set setup_hidden = $2 where id = $1", [site.id, hidden === true]); forgetSite(site.id); refresh(); });

export async function deleteSite(id: string, typed: string) {
  const result = await run(async () => {
    const { member, site } = await openSite(id, "admin", { locked: "fine" });
    if (word(typed, 100) !== site.name) throw new Error(`Write "${site.name}" to confirm.`);
    // A service keeps it for some days, in case it was a mistake.
    if (hosted()) return closeSite(site.id, member.email);
    await tx(async db => { await endSearch(db, { sites: [site.id] }); await db.query("delete from frondsight.sites where id = $1", [site.id]); }); forgetSite(site.id);
  });
  if (result.ok) redirect("/");
  return result;
}

/* Funnels */

export async function saveFunnel(siteId: string, id: string | null, input: unknown) {
  let saved = id;
  const result = await run(async () => {
    const { site } = await openSite(siteId, "admin"), f = parseFunnel(input), values = [site.id, f.name, f.entity, f.ordering, f.window_hours, JSON.stringify(f.steps)];
    const [row] = id
      ? await sql("update frondsight.funnels set name = $2, entity = $3, ordering = $4, window_hours = $5, steps = $6 where site_id = $1 and id = $7 returning id", [...values, idOf(id)])
      : await tx(async db => {
        await roomFor("funnels", site.id, db);
        return (await db.query("insert into frondsight.funnels (site_id, name, entity, ordering, window_hours, steps, position) values ($1, $2, $3, $4, $5, $6, (select coalesce(max(position), 0) + 1 from frondsight.funnels where site_id = $1)) returning id", values)).rows;
      });
    if (!row) throw new Error("This funnel no longer exists.");
    saved = row.id;
  });
  if (result.ok) redirect(`/${siteId}/funnels/${saved}`);
  return result;
}
export async function deleteFunnel(siteId: string, id: string) {
  const result = await run(async () => { const { site } = await openSite(siteId, "admin"); await sql("delete from frondsight.funnels where site_id = $1 and id = $2", [site.id, idOf(id)]); });
  if (result.ok) redirect(`/${siteId}/funnels`);
  return result;
}

/* Accounts */

export const setExcluded = async (siteId: string, accountId: string, excluded: boolean) => run(async () => {
  const { site } = await openSite(siteId, "admin");
  await sql("update frondsight.accounts set excluded = $3, excluded_by = 'manual' where site_id = $1 and id = $2", [site.id, String(accountId), excluded === true]);
  refresh();
});
export async function eraseAccount(siteId: string, accountId: string) {
  const result = await run(async () => { const { site } = await openSite(siteId, "admin", { locked: "fine" }); await erase(site.id, String(accountId)); });
  if (result.ok) redirect(`/${siteId}/accounts`);
  return result;
}

/* Alerts */

export const previewRule = async (siteId: string, input: unknown) => run(async () => {
  const { site } = await openSite(siteId);
  return { count: await countMatches(site.id, parseRule(input) as Rule) };
});
export const saveRule = async (siteId: string, input: unknown, id?: string) => run(async () => {
  const { site } = await openSite(siteId, "admin"), rule = parseRule(input), values = [site.id, rule.name, rule.kind, JSON.stringify(rule.config)];
  // A changed alert starts afresh, so it does not send a pile of messages about accounts that match its new form already.
  const [row] = id
    ? await sql("update frondsight.alert_rules set name = $2, kind = $3, config = $4, created_at = case when kind = $3 and config = $4::jsonb then created_at else now() end where site_id = $1 and id = $5 returning id", [...values, idOf(id)])
    : await tx(async db => { await roomFor("alerts", site.id, db); return (await db.query("insert into frondsight.alert_rules (site_id, name, kind, config) values ($1, $2, $3, $4) returning id", values)).rows; });
  if (!row) throw new Error("This alert no longer exists.");
  refresh();
});
export const toggleRule = async (siteId: string, id: string, enabled: boolean) => run(async () => {
  const { site } = await openSite(siteId, "admin");
  // Switching a rule on starts it afresh, so nothing that happened while it was off is sent.
  await sql("update frondsight.alert_rules set enabled = $3, created_at = case when $3 and not enabled then now() else created_at end where site_id = $1 and id = $2", [site.id, idOf(id), enabled === true]); refresh();
});
export const deleteRule = async (siteId: string, id: string) => run(async () => { const { site } = await openSite(siteId, "admin"); await sql("delete from frondsight.alert_rules where site_id = $1 and id = $2", [site.id, idOf(id)]); refresh(); });

/* Keys */

export const createKey = async (siteId: string, name: string, kind: KeyKind) => run(async () => {
  const { member, site } = await openSite(siteId, "admin");
  if (kind !== "read" && kind !== "write") throw new Error("Choose what the key may do.");
  const key = await tx(async db => { await roomFor("keys", site.id, db); return newKey(site.id, word(name, 60), kind, member.id, db); }); refresh();
  return { key };
});
export const deleteKey = async (siteId: string, id: string) => run(async () => { const { site } = await openSite(siteId, "admin", { locked: "fine" }); await sql("delete from frondsight.api_keys where site_id = $1 and id = $2", [site.id, idOf(id)]); refresh(); });
