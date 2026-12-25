import Link from "next/link";
import type { ReactNode } from "react";
import { QuerySelect, QueryTabs } from "@/components/app/controls";
import { LikelyStep } from "@/components/app/likely";
import { LinkButton } from "@/components/app/link-button";
import { NothingFits } from "@/components/app/nothing-fits";
import { Part } from "@/components/app/part";
import { PlacesCredit } from "@/components/app/places-credit";
import { SeriesChart } from "@/components/app/series-chart";
import { SourceName } from "@/components/app/source-name";
import { Bars, cx, Section, Stat, Stats, Table, ui } from "@/components/app/ui";
import { plural, type Site } from "@/lib/core/sites.ts";
import { count, money, part, percent, pointLabels, several, short, span } from "@/lib/format.ts";
import { carry, withQuery } from "@/lib/href.ts";
import { valueLabel } from "@/lib/labels.ts";
import { accountName } from "@/lib/names.ts";
import { narrow } from "@/lib/narrow.ts";
import { text, type Query } from "@/lib/page.ts";
import { SOURCE_BY, sourceReport, type SourceReport } from "@/lib/query/attribution.ts";
import { BLOCKS, BUYERS_BY, boughtIn, doneBefore, ENOUGH, isBuyersBy, likelyNext, onlyDates, originsOf, PEAK_FROM, peakOf, takenOf, type Before, type Bought, type BuyersBy, type Cell, type Origin } from "@/lib/query/buyers.ts";
import { alsoFor, type Filters } from "@/lib/query/filters.ts";
import { ratedOf, sinceText, type Rated } from "@/lib/query/outcomes.ts";
import { isRunning, slotsOf, type Range } from "@/lib/query/range.ts";
import { visitorsBy } from "@/lib/query/returning.ts";
import { notSingly } from "@/lib/query/singly.ts";
import { whom } from "@/lib/query/whom.ts";
import type { Viewer } from "@/lib/share/view.ts";
import styles from "./buyers.module.css";

interface Props { address: string; site: Site; range: Range; query: Query; filters: Filters; viewer: Viewer; manage: boolean }
export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"], HOURS = Array.from({ length: BLOCKS }, (_, i) => [`${String(i * 4).padStart(2, "0")}:00`, i === BLOCKS - 1 ? "midnight" : `${String(i * 4 + 4).padStart(2, "0")}:00`]);
const NOTHING = "Nothing stands out yet.";
export const days = (value: number) => (value < 1 ? "on the same day" : `within ${several(Math.ceil(value), "day")}`);
export const Says = ({ children }: { children: ReactNode }) => <p className={styles.says}>{children}</p>;
const Waiting = (busy?: string) => <div className={ui.card} aria-busy={!busy}><p className={ui.hint}>{busy ?? "Working it out…"}</p></div>;

