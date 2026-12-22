import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { QuerySelect, RangePicker } from "@/components/app/controls";
import { FunnelView } from "@/components/app/funnel-view";
import { LinkButton } from "@/components/app/link-button";
import { Page, Section, Table, ui } from "@/components/app/ui";
import { plural } from "@/lib/core/sites.ts";
import { ago, count, dateTime, duration, percent, span } from "@/lib/format.ts";
import { accountName } from "@/lib/names.ts";
import { openPage, rangeProps, text, type Search } from "@/lib/page.ts";
import { propKeys } from "@/lib/query/accounts.ts";
import { getFunnel, runFunnel, stoppedAt } from "@/lib/query/funnels.ts";

export const metadata: Metadata = { title: "Funnel" };
export default async function FunnelPage({ params, searchParams }: { params: Promise<{ site: string; id: string }>; searchParams: Search }) {
  const { site, range, query, member } = await openPage(params, searchParams), { id } = await params, funnel = await getFunnel(site.id, id);
  if (!funnel) notFound();
  const by = text(query.by), now = new Date(), keys = funnel.entity === "visitor" ? [] : await propKeys(site.id);
  const result = await runFunnel(site, funnel, range, by, now), { steps, entered, completed, small, segments } = result;
  // Without a chosen step, the page opens on the step where most stopped.
  const lost = steps.slice(0, -1).map(step => step.dropped + step.waiting), worst = lost.indexOf(Math.max(...lost));
  const asked = Number(text(query.step)), step = Number.isInteger(asked) && asked >= 1 && asked < steps.length ? asked - 1 : worst;
  const people = funnel.entity === "account" ? [site.account_noun, plural(site.account_noun)] : funnel.entity === "user" ? ["user", "users"] : ["visitor", "visitors"], noun = (n: number) => people[n === 1 ? 0 : 1];
  const stopped = funnel.entity === "visitor" || !lost[step] ? [] : await stoppedAt(site, funnel, range, step, now);
  const link = (index: number) => { const next = new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => typeof entry[1] === "string")); next.set("step", String(index + 1)); return `?${next}#stopped`; };
  const dimensions = funnel.entity === "visitor" ? ["channel", "country", "device"] : ["channel"];

  return <Page title={funnel.name} back={{ href: `/${site.id}/funnels`, label: "Funnels" }} lead={<>{span(funnel.window_hours)} to finish, {funnel.ordering === "any" ? "in any order" : "in this order"}{entered > 0 && <>. {count(completed)} of {count(entered)} {people[1]} finished, counted from when they took the first step.</>}</>}
    actions={<><RangePicker {...rangeProps(range, site.timezone)} />{member.role === "admin" && <LinkButton variant="secondary" href={`/${site.id}/funnels/${id}/edit`}>Edit funnel</LinkButton>}</>}>
    {result.truncated && <Alert tone="warning" title="This period is too large">Only the first million events were read. Choose a shorter period for exact numbers.</Alert>}
    <FunnelView name={funnel.name} unit={people[1]} steps={steps} />
    {small && entered > 0 && <p className={ui.hint}>Only {count(entered)} {noun(entered)} started in this period. One more or less moves the rates a lot, so read the counts.</p>}
    <Table label="Steps" head={[{ label: "Step" }, { label: "Reached", num: true }, { label: "From the step before", num: true }, { label: "From the start", num: true }, { label: "Usual time", num: true }, { label: "Stopped here", num: true }, { label: "Still has time", num: true }]}>
      {steps.map((row, i) => <tr key={i} data-current={i === step && i < steps.length - 1 && lost[step] ? "" : undefined}>
        <td>{i < steps.length - 1 ? <Link href={link(i)} scroll={false} className={ui.rowLink}>{i + 1}. {row.label}</Link> : <strong className={ui.rowLink}>{i + 1}. {row.label}</strong>}</td>
        <td className={ui.num}>{count(row.count)}</td><td className={ui.num}>{i ? percent(row.fromPrevious) : ""}</td><td className={ui.num}>{percent(row.fromStart)}</td>
        <td className={ui.num}>{row.medianSeconds === null ? "" : duration(row.medianSeconds)}</td><td className={ui.num}>{i < steps.length - 1 ? count(row.dropped) : ""}</td><td className={ui.num}>{i < steps.length - 1 ? count(row.waiting) : ""}</td>
      </tr>)}
    </Table>

    {entered > 0 && funnel.entity !== "visitor" && <div id="stopped"><Section title={`Stopped after "${steps[step].label}"`} hint={lost[step] ? `${count(lost[step])} ${noun(lost[step])} reached this step and not the next one.` : "Nobody stopped here in this period."}>
      {stopped.length > 0 && <Table label={`Stopped after ${steps[step].label}`} head={[{ label: people[0].charAt(0).toUpperCase() + people[0].slice(1) }, { label: "Reached this step" }, { label: "Status" }, { label: "Last seen" }, { label: "Channel" }]}>
        {stopped.map(row => <tr key={row.entity}>
          <td>{row.accountId ? <Link className={ui.rowLink} href={`/${site.id}/accounts/${encodeURIComponent(row.accountId)}`}>{accountName(site, row.accountId, row.props)}</Link> : <span className={ui.muted}>Anonymous visitor</span>}</td>
          <td className={ui.nowrap}>{dateTime(row.since, site.timezone)}</td><td>{row.waiting ? <Badge tone="info">Until {dateTime(row.deadline, site.timezone)}</Badge> : <Badge tone="warning">Time ran out</Badge>}</td>
          <td className={ui.nowrap}>{row.accountId ? ago(row.lastSeen, now.getTime()) : ""}</td><td>{row.channel ?? <span className={ui.muted}>Unknown</span>}</td>
        </tr>)}
      </Table>}
      {stopped.length === 200 && <p className={ui.hint}>The latest 200 are shown.</p>}
    </Section></div>}

    {entered > 0 && <Section title="Split the funnel" action={<div style={{ minWidth: 200 }}><QuerySelect name="by" label="Split by" fallback="none" value={by ?? "none"} options={[{ value: "none", label: "Nothing" }, ...dimensions.map(value => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1) })), ...keys.map(key => ({ value: `prop:${key}`, label: key }))]} /></div>}>
      {by && segments.length > 0 ? <Table label="Funnel split" head={[{ label: by.replace("prop:", "") }, ...steps.map((row, i) => ({ label: `${i + 1}. ${row.label}`, num: true })), { label: "Finished", num: true }]}>
        {segments.map(segment => <tr key={segment.value}><td>{segment.value}</td>{segment.counts.map((n, i) => <td key={i} className={ui.num}>{count(n)}</td>)}<td className={ui.num}>{segment.counts[0] >= 30 ? percent(segment.counts[segment.counts.length - 1] / segment.counts[0]) : `${segment.counts[segment.counts.length - 1]} of ${segment.counts[0]}`}</td></tr>)}
      </Table> : <p className={ui.hint}>Choose a channel or a property to see which group gets further.</p>}
    </Section>}
  </Page>;
}
