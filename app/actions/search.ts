"use server";
import { refresh } from "next/cache";
import { openSite } from "@/lib/auth/access.ts";
import { checkSearch, connectSearchKey, disconnectSearch, searchProperties, searchState, setDoors, setProperty, takeIn, type Choice } from "@/lib/search/connection.ts";
import { run } from "./run";

/** Connects Search Console with the key of a service account, for whoever cannot or does not want to sign in with Google here. */
export async function connectSearchWithKey(siteId: string, key: string) {
  return run(async () => {
    const { site, member } = await openSite(siteId, "share");
    if (typeof key !== "string" || !key.trim()) throw new Error("Paste the whole file that Google gave you.");
    await connectSearchKey(site, member.id, key.slice(0, 20_000)); refresh();
  });
}
/** The properties to choose from. Whoever connected sees all of their account, and others only those of this site. */
export async function searchChoices(siteId: string) { return run(async (): Promise<{ choices: Choice[] }> => { const { site, member } = await openSite(siteId, "share"); return { choices: await searchProperties(site, member.id) }; }); }
/** Lets domains in that the site got since it was connected, for whoever connected it. */
export async function takeInSearch(siteId: string, hosts: string[]) { return run(async () => { const { site, member } = await openSite(siteId, "share"); await takeIn(site, member.id, Array.isArray(hosts) ? hosts : []); refresh(); }); }
export async function chooseSearch(siteId: string, property: string) { return run(async () => { const { site, member } = await openSite(siteId, "share"); await setProperty(site, member.id, String(property).slice(0, 500)); refresh(); }); }
/** Lets keys and assistants read the terms, or stops that. Shared pages keep what they had. */
export async function letSearchOut(siteId: string, on: boolean) { return run(async () => { const { site, member } = await openSite(siteId, "share"), { doors } = await searchState(site.id); await setDoors(site.id, member.id, { ...doors, api: on === true }); refresh(); }); }
/** Asks Google again whether everything is in order. */
export async function checkSearchNow(siteId: string) { return run(async () => { const { site } = await openSite(siteId, "share"); await checkSearch(site); refresh(); }); }
/** Works while the workspace is locked, because it only takes something away. */
export async function endSearchConsole(siteId: string) { return run(async () => { const { site, member } = await openSite(siteId, "share", { locked: "fine" }), told = await disconnectSearch(site.id, member.id); refresh(); return { told }; }); }
