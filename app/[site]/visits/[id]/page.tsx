import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { takesOut } from "@/components/app/ask-admin";
import { CopyText } from "@/components/app/copy-text";
import { StepLine } from "@/components/app/timeline";
import { Face } from "@/components/app/face";
import { Part } from "@/components/app/part";
import { ChanceOf } from "@/components/app/likely";
import { PayerLink } from "@/components/app/payer";
import { PlacesCredit } from "@/components/app/places-credit";
import { cx, Page, ui } from "@/components/app/ui";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import { count, date, dateTime, flag, several } from "@/lib/format.ts";
import { carry } from "@/lib/href.ts";
import { can } from "@/lib/auth/roles.ts";
import { shortId } from "@/lib/names.ts";
import { GUEST } from "@/lib/demo/guest.ts";
import { visitFacts } from "@/lib/query/as-text.ts";
import { openPage, type Search } from "@/lib/page.ts";
import { payersFor } from "@/lib/payments/payer.ts";
import { visitOf } from "@/lib/query/visits.ts";
import { GUESS, guessFor } from "@/lib/search/terms.ts";
import { fromGoogle } from "@/lib/search/worth.ts";
import { memberView } from "@/lib/share/view.ts";

export const metadata: Metadata = { title: "Visit" };

export default async function VisitPage({ params, searchParams }: { params: Promise<{ site: string; id: string }>; searchParams: Search }) {
  const { address, site, member, query } = await openPage(params, searchParams), viewer = memberView(member.role, member.all), visit = await visitOf(site, viewer, (await params).id);
  if (!visit) notFound();
  const payers = visit.account && visit.paid && viewer.money ? await payersFor(site.id, visit.account.id) : [];
  const name = visit.account?.name ?? visit.name, facts = visitFacts(site, visit, Date.now()), id = visit.user, funnels = can(member.role, "manage"), takes = takesOut(site, member.role);
  const theirs = carry(`/${site.id}/visits`, query, { user: id, range: "all", from: null, to: null }, "time");
  // What many people typed who came to the same page. It stands here and nowhere else: not in the copy as text, not in a report and not for guests.
  const landed = member !== GUEST && visit.entry && fromGoogle({ referrer_host: visit.referrer, utm_source: visit.tags.source, utm_medium: visit.tags.medium, utm_campaign: visit.tags.campaign }) ? visit.entry : null;
  let day = "";
  return <Page back={{ href: carry(`/${site.id}/visits`, query), label: "Visits" }} title={<span className={ui.row} style={{ gap: 12 }}><Face look={visit.look} size={36} />{name}</span>}
    lead={<>{dateTime(visit.since, site.timezone)}{visit.account ? <>, <Link className={ui.link} href={carry(`/${site.id}/accounts/${encodeURIComponent(visit.account.id)}`, query)}>open the {site.account_noun}</Link></> : ". The name is made up."}</>}>
    <section className={cx(ui.card, ui.stack)} aria-label="What happened"><div className={cx(ui.row, ui.between)}><h2 className={ui.cardTitle}>What happened</h2><CopyButton value={visit.story.join(" ")} label="Copy these sentences" iconOnly variant="plain" /></div><p style={{ maxWidth: "75ch" }}>{visit.story.join(" ")}</p></section>
    <div className={ui.split}>
      <section className={cx(ui.card, ui.stack)} aria-label="Step by step"><div className={cx(ui.row, ui.between)}><h2 className={ui.cardTitle}>Step by step</h2><CopyText from={`/api/app/${site.id}/timeline?visit=${visit.id}`} /></div>
        {visit.entries.length ? <ul className={ui.timeline}>{visit.entries.flatMap(entry => { const on = date(entry.at, site.timezone), head = on !== day; day = on;
          return [head && <li key={`d${on}`} className={ui.day}>{on}</li>, <StepLine key={entry.id} siteId={site.id} timezone={site.timezone} singles funnels={funnels} takes={takes} day={on} open={entry.open} step={{ ...entry, amount: entry.amount ?? null, currency: entry.currency ?? null }} />]; })}</ul> : <p className={ui.hint}>Nothing is stored about this visit any more but where it came from.</p>}
        {visit.cut && <p className={ui.hint}>The first {count(visit.entries.length)} are shown. There are {count(visit.left)} more.</p>}
      </section>
      <div className={cx(ui.stack, ui.aside)}>
        <section className={cx(ui.card, ui.stack)} aria-label="Facts"><h2 className={ui.cardTitle}>Facts</h2><dl className={ui.facts}>{facts.filter(([, value]) => value).flatMap(([key, value]) => [<div key={key}><dt>{key}</dt><dd className={ui.breakAll}>{key === "Place" && visit.country && `${flag(visit.country)} `}{key === "Recognised" && id ? <>Signed in as <Link className={ui.link} style={{ textDecoration: "underline" }} href={visit.account && visit.account.id !== id ? carry(`/${site.id}/accounts/${encodeURIComponent(visit.account.id)}`, query, { user: id }) : theirs}>{shortId(id)}</Link></> : value}</dd></div>, key === "Has paid" && payers.length > 0 && <div key="Who paid"><dt>Who paid</dt><dd className={ui.breakAll}>{payers.slice(0, 3).map(payer => <span key={payer.id} style={{ display: "block" }}><PayerLink payer={payer} among={payers.length > 1} /></span>)}{payers.length > 3 && <Link className={ui.link} href={carry(`/${site.id}/accounts/${encodeURIComponent(visit.account!.id)}`, query)}>All of them</Link>}</dd></div>])}
          <div style={{ alignItems: "center" }}><dt>Id of the visit</dt><dd className={ui.row} style={{ gap: 4, flexWrap: "nowrap" }}><span className={ui.code}>{visit.id.slice(0, 8)}</span><CopyButton value={visit.id} label="Copy the id of the visit" iconOnly variant="plain" /></dd></div></dl></section>
        {landed && <Part address={address} instead={() => null}>{async () => { const guess = await guessFor(site, landed); return guess && <section className={cx(ui.card, ui.stack)} aria-label="Search terms"><h2 className={ui.cardTitle}>Search terms</h2><p>{GUESS}</p><ul className={ui.list}>{guess.terms.map(term => <li key={term} className={ui.breakAll}>{term}</li>)}</ul></section>; }}</Part>}
        {visit.chance && <section className={cx(ui.card, ui.stack)} aria-label="Likely to pay"><h2 className={ui.cardTitle}>Likely to pay</h2><ChanceOf chance={visit.chance} currency={site.currency} />
          <ul className={ui.list}>{visit.chance.signs.map(sign => <li key={sign}>{sign}</li>)}</ul>{!visit.chance.score && <p className={ui.hint}>It goes by the channel and the number of pages, and says nothing about the person.</p>}</section>}
        {visit.others.length > 0 && <section className={cx(ui.card, ui.stack)} aria-label="Other visits"><h2 className={ui.cardTitle}>{visit.known === "account" ? `Other visits of ${name}` : visit.known === "user" && id ? `Other visits of ${shortId(id)}` : visit.known === "day" ? "Same browser and network, same day" : "Other visits of this visitor"}</h2>{visit.known === "day" && <p className={ui.hint}>They can be of several people.</p>}
          <ul className={ui.list}>{visit.others.map(other => <li key={other.id}><span className={ui.itemText}><Link className={ui.rowLink} href={carry(`/${site.id}/visits/${other.id}`, query)}>{dateTime(other.since, site.timezone)}</Link><span className={ui.cellSub}>{[other.source ?? other.channel, other.device].filter(Boolean).join(", ")}</span></span><span className={ui.muted}>{several(other.pages, "page")}</span></li>)}</ul></section>}
        {visit.place && <PlacesCredit />}
      </div>
    </div>
  </Page>;
}
