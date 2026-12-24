import { AskAdmin } from "@/components/app/ask-admin";
import { LikelyStep } from "@/components/app/likely";
import { can } from "@/lib/auth/roles.ts";
import { likelyOf, ratingOf } from "@/lib/insights/shown.ts";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Badge } from "@/components/arc/badge/badge";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import { AccountActions } from "@/components/app/account-actions";
import { LinkButton } from "@/components/app/link-button";
import { PAYER } from "@/components/app/payer";
import { PlacesCredit } from "@/components/app/places-credit";
import { Timeline } from "@/components/app/timeline";
import { cx, Page, Stat, Stats, ui } from "@/components/app/ui";
import { joinedTo } from "@/lib/alerts/joined.ts";
import { plural } from "@/lib/core/sites.ts";
import { ago, count, date, money } from "@/lib/format.ts";
import { carry } from "@/lib/href.ts";
import { accountName, STATUS } from "@/lib/names.ts";
import { fromAddress, openPage, text, type Search } from "@/lib/page.ts";
import { payersFor, withPayers } from "@/lib/payments/payer.ts";
import { accountDetail, accountTimeline } from "@/lib/query/accounts.ts";
import { accountPath } from "@/lib/query/attribution.ts";
import { humanEvent } from "@/lib/query/conditions.ts";
import { accountLeads } from "@/lib/query/leads.ts";
import { accountSubscriptions } from "@/lib/query/recurring.ts";

