import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { Face } from "@/components/app/face";
import { PayerLink } from "@/components/app/payer";
import { PlacesCredit } from "@/components/app/places-credit";
import { cx, Page, ui } from "@/components/app/ui";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import { clock, date, dateTime, duration, flag, money, several } from "@/lib/format.ts";
import { carry } from "@/lib/href.ts";
import { ORIGINS, type Origin } from "@/lib/labels.ts";
import { openPage, type Search } from "@/lib/page.ts";
import { onlyPaid } from "@/lib/payments/owner.ts";
import { payersFor } from "@/lib/payments/payer.ts";
import { lengthOf, visitOf } from "@/lib/query/visits.ts";
import { memberView } from "@/lib/share/view.ts";
import { openFor } from "@/lib/story.ts";

export const metadata: Metadata = { title: "Visit" };
const KNOWN = { account: "Signed in", user: "Signed in", paid: "By their payment", visitor: "On other days too, because they agreed to it", day: "On this day only" };

export default async function VisitPage({ params, searchParams }: { params: Promise<{ site: string; id: string }>; searchParams: Search }) {
  const { site, member, query } = await openPage(params, searchParams), viewer = memberView(member.role, member.all), visit = await visitOf(site, viewer, (await params).id);
  if (!visit) notFound();
  const payers = visit.account && visit.paid && viewer.money ? await payersFor(site.id, visit.account.id) : [];
  const now = Date.now(), length = lengthOf(visit, now), { tags } = visit, name = visit.account?.name ?? visit.name;
  const facts: [string, ReactNode][] = [["Channel", visit.channel], ["Site", visit.referrer], ["Source", tags.source], ["Medium", tags.medium], ["Campaign", tags.campaign], ["Content", tags.content], ["Term", tags.term], ["Host", visit.hostname], ["First page", visit.entry], ["Last page", visit.page],
    ["Place", visit.place && `${visit.country ? `${flag(visit.country)} ` : ""}${visit.place}`], ["Device", [visit.device, visit.browser, visit.os].filter(Boolean).join(", ") || null], ["Length", length === null ? "Here now" : duration(length)], ["Pages", String(visit.pages)], ["Has paid", visit.paid ? money(visit.paid, site.currency) : null], ["Who paid", payers.length > 0 && payers.slice(0, 3).map(payer => <span key={payer.id} style={{ display: "block" }}><PayerLink payer={payer} /></span>)], ["Recognised", KNOWN[visit.known === "account" && onlyPaid(visit.account!.id) ? "paid" : visit.known]]];
  let day = "";
  return <Page back={{ href: carry(`/${site.id}/visits`, query), label: "Visits" }} title={<span className={ui.row} style={{ gap: 12 }}><Face look={visit.look} size={36} />{name}</span>}
    lead={<>{dateTime(visit.since, site.timezone)}{visit.account ? <>, <Link className={ui.link} href={carry(`/${site.id}/accounts/${encodeURIComponent(visit.account.id)}`, query)}>open the {site.account_noun}</Link></> : ". The name is made up."}</>}>
    <section className={cx(ui.card, ui.stack)} aria-label="What happened"><div className={cx(ui.row, ui.between)}><h2 className={ui.cardTitle}>What happened</h2><CopyButton value={visit.story.join(" ")} label="Copy the text" iconOnly variant="plain" /></div><p style={{ maxWidth: "75ch" }}>{visit.story.join(" ")}</p></section>
    <div className={ui.split}>
      <section className={cx(ui.card, ui.stack)} aria-label="Step by step"><h2 className={ui.cardTitle}>Step by step</h2>
        {visit.entries.length ? <ul className={ui.timeline}>{visit.entries.flatMap(entry => { const on = date(entry.at, site.timezone), head = on !== day; day = on;
          return [head && <li key={`d${on}`} className={ui.day}>{on}</li>, <li key={entry.id} className={ui.event}><time dateTime={entry.at}>{clock(entry.at, site.timezone)}</time>
            <div><strong className={ui.breakAll}>{entry.title}</strong>{entry.amount != null && entry.currency && <> {money(entry.amount, entry.currency)}</>}{Object.keys(entry.props).length > 0 && <p className={ui.props}>{Object.entries(entry.props).map(([key, value]) => <span key={key}>{key} <b>{value}</b></span>)}</p>}{entry.payer && <p className={ui.props}><PayerLink payer={entry.payer} beside /></p>}</div>
            <span className={cx(ui.muted, ui.small)}>{entry.name === "$pageview" ? entry.open !== null && openFor(entry.open) : ORIGINS[entry.source as Origin] ?? entry.source}</span></li>]; })}</ul> : <p className={ui.hint}>Nothing is stored about this visit any more but where it came from.</p>}
        {visit.cut && <p className={ui.hint}>Only the first {visit.entries.length} are shown.</p>}
      </section>
      <div className={cx(ui.stack, ui.aside)}>
        <section className={cx(ui.card, ui.stack)} aria-label="Facts"><h2 className={ui.cardTitle}>Facts</h2><dl className={ui.facts}>{facts.filter(([, value]) => value).map(([key, value]) => <div key={key}><dt>{key}</dt><dd className={ui.breakAll}>{value}</dd></div>)}</dl></section>
        {visit.others.length > 0 && <section className={cx(ui.card, ui.stack)} aria-label="Other visits"><h2 className={ui.cardTitle}>{visit.known === "account" ? `Other visits of ${name}` : visit.known === "day" ? "Same browser and network, same day" : "Other visits of this visitor"}</h2>{visit.known === "day" && <p className={ui.hint}>They can be of several people.</p>}
          <ul className={ui.list}>{visit.others.map(other => <li key={other.id}><span className={ui.itemText}><Link className={ui.rowLink} href={carry(`/${site.id}/visits/${other.id}`, query)}>{dateTime(other.since, site.timezone)}</Link><span className={ui.cellSub}>{[other.source ?? other.channel, other.device].filter(Boolean).join(", ")}</span></span><span className={ui.muted}>{several(other.pages, "page")}</span></li>)}</ul></section>}
        {visit.place && <PlacesCredit />}
      </div>
    </div>
  </Page>;
}
