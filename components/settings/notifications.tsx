import { Section } from "@/components/app/ui";
import { canNotify, nowhere, readers } from "@/lib/alerts/notify.ts";
import type { Insider } from "@/lib/auth/rights.ts";
import { hosted } from "@/lib/core/env.ts";
import { decrypt } from "@/lib/core/secret.ts";
import type { Site } from "@/lib/core/sites.ts";
import { mailReady } from "@/lib/mail.ts";
import { DeliveryForm } from "./notifications-form";

/** The tab Notifications in the settings of a site. Only admins get here. On a service the mails go to people of the workspace and to nobody else, or a site could write to strangers in our name. */
export async function NotificationSettings({ site }: { site: Site; member: Insider }) {
  const unreadable = !!site.slack_webhook_enc && !decrypt(site.slack_webhook_enc), stuck = !canNotify(site) || (site.alert_emails.length > 0 && !mailReady());
  return <Section title="Where messages go" hint="Alerts, and a summary of last week on Monday morning."><DeliveryForm siteId={site.id} emails={site.alert_emails} weekly={site.weekly_summary} slack={!!site.slack_webhook_enc} unreadable={unreadable} emailReady={mailReady()}
    {...(hosted() && { people: await readers(site), workspace: site.workspace_id, silent: stuck && !unreadable ? nowhere(site) : undefined })} /></Section>;
}