/** The figures first, and then each part in its own place, so that none waits for another. */
export function Parts(props: Props) {
  const { address, site, range, query, filters, viewer } = props, by = isBuyersBy(query.by) ? query.by : "channel";
  const report = sourceReport(site, range, { by, filters }), rated = ratedOf(site, range, { filters }), bought = boughtIn(site, range, filters), own = alsoFor("accounts", viewer, filters), [left] = own.left, theirs = left ? Promise.resolve(null) : whom(site, viewer, own.filters);
  // Whoever waits for them says what is wrong. Until then nobody listens, and that is no fault.
  for (const work of [report, rated, bought, theirs]) work.catch(() => {});
  const noun = site.account_noun, nouns = plural(noun);
  return <>
    <Part address={address} instead={Waiting}>{async () => <Figures {...props} report={await report} rated={await rated} />}</Part>
    <Section title="Where they come from" hint="Of the visitors in this period, who paid for the first time. The credit goes to the first visit, as on Sources.">
      <Part address={address} instead={Waiting}>{async () => <Where {...props} by={by} report={await report} rated={await rated} />}</Part>
    </Section>
    <Section title="What they did before" hint={`What customers did in the 90 days before their first payment, beside ${nouns} that did not pay.`}>
      <Part address={address} instead={Waiting}>{async () => <Did {...props} found={await doneBefore(site, range, (await bought).buyers, await theirs)} nouns={nouns} />}</Part>
    </Section>
    <Section title="When they pay" hint={`By the clock of the site, ${site.timezone.replace(/_/g, " ")}.`}>
      <Part address={address} instead={Waiting}>{async () => { const [found, dates] = await Promise.all([bought, onlyDates(site, range)]); return <When {...props} bought={found} dates={dates} />; }}</Part>
    </Section>
    <Section title="How long they take" hint="From the first visit that we know to the first payment. Every visit counts, also those to use the product.">
      <Part address={address} instead={Waiting}>{async () => <Long {...props} bought={await bought} />}</Part>
    </Section>
    <Section title="Who comes back" hint="All visitors of this period, and whether they had been here before.">
      <Part address={address} instead={Waiting}>{async () => <Back {...props} found={await visitorsBy(site, range, filters)} />}</Part>
    </Section>
    {viewer.accounts && <Section title="Who is likely to pay next" hint={`${nouns.charAt(0).toUpperCase() + nouns.slice(1)} that have not paid, by what others did before they paid. The period plays no part here.`}>
      {left ? <p className={cx(ui.card, ui.hint)}>{left.why} So nobody can be listed with this filter.</p> : <Part address={address} instead={Waiting}>{async () => <Next {...props} own={await theirs ?? {}} />}</Part>}
    </Section>}
  </>;
}

function Figures({ site, range, query, filters, report: { totals }, rated }: Props & { report: SourceReport; rated: Rated | null }) {
  const long = (range.to.getTime() - range.from.getTime()) / 86_400_000, daily = (value: string) => (long >= 2 ? `${value} a day` : undefined), write = (value: number) => money(value, site.currency), few = totals.visitors < ENOUGH.visitors || totals.payments < ENOUGH.payments;
  // As on the overview: what was sold before the first visit has no visitors beside it.
  const { customers, revenue } = rated?.totals ?? totals, since = sinceText(rated, totals.visitors, site.timezone);
  if (Object.keys(filters).length && !totals.visitors && !totals.customers && !totals.payments) return <NothingFits site={site} range={range} query={query} path={`/${site.id}/buyers`} filters={filters} none="Nobody in this period." />;
  return <>
    <Stats>
      <Stat label="Visitors" value={count(totals.visitors)} note={daily(part(totals.visitors / long))} />
      <Stat label="New customers" value={part(totals.customers)} note={totals.visitors && customers <= totals.visitors ? `${percent(customers / totals.visitors, 1)} of visitors${since ? ` since ${since}` : ""}` : undefined} />
      <Stat label="Revenue" value={write(Math.round(totals.revenue))} note={daily(write(Math.round(totals.revenue / long)))} />
      {totals.visitors > 0 && <Stat label="Per visitor" value={write(Math.round((revenue / totals.visitors) * 100) / 100)} note={since && `Since ${since}`} />}
    </Stats>
    {few && <div className={cx(ui.card, ui.stack)}>
      <div><h2 className={ui.cardTitle}>It is early to tell</h2><p className={ui.hint}>From {count(ENOUGH.visitors)} visitors and {ENOUGH.payments} payments on, this page says something you can go by. Until then it shows what is there.</p></div>
      <ol className={ui.miniSteps}>{([["Visitors", totals.visitors, ENOUGH.visitors], ["Payments", Math.round(totals.payments), ENOUGH.payments]] as const).map(([label, has, needs]) => <li key={label} style={{ gridTemplateColumns: "minmax(0, 1fr) 40% 90px" }}><span>{label}</span><span className={ui.track} aria-hidden="true"><i style={{ width: `${Math.min(100, (has / needs) * 100)}%` }} /></span><b>{count(has)} of {count(needs)}</b></li>)}</ol>
      {range.key !== "all" && <div><LinkButton variant="secondary" href={withQuery(`/${site.id}/buyers`, query, { range: range.key === "12m" ? "all" : "12m", from: null, to: null })}>{range.key === "12m" ? "Look at all time" : "Look at the last 12 months"}</LinkButton></div>}
    </div>}
  </>;
}