export const metadata: Metadata = { title: "Account" };
export default async function AccountPage({ params, searchParams }: { params: Promise<{ site: string; id: string }>; searchParams: Search }) {
  const { site, member, query } = await openPage(params, searchParams), id = fromAddress((await params).id), hide = text(query.pages) === "hide", now = Date.now();
  const [detail, events, path, subscriptions, leads, payers] = await Promise.all([accountDetail(site, id), accountTimeline(site, id, { hidePages: hide }).then(all => withPayers(site.id, all)), accountPath(site, id), accountSubscriptions(site.id, id), accountLeads(site.id, id), payersFor(site.id, id)]), day = (at: Date) => date(at, site.timezone);
  if (!detail) { const real = await joinedTo(site.id, id); if (real) redirect(`/${site.id}/accounts/${encodeURIComponent(real)}`); notFound(); }
  const rating = await ratingOf(site), likely = await likelyOf(site, rating, detail.account);
  const { account, days, topEvents, users, funnels } = detail, nouns = plural(site.account_noun), most = Math.max(...days.map(day => day.events), 1);
  type Mark = { at: Date; title: string; detail?: string };
  // A lead that says itself where it came from is a step of its own. The others happened during one of the visits.
  const way: Mark[] = path.steps.map(step => ({ at: step.at, title: step.lead === null ? step.channel : `Lead: ${step.lead}`, detail: [step.lead !== null && step.channel, [step.source, step.medium, step.campaign].filter(Boolean).join(", ") || step.referrer, step.page, step.recorded && "noted at signup"].filter(Boolean).join(", ") }));
  for (const lead of leads) if (!path.steps.some(step => step.lead !== null && step.at.getTime() === lead.at.getTime())) way.push({ at: lead.at, title: `Lead: ${lead.kind}` });
  if (path.born) way.push({ at: path.born, title: "Signed up" });
  if (path.firstPaid) way.push({ at: path.firstPaid, title: "First payment" });
  // Whoever pays by a link in a mail is on the site a moment later. That visit led to the payment all the same, so it stands before it.
  const placeOf = ({ at, detail }: Mark) => (detail === undefined || !path.firstPaid ? at.getTime() : Math.min(at.getTime(), path.firstPaid.getTime()));
  way.sort((a, b) => placeOf(a) - placeOf(b));
  // One customer at one or two providers has a button for each. Whatever is more than that, or has no page over there, stands in a list.
  const paged = payers.filter(payer => payer.page), above = paged.length < 3 && new Set(paged.map(payer => payer.provider)).size === paged.length ? paged : [], below = payers.filter(payer => !above.includes(payer));
  return <Page title={accountName(site, id, account.props)} back={{ href: carry(`/${site.id}/accounts`, query), label: nouns.charAt(0).toUpperCase() + nouns.slice(1) }}
    lead={<span className={ui.row} style={{ gap: 4 }}><span className={ui.code}>{id}</span><CopyButton value={id} label="Copy id" iconOnly variant="plain" />{account.excluded && <Badge tone="warning">Left out of reports</Badge>}</span>}
    actions={<>{site.account_link_template && <LinkButton variant="secondary" external href={site.account_link_template.replace("{id}", encodeURIComponent(id))}>Open in your app</LinkButton>}{above.map(payer => <LinkButton key={payer.id} variant="secondary" external href={payer.page!}>Open in {payer.provider}</LinkButton>)}{can(member.role, "manage") && <AccountActions ask={can(member.role, "erase") ? undefined : <AskAdmin workspace={site.workspace_id} gone />} siteId={site.id} accountId={id} noun={site.account_noun} excluded={account.excluded} />}</>}>
    <Stats>
      <Stat label="Last seen" value={ago(account.last_seen_at, now)} /><Stat label="Created" value={account.created_at ? date(account.created_at, site.timezone) : "Unknown"} />
      <Stat label="Active days, 30 days" value={count(account.activeDays)} /><Stat label="Revenue" value={money(account.revenue, site.currency)} />
    </Stats>
    <div className={ui.split}>
      <Timeline key={hide ? "events" : "all"} siteId={site.id} accountId={id} timezone={site.timezone} first={JSON.parse(JSON.stringify(events))} />
      <div className={cx(ui.stack, ui.aside)}>
        {likely && <section className={cx(ui.card, ui.stack)} aria-label="Likely to pay"><h2 className={ui.cardTitle}>Likely to pay</h2><LikelyStep score={likely.score} />
          {[true, false].map(up => ({ up, signs: likely.signs.filter(sign => sign.up === up) })).filter(({ signs }) => signs.length > 0).map(({ up, signs }) => <div key={String(up)}><h3 style={{ font: "inherit", fontWeight: 500, marginBottom: 4 }}>{up ? "For it" : "Against it"}</h3><ul className={ui.bullets}>{signs.map(sign => <li key={sign.text}>{sign.text}</li>)}</ul></div>)}
          <p className={ui.hint}>{likely.couldBring !== null && `It could bring about ${money(likely.couldBring, site.currency)} in its first year. `}Worked out {rating?.day ? `on ${date(`${rating.day}T12:00:00Z`, "UTC")}` : "last night"} from what others did before they paid. It shows what goes together, not why.</p></section>}
        <section className={cx(ui.card, ui.stack)} aria-label="Activity"><h2 className={ui.cardTitle}>Events per day</h2>
          <div className={cx(ui.bars, ui.barsTall)} role="img" aria-label={`Events per day over ${days.length} days, at most ${most}`}>{days.map(day => <i key={day.date} title={`${date(`${day.date}T12:00:00Z`, "UTC")}: ${day.events}`} style={{ height: `${(day.events / most) * 100}%` }} />)}</div></section>
        {subscriptions.length > 0 && <section className={cx(ui.card, ui.stack)} aria-label="Subscriptions"><h2 className={ui.cardTitle}>Subscriptions</h2><ul className={ui.list}>{subscriptions.map(own => <li key={own.id}>
          <span className={ui.itemText}><span>{own.plan ?? "No plan"}</span><span className={ui.cellSub}>{own.status === "ended" ? `${day(own.started)} to ${own.ended ? day(own.ended) : "unknown"}` : [STATUS[own.status], own.status === "trial" ? own.trialEnds && `until ${day(own.trialEnds)}` : own.ends ? `ends ${day(own.ends)}` : `since ${day(own.started)}`].filter(Boolean).join(", ")}</span></span>
          <span className={own.status === "ended" ? ui.muted : undefined}>{own.status === "ended" ? "Ended" : `${money(Math.round(own.monthly), own.currency)} a month`}</span></li>)}</ul></section>}
        {below.length > 0 && <section className={cx(ui.card, ui.stack)} aria-label="At the payment provider"><h2 className={ui.cardTitle}>At the payment provider</h2><ul className={ui.list}>{below.map(payer => <li key={`${payer.provider} ${payer.id}`} style={{ alignItems: "center" }}>
          <span className={ui.itemText}><span>{payer.provider}</span><span className={ui.cellSub}>{PAYER[payer.what]} <span className={ui.code}>{payer.id}</span></span></span>
          {payer.page ? <a className={cx(ui.link, ui.nowrap)} href={payer.page} target="_blank" rel="noreferrer" aria-label={`Open: ${payer.what} ${payer.id} at ${payer.provider}`}>Open</a> : <CopyButton value={payer.id} label={`Copy the number of the ${payer.what}`} iconOnly variant="plain" />}</li>)}</ul></section>}
        {funnels.length > 0 && <section className={cx(ui.card, ui.stack)} aria-label="Funnels"><h2 className={ui.cardTitle}>Funnels</h2><ul className={ui.list} style={{ gap: 14 }}>{funnels.map(funnel => <li key={funnel.id} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 6 }}>
          <span><Link className={ui.rowLink} href={carry(`/${site.id}/funnels/${funnel.id}`, query)}>{funnel.name}</Link> <span className={ui.muted}>{funnel.reached} of {funnel.steps.length}</span></span>
          <span className={ui.track} aria-hidden="true"><i style={{ width: `${(funnel.reached / funnel.steps.length) * 100}%` }} /></span>
          <span className={ui.hint}>{funnel.reached === funnel.steps.length ? "Finished" : <>{funnel.waiting ? "Next" : "Never reached"}: {funnel.steps[funnel.reached]}</>}</span></li>)}</ul></section>}
        {Object.keys(account.props).length > 0 && <section className={cx(ui.card, ui.stack)} aria-label="Properties"><h2 className={ui.cardTitle}>Properties</h2><dl className={ui.facts}>{Object.entries(account.props).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{String(value)}</dd></div>)}</dl></section>}
        <section className={cx(ui.card, ui.stack)} aria-label="The way here"><div className={cx(ui.row, ui.between)}><h2 className={ui.cardTitle}>The way here</h2>{site.single_visits && !account.excluded && <Link className={ui.link} href={carry(`/${site.id}/visits`, query, { account: id, range: "365d", from: null, to: null }, "time")}>Every visit</Link>}</div>{way.length ? <ol className={ui.way}>{way.map((mark, i) => <li key={i} data-mark={mark.detail === undefined ? "" : undefined}><span className={ui.itemText}><span>{mark.title}</span>{mark.detail && <span className={ui.cellSub}>{mark.detail}</span>}</span><time className={ui.muted} dateTime={mark.at.toISOString()}>{date(mark.at, site.timezone)}</time></li>)}</ol> : <p className={ui.hint}>Unknown. No visit was linked to this {site.account_noun}.</p>}{path.steps[0]?.day && <p className={ui.hint}>The first one is an earlier visit that day from the same browser and network. That can have been somebody else in the same office.</p>}{path.more > 0 && <p className={ui.hint}>And {count(path.more)} more visits.</p>}</section>
        {topEvents.length > 0 && <section className={cx(ui.card, ui.stack)} aria-label="Most used"><h2 className={ui.cardTitle}>Most used</h2><ul className={ui.list}>{topEvents.map(event => <li key={event.name}><Link className={ui.rowLink} href={carry(`/${site.id}/events/${encodeURIComponent(event.name)}`, query)}>{humanEvent(event.name)}</Link><span>{count(event.count)}</span></li>)}</ul></section>}
        {users.length > 0 && <section className={cx(ui.card, ui.stack)} aria-label="Users"><h2 className={ui.cardTitle}>Users</h2><ul className={ui.list}>{users.map(user => <li key={user.id}><span className={ui.code}>{user.id.length > 14 ? user.id.slice(0, 8) : user.id}</span><span className={ui.muted}>{ago(user.last_seen_at, now)}</span></li>)}</ul></section>}
      </div>
    </div>
    <PlacesCredit by="country" />
  </Page>;
}
