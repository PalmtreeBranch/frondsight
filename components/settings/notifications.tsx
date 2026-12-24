import Link from "next/link";
import { AskAdmin } from "@/components/app/ask-admin";
import { Section, ui } from "@/components/app/ui";
import { readers } from "@/lib/alerts/notify.ts";
import { listRules } from "@/lib/alerts/rules.ts";
import { slackLately } from "@/lib/alerts/sent.ts";
import { STOPPABLE, stoppedBy, type StopKind } from "@/lib/alerts/stops.ts";
import { summariesEnded } from "@/lib/alerts/weekly.ts";
import { placesFor, waysOf } from "@/lib/alerts/where.ts";
import type { Insider } from "@/lib/auth/rights.ts";
import { can } from "@/lib/auth/roles.ts";
import { hosted } from "@/lib/core/env.ts";
import { decrypt } from "@/lib/core/secret.ts";
import type { Site } from "@/lib/core/sites.ts";
import { ago, date } from "@/lib/format.ts";
import { listHooks, SLACK } from "@/lib/hooks/hooks.ts";
import { mailReady } from "@/lib/mail.ts";
import { Hooks, type HookRow } from "./hooks";
import { DeliveryForm } from "./notifications-form";

const stoppedText = (kinds: StopKind[] = []) => (kinds.length ? `Stopped ${new Intl.ListFormat("en-GB").format(kinds.map(kind => STOPPABLE[kind]))}.` : undefined);

/** The tab Notifications in the settings of a site. Viewers do not get here. On a service the mails go to people who may open the site and to nobody else, or a site could write to strangers in our name. */
export async function NotificationSettings({ site, member }: { site: Site; member: Insider }) {
  const service = hosted(), now = Date.now(), [ways, hooks, people, rules, slack, ended] = await Promise.all([waysOf(site), listHooks(site.id), service ? readers(site) : undefined, listRules(site.id), site.slack_webhook_enc ? slackLately(site.id) : null, summariesEnded(site)]);
  const stops = await stoppedBy(site.id, people?.map(({ email }) => email) ?? site.alert_emails), { places, none } = placesFor(ways), last = (at: Date | null) => ago(at, now).toLowerCase();
  // Alerts that were given places of their own lose one that is taken away.
  const chosenIn = (list: "hooks" | "slack", id = "") => rules.filter(({ to_whom: whom }) => (list === "slack" ? whom?.slack : whom?.hooks?.includes(id))).map(rule => rule.name);
  const rows: HookRow[] = [
    ...(slack ? [{ id: SLACK, name: "Slack", kind: "slack" as const, host: "", before: true, enabled: true, works: true, erased: false, last: last(slack.at), alerts: chosenIn("slack"),
      error: decrypt(site.slack_webhook_enc) ? slack.error : `The saved webhook cannot be read any more${service ? "" : ", because APP_SECRET on the server is not the one it was saved with"}. Remove it, and add it again.` }] : []),
    ...hooks.map(({ id, name, kind, host, enabled, works, erased, failingSince, error, lastAt, maker, madeBy }) => ({ id, name, kind, host, enabled, works, erased, ...(failingSince ? { failing: date(failingSince, site.timezone) } : {}), error, last: last(lastAt), alerts: chosenIn("hooks", id), ...(service && maker ? { by: madeBy === member.id ? "you" : maker } : {}) })),
  ];
  return <><Section title="Where messages go" hint="Alerts, and summaries of the week and the month. An alert can also have places of its own."><DeliveryForm siteId={site.id} weekly={site.weekly_summary} monthly={site.monthly_summary} emailReady={mailReady()} ended={ended && date(ended, site.timezone)}
    stopped={Object.entries(stops).flatMap(([address, kinds]) => (stoppedText(kinds) ? [{ address, text: stoppedText(kinds)! }] : []))} silent={places.length ? undefined : ways.some(way => way.on) ? none : "No message goes out yet. Choose who gets mails, or add a chat below."} {...(people ? { people, invite: can(member.role, "people") ? <Link className={ui.link} href={`/workspace/${site.workspace_id}?tab=people&invite=${encodeURIComponent(site.id)}`}>Invite somebody</Link> : <>An admin can let somebody else in. <AskAdmin workspace={site.workspace_id} /></> } : { emails: site.alert_emails })} /></Section>
    <Section title="Chats and your own programs" hint="Every alert and summary goes there as well. What does not arrive is tried again for a day."><Hooks siteId={site.id} hooks={rows} /></Section></>;
}
