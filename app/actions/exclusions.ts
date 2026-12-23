"use server";
import { refresh } from "next/cache";
import { openSite } from "@/lib/auth/access.ts";
import { sql } from "@/lib/core/db.ts";
import { forgetSite } from "@/lib/core/sites.ts";
import { readLeftOut, type LeftKind } from "@/lib/ingest/left-out.ts";
import { run } from "./run";

/** Stores what a site does not count. It holds from now on, and what was counted before stays. */
export async function saveExclusions(siteId: string, lists: Record<LeftKind, string>) {
  return run(async () => {
    const { site } = await openSite(siteId, "manage"), wanted = readLeftOut({ paths: lists?.paths, addresses: lists?.addresses, countries: lists?.countries, hosts: lists?.hosts });
    await sql("update frondsight.sites set left_out = $2 where id = $1", [site.id, wanted]); forgetSite(site.id);
    refresh();
  });
}
