"use server";
import { refresh } from "next/cache";
import { testRule as sendTest } from "@/lib/alerts/preview.ts";
import { removeRule, saveRule as save, switchRule, type Given } from "@/lib/alerts/save.ts";
import { sendAgain as again } from "@/lib/alerts/sent.ts";
import { openSite } from "@/lib/auth/access.ts";
import { can } from "@/lib/auth/roles.ts";
import { idOf, run } from "./run.ts";

/** Alerts, and what they sent. What is wrong with one that somebody writes is said by the engine, in a sentence for the form. */

const given = (value: unknown): Given => (value && typeof value === "object" && !Array.isArray(value) ? value : {});
/** Adds an alert, or changes the one with this id. */
export const saveRule = async (siteId: string, rule: Given, id?: string) => run(async () => {
  const { member, site } = await openSite(siteId, "manage"), saved = await save(site, given(rule), { id: id === undefined ? undefined : idOf(id) ?? "gone", share: can(member.role, "share") });
  refresh(); return { id: saved };
});
export const toggleRule = async (siteId: string, id: string, enabled: boolean) => run(async () => { const { site } = await openSite(siteId, "manage"); await switchRule(site.id, idOf(id), enabled === true); refresh(); });
export const deleteRule = async (siteId: string, id: string) => run(async () => { const { site } = await openSite(siteId, "manage"); await removeRule(site.id, idOf(id)); refresh(); });
/** Sends the message of an alert that is still being written to its places, once and right now. */
export const testRule = async (siteId: string, rule: Given) => run(async () => { const { member, site } = await openSite(siteId, "manage"); return { sent: await sendTest(site, given(rule), { share: can(member.role, "share") }) }; });
/** Sends a message that is in the list to its place once more. */
export const sendAgain = async (siteId: string, id: number) => run(async () => { const { site } = await openSite(siteId, "manage"), sent = await again(site, id); refresh(); return { sent }; });
