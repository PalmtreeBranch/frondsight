import type { Metadata } from "next";
import Link from "next/link";
import { Notification01Icon } from "@hugeicons/core-free-icons";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { Icon } from "@/components/arc/lib/icons";
import { RuleDialog, RuleRow } from "@/components/app/alert-rules";
import { AskAdmin } from "@/components/app/ask-admin";
import { Part } from "@/components/app/part";
import { Page, Section, Table, ui } from "@/components/app/ui";
import { canReach, nowhere, readers } from "@/lib/alerts/notify.ts";
import { countMatches, describeRule, listRules, matchText, staleSource, waitingRules, type Rule } from "@/lib/alerts/rules.ts";
import { can } from "@/lib/auth/roles.ts";
import { sql } from "@/lib/core/db.ts";
import { hosted } from "@/lib/core/env.ts";
import { plural } from "@/lib/core/sites.ts";
import { dateTime } from "@/lib/format.ts";
import { accountName } from "@/lib/names.ts";
import { openPage } from "@/lib/page.ts";
import { known, type Known } from "@/lib/query/known.ts";

export const metadata: Metadata = { title: "Alerts" };
/** Whoever cannot write an alert needs no names to choose from, and does not have to wait until they are looked up. */
const NOTHING: Known = { events: [], pages: [], counts: {} };
/** An alert that is turned on or changed starts afresh, with a new time. In the order of those times it would jump away from the pointer. */
const byName = (a: Rule, b: Rule) => a.name.localeCompare(b.name, "en") || a.id.localeCompare(b.id);
export default async function Alerts({ params }: { params: Promise<{ site: string }> }) {
  const { site, member } = await openPage(params), nouns = plural(site.account_noun), rules = (await listRules(site.id)).sort(byName), editable = can(member.role, "manage"), sends = can(member.role, "share");
  const [names, stale, waiting, people, fired] = await Promise.all([editable ? known(site.id) : NOTHING, staleSource(site.id), waitingRules(site, rules), hosted() ? readers(site) : null,
    sql(`select f.id, f.account_id, f.fired_at, f.delivered_at, f.last_error, f.fired_at < now() - interval '1 day' as given_up, r.id as rule, r.name, a.props from frondsight.alert_firings f join frondsight.alert_rules r on r.id = f.rule_id
      left join frondsight.accounts a on a.site_id = r.site_id and a.id = f.account_id where r.site_id = $1 order by f.fired_at desc limit 50`, [site.id])]);
  // Whoever was chosen can have left the workspace since.
  const reached = !rules.length || await canReach({ ...site, alert_emails: people ? people.filter(reader => reader.on).map(reader => reader.email) : site.alert_emails });
  const naming = { siteId: site.id, known: names, noun: site.account_noun, nouns }, to = people ? people.filter(reader => reader.on).map(reader => reader.email) : site.alert_emails;
  const add = editable ? <RuleDialog {...naming}><Button size="sm">New alert</Button></RuleDialog> : null;
  return <Page title="Alerts" lead={`A message when ${nouns} get stuck or go quiet, while there is still time to help.`} actions={rules.length ? add : undefined}>
    {rules.length > 0 && stale && <Alert tone="warning" title="Alerts are on hold">&quot;{stale}&quot; has not been read for two hours, so every {site.account_noun} could look stuck. Messages go out again when it has caught up. {sends && <Link className={ui.link} href={`/${site.id}/settings?tab=database`}>See what is wrong</Link>}</Alert>}
    {!reached && <Alert tone="warning" title="Alerts have nowhere to go">{people ? `${nowhere(site, to)} Until that changes, they are only listed here.` : "Until there is a Slack webhook or an email address, they are only listed here."} {sends ? <Link className={ui.link} href={`/${site.id}/settings?tab=notifications`}>Choose where they go</Link> : people && <AskAdmin workspace={site.workspace_id} />}</Alert>}
    {!rules.length ? <EmptyState icon={<Icon icon={Notification01Icon} size={20} />} title="No alerts yet" description={`For example: tell me when a new ${site.account_noun} has not finished onboarding within two days.`} action={add} />
      : <div className={ui.group}>{rules.map(rule => <RuleRow key={rule.id} {...naming} id={rule.id} draft={{ name: rule.name, kind: rule.kind, config: rule.config }} text={describeRule(rule, site.account_noun)} enabled={rule.enabled} editable={editable} waits={waiting.get(rule.id)}
        matching={<Part instead={busy => busy ?? "Counting…"}>{async () => <Link className={ui.link} href={`/${site.id}/alerts/${rule.id}`}>{matchText(site, await countMatches(site.id, rule))}</Link>}</Part>} />)}</div>}
    {fired.length > 0 && <Section title="History"><Table label="Alert history" head={[{ label: "When" }, { label: site.account_noun.charAt(0).toUpperCase() + site.account_noun.slice(1) }, { label: "Alert" }, { label: "Message" }]}>
      {fired.map(row => <tr key={row.id}><td className={ui.nowrap}>{dateTime(row.fired_at, site.timezone)}</td><td><Link className={ui.rowLink} href={`/${site.id}/accounts/${encodeURIComponent(row.account_id)}`}>{accountName(site, row.account_id, row.props)}</Link></td><td><Link className={ui.link} href={`/${site.id}/alerts/${row.rule}`}>{row.name}</Link></td>
        <td>{row.delivered_at ? <Badge tone="success">Sent</Badge> : row.given_up ? <Badge tone="danger">Not sent</Badge> : <Badge>Waiting</Badge>}{sends && !row.delivered_at && row.last_error && <span className={ui.cellSub}>{row.last_error}</span>}</td></tr>)}
    </Table></Section>}
  </Page>;
}
