import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { MetricBoard, type BoardMetric, type BoardPoint } from "@/components/arc-pro/analytics/metric-board";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { QuerySelect, QueryTabs, RangePicker } from "@/components/app/controls";
import { RenewalsNote, WithoutRenewals } from "@/components/app/renewals";
import { withRenewals } from "@/lib/query/money.ts";
import { FilterBar, FilterButton } from "@/components/app/filter-bar";
import { FollowAccounts, FunnelActions, SwitchOn } from "@/components/app/funnel-actions";
import { FunnelView } from "@/components/app/funnel-view";
import { LinkButton } from "@/components/app/link-button";
import styles from "@/components/app/funnels.module.css";
import { NothingFits } from "@/components/app/nothing-fits";
import { Notice } from "@/components/app/notice";
import { Pager } from "@/components/app/pager";
import { Part } from "@/components/app/part";
import { PlacesCredit } from "@/components/app/places-credit";
import { cx, Delta, Download, Page, Section, Table, ui } from "@/components/app/ui";
import { UnknownAccounts } from "@/components/app/unknown-accounts";
import { VisitsSince } from "@/components/app/visits-since";
import { can } from "@/lib/auth/roles.ts";
import { plural, type Site } from "@/lib/core/sites.ts";
import { titles } from "@/lib/event-names.ts";
import { ago, count, dateTime, duration, money, percent, pointLabels, span } from "@/lib/format.ts";
import { carry, withQuery } from "@/lib/href.ts";
import { valueLabel } from "@/lib/labels.ts";
import { accountName, shortId } from "@/lib/names.ts";
import { itemTitle, narrowed, openPage, rangeProps, text, timeOf, type Search } from "@/lib/page.ts";
import { allSilent, propKeys } from "@/lib/query/accounts.ts";
import type { Titles } from "@/lib/query/conditions.ts";
import { DIMENSIONS, type Dimension, type Filters } from "@/lib/query/filters.ts";
import { doneAfter, drivers, reachedStep, type Driver } from "@/lib/query/funnel-insights.ts";
import { trend, type FunnelProgress } from "@/lib/query/funnel-math.ts";
import { beyondText, beyondVisitors, entityNoun, getFunnel, isSplit, originsAt, peopleAt, seeBefore, seeFunnel, seeRevenue, SMALL_BASE, SPLITS, stepLabel, type Funnel, type FunnelResult } from "@/lib/query/funnels.ts";
import { chartPeriod, slotsOf, type Range } from "@/lib/query/range.ts";
import { notSingly } from "@/lib/query/singly.ts";

type Params = Promise<{ site: string; id: string }>;
type Names = { one: string; many: string };
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const FIRST = 10, PER_PAGE = 50;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { site, id } = await params;
  return itemTitle(site, async () => (await getFunnel(site, id))?.name, "Funnel");
}

/** An alert for whoever stops at this step from now on. It watches accounts, so it needs both steps to be about one. */
function stuckRule(funnel: Funnel, step: number, called: Titles) {
  const [{ label: _, ...after }, { label: __, ...until }] = [funnel.steps[step], funnel.steps[step + 1]];
  return { name: `Stopped after "${stepLabel(funnel.steps[step], called).slice(0, 60)}"`, kind: "stuck", config: { after, until, hours: Math.min(2160, funnel.window_hours) } };
}

async function didInstead({ site, funnel, progress, step, names }: { site: Site; funnel: Funnel; progress: FunnelProgress[]; step: number; names: Names }) {
  const done = await doneAfter(site, funnel, reachedStep(progress, step, true, funnel.steps));
  return <div className={ui.card}><h3 className={ui.cardTitle}>What they did instead</h3>
    {done.length ? <><p className={ui.hint} style={{ marginBottom: 12 }}>Share of the {names.many} that stopped here.</p><ol className={cx(ui.miniSteps, ui.roomy)}>{done.map(item => <li key={item.label}><span title={item.label}>{item.label}</span><span className={ui.track} aria-hidden="true"><i style={{ width: `${item.share * 100}%` }} /></span><b>{percent(item.share)}</b></li>)}</ol></> : <p className={ui.hint}>Nothing else was recorded for them.</p>}
  </div>;
}

