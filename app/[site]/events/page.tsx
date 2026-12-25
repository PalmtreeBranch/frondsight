import type { Metadata } from "next";
import Link from "next/link";
import { CursorMagicSelection02Icon } from "@hugeicons/core-free-icons";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { Icon } from "@/components/arc/lib/icons";
import { QueryTabs, RangePicker } from "@/components/app/controls";
import { FilterBar, FilterButton } from "@/components/app/filter-bar";
import { LinkButton } from "@/components/app/link-button";
import { ShowEvent } from "@/components/app/event-actions";
import { EventLines, LineTick } from "@/components/app/event-lines";
import lined from "@/components/app/event-lines.module.css";
import { NothingFits } from "@/components/app/nothing-fits";
import { SearchBox } from "@/components/app/search-box";
import { cx, Delta, Download, Page, Section, Table, ui, type Head } from "@/components/app/ui";
import { UnknownAccounts } from "@/components/app/unknown-accounts";
import { VisitsSince } from "@/components/app/visits-since";
import { can } from "@/lib/auth/roles.ts";
import { plural } from "@/lib/core/sites.ts";
import { hiddenEvents, namesOf, titles } from "@/lib/event-names.ts";
import { ago, count, money, percent, pointLabels } from "@/lib/format.ts";
import { carry, withQuery } from "@/lib/href.ts";
import { ORIGINS, type Origin } from "@/lib/labels.ts";
import { narrowed, openPage, rangeProps, text, type Search } from "@/lib/page.ts";
import { eventTitle } from "@/lib/query/conditions.ts";
import { eventList, everybody, inOrderOfTime, pickEvents, shareOf, silentEvents } from "@/lib/query/events.ts";
import { isRunning, slotsOf } from "@/lib/query/range.ts";
import { asLeft } from "@/lib/remember.ts";

export const metadata: Metadata = { title: "Events" };

/** The columns that the list can be put in order by, besides how often. */
const SORTS = ["name", "change", "accounts", "visitors", "revenue", "last"] as const, LIST = new Intl.ListFormat("en-GB");

