import { Section } from "@/components/app/ui";
import type { Insider } from "@/lib/auth/rights.ts";
import { decrypt } from "@/lib/core/secret.ts";
import type { Site } from "@/lib/core/sites.ts";
import { mailReady } from "@/lib/mail.ts";
import { DeliveryForm } from "./notifications-form";

/** The tab Notifications in the settings of a site. Only admins get here. */
export async function NotificationSettings({ site }: { site: Site; member: Insider }) {
  return <Section title="Where messages go" hint="Alerts, and a summary of last week on Monday morning."><DeliveryForm siteId={site.id} emails={site.alert_emails} weekly={site.weekly_summary} slack={!!site.slack_webhook_enc} unreadable={!!site.slack_webhook_enc && !decrypt(site.slack_webhook_enc)} emailReady={mailReady()} /></Section>;
}
