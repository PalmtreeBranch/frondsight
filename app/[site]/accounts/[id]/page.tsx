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
import { HalfYear } from "@/components/app/half-year";
import { Timeline } from "@/components/app/timeline";
import { cx, Page, Stat, Stats, ui } from "@/components/app/ui";
import { joinedTo } from "@/lib/alerts/joined.ts";
import { plural } from "@/lib/core/sites.ts";
import { titles } from "@/lib/event-names.ts";
import { ago, country, count, date, flag, money, several } from "@/lib/format.ts";
import { carry, withQuery } from "@/lib/href.ts";
import { accountName, shortId, STATUS } from "@/lib/names.ts";
import { fromAddress, openPage, text, type Search } from "@/lib/page.ts";
import { payersFor } from "@/lib/payments/payer.ts";
import { accountDetail } from "@/lib/query/accounts.ts";
import { accountPath } from "@/lib/query/attribution.ts";
import { eventTitle } from "@/lib/query/conditions.ts";
import { accountLeads } from "@/lib/query/leads.ts";
import { accountSubscriptions, type OwnSubscription } from "@/lib/query/recurring.ts";
import { accountVisits, accountWay, type Until } from "@/lib/query/timeline.ts";
import { placeOf } from "@/lib/places/show.ts";
import { aimEvent } from "@/lib/aim.ts";
import { creditWords } from "@/lib/way-here.ts";
import { dayIn } from "@/lib/way.ts";

export const metadata: Metadata = { title: "Account" };
/** How it stands with the money, in a few words. Null for whoever never paid and tries nothing. */
function standing(all: OwnSubscription[], paid: boolean, now: number, day: (at: Date) => string): { tone: "success" | "info" | "neutral"; text: string } | null {
  const runs = all.filter(({ status }) => status !== "ended"), goes = runs.filter(({ canceled, ends }) => !canceled && !ends), trial = goes.find(({ status, trialEnds }) => status === "trial" && (!trialEnds || trialEnds.getTime() > now)), left = runs.find(({ ends }) => ends), over = all.find(({ canceled, ended }) => canceled ?? ended);
  if (goes.some(({ status, monthly }) => status !== "trial" && monthly > 0)) return { tone: "success", text: "Customer" };
  if (trial) return { tone: "info", text: trial.trialEnds ? `On trial until ${day(trial.trialEnds)}` : "On trial" };
  if (left) return { tone: "neutral", text: `Cancelled, runs until ${day(left.ends!)}` };
  if (paid && over && !goes.length) return { tone: "neutral", text: `Cancelled on ${day((over.canceled ?? over.ended)!)}` };
  return paid ? { tone: "success", text: "Customer" } : null;
}