/** Where those who reached a step came from, next to how many of them went on. */
async function origins({ site, funnel, range, filters, result, step, names }: { site: Site; funnel: Funnel; range: Range; filters: Filters; result: FunnelResult; step: number; names: Names }) {
  const found = await originsAt(site, funnel, range, result, step, filters);
  return <div className={styles.below}><h3 className={ui.cardTitle}>Where the {names.many} that reached it came from</h3><div className={ui.thirds}>{found.map(({ by, rows }) => <Table key={by} label={`${DIMENSIONS[by].label} of those who reached this step`} head={[{ label: DIMENSIONS[by].label }, { label: "Reached", num: true }, ...(rows[0]?.wentOn === null ? [] : [{ label: "Went on", num: true }])]}>
    {rows.map(row => <tr key={row.value}><td className={ui.breakAll}>{row.value === "(none)" ? "Unknown" : valueLabel(by, row.value)}</td><td className={ui.num}>{count(row.people)}</td>{row.wentOn !== null && <td className={ui.num}>{row.people >= SMALL_BASE ? percent(row.wentOn / row.people) : count(row.wentOn)}</td>}</tr>)}
  </Table>)}</div></div>;
}

const driverText = (driver: Driver) => driver.kind === "event" ? driver.name : driver.kind === "channel" ? `Came from ${driver.value}` : `${driver.name} is ${driver.value}`;
async function common({ site, funnel, progress, names, now }: { site: Site; funnel: Funnel; progress: FunnelProgress[]; names: Names; now: Date }) {
  const { thin, up, down, hours } = await drivers(site, funnel, progress, now);
  const table = (label: string, list: Driver[]) => list.length > 0 && <Table label={label} head={[{ label }, { label: capital(names.many), num: true }, { label: "Finished", num: true }, { label: "Finished without it", num: true }]}>
    {list.map(driver => <tr key={`${driver.kind}${driver.name}${driver.value}`}><td>{driverText(driver)}</td><td className={ui.num}>{count(driver.people)}</td><td className={ui.num}>{percent(driver.finished / driver.people)}</td><td className={ui.num}>{percent(driver.othersFinished / driver.others)}</td></tr>)}
  </Table>;
  return <Section title="What goes together with finishing" hint={thin ? undefined : `Looks at what they did in the first ${hours < 1 ? "hour" : span(Math.ceil(hours))}, leaving out those that had finished by then, and at what is known about them now. It shows what goes together, not what causes it.`}>
    {thin ? <p className={ui.hint}>This needs at least ten {names.many} that finished and ten that stopped in the period.</p>
      : up.length + down.length ? <div className={ui.stack}>{table("Finish more often", up)}{table("Finish less often", down)}</div> : <p className={ui.hint}>Nothing stands out. The {names.many} that finished look much like those that stopped.</p>}
  </Section>;
}

function OverTime({ funnel, result, past, range, chosen, site, now: moment }: { funnel: Funnel; result: FunnelResult; past: FunnelResult; range: Range; /** Somebody said what the chart should be cut into. */ chosen: boolean; site: Site; now: Date }) {
  // A few starts a day give a line that jumps between 0% and 100%, so those days are put together into weeks.
  const total = funnel.steps.length, bucket = !chosen && range.bucket === "day" && range.days > 20 && result.entered / range.days < 8 ? "week" : range.bucket, slots = slotsOf({ ...range, bucket }, site.timezone), now = trend(result.progress, total, slots), then = trend(past.progress, total, slotsOf({ bucket, from: range.previousFrom, to: range.previousTo }, site.timezone));
  const values = (point?: { entered: number; completed: number }) => ({ rate: point?.entered ? point.completed / point.entered : 0, entered: point?.entered ?? 0, completed: point?.completed ?? 0 });
  const points: BoardPoint[] = now.map((point, i) => ({ ...pointLabels(point.at, bucket), day: point.at.slice(0, 10), values: values(point), previous: then[i] ? values(then[i]) : {} }));
  // Who starts in a slot has until the end of the next one, plus the time to finish.
  const open = slots.findIndex((_, i) => (slots[i + 1]?.start ?? range.to.getTime()) + funnel.window_hours * 3_600_000 > moment.getTime());
  const counts: BoardMetric[] = [{ key: "entered", label: "Started", unit: "count" }, { key: "completed", label: "Finished", unit: "count" }], rate: BoardMetric = { key: "rate", label: "Finished, share", unit: "percent" };
  return <MetricBoard label="Funnel over time" metrics={result.small ? [...counts, rate] : [rate, ...counts]} totals={values(result)} previousTotals={values(past)} points={points} period={{ ...chartPeriod(range, site.timezone), bucket }} openFrom={open < 0 ? null : open} />;
}