export default async function Events({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const opened = await openPage(params, searchParams), { site, member, range, query } = opened, path = `/${site.id}/events`, now = Date.now(), nouns = plural(site.account_noun), { filters, bar, any, viewer } = await narrowed(site, member, query, "events");
  const [found, all, silent, names, named, hidden, order] = await Promise.all([eventList(site, range, filters), everybody(site, range, filters), silentEvents(site, range, filters), titles(site.id), namesOf(site.id), hiddenEvents(site.id), inOrderOfTime(site.id)]);
  asLeft(opened, "events");
  const rows = found.rows.filter(row => !hidden.has(row.name)), missing = found.missing.filter(row => !hidden.has(row.name)), title = (name: string) => eventTitle(name, names), to = (name: string) => carry(`${path}/${encodeURIComponent(name)}`, query), opens = text(query.hidden) === "1";
  const page = { title: "Events", lead: "Everything that happened besides page views, from every place that sends to this site.", actions: <>{rows.length > 0 && <Download href={withQuery(`/api/app/${site.id}/export`, query, { report: "events" })} />}<FilterButton {...bar} /><RangePicker {...rangeProps(range, site.timezone)} /></> };
  const unknown = <UnknownAccounts silent={silent} noun="event" empty={!rows.length} />, none = any && !found.rows.length && <NothingFits site={site} range={range} query={query} path={path} filters={filters} of="events" none="No events in this period." silent={silent} />;
  const away = hidden.size > 0 && <Section title="Hidden" hint="They stay out of lists, menus and charts. They are still counted, and funnels, alerts and filters go on with them." action={<Link className={ui.link} href={withQuery(path, query, { hidden: opens ? null : "1" })} scroll={false}>{opens ? "Close" : `Show hidden (${count(hidden.size)})`}</Link>}>
    {opens && <Table label="Hidden events" head={[{ label: "Event" }, { label: "Times", num: true }, ...(can(member.role, "manage") ? [{ label: "" }] : [])]}>{[...hidden].map(name => <tr key={name}>
      <td><Link className={ui.rowLink} href={to(name)}>{title(name)}</Link><span className={cx(ui.cellSub, ui.code, ui.truncate)}>{name}</span></td><td className={ui.num}>{count(found.rows.find(row => row.name === name)?.count ?? 0)}</td>{can(member.role, "manage") && <td className={ui.num}><ShowEvent siteId={site.id} name={name} title={title(name)} /></td>}
    </tr>)}</Table>}
  </Section>;
  if (!rows.length && !missing.length) return <Page {...page}><FilterBar {...bar} /><VisitsSince site={site} range={range} />{unknown}{none || <EmptyState icon={<Icon icon={CursorMagicSelection02Icon} size={20} />} title={found.rows.length ? "Every event of this period is hidden" : range.key === "all" ? "No events yet" : "No events in this period"} description={found.rows.length ? "Open the list below to bring one back." : "Page views count on their own. Send an event for anything else worth knowing, such as a signup, an order or an export."} action={found.rows.length ? undefined : <LinkButton href={carry(`/${site.id}/settings`, query, { tab: "install" })}>Send an event</LinkButton>} />}{away}</Page>;

  const from = (Object.keys(ORIGINS) as Origin[]).filter(origin => rows.some(row => row.origins.includes(origin))), origin = from.find(item => item === text(query.origin)), q = text(query.q)?.trim() ?? "", has = { accounts: rows.some(row => row.accounts), visitors: rows.some(row => row.visitors), revenue: viewer.money && rows.some(row => row.revenue) };
  const sort = SORTS.find(key => key === text(query.sort) && (key !== "revenue" || has.revenue)) ?? "count", listed = pickEvents(rows, { origin, q, sort }, names);
  const by = (key: typeof sort) => ({ href: withQuery(path, query, { sort: key }), sorted: key === sort, keep: ["events", key === "count" ? null : key] as [string, string | null] });
  const head: Head[] = [{ label: "Event", ...by("name") }, { label: "Times", num: true, ...by("count") }, ...(range.versus === "none" ? [] : [{ label: "Change", num: true, ...by("change") }]), ...(has.visitors ? [{ label: "Visitors", num: true, ...by("visitors") }] : []), ...(has.accounts ? [{ label: nouns.charAt(0).toUpperCase() + nouns.slice(1), num: true, ...by("accounts") }] : []), ...(has.revenue ? [{ label: "Revenue", num: true, ...by("revenue") }] : []), { label: "Trend" }, { label: "Last seen", ...by("last") }];
  const share = (part: number, whole: number, words: string) => { const value = part ? shareOf(part, whole) : null; return value !== null && <span className={ui.cellSub}>{percent(value)} {words}</span>; };
  const places = new Map(order.map((name, i) => [name, i])), colors = new Map(named.map(row => [row.name, row.color])), lines = pickEvents(rows, { origin, q }, names).map(({ name, trend }) => ({ name, title: title(name), color: colors.get(name) ?? null, place: places.get(name) ?? order.length, trend }));
  const list = listed.length ? <Table label="Events" head={head}>{listed.map(row => {
    const most = Math.max(...row.trend, 1);
    return <tr key={row.name}>
      <td><span className={lined.name}><LineTick name={row.name} title={title(row.name)} /><span className={ui.itemText}><Link className={ui.rowLink} href={to(row.name)}>{title(row.name)}</Link><span className={ui.cellSub}><span className={ui.code}>{row.name}</span>{from.length > 1 && `, ${LIST.format(row.origins.map(item => ORIGINS[item]))}`}</span></span></span></td>
      <td className={ui.num}>{count(row.count)}</td>{range.versus !== "none" && <td className={ui.num}><Delta range={range} value={row.count} previous={row.previous} /></td>}
      {has.visitors && <td className={ui.num}>{row.visitors ? count(row.visitors) : ""}{share(row.visitors, all.visitors, "of all")}</td>}{has.accounts && <td className={ui.num}>{row.accounts ? count(row.accounts) : ""}{row.activity && share(row.accounts, all.accounts, "of active")}</td>}
      {has.revenue && <td className={ui.num}>{row.revenue ? money(row.revenue, site.currency) : ""}</td>}
      <td><span className={cx(ui.bars, ui.spark)} aria-hidden="true">{row.trend.map((value, i) => <i key={i} style={{ height: `${(value / most) * 100}%` }} />)}</span></td><td className={ui.nowrap}>{ago(row.last, now)}</td>
    </tr>;
  })}</Table> : rows.length > 0 ? <EmptyState title="No events match" description="Try a shorter search, or another place." /> : none || <EmptyState title={range.key === "all" ? "No events yet" : "No events in this period"} description={range.key === "all" ? "They show up here as soon as they arrive." : "Choose a longer period."} />;
  const pick = (from.length > 1 || rows.length > 8 || q) && <div className={cx(ui.row, ui.between)} style={{ alignItems: "end" }}>
    {from.length > 1 ? <div className={ui.tableScroll}><QueryTabs name="origin" label="Sent from" fallback="all" value={origin ?? "all"} options={[{ value: "all", label: `All ${count(rows.length)}` }, ...from.map(value => ({ value, label: `${ORIGINS[value]} ${count(rows.filter(row => row.origins.includes(value)).length)}` }))]} /></div> : <span />}
    {(rows.length > 8 || q) && <SearchBox label="Search events" placeholder="Name" />}
  </div>;
  return <Page {...page}>
    <FilterBar {...bar} /><VisitsSince site={site} range={range} />
    {unknown}
    {listed.length > 0 ? <EventLines lines={lines} asked={[query.line ?? []].flat()} points={slotsOf(range, site.timezone).map(({ at }) => pointLabels(at, range.bucket))} openFrom={isRunning(range) ? lines[0].trend.length - 1 : undefined}>{pick}{list}</EventLines> : <>{pick}{list}</>}
    {missing.length > 0 && !origin && !q && <Section title="Not in this period" hint={`These came in during ${range.versus === "year" ? "the same days a year before, and not in this period" : "the period before, and not once since"}. If that is a surprise, look at the code that sends them.`}>
      <Table label="Events that stopped" head={[{ label: "Event" }, { label: "Times before", num: true }, { label: "Last seen" }]}>{missing.slice(0, 50).map(row => <tr key={row.name}>
        <td><Link className={ui.rowLink} href={to(row.name)}>{title(row.name)}</Link><span className={cx(ui.cellSub, ui.code, ui.truncate)}>{row.name}</span></td><td className={ui.num}>{count(row.previous)}</td><td className={ui.nowrap}>{ago(row.last, now)}</td>
      </tr>)}</Table>
    </Section>}
    {away}
  </Page>;
}
