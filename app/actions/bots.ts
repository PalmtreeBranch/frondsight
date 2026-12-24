"use server";
import { refresh } from "next/cache";
import { openSite } from "@/lib/auth/access.ts";
import { createKey } from "@/lib/auth/keys.ts";
import { saveBotSettings, type BotSettings } from "@/lib/bots/settings.ts";
import { tx } from "@/lib/core/db.ts";
import { roomFor } from "@/lib/workspace/caps.ts";
import { run } from "./run.ts";

/** What a site wants to know about bots, and the key with which its server tells us about them. */

export const makeBotKey = async (siteId: string) => run(async () => {
  const { member, site } = await openSite(siteId, "bots"), key = await tx(async db => { await roomFor("keys", site.id, db); return createKey(site.id, "Visits of bots", "write", member.id, db, "bots"); });
  refresh();
  return { key };
});
export const saveBots = async (siteId: string, change: Partial<BotSettings>) => run(async () => {
  const { site } = await openSite(siteId, "manage"), { off, proven, hidden, unseen } = change;
  await saveBotSettings(site.id, { ...(Array.isArray(off) ? { off } : {}), ...(typeof proven === "boolean" ? { proven } : {}), ...(typeof hidden === "boolean" ? { hidden } : {}), ...(Array.isArray(unseen) ? { unseen } : {}) });
  refresh();
});