export default async function FunnelPage({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { address, site, range, query, member } = await openPage(params, searchParams), { id } = await params, funnel = await getFunnel(site.id, id);
  if (!funnel) notFound();
  const asked = text(query.by), by = isSplit(asked) ? asked : "channel", editable = can(member.role, "manage"), owned = funnel.entity !== "visitor", path = `/${site.id}/funnels/${id}`;
  const { filters, bar, any, viewer } = await narrowed(site, member, query, "funnels"), hidden = notSingly(filters), [result, past, keys, beyond] = await Promise.all([seeFunnel(site, funnel, range, by, filters), seeBefore(site, funnel, range, filters), owned ? propKeys(site.id) : [], beyondVisitors(site, funnel)]), { steps, entered, completed, small, segments, progress, now } = result, renewals = withRenewals(query), revenue = viewer.money ? await seeRevenue(site, funnel, range, result, filters, renewals) : null;
  // Without a chosen step, the page opens on the step where most stopped.
  const lost = steps.slice(0, -1).map(step => step.dropped + step.waiting), worst = lost.indexOf(Math.max(...lost)), wanted = Number(text(query.step)), step = Number.isInteger(wanted) && wanted >= 1 && wanted <= steps.length ? wanted - 1 : worst, last = step === steps.length - 1, who = last || text(query.who) === "reached" ? "reached" : "stopped";
  const one = entityNoun(site, funnel), names: Names = { one, many: plural(one) }, noun = (n: number) => (n === 1 ? names.one : names.many);
  // Where nobody started who fits the filters, a drawing of zeros says less than what is in the way. Those of whom nobody knows whether they fit did start.
  const { silent } = result, blank = any && !entered, unsaid = allSilent(silent);
  const watchable = editable && (funnel.entity === "account" || funnel.entity === "mixed") && funnel.steps[step].page === undefined && funnel.steps[step + 1]?.page === undefined && !last && !funnel.steps[step].absent && !funnel.steps[step + 1].absent;
  // A visitor has no name, so what is listed of one is the visit in which they came this far.
  const visits = viewer.visits && site.single_visits, listable = (owned && viewer.accounts) || visits, there = who === "reached" ? steps[step].count : lost[step], whole = !!text(query.all), page = whole ? Math.min(Math.max(1, Math.floor(Number(text(query.p))) || 1), Math.max(1, Math.ceil(there / PER_PAGE))) : 1;
  const listed = listable && there && !hidden ? await peopleAt(site, funnel, progress, step, who, now, { limit: whole ? PER_PAGE : FIRST, offset: (page - 1) * PER_PAGE }) : [], named = listed.some(row => row.accountId), draft = { name: funnel.name, entity: funnel.entity, ordering: funnel.ordering, window_hours: funnel.window_hours, steps: funnel.steps };
  const comparable = !small && past.entered >= SMALL_BASE, still = steps.reduce((sum, row) => sum + row.waiting, 0), splitLabel = by.startsWith("prop:") ? by.slice(5) : DIMENSIONS[by as Dimension].label;

  return <Page title={funnel.name} back={{ href: carry(`/${site.id}/funnels`, query), label: "Funnels" }}
    lead={<>{entered > 0 ? <>{count(completed)} of {count(entered)} {noun(entered)} finished{small ? "" : `, ${percent(completed / entered)}`}{result.medianSeconds !== null && `, usually after ${duration(result.medianSeconds)}`}. </> : !unsaid && `No ${names.many}${any ? " that fit your filters" : ""} started in this period. `}{revenue && entered > 0 && `${money(revenue[0] / entered, site.currency)} for each who began. `}{span(funnel.window_hours)} to finish, {funnel.ordering === "any" ? "in any order" : "in this order"}.</>}
    actions={<><FilterButton {...bar} /><RangePicker {...rangeProps(range, site.timezone)} />{editable && <FunnelActions siteId={site.id} id={id} name={funnel.name} off={!!funnel.off_at} copy={{ ...draft, name: `${funnel.name}, copy`.slice(0, 80) }} />}</>}>
    <FilterBar {...bar} />
    <VisitsSince site={site} range={range} />
    {viewer.money && !renewals && <RenewalsNote />}
    {funnel.off_at && <Notice title="This funnel is switched off" action={editable && <SwitchOn siteId={site.id} id={id} />}>It is left out of the list, the pages of accounts and the weekly message. Here you see its numbers all the same.</Notice>}
    {beyond.length > 0 && <Notice tone="warning" title={beyondText(beyond[0].money)} action={editable && <FollowAccounts siteId={site.id} id={id} noun={site.account_noun} draft={draft} />}>This is about {beyond.map(({ step }) => `step ${step + 1}, "${steps[step].label}"`).join(", and ")}. It can be counted when visitors are followed into the {site.account_noun} they create.</Notice>}
    <UnknownAccounts silent={silent} noun={one} empty={blank} />
    {blank && <NothingFits site={site} range={range} query={query} path={path} filters={filters} none={`No ${names.many} started in this period.`} silent={silent} noun={one} />}
    {result.truncated && <Alert tone="warning" title="This period is too large">Only the first million events were read. Choose a shorter period for exact numbers.</Alert>}
    {!blank && <FunnelView name={funnel.name} unit={[names.one, names.many]} steps={steps} />}
    {small && entered > 0 && <p className={ui.hint}>Only {count(entered)} {noun(entered)} started in this period. One more or less moves the rates a lot, so read the counts.</p>}
    {!blank && <Table label="Steps" head={[{ label: "Step" }, { label: "Reached", num: true }, { label: "Of the step before", num: true }, ...(comparable ? [{ label: range.versus === "year" ? "Than a year before" : "Than before", num: true }] : []), { label: "Of the start", num: true }, ...(revenue ? [{ label: "Revenue", num: true }] : []), { label: "Usual time", num: true }, { label: "Stopped here", num: true }, { label: "Still has time", num: true }]}>
      {steps.map((row, i) => <tr key={i} data-current={i === step ? "" : undefined}>
        <td><Link href={`${withQuery(path, query, { step: String(i + 1), all: null, p: null })}#step`} scroll={false} className={ui.rowLink} aria-current={i === step ? "true" : undefined}>{i + 1}. {row.label}</Link></td>
        <td className={ui.num}>{count(row.count)}</td><td className={ui.num}>{i ? percent(row.fromPrevious) : ""}</td>
        {comparable && <td className={ui.num}>{i ? <Delta range={range} share value={row.fromPrevious} previous={past.steps[i].fromPrevious} /> : <Delta range={range} value={row.count} previous={past.steps[i].count} />}</td>}
        <td className={ui.num}>{percent(row.fromStart)}</td>{revenue && <td className={ui.num}>{money(revenue[i], site.currency)}</td>}<td className={ui.num}>{row.medianSeconds === null ? "" : duration(row.medianSeconds)}</td><td className={ui.num}>{i < steps.length - 1 ? count(row.dropped) : ""}</td><td className={ui.num}>{i < steps.length - 1 ? count(row.waiting) : ""}</td>
      </tr>)}
    </Table>}

    {!blank && viewer.money && (revenue || !renewals) && <div className={ui.row}><p className={ui.hint}>{revenue ? "Revenue is what those who reached a step paid from then on, until their time to finish was over, with refunds taken off." : "Nobody made a first payment in this time."}</p><WithoutRenewals on={!renewals} /></div>}

    {entered > 0 && <div id="step"><Section title={`Step ${step + 1}: ${steps[step].label}`} hint={who === "reached" ? `${count(there)} ${noun(there)} ${steps[step].absent ? "did not do this" : "reached this step"}.` : there ? `${count(there)} ${noun(there)} reached this step and not the next one${steps[step].waiting ? `. ${count(steps[step].waiting)} still ${steps[step].waiting === 1 ? "has" : "have"} time` : ""}.` : "Nobody stopped here in this period."}
      action={<div className={ui.row}>{!last && <QueryTabs name="who" label="Who to show" fallback="stopped" value={who} options={[{ value: "stopped", label: `Did not go on, ${count(lost[step])}` }, { value: "reached", label: `Reached, ${count(steps[step].count)}` }]} />}
        {there > 0 && listable && !hidden && <Download href={withQuery(`/api/app/${site.id}/export`, query, { report: who, id, step: String(step + 1), by: null, who: null, all: null, p: null })} />}
        {watchable && who === "stopped" && <LinkButton variant="secondary" href={carry(`/${site.id}/alerts/new`, query, { draft: JSON.stringify(stuckRule(funnel, step, await titles(site.id))) })}>Tell me when this happens</LinkButton>}</div>}>
      {there > 0 && <div className={listable && who === "stopped" ? ui.split : undefined}>
        {listable && (hidden ? <p className={ui.card}>{hidden}</p> : <div className={ui.stack}><Table label={`${who === "reached" ? "Reached" : "Stopped after"} ${steps[step].label}`} head={[{ label: capital(names.one) }, { label: steps[step].absent ? "Certain since" : "Reached this step" }, ...(last ? [] : [{ label: "Status" }]), ...(owned ? (named ? [{ label: "Last seen" }] : []) : [{ label: "First page" }])]}>
          {listed.map(row => <tr key={row.entity}>
            <td className={ui.nowrap}>{row.accountId ? <Link className={ui.rowLink} href={carry(`/${site.id}/accounts/${encodeURIComponent(row.accountId)}`, query)}>{accountName(site, row.accountId, row.props)}</Link> : row.visit && visits ? <Link className={ui.rowLink} href={carry(`/${site.id}/visits/${row.visit.id}`, query)}>{funnel.entity === "user" ? `User ${shortId(row.entity)}` : "Anonymous visitor"}</Link> : <span className={ui.muted}>{funnel.entity === "user" ? "User without an account" : "Anonymous visitor"}</span>}<span className={ui.cellSub}>{row.channel ?? (row.visited ? "Unknown channel" : "No known visit")}{!owned && row.visit?.country && `, ${valueLabel("country", row.visit.country)}`}{owned && row.visit?.entry && `, came in on ${row.visit.entry.length > 40 ? `${row.visit.entry.slice(0, 39)}…` : row.visit.entry}`}</span></td>
            <td className={ui.nowrap}>{dateTime(row.since, site.timezone)}</td>{!last && <td>{row.wentOn ? <Badge tone="success">Went on</Badge> : row.waiting ? <Badge tone="info">Until {dateTime(row.deadline, site.timezone)}</Badge> : <Badge tone="warning">{funnel.steps[step + 1].absent && row.out ? "Did what the next step rules out" : "Time ran out"}</Badge>}</td>}
            {owned ? named && <td className={ui.nowrap}>{row.accountId ? ago(row.lastSeen, now.getTime()) : ""}</td> : <td className={ui.breakAll}>{row.visit?.entry ?? "Unknown"}</td>}
          </tr>)}
        </Table>{whole ? <Pager page={page} perPage={PER_PAGE} total={there} /> : there > listed.length && <p className={ui.hint}>The latest {listed.length} are shown. <Link className={ui.link} scroll={false} href={withQuery(path, query, { all: "1", p: null })}>Show all {count(there)}</Link></p>}</div>)}
        {who === "stopped" && <Part address={address} instead={busy => <div className={ui.card}>{busy && <h3 className={ui.cardTitle}>What they did instead</h3>}<p className={ui.hint} role="status">{busy ?? "Looking at what they did instead…"}</p></div>}>{() => didInstead({ site, funnel, progress, step, names })}</Part>}
      </div>}
      {steps[step].count > 0 && <Part address={address} instead={busy => <p className={ui.hint} role="status">{busy ?? "Looking at where they came from…"}</p>}>{() => origins({ site, funnel, range, filters, result, step, names })}</Part>}
    </Section></div>}

    {entered > 0 && <Section title="Over time" hint={`By when they started.${still ? ` ${count(still)} ${noun(still)} still ${still === 1 ? "has" : "have"} time to finish, so the dotted part can go up.` : ""}`}><OverTime funnel={funnel} result={result} past={past} range={range} chosen={!!text(query.per)} site={site} now={now} /></Section>}

    {entered > 0 && <Part address={address} instead={busy => busy ? <Section title="What goes together with finishing"><p className={ui.hint}>{busy}</p></Section> : <p className={ui.hint} role="status">Comparing those who finished with those who stopped…</p>}>{() => common({ site, funnel, progress, names, now })}</Part>}

    {entered > 0 && <Section title="Who gets further" hint={by.startsWith("prop:") ? `By what each account has as its ${splitLabel} now.` : "By the first visit, or the first one that is known."} action={<div style={{ minWidth: 200 }}><QuerySelect name="by" label="Split by" fallback="channel" value={by} options={[...SPLITS.map(value => ({ value, label: DIMENSIONS[value].label })), ...keys.map(key => ({ value: `prop:${key}`, label: key }))]} /></div>}>
      {segments.length > 0 && <Table label="Funnel split" head={[{ label: splitLabel }, ...steps.map((row, i) => ({ label: `${i + 1}. ${row.label}`, num: true })), { label: "Finished", num: true }]}>
        {segments.map(segment => <tr key={segment.value}><td>{valueLabel(by, segment.value)}</td>{segment.counts.map((n, i) => <td key={i} className={ui.num}>{count(n)}</td>)}<td className={ui.num}>{segment.counts[0] >= SMALL_BASE ? percent(segment.counts[segment.counts.length - 1] / segment.counts[0]) : `${segment.counts[segment.counts.length - 1]} of ${segment.counts[0]}`}</td></tr>)}
      </Table>}
      {segments.length > 0 && <PlacesCredit by={by} />}
    </Section>}
  </Page>;
}
