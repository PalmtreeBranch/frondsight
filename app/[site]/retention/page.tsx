import type { Metadata } from "next";
import { RepeatIcon } from "@hugeicons/core-free-icons";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { Icon } from "@/components/arc/lib/icons";
import { FilterBar, FilterButton } from "@/components/app/filter-bar";
import { NothingFits } from "@/components/app/nothing-fits";
import { RetentionControls } from "@/components/app/retention-controls";
import { cx, Page, ui } from "@/components/app/ui";
import { UnknownAccounts } from "@/components/app/unknown-accounts";
import { plural } from "@/lib/core/sites.ts";
import { count, percent } from "@/lib/format.ts";
import { narrowed, openPage, text, type Search } from "@/lib/page.ts";
import { silentAccounts } from "@/lib/query/accounts.ts";
import { known } from "@/lib/query/known.ts";
import { retention, type Period } from "@/lib/query/retention.ts";

export const metadata: Metadata = { title: "Retention" };
const COHORTS: Record<Period, number> = { day: 14, week: 12, month: 12 };
const shade = (share: number) => (share === 0 ? 0 : share <= .25 ? 1 : share <= .5 ? 2 : share <= .75 ? 3 : 4);

export default async function Retention({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { site, member, range, query } = await openPage(params, searchParams), [names, { filters, bar, any }] = await Promise.all([known(site.id), narrowed(site, member, query, "accounts")]), nouns = plural(site.account_noun);
  const entity = text(query.entity) === "user" ? "user" : "account", asked = text(query.period), period: Period = asked === "day" || asked === "month" ? asked : "week", mode = text(query.mode) === "after" ? "after" : "on";
  const back = text(query.back) ?? "$any", start = entity === "user" && (!text(query.start) || text(query.start) === "created") ? "$any" : text(query.start) ?? "created";
  const [result, silent] = await Promise.all([retention(site, { entity, period, mode, cohorts: COHORTS[period], start: start === "created" ? "created" : start === "$any" ? "first" : { event: start }, back: back === "$any" ? "any" : { event: back } }, filters), silentAccounts(site, filters)]);
  const label = (day: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...(period === "month" ? { month: "short", year: "numeric" } : { day: "numeric", month: "short" }) }).format(new Date(`${day}T00:00:00Z`));
  const people = entity === "user" ? "users" : nouns, name = period.charAt(0).toUpperCase() + period.slice(1);
  return <Page title="Retention" lead={`Of the ${people} that started in a ${period}, how many came back in the ${period}s after it.`} actions={<FilterButton {...bar} />}>
    <FilterBar {...bar} />
    <UnknownAccounts silent={silent} noun={site.account_noun} empty={!result.cohorts.length} />
    <RetentionControls entity={entity} period={period} start={start} back={back} mode={mode} events={names.events} noun={site.account_noun} nouns={nouns} />
    {!result.cohorts.length ? any ? <NothingFits site={site} range={range} query={query} path={`/${site.id}/retention`} filters={filters} of="accounts" none={`Nobody started in these ${COHORTS[period]} ${period}s.`} silent={silent} /> : <EmptyState icon={<Icon icon={RepeatIcon} size={20} />} title="Nothing to compare yet" description={start === "created" ? `No ${site.account_noun} has a creation date in these ${COHORTS[period]} ${period}s. Send it with identify, or sync it from your database.` : `Nobody started in these ${COHORTS[period]} ${period}s.`} />
      : <><div className={cx(ui.card, ui.flush)}><div className={ui.tableScroll} style={{ padding: 12 }} tabIndex={0} role="region" aria-label="Retention by cohort"><table className={ui.cohorts}>
        <thead><tr><th scope="col">Started</th><th scope="col">{people.charAt(0).toUpperCase() + people.slice(1)}</th>{result.average.map((_, k) => <th key={k} scope="col">{name} {k}</th>)}</tr></thead>
        <tbody>
          <tr data-average=""><th scope="row">Average</th><td>{count(result.total)}</td>{result.average.map((value, k) => <td key={k}>{value === null ? "" : percent(value)}</td>)}</tr>
          {result.cohorts.map(cohort => <tr key={cohort.start}><th scope="row">{label(cohort.start)}</th><td>{count(cohort.size)}</td>{cohort.counts.map((n, k) => n === null ? <td key={k} /> : <td key={k} data-step={shade(n / cohort.size)} data-partial={cohort.partial === k ? "" : undefined} title={`${n} of ${cohort.size}${cohort.partial === k ? `, this ${period} is not over` : ""}`}>{cohort.size >= 30 ? percent(n / cohort.size) : count(n)}</td>)}</tr>)}
        </tbody>
      </table></div></div>
        <p className={ui.hint}>Groups under 30 show counts instead of percentages. A dashed cell is a {period} that is not over yet, and it is left out of the average.</p></>}
  </Page>;
}
