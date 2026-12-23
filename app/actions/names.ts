"use server";
import { refresh } from "next/cache";
import { openSite } from "@/lib/auth/access.ts";
import type { Site } from "@/lib/core/sites.ts";
import { tend } from "@/lib/domain/certificate.ts";
import { addName, nameOf, removeName, wake } from "@/lib/domain/names.ts";
import { limitKey, limits } from "@/lib/ingest/ratelimit.ts";
import { run, word } from "./run";

/** Each of these asks servers of somebody else. */
const notTooOften = (site: Site) => { if (!limits.connect.allow(limitKey(site))) throw new Error("That was often enough for now. Try again in a minute."); };

/** Puts a name of their own on the list, and looks right away where it leads, so that the page can say how the record is written there. */
export async function addOwnName(siteId: string, text: string) {
  return run(async () => {
    const { site, member } = await openSite(siteId, "share"); notTooOften(site);
    const name = await addName(site, member.id, word(text, 1_001));
    await tend(site.id, name, 5_000); refresh();
    return { name };
  });
}

export async function checkOwnName(siteId: string, name: string) {
  return run(async () => {
    const { site } = await openSite(siteId, "share", { locked: "fine" }), row = await nameOf(site.id, word(name, 253)); notTooOften(site);
    if (!row) throw new Error("This name is not on the list any more.");
    await wake(site.id, row.name); await tend(site.id, row.name, 8_000); refresh();
  });
}

/** Also while the workspace is locked, because somebody may need the name elsewhere. */
export async function removeOwnName(siteId: string, name: string) {
  return run(async () => { const { site } = await openSite(siteId, "share", { locked: "fine" }); await removeName(site.id, word(name, 253)); refresh(); });
}