const TABS = BUYERS_BY.map(value => ({ value, label: SOURCE_BY[value].label }));
function Where({ site, query, filters, by, report, rated }: Props & { by: BuyersBy; report: SourceReport; rated: Rated | null }) {
  const order = text(query.order) === "paid" ? "paid" : "revenue", path = `/${site.id}/buyers`, found = originsOf(report, order, rated?.totals.customers), write = (value: number) => money(value, site.currency), called = (row: Origin) => valueLabel(by, row.value);
  const row = (item: Origin) => { const step = narrow(by, item.value, filters, { saved: [] }); return <tr key={item.value}>
    <td><SourceName by={by} value={item.value} href={step && withQuery(path, query, step)} /></td><td className={ui.num}>{count(item.visitors)}</td><td className={ui.num}>{part(item.customers)}</td><td className={ui.num}>{item.paid === null ? "" : percent(item.paid, 1)}</td>
    <td className={ui.num}>{write(Math.round(item.revenue))}</td><td className={ui.num}>{item.share === null ? "" : percent(item.share)}</td><td className={ui.num}>{item.perVisitor === null ? "" : write(Math.round(item.perVisitor * 100) / 100)}</td>
  </tr>; };
  const best = found.best && found.usual !== null ? <> The largest share paid among visitors from {called(found.best)}: {percent(found.best.paid!, 1)}, against {percent(found.usual, 1)} of all.</> : null, shown = found.rows.slice(0, 5), few = found.few.filter(item => item.customers || item.revenue || !shown.length).slice(0, 5);
  const head = [{ label: SOURCE_BY[by].label }, { label: "Visitors", num: true }, { label: "Customers", num: true }, { label: "Paid", num: true }, { label: "Revenue", num: true }, { label: "Share of revenue", num: true }, { label: "Per visitor", num: true }];
  return <>
    <div className={cx(ui.row, ui.between)}>
      <div className={ui.tableScroll}><QueryTabs name="by" label="Split by" fallback="channel" value={by} options={TABS} /></div>
      <QueryTabs name="order" label="Best by" fallback="revenue" value={order} options={[{ value: "revenue", label: "Most revenue" }, { value: "paid", label: "Largest share paid" }]} />
    </div>
    {(shown.length > 0 || few.length > 0) && <Says>{found.most || best ? <>{found.most && <>Most money came from {called(found.most)}.</>}{best}</> : NOTHING}</Says>}
    {shown.length > 0 && <Table label="Where buyers come from" names head={head}>{shown.map(row)}</Table>}
    {few.length > 0 && <><p className={ui.hint}>Too few to tell: fewer than 30 visitors or 3 customers.</p><Table label="Too few to tell" names head={head}>{few.map(row)}</Table></>}
    {!shown.length && !few.length && <p className={cx(ui.card, ui.hint)}>No visits say anything about this in the period.</p>}
    <PlacesCredit by={by} />
    {found.untold.customers >= .05 && <p className={ui.hint}>{part(found.untold.customers)} more {Math.round(found.untold.customers) === 1 ? "customer" : "customers"} and {write(Math.round(found.untold.revenue))} are in no row: their visit is not known, or it says nothing about this.</p>}
    <p><Link className={ui.link} href={carry(`/${site.id}/sources`, query, { by: by === "channel" ? null : by, sort: order })}>All of them on Sources</Link></p>
  </>;
}

