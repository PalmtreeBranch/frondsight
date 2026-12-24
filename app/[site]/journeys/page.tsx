import type { Metadata } from "next";
import { Route01Icon } from "@hugeicons/core-free-icons";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { Icon } from "@/components/arc/lib/icons";
import { QuerySelect, RangePicker } from "@/components/app/controls";
import { FilterBar, FilterButton } from "@/components/app/filter-bar";
import { JourneyView } from "@/components/app/journey-view";
import { NothingFits } from "@/components/app/nothing-fits";
import { Page, Section, ui } from "@/components/app/ui";
import { UnknownAccounts } from "@/components/app/unknown-accounts";
import { plural } from "@/lib/core/sites.ts";
import { count, percent } from "@/lib/format.ts";
import { narrowed, openPage, rangeProps, text, type Search } from "@/lib/page.ts";
import { silentAccounts } from "@/lib/query/accounts.ts";
import { journeys } from "@/lib/query/journeys.ts";

export const metadata: Metadata = { title: "Journeys" };
export default async function Journeys({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { site, member, range, query } = await openPage(params, searchParams), nouns = plural(site.account_noun);
  const unit = text(query.unit) === "account" ? "account" : "session", show = (["events", "both"] as const).find(value => value === text(query.show)) ?? "pages", start = text(query.start), depth = Math.min(6, Math.max(3, Number(text(query.depth)) || 4));
  const { filters, bar, any } = await narrowed(site, member, query, unit === "session" ? "visits" : "accounts"), [result, silent] = await Promise.all([journeys(site, range, { unit, show, start, depth }, filters), unit === "account" ? silentAccounts(site, filters) : null]), people = unit === "session" ? "visits" : nouns;
  const starts = result.starts.map(row => ({ value: row.value, label: `${row.label} (${count(row.count)})` }));
  if (start && !starts.some(option => option.value === start)) starts.unshift({ value: start, label: start });
  return <Page title="Journeys" lead="What people do next, step by step." actions={<><FilterButton {...bar} /><RangePicker {...rangeProps(range, site.timezone)} /></>}>
    <FilterBar {...bar} />
    <UnknownAccounts silent={silent} noun={site.account_noun} empty={!result.total} />
    <div className={ui.stats}>
      <QuerySelect name="unit" label="Follow" fallback="session" value={unit} options={[{ value: "session", label: "Visits" }, { value: "account", label: nouns.charAt(0).toUpperCase() + nouns.slice(1) }]} />
      <QuerySelect name="show" label="Show" fallback="pages" value={show} options={[{ value: "pages", label: "Pages" }, { value: "events", label: "Events" }, { value: "both", label: "Pages and events" }]} />
      <QuerySelect name="start" label="Starting from" fallback="$first" value={start ?? "$first"} options={[{ value: "$first", label: "Whatever came first" }, ...starts]} />
      <QuerySelect name="depth" label="Steps" fallback="4" value={String(depth)} options={["3", "4", "5", "6"].map(value => ({ value, label: value }))} />
    </div>
    {!result.total ? any ? <NothingFits site={site} range={range} query={query} path={`/${site.id}/journeys`} filters={filters} of={unit === "session" ? "visitors" : "accounts"} none={start ? "No journeys from there in this period." : "No journeys in this period."} silent={silent} /> : <EmptyState icon={<Icon icon={Route01Icon} size={20} />} title={range.key === "all" ? "No journeys yet" : "No journeys in this period"} description={range.key === "all" ? `They show up here with the first ${people}.` : "Choose a longer period, or follow something else."} /> : <>
      {result.sampled && <p className={ui.hint}>Read from {count(result.total)} {people} picked at random, because this period holds more.</p>}
      <JourneyView result={result} unit={unit === "session" ? ["visit", "visits"] : [site.account_noun, nouns]} />
      <Section title="Most common paths"><div className={ui.card}><ol className={ui.paths}>{result.paths.map((path, i) => <li key={i}><span className={ui.pathSteps}>{path.steps.map((step, index) => <span key={index} className={ui.row} style={{ gap: 8 }}>{index > 0 && <i aria-hidden="true">→</i>}{step}</span>)}</span><span style={{ flex: "none" }}>{count(path.count)} {result.total >= 30 && <span className={ui.muted}>{percent(path.count / result.total)}</span>}</span></li>)}</ol></div></Section>
    </>}
  </Page>;
}
