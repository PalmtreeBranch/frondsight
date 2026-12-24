import type { Metadata } from "next";
import Link from "next/link";
import { CursorMagicSelection02Icon } from "@hugeicons/core-free-icons";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { Icon } from "@/components/arc/lib/icons";
import { QueryTabs, RangePicker } from "@/components/app/controls";
import { FilterBar, FilterButton } from "@/components/app/filter-bar";
import { LinkButton } from "@/components/app/link-button";
import { NothingFits } from "@/components/app/nothing-fits";
import { SearchBox } from "@/components/app/search-box";
import { cx, Delta, Download, Page, Section, Table, ui, type Head } from "@/components/app/ui";
import { UnknownAccounts } from "@/components/app/unknown-accounts";
import { plural } from "@/lib/core/sites.ts";
import { ago, count } from "@/lib/format.ts";
import { carry, withQuery } from "@/lib/href.ts";
import { ORIGINS, type Origin } from "@/lib/labels.ts";
import { narrowed, openPage, rangeProps, text, type Search } from "@/lib/page.ts";
import { humanEvent } from "@/lib/query/conditions.ts";
import { eventList, pickEvents, silentEvents } from "@/lib/query/events.ts";
import { asLeft } from "@/lib/remember.ts";

export const metadata: Metadata = { title: "Events" };

export default async function Events({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const opened = await openPage(params, searchParams), { site, member, range, query } = opened, path = `/${site.id}/events`, now = Date.now(), nouns = plural(site.account_noun), { filters, bar, any } = await narrowed(site, member, query, "events"), [{ rows, missing }, silent] = await Promise.all([eventList(site, range, filters), silentEvents(site, range, filters)]);
  asLeft(opened, "events");
  const page = { title: "Events", lead: "Everything that happened besides page views, from every place that sends to this site.", actions: <>{rows.length > 0 && <Download href={withQuery(`/api/app/${site.id}/export`, query, { report: "events" })} />}<FilterButton {...bar} /><RangePicker {...rangeProps(range, site.timezone)} /></> };
  const unknown = <UnknownAccounts silent={silent} noun="event" empty={!rows.length} />, none = any && <NothingFits site={site} range={range} query={query} path={path} filters={filters} of="events" none="No events in this period." silent={silent} />;
  if (!rows.length && !missing.length) return <Page {...page}><FilterBar {...bar} />{unknown}{none || <EmptyState icon={<Icon icon={CursorMagicSelection02Icon} size={20} />} title={range.key === "all" ? "No events yet" : "No events in this period"} description="Page views count on their own. Send an event for anything else worth knowing, such as a signup, an order or an export." action={<LinkButton href={carry(`/${site.id}/settings`, query, { tab: "install" })}>Send an event</LinkButton>} />}</Page>;

  const found = (Object.keys(ORIGINS) as Origin[]).filter(origin => rows.some(row => row.origins.includes(origin))), origin = found.find(item => item === text(query.origin)), q = text(query.q)?.trim() ?? "";
  const listed = pickEvents(rows, { origin, q, sort: text(query.sort) }), sort = (["accounts", "visitors", "last"] as const).find(key => key === text(query.sort)) ?? "count", has = { accounts: rows.some(row => row.accounts), visitors: rows.some(row => row.visitors) };
  const by = (key: typeof sort) => ({ href: withQuery(path, query, { sort: key }), sorted: key === sort, keep: ["events", key === "count" ? null : key] as [string, string | null] });
  const head: Head[] = [{ label: "Event" }, { label: "Sent from" }, { label: "Times", num: true, ...by("count") }, ...(range.versus === "none" ? [] : [{ label: "Change", num: true }]), ...(has.accounts ? [{ label: nouns.charAt(0).toUpperCase() + nouns.slice(1), num: true, ...by("accounts") }] : []), ...(has.visitors ? [{ label: "Visitors", num: true, ...by("visitors") }] : []), { label: "Trend" }, { label: "Last seen", ...by("last") }];
  const to = (name: string) => carry(`${path}/${encodeURIComponent(name)}`, query);
  return <Page {...page}>
    <FilterBar {...bar} />
    {unknown}
    {(found.length > 1 || rows.length > 8 || q) && <div className={cx(ui.row, ui.between)} style={{ alignItems: "end" }}>
      {found.length > 1 ? <div className={ui.tableScroll}><QueryTabs name="origin" label="Sent from" fallback="all" value={origin ?? "all"} options={[{ value: "all", label: `All ${count(rows.length)}` }, ...found.map(value => ({ value, label: `${ORIGINS[value]} ${count(rows.filter(row => row.origins.includes(value)).length)}` }))]} /></div> : <span />}
      {(rows.length > 8 || q) && <SearchBox label="Search events" placeholder="Name" />}
    </div>}
    {listed.length ? <Table label="Events" head={head}>{listed.map(row => {
      const most = Math.max(...row.trend, 1);
      return <tr key={row.name}>
        <td><Link className={ui.rowLink} href={to(row.name)}>{humanEvent(row.name)}</Link><span className={cx(ui.cellSub, ui.code, ui.truncate)}>{row.name}</span></td>
        <td>{row.origins.map(item => ORIGINS[item]).join(", ")}</td><td className={ui.num}>{count(row.count)}</td>{range.versus !== "none" && <td className={ui.num}><Delta range={range} value={row.count} previous={row.previous} /></td>}
        {has.accounts && <td className={ui.num}>{row.accounts ? count(row.accounts) : ""}</td>}{has.visitors && <td className={ui.num}>{row.visitors ? count(row.visitors) : ""}</td>}
        <td><span className={cx(ui.bars, ui.spark)} aria-hidden="true">{row.trend.map((value, i) => <i key={i} style={{ height: `${(value / most) * 100}%` }} />)}</span></td><td className={ui.nowrap}>{ago(row.last, now)}</td>
      </tr>;
    })}</Table> : rows.length > 0 ? <EmptyState title="No events match" description="Try a shorter search, or another place." /> : none || <EmptyState title={range.key === "all" ? "No events yet" : "No events in this period"} description={range.key === "all" ? "They show up here as soon as they arrive." : "Choose a longer period."} />}
    {missing.length > 0 && !origin && !q && <Section title="Not in this period" hint={`These came in during ${range.versus === "year" ? "the same days a year before, and not in this period" : "the period before, and not once since"}. If that is a surprise, look at the code that sends them.`}>
      <Table label="Events that stopped" head={[{ label: "Event" }, { label: "Times before", num: true }, { label: "Last seen" }]}>{missing.slice(0, 50).map(row => <tr key={row.name}>
        <td><Link className={ui.rowLink} href={to(row.name)}>{humanEvent(row.name)}</Link><span className={cx(ui.cellSub, ui.code, ui.truncate)}>{row.name}</span></td><td className={ui.num}>{count(row.previous)}</td><td className={ui.nowrap}>{ago(row.last, now)}</td>
      </tr>)}</Table>
    </Section>}
  </Page>;
}