/** A share of a handful is said with the handful. */
export const outOf = (some: number, all: number) => (all < 20 ? `${count(some)} of ${count(all)}` : `${hundred(some / all)} of 100`);
/** Between a few people even 100 and 80 of a hundred can be chance, so nobody says that something makes no difference. */
const OFTEN = { 1: "More often", 0: "No clear difference", [-1]: "Less often" } as const;
export const hundred = (share: number) => Math.round(share * 100);
function Did({ site, query, found: { rows, customers, compared }, nouns }: Props & { found: Awaited<ReturnType<typeof doneBefore>>; nouns: string }) {
  if (!rows.length) return <p className={cx(ui.card, ui.hint)}>{customers ? "Nothing is known of what these customers did before they paid. Let the page say who is signed in, or send events from your server with the account." : "Nobody became a customer in this period."}</p>;
  const clear = rows.filter(row => row.beside?.says === 1).sort((a, b) => (b.beside!.paid - b.beside!.others) - (a.beside!.paid - a.beside!.others))[0], beside = rows.some(row => row.beside), hours = compared ? span(Math.max(1, Math.round(compared.hours))) : "";
  const why = (row: Before) => `In their first ${hours}, ${hundred(row.beside!.paid)} of 100 of those who paid later did this, and ${hundred(row.beside!.others)} of 100 of the others.`;
  return <>
    <Says>{clear ? <>“{clear.label}” goes together with paying the most. {why(clear)}</> : `${outOf(rows[0].customers, customers)} customers had “${rows[0].label}” before they paid.`}</Says>
    <Table label="What customers did before they paid" names head={[{ label: "What" }, { label: "Of those who paid", num: true }, { label: "How often", num: true }, { label: "Revenue", num: true }, ...(beside ? [{ label: "Beside the others" }] : [])]}>
      {rows.map((row, i) => <tr key={i}>
        <td><Link className={ui.rowLink} href={row.step.event ? carry(`/${site.id}/events/${encodeURIComponent(row.step.event)}`, query) : carry(`/${site.id}/visits`, query, { page: row.step.page! })}>{row.label}</Link></td>
        <td className={ui.num}>{percent(row.share)}</td><td className={ui.num}>{part(row.times)} {part(row.times) === "1" ? "time" : "times"}</td><td className={ui.num}>{money(Math.round(row.revenue), site.currency)}</td>
        {beside && <td className={styles.wide}>{row.beside ? <>{OFTEN[row.beside.says]}<span className={ui.cellSub}>{hundred(row.beside.paid)} of 100 who paid later, {hundred(row.beside.others)} of 100 others</span></> : <span className={ui.muted}>Too few did it, or too few did not</span>}</td>}
      </tr>)}
    </Table>
    {compared === null ? <p className={ui.hint}>With these filters nobody can say what the others did.</p>
      : beside ? <p className={ui.hint}>Compared are {count(compared.paid)} {nouns} that paid later and {count(compared.others)} that did not, over the first {hours} of each. It shows what goes together, never why.</p>
      : compared.thin ? <p className={ui.hint}>{!compared.others && compared.paid ? `Only buyers are ${nouns} here, so there is nobody to compare them with.` : `To compare them with others it takes ten ${nouns} that began in this period and paid, and ten that did not. There are ${count(compared.paid)} and ${count(compared.others)}.`}</p> : <p className={ui.hint}>Nearly everybody did these things, or hardly anybody, so they cannot be held against the others.</p>}
  </>;
}

