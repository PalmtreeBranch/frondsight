"use server";
import { refresh } from "next/cache";
import { chosenReaders, notify, validSlackWebhook } from "@/lib/alerts/notify.ts";
import { weeklyMessage } from "@/lib/alerts/weekly.ts";
import { openSite } from "@/lib/auth/access.ts";
import { checkEmail } from "@/lib/auth/rules.ts";
import { tx } from "@/lib/core/db.ts";
import { hosted } from "@/lib/core/env.ts";
import { encrypt } from "@/lib/core/secret.ts";
import { forgetSite } from "@/lib/core/sites.ts";
import { run, word } from "./run.ts";

/** Where alerts and the weekly summary of a site go. */

export const saveDelivery = async (siteId: string, form: FormData) => run(async () => {
  const { site } = await openSite(siteId, "admin"), webhook = word(form.get("slack"), 300), clear = form.get("slack_remove") === "on";
  if (webhook && !validSlackWebhook(webhook)) throw new Error("A Slack webhook starts with https://hooks.slack.com/.");
  const typed = hosted() ? [] : word(form.get("emails"), 1000).split(/[\s,;]+/).filter(Boolean).map(checkEmail).slice(0, 20);
  await tx(async db => {
    const emails = hosted() ? await chosenReaders(db, site.workspace_id, form.getAll("reader")) : typed;
    await db.query("update frondsight.sites set alert_emails = $2, weekly_summary = $3, slack_webhook_enc = case when $4 then null else coalesce($5, slack_webhook_enc) end where id = $1", [site.id, emails, form.get("weekly_summary") === "on", clear, webhook ? encrypt(webhook) : null]);
  });
  forgetSite(site.id); refresh();
});
export const sendTest = async (siteId: string) => run(async () => { const { site } = await openSite(siteId, "admin"), done = await notify(site, await weeklyMessage(site), "weekly"); if (!done.sent.length) throw new Error("Everybody who was chosen has stopped the summary."); return done; });
