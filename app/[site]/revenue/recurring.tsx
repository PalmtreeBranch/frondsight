import Link from "next/link";
import { RepeatIcon } from "@hugeicons/core-free-icons";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { Icon } from "@/components/arc/lib/icons";
import { MetricBoard, type BoardPoint } from "@/components/arc-pro/analytics/metric-board";
import { QuerySelect } from "@/components/app/controls";
import { FlowChart, type FlowPoint } from "@/components/app/flow-chart";
import { PayerLink } from "@/components/app/payer";
import { LeaveOutShort } from "@/components/app/leave-out-short";
import { PlacesCredit } from "@/components/app/places-credit";
import { LinkButton } from "@/components/app/link-button";
import { SourceName } from "@/components/app/source-name";
import { NothingFits } from "@/components/app/nothing-fits";
import { cx, Delta, Download, Section, Stat, Stats, Table, ui, type Head } from "@/components/app/ui";
import { UnknownAccounts } from "@/components/app/unknown-accounts";
import { sql } from "@/lib/core/db.ts";
import { plural, type Site } from "@/lib/core/sites.ts";
import { an, count, date, dateTime, money, part, percent, pointLabels } from "@/lib/format.ts";
import { carry, withQuery } from "@/lib/href.ts";
import { accountName } from "@/lib/names.ts";
import { text, type Query } from "@/lib/page.ts";
import { payersOf } from "@/lib/payments/payer.ts";
import { propKeys, silentAccounts } from "@/lib/query/accounts.ts";
import { isModel, MODELS, type Model } from "@/lib/query/attribution-math.ts";
import { isSourceBy, SOURCE_BY } from "@/lib/query/attribution.ts";
import type { Filters } from "@/lib/query/filters.ts";
import { chartPeriod, isRunning, type Range } from "@/lib/query/range.ts";
import { average, ENOUGH, KINDS, lifetime, lossRate, STEADY, valueIn, type Figures, type Kind } from "@/lib/query/recurring-math.ts";
import { hasSubscriptions, recurringReport, SHORT, subscriptionKeys, type RecurringBy } from "@/lib/query/recurring.ts";
import { notSingly } from "@/lib/query/singly.ts";
import { headings, inOrder, type Column } from "@/lib/tables/order.ts";

const COMING = { trial: "Trial ends", ends: "Subscription ends", late: "Payment is late" } as const, /** Their first payment after the trial is missing, so nothing that counts can be lost. */ UNPAID = "Never paid so far";

