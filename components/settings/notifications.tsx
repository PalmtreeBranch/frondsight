import Link from "next/link";
import { AskAdmin } from "@/components/app/ask-admin";
import { Section, ui } from "@/components/app/ui";
import { canNotify, nowhere, readers } from "@/lib/alerts/notify.ts";
import { listHooks } from "@/lib/hooks/hooks.ts";
import type { Insider } from "@/lib/auth/rights.ts";
import { can } from "@/lib/auth/roles.ts";
import { hosted } from "@/lib/core/env.ts";
import { decrypt } from "@/lib/core/secret.ts";
import type { Site } from "@/lib/core/sites.ts";
import { mailReady } from "@/lib/mail.ts";
import { ago } from "@/lib/format.ts";
import { Hooks } from "./hooks";
import { DeliveryForm } from "./notifications-form";

/** The tab Notifications in the settings of a site. Viewers do not get here. On a service the mails go to people who may open the site and to nobody else, or a site could write to strangers in our name. */
export async function NotificationSettings({ site, member }: { site: Site; member: Insider }) {
  const unreadable = !!site.slack_webhook_enc && !decrypt(site.slack_webhook_enc), hooks = await listHooks(site.id), now = Date.now(), reached = hooks.some(hook => hook.enabled && hook.works), stuck = (!canNotify(site) && !reached) || (site.alert_emails.length > 0 && !mailReady());
  return <><Section title="Where messages go" hint="Alerts, and a summary of last week on Monday morning."><DeliveryForm siteId={site.id} emails={site.alert_emails} weekly={site.weekly_summary} slack={!!site.slack_webhook_enc} unreadable={unreadable} emailReady={mailReady()}
    {...(hosted() && { people: await readers(site), invite: can(member.role, "people") ? <Link className={ui.link} href={`/workspace/${site.workspace_id}?tab=people&invite=${encodeURIComponent(site.id)}`}>Invite somebody</Link> : <>An admin can let somebody else in. <AskAdmin workspace={site.workspace_id} /></>, silent: stuck && !unreadable ? nowhere(site) : undefined })} /></Section>
    <Section title="Chats and your own programs" hint="Every alert and summary goes there as well. What does not arrive is tried again for a day."><Hooks siteId={site.id} hooks={hooks.map(({ id, name, kind, host, enabled, works, failingSince, error, lastAt, maker }) => ({ id, name, kind, host, enabled, works, failing: !!failingSince, error, last: ago(lastAt, now).toLowerCase(), ...(hosted() && maker ? { by: maker } : {}) }))} /></Section></>;
}
