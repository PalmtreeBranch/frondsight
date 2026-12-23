"use server";
import { domainToASCII } from "node:url";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { requireMember, startSession } from "@/lib/auth/session.ts";
import { checkEmail, checkPassword } from "@/lib/auth/rules.ts";
import { createKey as newKey, type KeyKind } from "@/lib/auth/keys.ts";
import { confirmPassword, setPassword } from "@/lib/auth/password.ts";
import { readAim } from "@/lib/aim.ts";
import { one, sql, tx } from "@/lib/core/db.ts";
import { encrypt, hashPassword, randomToken } from "@/lib/core/secret.ts";
import { forgetSite, siteById } from "@/lib/core/sites.ts";
import { notify, validSlackWebhook } from "@/lib/alerts/notify.ts";
import { countMatches, parseRule, type Rule } from "@/lib/alerts/rules.ts";
import { weeklyMessage } from "@/lib/alerts/weekly.ts";
import { eraseAccount as erase } from "@/lib/ingest/erase.ts";
import { parseFunnel } from "@/lib/query/funnels.ts";
import { sentNames } from "@/lib/query/known.ts";
import { connectStripe, disconnectStripe } from "@/lib/stripe/connect.ts";
import { readStripe, readStripeSoon } from "@/lib/stripe/run.ts";
import { addSource, changeSource, formerMapping, removeSource } from "@/lib/sync/change.ts";
import { checkSource, exploreSource } from "@/lib/sync/check.ts";
import { readerLogin, sourceUrl } from "@/lib/sync/connection.ts";
import { grantSql, parseMapping } from "@/lib/sync/mapping.ts";
import { listSources, syncSoon, syncSource } from "@/lib/sync/run.ts";
import { homeWorkspace } from "@/lib/workspace/workspaces.ts";
import { run } from "./run.ts";

const admin = () => requireMember("admin");
const siteOf = async (id: string) => { const site = await siteById(id, true); if (!site) throw new Error("This site no longer exists."); return site; };
const word = (value: unknown, max: number) => String(value ?? "").trim().slice(0, max);

function hostnames(value: unknown): string[] {
  const hosts = String(value ?? "").split(/[\s,]+/).filter(Boolean).map(host => host.replace(/^https?:\/\//i, "").replace(/[/:].*$/, "").replace(/^www\./i, "").toLowerCase());
  // Browsers write å, ä and ö in a domain as xn--, so that is how it is kept and compared.
  const kept = hosts.map(host => { const plain = domainToASCII(host); if (!/^[a-z0-9.-]+$/.test(plain)) throw new Error(`"${host}" is not a domain.`); return plain; });
  return [...new Set(kept)].slice(0, 20);
}
function timezone(value: unknown): string {
  const zone = word(value, 60) || "UTC";
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); return zone; } catch { throw new Error(`"${zone}" is not a time zone. Write it like Europe/Stockholm.`); }
}
function currency(value: unknown): string {
  const code = word(value, 3).toUpperCase();
  try { new Intl.NumberFormat("en", { style: "currency", currency: code }); return code; } catch { throw new Error("Write the currency as three letters, such as EUR."); }
}

/* Sites */

export async function createSite(_: unknown, form: FormData) {
  let id = "";
  const result = await run(async () => {
    await admin();
    const name = word(form.get("name"), 60);
    if (!name) throw new Error("Give the site a name.");
    id = `${name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "site"}-${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, "x")}`;
    await sql("insert into frondsight.sites (id, workspace_id, name, hostnames, timezone, currency, account_noun) values ($1, $2, $3, $4, $5, $6, $7)",
      [id, await homeWorkspace(), name, hostnames(form.get("hostnames")), timezone(form.get("timezone")), currency(form.get("currency")), word(form.get("account_noun"), 24).toLowerCase() || "account"]);
  });
  if (result.ok) redirect(`/${id}`);
  return result;
}

const shortDays = (value: unknown) => { const days = Math.trunc(Number(value)); return days >= 1 && days <= 90 ? days : 0; };