/** The days of a week, each in blocks of four hours, or as a whole where nobody knows the time. The more there is, the darker is the field. */
export function Week({ rows, dates }: { rows: { value: number; text: string; says: string }[][]; dates: boolean }) {
  const most = Math.max(...rows.flat().map(({ value }) => value), 0);
  return <table className={styles.week} aria-label="Payments by weekday and time of day">
    <thead><tr><th scope="col"><span className={ui.unseen}>Weekday</span></th>{dates ? <th scope="col">All day</th> : HOURS.map(([from, to]) => <th key={from} scope="col">{from}<span className={styles.rest}> to {to}</span></th>)}</tr></thead>
    <tbody>{rows.map((row, day) => <tr key={day}><th scope="row">{WEEKDAYS[day].slice(0, 3)}<span className={styles.rest}>{WEEKDAYS[day].slice(3)}</span></th>{row.map(({ value, text, says }, block) => <td key={block} data-level={value > 0 && most ? Math.ceil((value / most) * 4) : undefined} title={`${WEEKDAYS[day]}${dates ? "" : `, ${HOURS[block].join(" to ")}`}: ${says}`}>{text}</td>)}</tr>)}</tbody>
  </table>;
}
function When({ site, bought, dates, query }: Props & { bought: Bought; dates: boolean }) {
  const every = text(query.payments) === "all", cells = every ? bought.all : bought.first, key = text(query.cells) === "revenue" ? "revenue" : "payments", flat = cells.flat(), total = flat.reduce((sum, cell) => sum + cell.payments, 0), peak = peakOf(cells);
  const whole = cells.map(row => row.reduce((sum, cell): Cell => ({ payments: sum.payments + cell.payments, revenue: sum.revenue + cell.revenue }), { payments: 0, revenue: 0 })), shown = dates ? whole.map(cell => [cell]) : cells;
  const top = dates ? [...whole].sort((a, b) => b.payments - a.payments) : [], says = total < PEAK_FROM ? null : dates ? (top[0].payments > top[1].payments ? `Most pay on ${WEEKDAYS[whole.indexOf(top[0])]}s.` : null) : peak && `Most pay on ${WEEKDAYS[peak.day]}s between ${HOURS[peak.block].join(" and ")}.`;
  const what = (cell: Cell) => `${several(cell.payments, "payment")}, ${money(Math.round(cell.revenue), site.currency)}`;
  return <>
    <div className={ui.picks}>
      <QuerySelect name="payments" label="Which payments" fallback="first" value={every ? "all" : "first"} options={[{ value: "first", label: "First payments only" }, { value: "all", label: "All payments" }]} />
      <QuerySelect name="cells" label="Show" fallback="payments" value={key} options={[{ value: "payments", label: "Number" }, { value: "revenue", label: "Revenue" }]} />
    </div>
    {!total ? <p className={cx(ui.card, ui.hint)}>{every ? "No payments in this period." : "Nobody paid for the first time in this period."}</p> : <><Says>{says ?? (total < PEAK_FROM ? `From ${PEAK_FROM} payments on, this says when most of them come. There are ${count(total)}.` : NOTHING)}</Says>
    <div className={ui.card}><Week dates={dates} rows={shown.map(row => row.map(cell => ({ value: cell[key], text: !cell.payments ? "" : key === "revenue" ? short(Math.round(cell.revenue)) : count(cell.payments), says: what(cell) })))} /></div>
    {dates && <p className={ui.hint}>These payments come without a time of day, so only the weekdays stand here.</p>}</>}
  </>;
}

function Long({ site, query, bought }: Props & { bought: Bought }) {
  const taken = takenOf(bought.buyers), { known, customers } = taken;
  if (!known) return <p className={cx(ui.card, ui.hint)}>{customers ? "Of none of these customers a visit is known, so nobody can say how long they took." : "Nobody became a customer in this period."}</p>;
  return <>
    <Says>Half of them pay {days(taken.days!)}, and within {several(Math.ceil(taken.visits!), "visit")}. {count(taken.atOnce)} of {count(known)} paid on their first visit.</Says>
    <div className={ui.columns}>
      <section className={cx(ui.card, ui.stack)} aria-label="Days to the first payment"><h3 className={ui.cardTitle}>Days to the first payment</h3><Bars rows={taken.byDays.map(({ label, customers }) => ({ label, value: customers }))} /></section>
      <section className={cx(ui.card, ui.stack)} aria-label="Visits to the first payment"><h3 className={ui.cardTitle}>Visits to the first payment</h3><Bars rows={taken.byVisits.map(({ label, customers }) => ({ label, value: customers }))} /></section>
    </div>
    <p className={ui.hint}>{known < customers ? `The first visit is known for ${count(known)} of ${several(customers, "customer")}. ` : ""}Without consent only the day of the signup is known, so the real time is longer rather than shorter. <Link className={ui.link} href={carry(`/${site.id}/revenue`, query)}>See the ways they took</Link></p>
    {bought.truncated && <p className={ui.hint}>This period has more customers than one report can follow. Choose a shorter one for exact numbers.</p>}
  </>;
}

