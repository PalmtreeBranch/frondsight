"use server";
import { refresh } from "next/cache";
import { chosenReaders } from "@/lib/alerts/notify.ts";
import { dropUnwanted } from "@/lib/alerts/tell.ts";
import { summaryNow } from "@/lib/alerts/weekly.ts";
import { waysOf } from "@/lib/alerts/where.ts";
import { openSite } from "@/lib/auth/access.ts";
import { checkEmail } from "@/lib/auth/rules.ts";
import { pool, tx } from "@/lib/core/db.ts";
import { hosted } from "@/lib/core/env.ts";
import { forgetSite, siteById } from "@/lib/core/sites.ts";
import { run, word } from "./run.ts";

/** Who gets the alerts of a site by mail, and which summaries it sends. */

export const saveDelivery = async (siteId: string, form: FormData) => run(async () => {
  const { site } = await openSite(siteId, "share"), on = (name: string) => form.get(name) === "on";
  const typed = hosted() ? [] : word(form.get("emails"), 1000).split(/[\s,;]+/).filter(Boolean).map(checkEmail).slice(0, 20);
  await tx(async db => {
    const emails = hosted() ? await chosenReaders(db, site, form.getAll("reader")) : typed;
    await db.query("update frondsight.sites set alert_emails = $2, weekly_summary = $3, monthly_summary = $4 where id = $1", [site.id, emails, on("weekly_summary"), on("monthly_summary")]);
  });
  forgetSite(site.id);
  const saved = await siteById(site.id);
  if (saved) await dropUnwanted(pool(), saved, await waysOf(saved));
  refresh();
});
export const sendTest = async (siteId: string) => run(async () => { const { site } = await openSite(siteId, "share"); return { sent: await summaryNow(site) }; });