export const saveSite = async (id: string, form: FormData) => run(async () => {
  await admin(); await siteOf(id);
  const link = word(form.get("account_link_template"), 300);
  if (link && (!/^https?:\/\//.test(link) || !link.includes("{id}"))) throw new Error("The account link must start with https:// and contain {id}.");
  const name = word(form.get("name"), 60);
  if (!name) throw new Error("Give the site a name.");
  const months = Math.trunc(Number(form.get("retention_months")));
  await sql("update frondsight.sites set name = $2, hostnames = $3, timezone = $4, currency = $5, account_noun = $6, signup_event = $7, account_label_prop = $8, account_link_template = $9, privacy_guard = $10, retention_months = $11, short_days = $12, aim = $13 where id = $1",
    [id, name, hostnames(form.get("hostnames")), timezone(form.get("timezone")), currency(form.get("currency")), word(form.get("account_noun"), 24).toLowerCase() || "account", word(form.get("signup_event"), 80) || "signup_completed", word(form.get("account_label_prop"), 64) || null, link || null, form.get("privacy_guard") === "on", months >= 1 && months <= 120 ? months : null, shortDays(form.get("short_days")), readAim(form.get("aim"))]);
  forgetSite(id); refresh();
});

/** Subscriptions that ended within so many days are a mistake or a test, and not a customer who left. */
export const leaveOutShort = async (id: string, days: number) => run(async () => {
  await admin(); await siteOf(id);
  await sql("update frondsight.sites set short_days = $2 where id = $1", [id, shortDays(days)]);
  forgetSite(id); refresh();
});

/** Lets a domain in that already sends visits. Everything on its subdomains counts too. */
export const acceptHost = async (id: string, host: string) => run(async () => {
  await admin(); await siteOf(id);
  const [name] = hostnames(host);
  if (!name) throw new Error("Choose a domain.");
  await sql("update frondsight.sites set hostnames = array_append(hostnames, $2) where id = $1 and not ($2 = any(hostnames)) and cardinality(hostnames) between 1 and 19", [id, name]);
  await sql("delete from frondsight.signals where site_id = $1 and kind = 'host' and detail = $2", [id, host]);
  forgetSite(id); refresh();
});
export const hideSetup = async (id: string, hidden: boolean) => run(async () => { await admin(); await sql("update frondsight.sites set setup_hidden = $2 where id = $1", [id, hidden]); forgetSite(id); refresh(); });

export async function deleteSite(id: string, typed: string) {
  const result = await run(async () => {
    await admin();
    const site = await siteOf(id);
    if (typed.trim() !== site.name) throw new Error(`Write "${site.name}" to confirm.`);
    await sql("delete from frondsight.sites where id = $1", [id]); forgetSite(id);
  });
  if (result.ok) redirect("/");
  return result;
}

/* Funnels */

export async function saveFunnel(siteId: string, id: string | null, input: unknown) {
  let saved = id;
  const result = await run(async () => {
    await admin(); await siteOf(siteId);
    const f = parseFunnel(input), values = [siteId, f.name, f.entity, f.ordering, f.window_hours, JSON.stringify(f.steps)];
    const row = id
      ? await one("update frondsight.funnels set name = $2, entity = $3, ordering = $4, window_hours = $5, steps = $6 where site_id = $1 and id = $7 returning id", [...values, id])
      : await one("insert into frondsight.funnels (site_id, name, entity, ordering, window_hours, steps, position) values ($1, $2, $3, $4, $5, $6, (select coalesce(max(position), 0) + 1 from frondsight.funnels where site_id = $1)) returning id", values);
    if (!row) throw new Error("This funnel no longer exists.");
    saved = row.id;
  });
  if (result.ok) redirect(`/${siteId}/funnels/${saved}`);
  return result;
}
export async function deleteFunnel(siteId: string, id: string) {
  const result = await run(async () => { await admin(); await sql("delete from frondsight.funnels where site_id = $1 and id = $2", [siteId, id]); });
  if (result.ok) redirect(`/${siteId}/funnels`);
  return result;
}

/* Accounts */

export const setExcluded = async (siteId: string, accountId: string, excluded: boolean) => run(async () => {
  await admin();
  await sql("update frondsight.accounts set excluded = $3, excluded_by = 'manual' where site_id = $1 and id = $2", [siteId, accountId, excluded]);
  refresh();
});
export async function eraseAccount(siteId: string, accountId: string) {
  const result = await run(async () => { await admin(); await erase(siteId, accountId); });
  if (result.ok) redirect(`/${siteId}/accounts`);
  return result;
}

/* Alerts */

export const previewRule = async (siteId: string, input: unknown) => run(async () => {
  await requireMember();
  return { count: await countMatches(siteId, parseRule(input) as Rule) };
});
export const saveRule = async (siteId: string, input: unknown, id?: string) => run(async () => {
  await admin(); await siteOf(siteId);
  const rule = parseRule(input), values = [siteId, rule.name, rule.kind, JSON.stringify(rule.config)];
  // A changed alert starts afresh, so it does not send a pile of messages about accounts that match its new form already.
  const row = id
    ? await one("update frondsight.alert_rules set name = $2, kind = $3, config = $4, created_at = case when kind = $3 and config = $4::jsonb then created_at else now() end where site_id = $1 and id = $5 returning id", [...values, id])
    : await one("insert into frondsight.alert_rules (site_id, name, kind, config) values ($1, $2, $3, $4) returning id", values);
  if (!row) throw new Error("This alert no longer exists.");
  refresh();
});
export const toggleRule = async (siteId: string, id: string, enabled: boolean) => run(async () => {
  await admin();
  // Switching a rule on starts it afresh, so nothing that happened while it was off is sent.
  await sql("update frondsight.alert_rules set enabled = $3, created_at = case when $3 and not enabled then now() else created_at end where site_id = $1 and id = $2", [siteId, id, enabled]); refresh();
});
export const deleteRule = async (siteId: string, id: string) => run(async () => { await admin(); await sql("delete from frondsight.alert_rules where site_id = $1 and id = $2", [siteId, id]); refresh(); });

export const saveDelivery = async (siteId: string, form: FormData) => run(async () => {
  await admin(); await siteOf(siteId);
  const webhook = word(form.get("slack"), 300), clear = form.get("slack_remove") === "on";
  if (webhook && !validSlackWebhook(webhook)) throw new Error("A Slack webhook starts with https://hooks.slack.com/.");
  const emails = word(form.get("emails"), 1000).split(/[\s,;]+/).filter(Boolean).map(checkEmail).slice(0, 20);
  await sql("update frondsight.sites set alert_emails = $2, weekly_summary = $3, slack_webhook_enc = case when $4 then null else coalesce($5, slack_webhook_enc) end where id = $1", [siteId, emails, form.get("weekly_summary") === "on", clear, webhook ? encrypt(webhook) : null]);
  forgetSite(siteId); refresh();
});
export const sendTest = async (siteId: string) => run(async () => { await admin(); return notify(await siteOf(siteId), await weeklyMessage(await siteOf(siteId))); });

/* Data */

/** The names of tables and columns, and what the suggestions have to know about this site. */
export const lookAtSource = async (siteId: string, id: string | null, urlEnv: string) => run(async () => {
  await admin(); const site = await siteOf(siteId), env = word(urlEnv, 80);
  const [found, sent, sources, stripe, former] = await Promise.all([exploreSource(env), sentNames(siteId), listSources(siteId), one("select 1 from frondsight.stripe_connections where site_id = $1", [siteId]), id ? undefined : formerMapping(siteId, env)]);
  // A second database can bring the same event as the first.
  const others = sources.filter(source => source.id !== id).flatMap(source => (source.mapping.events ?? []).flatMap(stream => (typeof stream.event === "string" ? [stream.event] : [])));
  return { ...found, former, site: { signup: site.signup_event, currency: site.currency, sent: [...new Set([...sent, ...others])], stripe: !!stripe || !!site.stripe_secret_enc, stripeKey: !!stripe } };
});
export const testSource = async (siteId: string, input: { url_env: string; mapping: string }) => run(async () => {
  await admin(); const site = await siteOf(siteId);
  const mapping = readMapping(input.mapping), env = word(input.url_env, 80), check = await checkSource(env, mapping, site);
  return { check, grants: grantSql(mapping, { rls: check.rls, role: check.user && !check.mighty ? check.user : undefined }), login: readerLogin(env) };
});
function readMapping(text: string) {
  let data: unknown;
  try { data = JSON.parse(text); } catch (error) { throw new Error(`The mapping is not valid JSON: ${(error as Error).message}`); }
  return parseMapping(data);
}
/** `forget` also removes the events of lines that are no longer read. */
export const saveSource = async (siteId: string, id: string | null, input: { name: string; url_env: string; mapping: string; forget?: boolean }) => run(async () => {
  await admin(); await siteOf(siteId);
  const mapping = readMapping(input.mapping), name = word(input.name, 60) || "Database", env = word(input.url_env, 80);
  sourceUrl(env);
  const next = { name, url_env: env, mapping }, forget = input.forget === true;
  if (id) await changeSource(siteId, id, next, forget);
  const source = id ?? await addSource(siteId, next, forget);
  // The first read can take minutes, so it runs after the answer. The page shows how far it got.
  after(() => syncSoon(source).catch(error => console.error("[frondsight] first sync failed:", error.message)));
  refresh();
  return { id: source };
});
export const syncNow = async (siteId: string, id: string) => run(async () => {
  await admin();
  if (!(await one("select 1 from frondsight.sources where site_id = $1 and id = $2", [siteId, id]))) throw new Error("This source no longer exists.");
  const result = await syncSource(id); refresh();
  if (result.error) throw new Error(result.error);
  return { events: result.events, subscriptions: result.subscriptions, leads: result.leads, skipped: !!result.skipped };
});
export const toggleSource = async (siteId: string, id: string, enabled: boolean) => run(async () => { await admin(); await sql("update frondsight.sources set enabled = $3 where site_id = $1 and id = $2", [siteId, id, enabled]); refresh(); });
export const deleteSource = async (siteId: string, id: string, forget = false) => run(async () => { await admin(); const removed = await removeSource(siteId, id, forget === true); refresh(); return removed; });

export const linkStripe = async (siteId: string, form: FormData) => run(async () => {
  await admin(); await siteOf(siteId);
  await connectStripe(siteId, word(form.get("key"), 300));
  // Years of payments can take minutes, so they are read after the answer. The page shows how far it got.
  after(() => readStripeSoon(siteId).catch(error => console.error("[frondsight] first read from Stripe failed:", error.message)));
  refresh();
});
export const askStripe = async (siteId: string) => run(async () => {
  await admin();
  const round = await readStripe(siteId, { forMs: 20_000 }); refresh();
  if (round.error) throw new Error(round.error);
  return { busy: !!round.skipped };
});
export const unlinkStripe = async (siteId: string) => run(async () => { await admin(); await disconnectStripe(siteId); refresh(); });

/** The secret of a webhook, for who wants payments the moment they happen. */
export const saveStripe = async (siteId: string, form: FormData) => run(async () => {
  await admin(); await siteOf(siteId);
  const secret = word(form.get("secret"), 200);
  if (secret && !secret.startsWith("whsec_")) throw new Error("The signing secret starts with whsec_. Copy it from the webhook in Stripe.");
  await sql("update frondsight.sites set stripe_secret_enc = $2 where id = $1", [siteId, secret ? encrypt(secret) : null]);
  // What was heard so far came from the former endpoint.
  await sql("delete from frondsight.signals where site_id = $1 and kind like 'stripe%'", [siteId]);
  forgetSite(siteId); refresh();
});

export const createKey = async (siteId: string, name: string, kind: KeyKind) => run(async () => {
  await admin(); await siteOf(siteId);
  if (kind !== "read" && kind !== "write") throw new Error("Choose what the key may do.");
  const key = await newKey(siteId, name, kind); refresh();
  return { key };
});
export const deleteKey = async (siteId: string, id: string) => run(async () => { await admin(); await sql("delete from frondsight.api_keys where site_id = $1 and id = $2", [siteId, id]); refresh(); });

/* Team */

export const addMember = async (form: FormData) => run(async () => {
  await admin();
  const email = checkEmail(form.get("email")), role = form.get("role") === "admin" ? "admin" : "viewer", password = randomToken(12), hash = await hashPassword(password);
  await tx(async db => {
    // Version 0.2 gives nobody a place in a workspace. Whoever it added after an update was taken back is a member here already, and gets one now.
    const [{ id }] = (await db.query("insert into frondsight.members as m (email, password_hash) values ($1, $2) on conflict (email) do update set password_hash = excluded.password_hash, session_epoch = m.session_epoch + 1 returning id", [email, hash])).rows;
    const placed = (await db.query("insert into frondsight.workspace_members (workspace_id, member_id, role) values ($1, $2, $3) on conflict do nothing returning 1", [await homeWorkspace(db), id, role])).rows.length;
    if (!placed) throw new Error("This person already has access.");
  });
  refresh();
  return { email, password };
});
export const removeMember = async (id: string) => run(async () => {
  const me = await admin();
  if (me.id === id) throw new Error("You cannot remove yourself.");
  await sql("delete from frondsight.members where id = $1", [id]); refresh();
});
/** A new password for somebody who lost theirs. Their devices are signed out, and their apps disconnected. */
export const resetPassword = async (id: string) => run(async () => {
  const me = await admin();
  if (me.id === id) throw new Error("Change your own password below.");
  const password = randomToken(12), member = await setPassword(id, password);
  if (!member) throw new Error("This person no longer has access.");
  return { email: member.email, password };
});
export const setRole = async (id: string, role: "admin" | "viewer") => run(async () => {
  const me = await admin();
  // Nobody changes their own role, so there is always an admin left.
  if (me.id === id) throw new Error("Another admin has to change your role.");
  await sql("update frondsight.workspace_members set role = $3 where workspace_id = $1 and member_id = $2", [await homeWorkspace(), id, role === "admin" ? "admin" : "viewer"]); refresh();
});
export const changePassword = async (form: FormData) => run(async () => {
  const me = await requireMember();
  await confirmPassword(me.id, form.get("current"));
  await startSession((await setPassword(me.id, checkPassword(form.get("next"))))!);
});