/** What customers pay every month, how that changed, and where those customers came from. */
export async function Recurring({ site, range, query, filters, editable }: { site: Site; range: Range; query: Query; filters: Filters; editable: boolean }) {
  const noun = site.account_noun, nouns = plural(noun), path = `/${site.id}/revenue`, settings = (tab?: string) => carry(`/${site.id}/settings`, query, { tab });
  if (!(await hasSubscriptions(site.id))) return <EmptyState icon={<Icon icon={RepeatIcon} size={20} />} title="No subscriptions yet" description="Connect Stripe or another payment provider with a key, or read the table with your subscriptions from your own database. Then you see what comes in every month, who upgraded, and who left." action={<div className={ui.row}><LinkButton href={settings("payments")}>Connect payments</LinkButton><LinkButton variant="secondary" href={settings("database")}>Read your database</LinkButton></div>} />;
  const [keys, details, links] = await Promise.all([propKeys(site.id), subscriptionKeys(site.id), sql<{ id: string; name: string }>("select id, name from frondsight.links where site_id = $1", [site.id])]);
  const options = [{ value: "plan", label: "Plan" }, ...details.map(key => ({ value: `sub:${key}`, label: key })), ...Object.entries(SOURCE_BY).map(([value, { label }]) => ({ value, label })), ...keys.map(key => ({ value: `prop:${key}`, label: key === "plan" || details.includes(key) ? `${key} of the ${noun}` : key }))];
  const by = (options.find(option => option.value === text(query.split))?.value ?? "plan") as RecurringBy, model: Model = isModel(query.credit) ? query.credit : "first", credited = isSourceBy(by), label = options.find(option => option.value === by)!.label;
  const [report, silent, payers] = await Promise.all([recurringReport(site, range, { by, model, filters }), silentAccounts(site, filters), payersOf(site.id)]), hidden = notSingly(filters), { totals, previous, left, coming } = report, write = (value: number) => money(Math.round(value), site.currency), change = (value: number) => (Math.round(value) ? `${value > 0 ? "+" : "−"}${write(Math.abs(value))}` : "");
  const board = (figures: Pick<Figures, "closing" | "payers">) => ({ monthly: Math.round(figures.closing), payers: figures.payers, each: Math.round(average(figures) ?? 0) });
  const points: BoardPoint[] = report.points.map((point, i) => { const was = report.previousPoints[i]; return { ...pointLabels(point.at, range.bucket), day: point.at.slice(0, 10), values: board({ closing: point.monthly, payers: point.payers }), previous: was ? board({ closing: was.monthly, payers: was.payers }) : {} }; }), flows: FlowPoint[] = report.points.map(point => ({ ...pointLabels(point.at, range.bucket), values: point.moves }));
  const running = isRunning(range) ? points.length - 1 : undefined, moved = (Object.keys(KINDS) as Kind[]).filter(kind => totals.moves[kind].payers), lost = lossRate(totals), lostBefore = lossRate(previous), life = lifetime(totals), still = totals.opening ? totals.grown / totals.opening : null;
  type Row = (typeof report.rows)[number];
  const few = (value: number) => (value >= .05 ? part(value) : ""), came = ({ figures: { moves } }: Row) => moves.new.payers + moves.returned.payers, went = ({ figures: { moves } }: Row) => moves.lost.payers, pace = ({ figures }: Row) => (figures.months >= STEADY ? lossRate(figures) : null), steady = report.rows.some(row => row.figures.months >= STEADY), moving = (row: Row) => row.figures.closing - row.figures.opening;
  const columns: Column<Row>[] = [
    { key: "monthly", label: "A month", cell: row => write(row.figures.closing), value: row => row.figures.closing }, { key: "share", label: "Share", cell: ({ figures }) => (totals.closing && figures.closing > 0 ? percent(figures.closing / totals.closing) : ""), value: row => row.figures.closing }, { key: "payers", label: `Paying ${nouns}`, cell: row => part(row.figures.payers), value: row => row.figures.payers },
    { key: "change", label: "Change", cell: row => change(moving(row)), value: moving }, { key: "new", label: "New", cell: row => few(came(row)), value: came }, { key: "lost", label: "Lost", cell: row => few(went(row)), value: went },
    ...(steady ? [{ key: "pace", label: "Lost per month", cell: (row: Row) => { const rate = pace(row); return rate === null ? "" : percent(rate, 1); }, value: pace }] : []),
    ...(life ? [{ key: "worth", label: `Value of ${an(noun)}`, cell: ({ figures }: Row) => { const value = valueIn(figures); return value !== null ? write(value) : figures.closing > 0 ? "Too few to tell" : ""; }, value: ({ figures }: Row) => valueIn(figures) }] : []),
  ];
  const { rows, sort } = inOrder(report.rows, columns, text(query.order)), shown = rows.slice(0, 100), head: Head[] = [{ label }, ...headings(columns, sort, "recurring", path, query, "order")];
  const who = (row: { accountId: string | null; customer: string | null; props: Record<string, unknown> | null }) => (row.accountId !== null ? <Link className={ui.rowLink} href={carry(`/${site.id}/accounts/${encodeURIComponent(row.accountId)}`, query)}>{accountName(site, row.accountId, row.props)}</Link> : <span className={ui.muted}>Not linked{row.customer && !payers.who(row.customer) && <span className={ui.cellSub}>{row.customer}</span>}</span>);
  /** Those of a table of one's own have no provider, so the column is only there when one of them has. */
  const paid = (rows: { customer: string | null }[]) => { const all = rows.map(row => payers.who(row.customer)); return all.some(Boolean) ? { head: [{ label: "Who pays" }], cell: (i: number) => <td className={ui.nowrap}>{all[i] && <PayerLink payer={all[i]} />}</td> } : { head: [], cell: () => null }; }, next = paid(coming.first), changed = paid(report.changes);
  const Noun = noun.charAt(0).toUpperCase() + noun.slice(1);
  // Of accounts that nobody knows anything about, a zero would be a guess. And where nobody fits, a row of zeros says less than what is in the way.
  const blank = Object.keys(filters).length > 0 && !shown.length && !totals.payers && !totals.openingPayers && !moved.length;
  return <>
    <UnknownAccounts silent={silent} noun={noun} empty={!shown.length} />
    {!blank && <><MetricBoard label="Recurring revenue over time" metrics={[{ key: "monthly", label: "Recurring revenue a month", unit: "money" }, { key: "payers", label: `Paying ${nouns}`, unit: "count" }, { key: "each", label: `Per paying ${noun}`, unit: "money" }]} totals={board(totals)} previousTotals={board(previous)} points={points} currency={site.currency} period={chartPeriod(range, site.timezone)} />
    <Stats>
      <Stat label="Lost per month" value={lost === null ? "Unknown" : percent(lost, 1)} delta={lost !== null && lostBefore !== null && previous.months >= STEADY ? <Delta range={range} value={lost} previous={lostBefore} lowerIsBetter share /> : undefined} note={totals.moves.lost.payers ? `${count(totals.moves.lost.payers)} ${totals.moves.lost.payers === 1 ? noun : nouns} left` : `No ${noun} left`} />
      <Stat label="Still there from the start" value={still === null ? "Unknown" : percent(still)} note={still === null ? "Nobody paid at the start" : `${percent(totals.kept / totals.opening)} without upgrades`} />
      <Stat label={`Value of ${an(noun)}`} value={life ? write(life.value) : "Too early to say"} note={life ? `Stays ${life.months < 24 ? `${Math.round(life.months)} months` : `${part(life.months / 12)} years`} at this pace` : `It takes ${ENOUGH} that left`} />
      {report.trials.over > 0 && <Stat label="Trials that went on to pay" value={percent(report.trials.paid / report.trials.over)} delta={report.previousTrials.over >= STEADY ? <Delta range={range} value={report.trials.paid / report.trials.over} previous={report.previousTrials.paid / report.previousTrials.over} share /> : undefined} note={`${count(report.trials.paid)} of ${count(report.trials.over)}`} />}
      <Stat label="In a year, as it is now" value={write(totals.closing * 12)} />
    </Stats></>}
    {!blank && <Section title="What came and what went" hint={`One change a day for every ${noun}. Whoever moves from one plan to another has upgraded or downgraded, and has not left.`}>
      {!moved.length ? <p className={ui.card}>Nothing changed in this period.</p> : <div className={cx(ui.split, ui.sized)}>
        <div className={ui.card}><FlowChart label="What came and what went" points={flows} currency={site.currency} openFrom={running} /></div>
        <Table label="Recurring revenue from the start to the end" head={[{ label: "" }, { label: nouns.charAt(0).toUpperCase() + nouns.slice(1), num: true }, { label: "A month", num: true }]}>
          <tr><td>At the start</td><td className={ui.num}>{count(totals.openingPayers)}</td><td className={ui.num}>{write(totals.opening)}</td></tr>
          {moved.map(kind => <tr key={kind}><td>{KINDS[kind].label}</td><td className={ui.num}>{count(totals.moves[kind].payers)}</td><td className={ui.num}>{change(totals.moves[kind].monthly)}</td></tr>)}
          <tr><td><strong>At the end</strong></td><td className={ui.num}><strong>{count(totals.payers)}</strong></td><td className={ui.num}><strong>{write(totals.closing)}</strong></td></tr>
        </Table>
      </div>}
      {left.short > 0 && <p className={ui.hint}>{count(left.short)} that ended within {site.short_days} days {left.short === 1 ? "is" : "are"} left out, as <Link className={ui.link} href={settings()}>Settings</Link> says.</p>}
      {left.soon && <div className={ui.row}><p className={ui.hint}>{count(left.soon.short)} of the {count(left.soon.ended)} that ever ended did so within {SHORT} days. If those were tests or mistakes, they should not count as {nouns} that left.</p>{editable && <LeaveOutShort siteId={site.id} days={SHORT} />}</div>}
    </Section>}
    <Section title="Where it comes from" hint={credited ? MODELS[model].hint : by === "plan" ? `Whoever has two plans counts under both.` : by.startsWith("prop:") ? `By what each ${noun} has as its ${by.slice(5)} now.` : undefined} action={<Download href={withQuery(`/api/app/${site.id}/export`, query, { report: "recurring", view: null })} />}>
      <div className={ui.picks}><QuerySelect name="split" label="Split by" fallback="plan" value={by} options={options} keep={{ tabs: "recurring" }} />{credited && <QuerySelect name="credit" label="Give the credit to" fallback="first" value={model} options={Object.entries(MODELS).map(([value, item]) => ({ value, label: item.label }))} />}</div>
      {!shown.length ? <NothingFits site={site} range={range} query={query} path={path} filters={filters} of="accounts" none="Nobody paid a subscription in this period." silent={silent} /> : <Table label={`Recurring revenue by ${label.toLowerCase()}`} head={head} names>
        {shown.map(row => <tr key={row.value}><td><SourceName by={by} value={row.value} names={Object.fromEntries(links.map(link => [link.id, link.name]))} /></td>{columns.map(column => <td key={column.key} className={ui.num}>{column.cell(row)}</td>)}</tr>)}
      </Table>}
      {shown.length > 0 && <PlacesCredit by={by} />}
      {steady && shown.some(row => row.figures.months < STEADY && row.figures.moves.lost.payers >= .05) && <p className={ui.hint}>Lost per month is left empty where only a few {nouns} pay. One of them more or less would change it completely.</p>}
      {life && shown.length > 0 && <p className={ui.hint}>Value of {an(noun)} is what one pays on average before leaving, at the pace of this period. It takes {STEADY} {nouns} in a row, and {ENOUGH} that left.</p>}
      {left.unlinked.payers > 0 && <p className={ui.hint}>{count(left.unlinked.payers)} {left.unlinked.payers === 1 ? "customer pays" : "customers pay"} {write(left.unlinked.monthly)} a month without being tied to {an(noun)}, so nobody knows where they came from. <Link className={ui.link} href={settings("payments")}>Tie them</Link>.</p>}
      {left.free > 0 && <p className={ui.hint}>{count(left.free)} {left.free === 1 ? "subscription costs" : "subscriptions cost"} nothing and {left.free === 1 ? "is" : "are"} not counted.</p>}
      {left.currencies.length > 0 && <p className={ui.hint}>Not included, because this site counts in {site.currency}: {left.currencies.map(row => `${money(Math.round(row.monthly), row.currency)} a month`).join(", ")}.</p>}
      {report.truncated && <p className={ui.hint}>There are more {nouns} than one report can follow, so the sources are worked out from a part of them.</p>}
    </Section>
    {coming.first.length > 0 && <Section title="What comes next" hint="As it looks today, whatever period is chosen above.">
      <Stats>
        {coming.trial.subscriptions > 0 && <Stat label="Trials now" value={count(coming.trial.subscriptions)} note={`${change(coming.trial.monthly)} a month if all of them stay`} />}
        {coming.ends.subscriptions > 0 && <Stat label="Subscriptions that will end" value={count(coming.ends.subscriptions)} note={coming.ends.monthly ? `${change(-coming.ends.monthly)} a month` : UNPAID} />}
        {coming.late.subscriptions > 0 && <Stat label="Late payments" value={count(coming.late.subscriptions)} note={coming.late.monthly ? `${write(coming.late.monthly)} a month at risk` : UNPAID} />}
      </Stats>
      {hidden ? <p className={ui.card}>{hidden}</p> : <Table label="What comes next" head={[{ label: "When" }, { label: Noun }, { label: "What" }, { label: "Plan" }, { label: "A month", num: true }, ...next.head]}>
        {coming.first.map((row, i) => <tr key={i}><td className={ui.nowrap}>{row.at ? date(row.at, site.timezone) : "Now"}</td><td className={ui.nowrap}>{who(row)}</td><td className={ui.nowrap}>{COMING[row.what]}</td><td>{row.plan ?? <span className={ui.muted}>No plan</span>}</td><td className={ui.num}>{write(row.monthly)}</td>{next.cell(i)}</tr>)}
      </Table>}
    </Section>}
    {hidden && report.changes.length > 0 && <Section title="Latest changes"><p className={ui.card}>{hidden}</p></Section>}
    {!hidden && report.changes.length > 0 && <Section title="Latest changes" hint={report.changed > report.changes.length ? `The last ${report.changes.length} of ${count(report.changed)} in this period.` : undefined} action={<Download href={withQuery(`/api/app/${site.id}/export`, query, { report: "changes", view: null })} />}>
      <Table label="Latest changes" head={[{ label: "When" }, { label: Noun }, { label: "What" }, { label: "Plan" }, { label: "Change", num: true }, { label: "A month now", num: true }, ...changed.head]}>
        {report.changes.map((row, i) => <tr key={i}><td className={ui.nowrap}>{dateTime(row.at, site.timezone)}</td><td className={ui.nowrap}>{who(row)}</td><td><span className={ui.nowrap}><i className={cx(ui.kind)} data-kind={row.kind} aria-hidden="true" />{KINDS[row.kind].label}</span></td><td>{row.from && row.to && row.from !== row.to ? `${row.from} → ${row.to}` : row.to ?? row.from ?? <span className={ui.muted}>No plan</span>}</td><td className={ui.num}>{change(row.after - row.before)}</td><td className={ui.num}>{write(row.after)}</td>{changed.cell(i)}</tr>)}
      </Table>
    </Section>}
  </>;
}
