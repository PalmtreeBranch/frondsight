"use server";
import { refresh } from "next/cache";
import { openSite } from "@/lib/auth/access.ts";
import { can } from "@/lib/auth/roles.ts";
import { addHook, changeHook, removeHook, renewSecret, testHook } from "@/lib/hooks/hooks.ts";
import { run } from "./run.ts";

/** Where the messages of a site go besides mail. `secret` comes once, and the page has to show it at once. */

export const addAddress = async (siteId: string, form: FormData) => run(async () => { const { member, site } = await openSite(siteId, "share"), made = await addHook(site.id, { id: member.id, admin: can(member.role, "plan") }, { name: form.get("name"), address: form.get("address") }); refresh(); return { id: made.hook.id, secret: made.secret }; });
export const saveAddress = async (siteId: string, id: string, form: FormData) => run(async () => { const { member, site } = await openSite(siteId, "share"), made = await changeHook(site.id, id, { id: member.id, admin: can(member.role, "plan") }, { name: form.get("name"), address: form.get("address") || undefined, erased: form.get("erased") === "on" }); refresh(); return { secret: made.secret }; });
export const switchAddress = async (siteId: string, id: string, enabled: boolean) => run(async () => { const { member, site } = await openSite(siteId, "share"); await changeHook(site.id, id, { id: member.id, admin: can(member.role, "plan") }, { enabled: enabled === true }); refresh(); });
export const testAddress = async (siteId: string, id: string) => run(async () => { const { site } = await openSite(siteId, "share"), test = await testHook(site, id); refresh(); return { test }; });
export const newSecretFor = async (siteId: string, id: string) => run(async () => { const { site } = await openSite(siteId, "share"); return { secret: await renewSecret(site.id, id) }; });
export const removeAddress = async (siteId: string, id: string) => run(async () => { const { site } = await openSite(siteId, "share"); await removeHook(site.id, id); refresh(); });
