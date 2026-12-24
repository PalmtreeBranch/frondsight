import { LikelyStep } from "@/components/app/likely";
import { can } from "@/lib/auth/roles.ts";
import { ratingOf } from "@/lib/insights/shown.ts";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { Building03Icon } from "@hugeicons/core-free-icons";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { Icon } from "@/components/arc/lib/icons";
import { QuerySelect, QueryTabs } from "@/components/app/controls";
import { FilterBar, FilterButton } from "@/components/app/filter-bar";
import { LinkButton } from "@/components/app/link-button";
import { NothingFits } from "@/components/app/nothing-fits";
import { Pager } from "@/components/app/pager";
import { PlacesCredit } from "@/components/app/places-credit";
import { SearchBox } from "@/components/app/search-box";
import { cx, Download, Page, Table, ui } from "@/components/app/ui";
import { UnknownAccounts } from "@/components/app/unknown-accounts";
import { Named } from "@/components/app/use-view";
import { plural } from "@/lib/core/sites.ts";
import { ago, count, country, date, flag, money, several } from "@/lib/format.ts";
import { carry, withQuery } from "@/lib/href.ts";
import { accountName, shortId } from "@/lib/names.ts";
import { narrowed, openPage, text, type Search } from "@/lib/page.ts";
import { accountCounts, isPays, listAccounts, loneUser, PAYS, silentAccounts, type AccountRow, type AccountSort, type AccountStatus, type Pays } from "@/lib/query/accounts.ts";
import { notSingly } from "@/lib/query/singly.ts";
import { newIn } from "@/lib/query/newcomers.ts";
import { asLeft } from "@/lib/remember.ts";
import { Newcomers } from "./newcomers";

export const metadata: Metadata = { title: "Accounts" };
const STATUSES: { value: AccountStatus; label: string }[] = [{ value: "all", label: "All" }, { value: "active", label: "Active" }, { value: "quiet", label: "Quiet" }, { value: "inactive", label: "Gone" }, { value: "excluded", label: "Excluded" }];
const SORTS: { value: AccountSort; label: string }[] = [{ value: "last_seen", label: "Last seen" }, { value: "created", label: "Newest" }, { value: "events", label: "Most events" }, { value: "revenue", label: "Most revenue" }], LIKELY: { value: AccountSort; label: string } = { value: "likely", label: "Most likely to pay" };
const FIRST: { value: AccountSort; label: string } = { value: "first_paid", label: "First payment" };
/** The order that only makes sense for those who pay in one way. It is their usual one. */
const OWN: Record<Pays, { value: AccountSort; label: string }[]> = { customers: [FIRST], subscribed: [FIRST], trial: [{ value: "trial_ends", label: "Trial ends" }], cancelled: [{ value: "canceled", label: "Last cancelled" }, FIRST] };
const EXPLAIN: Record<AccountStatus, string> = { all: "", active: "Seen in the last 7 days.", quiet: "Seen in the last 30 days, but not in the last 7.", inactive: "Not seen for 30 days or more.", excluded: "Left out of every report, such as demos and your own team." };

const NOBODY: Record<Pays, string> = { customers: "Nobody has paid yet", subscribed: "Nobody pays for a subscription now", trial: "Nobody is on trial", cancelled: "Nobody has cancelled" };
/** Whoever pays by a link in a mail is seen for the first time a moment later. */
const tookFrom = (first: Date | null, at: Date) => { const days = first && (at.getTime() - first.getTime()) / 86_400_000; return days === null ? "First visit not known" : days <= -1 ? "Before the first known visit" : days < 1 ? "On the day of the first visit" : `${several(Math.floor(days), "day")} after the first visit`; };

