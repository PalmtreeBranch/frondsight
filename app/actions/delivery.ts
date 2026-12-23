"use server";
import { refresh } from "next/cache";
import { notify, validSlackWebhook } from "@/lib/alerts/notify.ts";
import { weeklyMessage } from "@/lib/alerts/weekly.ts";
import { openSite } from "@/lib/auth/access.ts";
import { checkEmail } from "@/lib/auth/rules.ts";
import { sql } from "@/lib/core/db.ts";
import { encrypt } from "@/lib/core/secret.ts";
import { forgetSite } from "@/lib/core/sites.ts";
import { run, word } from "./run.ts";

/** Where alerts and the weekly summary of a site go. */

export const saveDelivery = async (siteId: string, form: FormData) => run(async () => {
  const { site } = await openSite(siteId, "admin"), webhook = word(form.get("slack"), 300), clear = form.get("slack_remove") === "on";
  if (webhook && !validSlackWebhook(webhook)) throw new Error("A Slack webhook starts with https://hooks.slack.com/.");
  const emails = word(form.get("emails"), 1000).split(/[\s,;]+/).filter(Boolean).map(checkEmail).slice(0, 20);
  await sql("update frondsight.sites set alert_emails = $2, weekly_summary = $3, slack_webhook_enc = case when $4 then null else coalesce($5, slack_webhook_enc) end where id = $1", [site.id, emails, form.get("weekly_summary") === "on", clear, webhook ? encrypt(webhook) : null]);
  forgetSite(site.id); refresh();
});
export const sendTest = async (siteId: string) => run(async () => { const { site } = await openSite(siteId, "admin"); return notify(site, await weeklyMessage(site)); });