export default async function AccountPage({ params, searchParams }: { params: Promise<{ site: string; id: string }>; searchParams: Search }) {
  const { site, member, query } = await openPage(params, searchParams), id = fromAddress((await params).id), hide = text(query.pages) === "hide", oldest = text(query.order) === "oldest", user = text(query.user) || null, only = dayIn(text(query.day)), now = Date.now();
  const [detail, first, path, subscriptions, leads, payers] = await Promise.all([accountDetail(site, id, user), accountWay(site, id, { hidePages: hide, oldest, user, day: only }), accountPath(site, id), accountSubscriptions(site.id, id), accountLeads(site.id, id), payersFor(site.id, id)]), day = (at: Date) => date(at, site.timezone);
  if (!detail) { const real = await joinedTo(site.id, id); if (real) redirect(`/${site.id}/accounts/${encodeURIComponent(real)}`); notFound(); }
  const rating = await ratingOf(site), [likely, visits, called] = await Promise.all([likelyOf(site, rating, detail.account), accountVisits(site, id, path), titles(site.id)]);
  const { account, days, topEvents, users, funnels } = detail, nouns = plural(site.account_noun), narrow = (change: Parameters<typeof withQuery>[2]) => withQuery(`/${site.id}/accounts/${encodeURIComponent(id)}`, query, change), singles = site.single_visits && !account.excluded, goal = aimEvent(site.aim);
  const mark = standing(subscriptions, !!path.firstPaid, now, day), until = (one: Until | null) => (one ? `${one.days ? several(one.days, "day") : "The same day"}, ${several(one.visits, "visit")}` : visits.first ? "The first known visit came later" : "The first visit is not known"), from = placeOf(account), brought: [string, string | null][] = [["Place", from.country && `${flag(from.country)} ${[from.region, country(from.country)].filter(Boolean).join(", ")}`], ["Device", [account.device, account.browser, account.os].filter(Boolean).join(", ") || null], ["Host", account.hostname]];
  type Mark = { at: Date; title: string; detail?: string };
  // A lead that says itself where it came from is a step of its own. The others happened during one of the visits.
  const way: Mark[] = path.steps.map(step => ({ at: step.at, title: step.lead === null ? step.channel : `Lead: ${step.lead}`, detail: [step.lead !== null && step.channel, [step.source, step.medium, step.campaign].filter(Boolean).join(", ") || step.referrer, step.page, step.recorded && "noted at signup"].filter(Boolean).join(", ") }));
  for (const lead of leads) if (!path.steps.some(step => step.lead !== null && step.at.getTime() === lead.at.getTime())) way.push({ at: lead.at, title: `Lead: ${lead.kind}` });
  if (path.born) way.push({ at: path.born, title: "Signed up" });
  if (path.firstPaid) way.push({ at: path.firstPaid, title: "First payment" });
  // Whoever pays by a link in a mail is on the site a moment later. That visit led to the payment all the same, so it stands before it.
  const stands = ({ at, detail }: Mark) => (detail === undefined || !path.firstPaid ? at.getTime() : Math.min(at.getTime(), path.firstPaid.getTime()));
  way.sort((a, b) => stands(a) - stands(b));
  // One customer at one or two providers has a button for each. Whatever is more than that, or has no page over there, stands in a list.
  const paged = payers.filter(payer => payer.page), above = paged.length < 3 && new Set(paged.map(payer => payer.provider)).size === paged.length ? paged : [], below = payers.filter(payer => !above.includes(payer));
  return <Page title={accountName(site, id, account.props)} back={{ href: carry(`/${site.id}/accounts`, query), label: nouns.charAt(0).toUpperCase() + nouns.slice(1) }}
    lead={<span className={ui.row} style={{ gap: 4 }}><span className={ui.code}>{id}</span><CopyButton value={id} label="Copy id" iconOnly variant="plain" />{mark && <Badge tone={mark.tone}>{mark.text}</Badge>}{account.excluded && <Badge tone="warning">Left out of reports</Badge>}</span>}
    actions={<>{site.account_link_template && <LinkButton variant="secondary" external href={site.account_link_template.replace("{id}", encodeURIComponent(id))}>Open in your app</LinkButton>}{above.map(payer => <LinkButton key={payer.id} variant="secondary" external href={payer.page!}>Open in {payer.provider}</LinkButton>)}{can(member.role, "manage") && <AccountActions ask={can(member.role, "erase") ? undefined : <AskAdmin workspace={site.workspace_id} gone />} siteId={site.id} accountId={id} noun={site.account_noun} excluded={account.excluded} paid={!!path.firstPaid} />}</>}>
    <Stats>
      <Stat label="Last seen" value={ago(account.last_seen_at, now)} /><Stat label="Created" value={account.created_at ? date(account.created_at, site.timezone) : "Unknown"} />
      <Stat label="Active days, 30 days" value={count(account.activeDays)} /><Stat label="Paid" value={money(account.revenue, site.currency)} />
    </Stats>
    <HalfYear days={days} day={only} currency={site.currency} goal={goal && goal !== site.signup_event ? `signup or ${eventTitle(goal, called).toLowerCase()}` : "signup"}>
      <dl className={ui.facts}>{([["Visits", count(visits.visits)], ["Page views", count(visits.pageviews)], ["First visit", visits.first ? day(visits.first) : "Not known"], ["First visit to signup", path.born && until(visits.toSignup)], ["First visit to first payment", path.firstPaid && until(visits.toPayment)]] as const).map(([name, value]) => value && <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
    </HalfYear>
    {(user || only) && <p className={ui.row} role="status">Only {[user && shortId(user), only && date(`${only}T12:00:00Z`, "UTC")].filter(Boolean).join(" on ")}. {user && <Link className={ui.link} scroll={false} href={narrow({ user: null })}>Show everybody</Link>}{only && <Link className={ui.link} scroll={false} href={narrow({ day: null })}>Show every day</Link>}</p>}
    <div className={ui.split}>
      <Timeline key={[hide, oldest, user, only].join()} siteId={site.id} timezone={site.timezone} singles={singles} funnels={can(member.role, "manage")} takes={can(member.role, "manage") ? { ask: can(member.role, "delete") ? undefined : <AskAdmin workspace={site.workspace_id} gone /> } : undefined} asked={{ account: id, user, day: only, oldest, hide }} first={first} />
      {/* On a phone the timeline stands first as well: a press on a day or a user changes it, and that has to be seen. */}
      <div className={cx(ui.stack, ui.aside)} style={{ order: 0 }}>
        {likely && <section className={cx(ui.card, ui.stack)} aria-label="Likely to pay"><h2 className={ui.cardTitle}>Likely to pay</h2><LikelyStep score={likely.score} />
          {[true, false].map(up => ({ up, signs: likely.signs.filter(sign => sign.up === up) })).filter(({ signs }) => signs.length > 0).map(({ up, signs }) => <div key={String(up)}><h3 style={{ font: "inherit", fontWeight: 500, marginBottom: 4 }}>{up ? "For it" : "Against it"}</h3><ul className={ui.bullets}>{signs.map(sign => <li key={sign.text}>{sign.text}</li>)}</ul></div>)}
          <p className={ui.hint}>{likely.couldBring !== null && `It could bring about ${money(likely.couldBring, site.currency)} in its first year. `}Worked out {rating?.day ? `on ${date(`${rating.day}T12:00:00Z`, "UTC")}` : "last night"} from what others did before they paid. It shows what goes together, not why.</p></section>}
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
        <section className={cx(ui.card, ui.stack)} aria-label="The way here"><div className={cx(ui.row, ui.between)}><h2 className={ui.cardTitle}>The way here</h2>{singles && <Link className={ui.link} href={carry(`/${site.id}/visits`, query, { account: id, range: "365d", from: null, to: null }, "time")}>Every visit</Link>}</div>{way.length ? <ol className={ui.way}>{way.map((mark, i) => <li key={i} data-mark={mark.detail === undefined ? "" : undefined}><span className={ui.itemText}><span>{mark.title}</span>{mark.detail && <span className={ui.cellSub}>{mark.detail}</span>}</span><time className={ui.muted} dateTime={mark.at.toISOString()}>{date(mark.at, site.timezone)}</time></li>)}</ol> : null}{path.more > 0 && <p className={ui.hint}>And {count(path.more)} more visits.</p>}<p className={ui.hint}>{creditWords(account.attributed_by, { first: visits.first ?? path.steps[0]?.at ?? null, seen: account.first_seen_at, timezone: site.timezone })}</p>
          {brought.some(([, value]) => value) && <dl className={ui.facts}>{brought.map(([name, value]) => value && <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>}</section>
        {topEvents.length > 0 && <section className={cx(ui.card, ui.stack)} aria-label="Most used"><h2 className={ui.cardTitle}>Most used</h2><ul className={ui.list}>{topEvents.map(event => <li key={event.name}><Link className={ui.rowLink} href={carry(`/${site.id}/events/${encodeURIComponent(event.name)}`, query)}>{eventTitle(event.name, called)}</Link><span>{count(event.count)}</span></li>)}</ul></section>}
        {users.length > 0 && !(users.length === 1 && users[0].id === id && !Object.keys(users[0].props).length) && <section className={cx(ui.card, ui.stack)} aria-label="Users"><h2 className={ui.cardTitle}>Users</h2><ul className={ui.list}>{users.map(one => <li key={one.id} aria-current={one.id === user || undefined}>
          <span className={ui.itemText}><Link className={cx(ui.rowLink, ui.breakAll)} title={one.id} scroll={false} href={narrow({ user: one.id === user ? null : one.id, day: null })}>{shortId(one.id)}</Link>{Object.keys(one.props).length > 0 && <span className={ui.props}>{Object.entries(one.props).map(([key, value]) => <span key={key}>{key} <b>{String(value)}</b></span>)}</span>}</span>
          <span className={ui.itemText} style={{ flex: "none", textAlign: "right" }}><span>{several(one.events, "event")}</span><span className={ui.cellSub}>{ago(one.last_seen_at, now)}</span></span></li>)}</ul>
          <p className={ui.hint}>{account.users > users.length ? `And ${count(account.users - users.length)} more. Search ${nouns} for the id of one to find them. ` : ""}Choose one to see only what they did.</p></section>}
      </div>
    </div>
    <PlacesCredit by="country" />
  </Page>;
}
