import type { Metadata } from "next";
import Link from "next/link";
import { MoneyReceive01Icon } from "@hugeicons/core-free-icons";
import { MetricBoard, type BoardPoint } from "@/components/arc-pro/analytics/metric-board";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { Icon } from "@/components/arc/lib/icons";
import { QuerySelect, RangePicker } from "@/components/app/controls";
import { LinkButton } from "@/components/app/link-button";
import { Delta, Page, Section, Stat, Stats, Table, ui } from "@/components/app/ui";
import { one } from "@/lib/core/db.ts";
import { plural } from "@/lib/core/sites.ts";
import { count, dateTime, money, percent, pointLabels } from "@/lib/format.ts";
import { accountName } from "@/lib/names.ts";
import { openPage, rangeProps, text, type Search } from "@/lib/page.ts";
import { propKeys, revenueReport, type RevenueBy } from "@/lib/query/accounts.ts";
import { humanEvent } from "@/lib/query/conditions.ts";

export const metadata: Metadata = { title: "Revenue" };
const BY = [{ value: "channel", label: "Channel" }, { value: "utm_source", label: "Source" }, { value: "utm_campaign", label: "Campaign" }, { value: "referrer_host", label: "Referrer" }, { value: "landing_path", label: "First page" }];

export default async function Revenue({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { site, range, query } = await openPage(params, searchParams), nouns = plural(site.account_noun);
  if (!(await one("select 1 from frondsight.events where site_id = $1 and revenue is not null limit 1", [site.id]))) return <Page title="Revenue"><EmptyState icon={<Icon icon={MoneyReceive01Icon} size={20} />} title="No revenue recorded" description="Connect Stripe, read invoices from your database, or send an event with a revenue amount. Then you see which channels bring paying customers." action={<LinkButton href={`/${site.id}/settings?tab=stripe`}>Connect Stripe</LinkButton>} /></Page>;
  const keys = await propKeys(site.id), options = [...BY, ...keys.map(key => ({ value: `prop:${key}`, label: key }))], by = options.find(option => option.value === text(query.by))?.value ?? "channel";
  const report = await revenueReport(site, range, by as RevenueBy), { totals, previous } = report, write = (value: number) => money(value, site.currency);
  const points: BoardPoint[] = report.series.map(point => ({ ...pointLabels(point.at, range.bucket), day: point.at.slice(0, 10), values: { revenue: point.revenue }, previous: {} }));
  const each = (row: { revenue: number; paying: number }) => row.paying ? write(Math.round(row.revenue / row.paying)) : "";
  return <Page title="Revenue" lead={`Payments minus refunds, credited to where the ${site.account_noun} first came from.`} actions={<RangePicker {...rangeProps(range, site.timezone)} />}>
    <Stats>
      <Stat label="Revenue" value={write(totals.revenue)} delta={<Delta value={totals.revenue} previous={previous.revenue} format={write} />} /><Stat label={`Paying ${nouns}`} value={count(totals.paying)} delta={<Delta value={totals.paying} previous={previous.paying} />} />
      <Stat label={`Per paying ${site.account_noun}`} value={totals.paying ? write(Math.round(totals.revenue / totals.paying)) : "None"} /><Stat label="Usual time to first payment" value={report.medianDaysToPay === null ? "Unknown" : `${Math.round(report.medianDaysToPay)} days`} />
    </Stats>
    <MetricBoard label="Revenue over time" metrics={[{ key: "revenue", label: "Revenue", unit: "money" }]} totals={{ revenue: totals.revenue }} previousTotals={{ revenue: previous.revenue }} points={points} currency={site.currency} zoom={range.bucket === "day" && points.length > 3} canCompare={false} />
    <Section title="What brings the money" action={<div style={{ minWidth: 180 }}><QuerySelect name="by" label="Group by" fallback="channel" value={by} options={options} /></div>}>
      <Table label="Revenue by group" head={[{ label: options.find(option => option.value === by)!.label }, { label: "Revenue", num: true }, { label: "Share", num: true }, { label: `Paying ${nouns}`, num: true }, { label: "Each", num: true }, { label: `New ${nouns}`, num: true }]}>
        {report.rows.map(row => <tr key={row.value}><td>{row.value}</td><td className={ui.num}>{write(row.revenue)}</td><td className={ui.num}>{totals.revenue > 0 && row.revenue > 0 ? percent(row.revenue / totals.revenue) : ""}</td><td className={ui.num}>{count(row.paying)}</td><td className={ui.num}>{each(row)}</td><td className={ui.num}>{count(row.accounts)}</td></tr>)}
      </Table>
      {report.unattributed > 0 && by === "channel" && <p className={ui.hint}>{write(report.unattributed)} came from {nouns} whose first visit is unknown.</p>}
      {report.otherCurrencies.length > 0 && <p className={ui.hint}>Not included, because this site counts in {site.currency}: {report.otherCurrencies.map(row => money(row.revenue, row.currency)).join(", ")}.</p>}
    </Section>
    {report.recent.length > 0 && <Section title="Latest payments"><Table label="Latest payments" head={[{ label: "When" }, { label: site.account_noun.charAt(0).toUpperCase() + site.account_noun.slice(1) }, { label: "Event" }, { label: "Channel" }, { label: "Amount", num: true }]}>
      {report.recent.map(row => <tr key={row.id}><td className={ui.nowrap}>{dateTime(row.ts, site.timezone)}</td><td>{row.account_id ? <Link className={ui.rowLink} href={`/${site.id}/accounts/${encodeURIComponent(row.account_id)}`}>{accountName(site, row.account_id, row.props)}</Link> : <span className={ui.muted}>Not linked</span>}</td><td>{humanEvent(row.name)}</td><td>{row.channel ?? <span className={ui.muted}>Unknown</span>}</td><td className={ui.num}>{write(Number(row.revenue))}</td></tr>)}
    </Table></Section>}
  </Page>;
}
