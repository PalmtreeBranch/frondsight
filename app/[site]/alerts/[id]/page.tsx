import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { RuleDialog } from "@/components/app/alert-rules";
import { Pager } from "@/components/app/pager";
import { Download, Page, Section, Table, ui } from "@/components/app/ui";
import { countMatches, describeRule, getRule, matches, matchText, waitingRules, type StuckConfig } from "@/lib/alerts/rules.ts";
import { can } from "@/lib/auth/roles.ts";
import { plural } from "@/lib/core/sites.ts";
import { ago, dateTime } from "@/lib/format.ts";
import { accountName } from "@/lib/names.ts";
import { itemTitle, openPage, pageNumber, type Search } from "@/lib/page.ts";
import { known } from "@/lib/query/known.ts";

type Params = Promise<{ site: string; id: string }>;
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { site, id } = await params;
  return itemTitle(site, async () => (await getRule(site, id))?.name, "Alert");
}

/** Who an alert is about right now, also those it was never sent for. */
export default async function AlertPage({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { site, member, query } = await openPage(params, searchParams), rule = await getRule(site.id, (await params).id), perPage = 50, page = pageNumber(query.p), now = Date.now();
  if (!rule) notFound();
  const [total, rows, names, waiting] = await Promise.all([countMatches(site.id, rule), matches(site.id, rule, perPage, (page - 1) * perPage), can(member.role, "manage") ? known(site.id) : null, waitingRules(site, [rule])]), noun = site.account_noun, nouns = plural(noun), waits = waiting.get(rule.id);
  const since = rule.kind === "quiet" ? "Last seen doing it" : (rule.config as StuckConfig).after === "created" ? "Created" : "Started";
  return <Page title={rule.name} back={{ href: `/${site.id}/alerts`, label: "Alerts" }} lead={`${describeRule(rule, noun)}. ${matchText(site, total)}`}
    actions={names && <RuleDialog siteId={site.id} known={names} noun={noun} nouns={nouns} id={rule.id} draft={{ name: rule.name, kind: rule.kind, config: rule.config }}><Button variant="secondary" size="sm">Edit alert</Button></RuleDialog>}>
    {!rule.enabled && <Alert tone="info" title="This alert is off">The list is still kept up to date, but no messages are sent.</Alert>}
    {waits && (rule.enabled ? <Alert tone="warning" title="This alert is on hold">{waits}</Alert> : <Alert tone="warning" title={waits} />)}
    {total === 0 ? <p className={ui.hint}>Nobody is stuck right now.</p>
      : <Section title={nouns.charAt(0).toUpperCase() + nouns.slice(1)} hint="The latest first." action={<Download href={`/api/app/${site.id}/export?report=alert&id=${rule.id}`} />}>
        <Table label={`${nouns} that match`} head={[{ label: noun.charAt(0).toUpperCase() + noun.slice(1) }, { label: since }, { label: "Over the limit since" }, { label: "Last seen" }, { label: "Channel" }]}>
          {rows.map(row => <tr key={row.account_id}><td><Link className={ui.rowLink} href={`/${site.id}/accounts/${encodeURIComponent(row.account_id)}`}>{accountName(site, row.account_id, row.props)}</Link></td>
            <td className={ui.nowrap}>{dateTime(row.since, site.timezone)}</td><td className={ui.nowrap}>{dateTime(row.due, site.timezone)}</td><td className={ui.nowrap}>{ago(row.last_seen_at, now)}</td><td>{row.channel ?? <span className={ui.muted}>Unknown</span>}</td></tr>)}
        </Table>
        <Pager page={page} perPage={perPage} total={total} />
      </Section>}
  </Page>;
}
