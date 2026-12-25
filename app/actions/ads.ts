"use server";
import { refresh } from "next/cache";
import { after } from "next/server";
import { connectMeta, disconnectMeta, readMetaSoon, setMetaAccounts } from "@/lib/ads/meta.ts";
import { countClickIds, dropClickIds } from "@/lib/ads/conversions.ts";
import { acceptName, keepName, partNames } from "@/lib/ads/names.ts";
import { stopWaiting } from "@/lib/ads/quiet.ts";
import type { ScriptPlatform } from "@/lib/ads/scripts.ts";
import { isPlatform, takeConversions } from "@/lib/ads/taking.ts";
import { openSite } from "@/lib/auth/access.ts";
import { createKey } from "@/lib/auth/keys.ts";
import { runSoon } from "@/lib/chores/soon.ts";
import { sql, tx } from "@/lib/core/db.ts";
import { applyRulesSoon } from "@/lib/core/rules.ts";
import { forgetSite } from "@/lib/core/sites.ts";
import { roomFor } from "@/lib/workspace/caps.ts";
import { run, word } from "./run";

/** What ads cost, when it comes by itself, and the names under which it meets the visits. Editors change them. */
const SCRIPT: Record<ScriptPlatform, string> = { google: "Google Ads script", microsoft: "Microsoft Advertising script" };
interface Said { kind: "source" | "campaign"; says: string; source: string | null }
const said = ({ kind, says, source }: Said): Said => ({ kind: kind === "source" ? "source" : "campaign", says: word(says, 300), source: source === null ? null : word(source, 300) });
const sortWhen = (siteId: string, { sort }: { sort: boolean }) => { if (sort) after(() => applyRulesSoon(siteId).catch(error => console.error("[frondsight] channel rules were not applied:", error.message))); refresh(); };

/** The key for a script. It can send what ads cost and nothing else, because everybody in the ad account can read it. */
export const makeCostKey = async (siteId: string, platform: ScriptPlatform) => run(async () => {
  const { member, site } = await openSite(siteId, "spend");
  if (!Object.hasOwn(SCRIPT, platform)) throw new Error("Choose Google Ads or Microsoft Advertising.");
  const key = await tx(async db => { await roomFor("keys", site.id, db); return createKey(site.id, SCRIPT[platform], "write", member.id, db, "spend"); });
  refresh();
  return { key };
});
export const connectMetaAds = async (siteId: string, token: string, days: string) => run(async () => { const { member, site } = await openSite(siteId, "share"); await connectMeta(site, member.id, word(token, 1_000), { days: days === "60" ? 60 : null }); refresh(); });
/** Which ad accounts to read. With `amounts`, what came from the others goes too. */
export const chooseMetaAds = async (siteId: string, ids: string[], amounts: boolean, /** Which campaigns count, or null for all. */ only?: string[] | null) => run(async () => { const { site, member } = await openSite(siteId, "share"); await setMetaAccounts(site, member, (Array.isArray(ids) ? ids : []).slice(0, 200).map(id => word(id, 40)), { amounts: amounts === true, only: Array.isArray(only) ? only.slice(0, 5_000).map(id => word(id, 40)) : only === null ? null : undefined }); refresh(); });
/** Now instead of tonight, or older days once. */
export const readMetaAds = async (siteId: string, from: string) => run(async () => { const { site } = await openSite(siteId, "share"); await readMetaSoon(site.id, word(from, 10) || undefined); refresh(); });
export const endMetaAds = async (siteId: string, amounts: boolean) => run(async () => { const { site } = await openSite(siteId, "share", { locked: "fine" }), told = await disconnectMeta(site, { amounts: amounts === true }); refresh(); return { told }; });
/** "I no longer use it": nobody waits for costs of this source any more. */
export const forgetCosts = async (siteId: string, source: string | null) => run(async () => { const { site } = await openSite(siteId, "manage"); await stopWaiting(site.id, source === null ? null : word(source, 300)); refresh(); });

/** The costs are called what the visits are called from now on, those from before as well. */
export const joinCosts = async (siteId: string, offer: Said, name: string) => run(async () => { const { site } = await openSite(siteId, "manage"); sortWhen(site.id, await acceptName(site.id, { ...said(offer), name: word(name, 300) })); });
/** They are two different things, and nobody asks again. */
export const keepCosts = async (siteId: string, offer: Said) => run(async () => { const { site } = await openSite(siteId, "manage"); sortWhen(site.id, await keepName(site.id, said(offer))); });
export const partCosts = async (siteId: string, id: string) => run(async () => { const { site } = await openSite(siteId, "manage"); sortWhen(site.id, await partNames(site.id, word(id, 400))); });

/** Whether the ids of clicks on ads are kept, for visitors who agreed. Switched off, those that are there go at once, and a chore takes what is left of many. */
export const keepClicks = async (siteId: string, on: boolean) => run(async () => {
  const { site } = await openSite(siteId, "export");
  await sql("update frondsight.sites set keep_click_ids = $2 where id = $1", [site.id, on === true]); forgetSite(site.id);
  const gone = on === true ? 0 : await countClickIds(site.id);
  if (gone && (await dropClickIds(site.id)).left) await runSoon("ads", site.id);
  refresh();
  return { gone };
});
/** The file for an ad account. The page saves it, and nothing is sent to anybody. */
export const makeConversions = async (siteId: string, asked: { platform: string; from: string; to: string; signup: string; purchase: string; consent: boolean }) => run(async () => {
  const { site } = await openSite(siteId, "export"), { platform, from, to, signup, purchase, consent } = asked;
  if (!isPlatform(platform)) throw new Error("Choose Google Ads or Microsoft Advertising.");
  return { file: await takeConversions(site, { platform, from: word(from, 10), to: word(to, 10), names: { signup: word(signup, 200), purchase: word(purchase, 200) }, consent: consent === true }) };
});
