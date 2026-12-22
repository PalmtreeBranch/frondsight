"use server";
import { after } from "next/server";
import { refresh } from "next/cache";
import { requireMember } from "@/lib/auth/session.ts";
import { one, sql } from "@/lib/core/db.ts";
import { applyRulesSoon, parseRules, saveRules, type RuleInput } from "@/lib/core/rules.ts";
import { siteById } from "@/lib/core/sites.ts";
import { cleanCampaignId, listCampaigns } from "@/lib/ingest/campaign.ts";
import { removeLead as dropLead, tieLead as tie } from "@/lib/ingest/leads.ts";
import { cleanCampaign, cleanText } from "@/lib/ingest/privacy.ts";
import { taggedUrl, TAGS, type Tags } from "@/lib/links.ts";
import { accountName } from "@/lib/names.ts";
import { deleteSpend, overlaps, parseSpend, readSpend, renameCampaign, saveSpend, type SpendDefaults, type SpendGroup } from "@/lib/spend.ts";
import { run } from "./run.ts";

/** Everything about where customers come from: campaign links, ad spend, channel rules and leads. Only an admin changes them. */
async function open(siteId: string) {
  await requireMember("admin");
  const site = await siteById(siteId, true);
  if (!site) throw new Error("This site no longer exists.");
  return site;
}

/** A long history takes a while to sort again, so that happens after the answer. */
const sortSoon = (siteId: string) => after(() => applyRulesSoon(siteId).catch(error => console.error("[frondsight] channel rules were not applied:", error.message)));

export const saveLink = async (siteId: string, input: { name: string; url: string; tags: Tags }) => run(async () => {
  await open(siteId);
  const tags = Object.fromEntries(TAGS.map(tag => [tag, cleanCampaign(input.tags?.[tag])])) as Record<(typeof TAGS)[number], string | null>;
  const name = cleanText(String(input.name ?? "").trim(), 80).trim() || [tags.utm_source, tags.utm_campaign].filter(Boolean).join(", ");
  if (!tags.utm_source) throw new Error("Write a source, such as newsletter. It says where the link is.");
  const url = taggedUrl(String(input.url ?? "").slice(0, 1_500), tags);
  const same = await one("select name from frondsight.links where site_id = $1 and url = $2", [siteId, url]);
  if (same) throw new Error(`This link is saved already, as "${same.name}".`);
  if ((await one("select count(*)::int as n from frondsight.links where site_id = $1", [siteId]))!.n >= 1_000) throw new Error("There are 1,000 saved links. Remove some that you no longer use.");
  await sql("insert into frondsight.links (site_id, name, url, utm_source, utm_medium, utm_campaign, utm_content, utm_term) values ($1, $2, $3, $4, $5, $6, $7, $8)", [siteId, name, url, ...TAGS.map(tag => tags[tag])]);
  refresh();
});
export const deleteLink = async (siteId: string, id: string) => run(async () => { await open(siteId); await sql("delete from frondsight.links where site_id = $1 and id = $2", [siteId, id]); refresh(); });

/** Reads what was pasted without saving it, so mistakes show up first. */
export const previewSpend = async (siteId: string, text: string, defaults: SpendDefaults) => run(async () => {
  const site = await open(siteId), { rows, problems, notes = [], ask = null } = readSpend(String(text ?? ""), site, defaults ?? {}), doubled = await overlaps(siteId, rows);
  if (rows.length && !rows.some(row => row.campaignId) && (await listCampaigns(siteId, new Date(Date.now() - 90 * 86_400_000))).some(({ name, source }) => !name && rows.some(row => row.source === source))) notes.push("Some ads brought only the number of their campaign, and these rows have no numbers. With the column Campaign ID, those ads get their names.");
  return { problems, notes, ask, doubled, count: rows.length, total: rows.reduce((sum, row) => sum + row.amount, 0), first: rows.slice(0, 8), from: rows.reduce((min, row) => (row.from < min ? row.from : min), "9999"), to: rows.reduce((max, row) => (row.to > max ? row.to : max), "") };
});
export const importSpend = async (siteId: string, text: string, defaults: SpendDefaults) => run(async () => {
  const site = await open(siteId), { rows, problems } = readSpend(String(text ?? ""), site, defaults ?? {});
  if (!rows.length) throw new Error(problems[0] ?? "There are no amounts to save.");
  const { saved, sort } = await saveSpend(siteId, rows);
  if (sort) sortSoon(siteId);
  refresh();
  return { saved };
});
/** When the same days are saved already in another way, that is said first, and nothing is saved until you are `sure`. */
export const addSpend = async (siteId: string, input: { from: string; to: string; channel: string; source: string; campaign: string; amount: string }, sure = false) => run(async () => {
  const site = await open(siteId), row = parseSpend({ ...input, to: input.to || input.from }, site), doubled = sure ? [] : await overlaps(siteId, [row]);
  if (!doubled.length) { await saveSpend(siteId, [row]); refresh(); }
  return { doubled };
});
export const removeSpend = async (siteId: string, group: Pick<SpendGroup, "channel" | "source" | "campaign">) => run(async () => { await open(siteId); await deleteSpend(siteId, group); refresh(); });

export const nameCampaign = async (siteId: string, id: string, name: string) => run(async () => {
  await open(siteId);
  const known = cleanCampaignId(id), given = cleanCampaign(name);
  if (!known) throw new Error("This campaign has no number.");
  if (!given && String(name ?? "").trim()) throw new Error("This looks like an email address or a phone number. Choose another name.");
  if ((await renameCampaign(siteId, known, given)).sort) sortSoon(siteId);
  refresh();
});

export const saveChannelRules = async (siteId: string, input: RuleInput[]) => run(async () => {
  await open(siteId);
  await saveRules(siteId, parseRules(input));
  sortSoon(siteId);
  refresh();
});

/** The newest accounts, to choose from when only you know which one a lead became. Any other goes by its id. */
export const leadAccounts = async (siteId: string) => run(async () => {
  const site = await open(siteId);
  const rows = await sql<{ id: string; props: Record<string, unknown>; at: Date | null }>("select id, props, coalesce(created_at, first_seen_at) as at from frondsight.accounts where site_id = $1 and not excluded order by coalesce(created_at, first_seen_at) desc nulls last, id limit 500", [siteId]);
  return { accounts: rows.map(({ id, props, at }) => ({ id, name: accountName(site, id, props), at: at?.toISOString() ?? null })) };
});
export const tieLead = async (siteId: string, id: string, accountId: string | null) => run(async () => { await tie(await open(siteId), String(id), accountId === null ? null : String(accountId).trim()); refresh(); });
export const removeLead = async (siteId: string, id: string) => run(async () => { await open(siteId); await dropLead(siteId, String(id)); refresh(); });
