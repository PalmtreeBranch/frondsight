"use server";
import { refresh } from "next/cache";
import { openSite } from "@/lib/auth/access.ts";
import { addSegment, changeSegment, deleteSegment, GONE, moveSegment } from "@/lib/segments.ts";
import { memberView } from "@/lib/share/view.ts";
import { run } from "./run.ts";

/** Filters with a name, for everybody who can open the site. What is wrong with them is said by `lib/segments.ts`, in a sentence for the form. */
type Written = Record<string, string | string[]>;

/** Keeps the filters under a name. `on` is the segment that they stand on, and the new one then lets through whoever passes both. */
export const saveSegment = async (siteId: string, given: { name: string; filters: Written; on?: string | null }) => run(async () => {
  const { member, site } = await openSite(siteId, "manage"), { name, filters, on } = given ?? {}, { id } = await addSegment(site, { accounts: memberView(member.role, member.all).accounts, member: member.id }, { name, filters, on });
  refresh(); return { id };
});
/** Another name, or other filters in place of those it has. */
export const editSegment = async (siteId: string, id: string, change: { name?: string; filters?: Written }) => run(async () => {
  const { member, site } = await openSite(siteId, "manage"), { name, filters } = change ?? {};
  await changeSegment(site, memberView(member.role, member.all), id, { name, filters }); refresh();
});
export const shiftSegment = async (siteId: string, id: string, by: number) => run(async () => { const { site } = await openSite(siteId, "manage"); await moveSegment(site.id, id, by < 0 ? -1 : 1); refresh(); });
export const removeSegment = async (siteId: string, id: string) => run(async () => { const { site } = await openSite(siteId, "manage"); if (!(await deleteSegment(site.id, id))) throw new Error(GONE); refresh(); });
