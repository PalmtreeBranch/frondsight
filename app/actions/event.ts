"use server";
import { refresh } from "next/cache";
import { openSite } from "@/lib/auth/access.ts";
import { one, sql } from "@/lib/core/db.ts";
import { forgetSite } from "@/lib/core/sites.ts";
import { readAim } from "@/lib/aim.ts";
import { nameEvent } from "@/lib/event-names.ts";
import { run } from "./run.ts";

/** What people here call an event. `lib/event-names.ts` says in a sentence what is wrong with it. */
export const renameEvent = async (siteId: string, name: string, given: { title: string; note: string; color: string | null }) => run(async () => {
  const { site } = await openSite(siteId, "manage"), { title = "", note = "", color = null } = given ?? {};
  await nameEvent(site, name, { title, note, color }); refresh();
});
/** Takes it out of the lists and menus, or brings it back. Nothing that was counted changes. */
export const hideEvent = async (siteId: string, name: string, hidden: boolean) => run(async () => { const { site } = await openSite(siteId, "manage"); await nameEvent(site, name, { hidden: hidden === true }); refresh(); });
/** The overview begins with everybody who did this. */
export const aimAtEvent = async (siteId: string, name: string) => run(async () => {
  const { site } = await openSite(siteId, "manage"), aim = typeof name === "string" && name !== "$pageview" ? readAim(`event:${name}`) : null;
  if (!aim || !(await one("select 1 from frondsight.events where site_id = $1 and name = $2 limit 1", [site.id, name]))) throw new Error("That event is not there any more.");
  await sql("update frondsight.sites set aim = $2 where id = $1", [site.id, aim]); forgetSite(site.id); refresh();
});
