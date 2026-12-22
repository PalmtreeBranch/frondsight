"use server";
import { after } from "next/server";
import { refresh } from "next/cache";
import { requireMember } from "@/lib/auth/session.ts";
import { one, sql } from "@/lib/core/db.ts";
import { applyRulesSoon, parseRules, saveRules, type RuleInput } from "@/lib/core/rules.ts";
import { siteById } from "@/lib/core/sites.ts";
import { cleanTag, cleanText } from "@/lib/ingest/privacy.ts";
import { taggedUrl, TAGS, tidyTag, type Tags } from "@/lib/links.ts";
import { deleteSpend, parseSpend, readSpend, saveSpend, type SpendDefaults, type SpendGroup } from "@/lib/spend.ts";
import { run } from "./run.ts";

/** Everything about where visitors come from: campaign links, ad spend and channel rules. Only an admin changes them. */
async function open(siteId: string) {
  await requireMember("admin");
  const site = await siteById(siteId, true);
  if (!site) throw new Error("This site no longer exists.");
  return site;
}

export const saveLink = async (siteId: string, input: { name: string; url: string; tags: Tags }) => run(async () => {
  await open(siteId);
  const tags = Object.fromEntries(TAGS.map(tag => [tag, cleanTag(tidyTag(input.tags?.[tag]))])) as Record<(typeof TAGS)[number], string | null>;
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
  const site = await open(siteId), { rows, problems } = readSpend(String(text ?? ""), site, defaults);
  return { problems, count: rows.length, total: rows.reduce((sum, row) => sum + row.amount, 0), first: rows.slice(0, 8), from: rows.reduce((min, row) => (row.from < min ? row.from : min), "9999"), to: rows.reduce((max, row) => (row.to > max ? row.to : max), "") };
});
export const importSpend = async (siteId: string, text: string, defaults: SpendDefaults) => run(async () => {
  const site = await open(siteId), { rows, problems } = readSpend(String(text ?? ""), site, defaults);
  if (!rows.length) throw new Error(problems[0] ?? "There are no amounts to save.");
  const saved = await saveSpend(siteId, rows); refresh();
  return { saved };
});
export const addSpend = async (siteId: string, input: { from: string; to: string; channel: string; source: string; campaign: string; amount: string }) => run(async () => {
  const site = await open(siteId);
  await saveSpend(siteId, [parseSpend({ ...input, to: input.to || input.from }, site)]); refresh();
});
export const removeSpend = async (siteId: string, group: Pick<SpendGroup, "channel" | "source" | "campaign">) => run(async () => { await open(siteId); await deleteSpend(siteId, group); refresh(); });

export const saveChannelRules = async (siteId: string, input: RuleInput[]) => run(async () => {
  await open(siteId);
  await saveRules(siteId, parseRules(input));
  // A long history takes a while to sort again, so that happens after the answer.
  after(() => applyRulesSoon(siteId).catch(error => console.error("[frondsight] channel rules were not applied:", error.message)));
  refresh();
});
