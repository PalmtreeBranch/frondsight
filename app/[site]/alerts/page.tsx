import type { Metadata } from "next";
import Link from "next/link";
import { Notification01Icon } from "@hugeicons/core-free-icons";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { Icon } from "@/components/arc/lib/icons";
import { NewRule, RuleRow } from "@/components/app/alert-rules";
import { Page, Section, Table, ui } from "@/components/app/ui";
import { canNotify } from "@/lib/alerts/notify.ts";
import { describeRule, listRules, matches } from "@/lib/alerts/rules.ts";
import { sql } from "@/lib/core/db.ts";
import { plural } from "@/lib/core/sites.ts";
import { count, dateTime } from "@/lib/format.ts";
import { accountName } from "@/lib/names.ts";
import { openPage } from "@/lib/page.ts";
import { known } from "@/lib/query/known.ts";

export const metadata: Metadata = { title: "Alerts" };
export default async function Alerts({ params }: { params: Promise<{ site: string }> }) {
  const { site, member } = await openPage(params), nouns = plural(site.account_noun), rules = await listRules(site.id);
  const [names, waiting, fired] = await Promise.all([known(site.id), Promise.all(rules.map(async rule => (await matches(site.id, rule)).length)),
    sql("select f.id, f.account_id, f.fired_at, f.delivered_at, f.last_error, r.name, a.props from frondsight.alert_firings f join frondsight.alert_rules r on r.id = f.rule_id left join frondsight.accounts a on a.site_id = r.site_id and a.id = f.account_id where r.site_id = $1 order by f.fired_at desc limit 50", [site.id])]);
  const add = member.role === "admin" ? <NewRule siteId={site.id} known={names} noun={site.account_noun} signupEvent={site.signup_event} /> : null;
  return <Page title="Alerts" lead={`A message when ${nouns} get stuck or go quiet, while there is still time to help.`} actions={rules.length ? add : undefined}>
    {!canNotify(site) && rules.length > 0 && <Alert tone="warning" title="Alerts have nowhere to go">Add a Slack webhook or an email address under <Link className={ui.link} href={`/${site.id}/settings?tab=notifications`}>notifications</Link>. Until then they are only listed here.</Alert>}
    {!rules.length ? <EmptyState icon={<Icon icon={Notification01Icon} size={20} />} title="No alerts yet" description={`For example: tell me when a new ${site.account_noun} has not finished onboarding within two days.`} action={add} />
      : <div className={ui.group}>{rules.map((rule, i) => <RuleRow key={rule.id} siteId={site.id} id={rule.id} name={rule.name} text={describeRule(rule, site.account_noun)} enabled={rule.enabled} editable={member.role === "admin"} waiting={waiting[i] === 1 ? `1 ${site.account_noun} matches now.` : `${count(waiting[i])} ${nouns} match now.`} />)}</div>}
    {fired.length > 0 && <Section title="History"><Table label="Alert history" head={[{ label: "When" }, { label: site.account_noun.charAt(0).toUpperCase() + site.account_noun.slice(1) }, { label: "Alert" }, { label: "Message" }]}>
      {fired.map(row => <tr key={row.id}><td className={ui.nowrap}>{dateTime(row.fired_at, site.timezone)}</td><td><Link className={ui.rowLink} href={`/${site.id}/accounts/${encodeURIComponent(row.account_id)}`}>{accountName(site, row.account_id, row.props)}</Link></td><td>{row.name}</td><td>{row.delivered_at ? <Badge tone="success">Sent</Badge> : row.last_error ? <Badge tone="danger">{row.last_error}</Badge> : <Badge>Waiting</Badge>}</td></tr>)}
    </Table></Section>}
  </Page>;
}