function Back({ site, range, query, found: { totals, points, pages } }: Props & { found: Awaited<ReturnType<typeof visitorsBy>> }) {
  const known = totals.new + totals.returning, all = known + totals.unknown, more = <Link className={ui.link} href="/docs/tracking#returning-visitors">How to recognise visitors</Link>;
  if (!all) return <p className={cx(ui.card, ui.hint)}>No visitors in this period.</p>;
  if (!known) return <p className={cx(ui.card, ui.hint)}>Without consent everybody is new on the next day, so nobody can say who comes back. {more}</p>;
  const each = (sum: number, people: number) => (people ? `${part(sum / people)} pages each` : undefined), slots = slotsOf(range, site.timezone);
  return <>
    <Says>{totals.returning ? `${outOf(totals.returning, known)} had been here before.` : points.some(point => point.returning) ? "Nobody had been here before this period began. Some came back within it, as the bars show." : "Nobody had been here before."} We can tell for {percent(known / all)} of visitors: those who signed in or agreed to be recognised.</Says>
    <Stats>
      <Stat label="New" value={count(totals.new)} note={each(pages.new, totals.new)} />
      <Stat label="Returning" value={count(totals.returning)} note={each(pages.returning, totals.returning)} />
      <Stat label="Not known" value={count(totals.unknown)} note={more} />
    </Stats>
    <div className={ui.card}><SeriesChart kind="bars" label="New and returning visitors" total="Visitors" unit="count" openFrom={isRunning(range) ? points.length - 1 : undefined} series={[{ key: "new", name: "New" }, { key: "returning", name: "Returning" }, { key: "unknown", name: "Not known", color: "--border" }]}
      points={points.map((point, i) => { const { label, long } = labelsOf(slots[i].at, range); return { label, long, values: [point.new, point.returning, point.unknown] }; })} /></div>
    <p className={ui.hint}>On a single day somebody returns who had been here on an earlier one. Of the whole period only whoever was here before it began. To see one of the two on another page, set the filter “Number of visits” there.{" "}<Link className={ui.link} href={carry(`/${site.id}/sources`, query, { "visits.least": "2" })}>Sources of people with 2 visits or more</Link></p>
  </>;
}
const labelsOf = (at: string, range: Range) => { const { label, long } = pointLabels(at, range.bucket) as { label: string; long: string }; return { label, long }; };

async function Next({ site, query, own, manage }: Props & { own: Filters }) {
  const hidden = notSingly(own), found = hidden ? null : await likelyNext(site, own), nouns = plural(site.account_noun);
  if (hidden) return <p className={cx(ui.card, ui.hint)}>{hidden}</p>;
  if (!found) return <p className={cx(ui.card, ui.hint)}>Switched off in Settings. {manage && <Link className={ui.link} href={carry(`/${site.id}/settings`, query)}>Open Settings</Link>}</p>;
  if (!found.rows.length) return <p className={cx(ui.card, ui.hint)}>{found.known ? `No ${nouns} that have not paid are rated right now.` : found.text}</p>;
  const worth = found.rows.some(row => row.couldBring !== null);
  return <>
    <Table label={`${nouns} that are likely to pay`} names head={[{ label: site.account_noun.charAt(0).toUpperCase() + site.account_noun.slice(1) }, { label: "Likely to pay" }, { label: "What speaks for it and against it" }, ...(worth ? [{ label: "Could bring in a year", num: true }] : [])]}>
      {found.rows.map(row => <tr key={row.id}>
        <td><Link className={ui.rowLink} href={carry(`/${site.id}/accounts/${encodeURIComponent(row.id)}`, query)}>{accountName(site, row.id, row.props)}</Link></td><td><LikelyStep score={row.score} /></td>
        <td className={styles.wide}><ul className={styles.signs}>{row.signs.map(sign => <li key={sign.text}>{sign.text}</li>)}</ul></td>{worth && <td className={ui.num}>{row.couldBring === null ? "" : `about ${money(row.couldBring, site.currency)}`}</td>}
      </tr>)}
    </Table>
    <p className={ui.hint}>{found.text}</p>
    <p><Link className={ui.link} href={carry(`/${site.id}/accounts`, query, { sort: "likely" })}>All {nouns} in this order</Link></p>
  </>;
}