export default async function Accounts({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const opened = await openPage(params, searchParams), { site, member, range, query } = opened, now = Date.now(), nouns = plural(site.account_noun), Nouns = nouns.charAt(0).toUpperCase() + nouns.slice(1), asked = newIn(query);
  if (asked) return <Newcomers opened={opened} asked={asked} />;
  asLeft(opened, "accounts");
  const { sort: left } = range.added, rating = await ratingOf(site), known = !!rating?.known, given = text(query.pays), pays = isPays(given) ? given : null, unpaid = !pays || pays === "trial", sorts = [...(pays ? OWN[pays] : []), ...SORTS, ...(known && unpaid ? [LIKELY] : [])], usual: AccountSort = pays ? PAYS[pays].sort : "last_seen";
  const status = STATUSES.find(item => item.value === text(query.status))?.value ?? "all", sort = sorts.find(item => item.value === text(query.sort))?.value ?? usual, page = Math.min(10_000, Math.max(1, Math.floor(Number(text(query.p))) || 1)), q = text(query.q) ?? "";
  const { filters, bar, any } = await narrowed(site, member, query, "accounts"), hidden = notSingly(filters);
  const [counts, { rows, total }, silent] = await Promise.all([accountCounts(site, filters, pays), hidden ? { rows: [], total: 0 } : listAccounts(site, { status, sort, page, search: q, filters, pays }), silentAccounts(site, filters)]), nobody = any && !pays && !counts.all && !counts.excluded, lone = !rows.length && q && !hidden && site.single_visits ? await loneUser(site.id, q) : null, rated = known && unpaid, day = (at: Date | null) => (at ? date(at, site.timezone) : "");
  const own: { label: string; cell: (row: AccountRow) => ReactNode }[] = pays === "trial" ? [{ label: "Trial ends", cell: row => day(row.trialEnds) || <span className={ui.muted}>Unknown</span> }] : pays === "cancelled" ? [{ label: "Cancelled on", cell: row => day(row.canceled) }, { label: "Runs until", cell: row => day(row.runsUntil) }] : [];
  if (pays && pays !== "trial") own.unshift({ label: "Paid first", cell: row => <>{day(row.firstPaid)}<span className={ui.cellSub}>{row.firstPaid && tookFrom(row.firstVisit, row.firstPaid)}</span></> });
  if (!any && !pays && !counts.all && !counts.excluded) return <Page title={Nouns}><EmptyState icon={<Icon icon={Building03Icon} size={20} />} title={`No ${nouns} yet`} description={`They come from your database, from identify on the page, or from events your server sends with an account id.`} action={<LinkButton href={carry(`/${site.id}/settings`, query, { tab: "database" })}>Connect a database</LinkButton>} /></Page>;
  return <Page title={Nouns} lead={[pays && PAYS[pays].hint, EXPLAIN[status]].filter(Boolean).join(" ") || undefined} actions={<>{!hidden && !nobody && <Download href={withQuery(`/api/app/${site.id}/export`, query, { report: "accounts", p: null })} />}<FilterButton {...bar} /></>}>
    {/* The order that somebody left stands in the address as well. There is no period to choose here, so nothing else does. */}
    <Named added={left ? { sort: left } : {}} />
    <FilterBar {...bar} />
    <UnknownAccounts silent={silent} noun={site.account_noun} empty={nobody && !hidden} />
    {!nobody && <div className={cx(ui.row, ui.between)}>
      <QueryTabs name="status" label="Status" fallback="all" value={status} options={STATUSES.map(item => ({ value: item.value, label: `${item.label} ${count(counts[item.value])}` }))} />
      <div className={ui.row} style={{ alignItems: "end" }}><SearchBox label={`Search ${nouns}`} placeholder="Id, user, plan or channel" />
        <div style={{ minWidth: 150 }}><QuerySelect name="pays" label="Who pays" fallback="everybody" value={pays ?? "everybody"} clears={["sort"]} options={[{ value: "everybody", label: "Everybody" }, ...Object.entries(PAYS).map(([value, { label }]) => ({ value, label }))]} /></div>
        <div style={{ minWidth: 150 }}><QuerySelect name="new" label="New in a period" fallback="any" value="any" options={[{ value: "any", label: "Any time" }, { value: "signed_up", label: "Signed up in it" }, { value: "paid", label: "First paid in it" }]} /></div>
        <div style={{ minWidth: 160 }}><QuerySelect key={pays} name="sort" label="Sort by" fallback={usual} value={sort} options={sorts} keep={pays ? undefined : { sorts: "accounts" }} /></div></div>
    </div>}
    {rows.length ? <Table label={Nouns} head={[{ label: site.account_noun.charAt(0).toUpperCase() + site.account_noun.slice(1) }, ...own.map(({ label }) => ({ label })), ...(rated ? [{ label: "Likely to pay" }] : []), { label: "Last seen" }, { label: "Created" }, { label: "Active days, 30 days", num: true }, { label: "Events, 30 days", num: true }, { label: "Users", num: true }, { label: "Paid", num: true }, { label: "Came from" }]}>
      {rows.map(row => <tr key={row.id}>
        <td><Link className={ui.rowLink} href={carry(`/${site.id}/accounts/${encodeURIComponent(row.id)}`, query)}>{accountName(site, row.id, row.props)}</Link>{row.user && <Link className={cx(ui.cellSub, ui.link)} href={carry(`/${site.id}/accounts/${encodeURIComponent(row.id)}`, query, { user: row.user })}>user {shortId(row.user)}</Link>}</td>
        {own.map(({ label, cell }) => <td key={label} className={ui.nowrap}>{cell(row)}</td>)}{rated && <td>{row.score !== null && <LikelyStep score={row.score} />}</td>}
        <td className={ui.nowrap}>{ago(row.last_seen_at, now)}</td><td className={ui.nowrap}>{row.created_at ? date(row.created_at, site.timezone) : <span className={ui.muted}>Unknown</span>}</td>
        <td className={ui.num}>{count(row.activeDays)}</td><td className={ui.num}>{count(row.events)}</td><td className={ui.num}>{count(row.users)}</td><td className={ui.num}>{row.revenue ? money(row.revenue, site.currency) : ""}</td><td className={ui.nowrap}>{row.channel ?? <span className={ui.muted}>{row.firstVisit ? "Unknown" : "No known visit"}</span>}<span className={ui.cellSub}>{[row.country && `${flag(row.country)} ${country(row.country)}`, row.device].filter(Boolean).join(", ")}</span></td>
      </tr>)}
    </Table> : hidden ? <p className={ui.card}>{hidden}</p> : nobody ? <NothingFits site={site} range={range} query={query} path={`/${site.id}/accounts`} filters={filters} of="accounts" none={`No ${nouns} fit.`} silent={silent} />
      : lone ? <EmptyState title={`No ${nouns} match`} description={`${shortId(lone)} is a user who belongs to no ${site.account_noun}.`} action={<LinkButton href={carry(`/${site.id}/visits`, query, { user: lone, range: "all", from: null, to: null }, "time")}>See their visits</LinkButton>} />
      : pays && !q && status === "all" ? <EmptyState title={NOBODY[pays]} description={any ? "Try fewer filters." : pays === "customers" ? "They show up here with their first payment." : "FrondSight knows subscriptions from your payment provider, your server or your database."} />
      : <EmptyState title={`No ${nouns} match`} description={`Try ${q ? "a shorter search, or " : ""}another status${any ? ", or fewer filters" : ""}.`} />}
    <Pager page={page} perPage={50} total={total} />
    {rows.some(row => row.country) && <PlacesCredit by="country" />}
    {rating ? <p className={ui.hint}><strong>Likely to pay.</strong> {rating.text}</p> : can(member.role, "manage") && rows.some(row => row.revenue > 0) && <p className={ui.hint}>FrondSight can tell which {nouns} are likely to pay, by what others did before they paid. <Link className={ui.link} href={carry(`/${site.id}/settings`, query)}>Switch it on in Settings</Link>.</p>}
  </Page>;
}
