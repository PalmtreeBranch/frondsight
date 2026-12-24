import { LikelyStep } from "@/components/app/likely";
import { can } from "@/lib/auth/roles.ts";
import { ratingOf } from "@/lib/insights/shown.ts";
import type { Metadata } from "next";
import Link from "next/link";
import { Building03Icon } from "@hugeicons/core-free-icons";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { Icon } from "@/components/arc/lib/icons";
import { QuerySelect, QueryTabs } from "@/components/app/controls";
import { FilterBar, FilterButton } from "@/components/app/filter-bar";
import { LinkButton } from "@/components/app/link-button";
import { NothingFits } from "@/components/app/nothing-fits";
import { Pager } from "@/components/app/pager";
import { SearchBox } from "@/components/app/search-box";
import { cx, Download, Page, Table, ui } from "@/components/app/ui";
import { UnknownAccounts } from "@/components/app/unknown-accounts";
import { Named } from "@/components/app/use-view";
import { plural } from "@/lib/core/sites.ts";
import { ago, count, date, money } from "@/lib/format.ts";
import { carry, withQuery } from "@/lib/href.ts";
import { accountName } from "@/lib/names.ts";
import { narrowed, openPage, text, type Search } from "@/lib/page.ts";
import { accountCounts, listAccounts, silentAccounts, type AccountSort, type AccountStatus } from "@/lib/query/accounts.ts";
import { notSingly } from "@/lib/query/singly.ts";
import { newIn } from "@/lib/query/newcomers.ts";
import { asLeft } from "@/lib/remember.ts";
import { Newcomers } from "./newcomers";

export const metadata: Metadata = { title: "Accounts" };
const STATUSES: { value: AccountStatus; label: string }[] = [{ value: "all", label: "All" }, { value: "active", label: "Active" }, { value: "quiet", label: "Quiet" }, { value: "inactive", label: "Gone" }, { value: "excluded", label: "Excluded" }];
const SORTS: { value: AccountSort; label: string }[] = [{ value: "last_seen", label: "Last seen" }, { value: "created", label: "Newest" }, { value: "events", label: "Most events" }, { value: "revenue", label: "Most revenue" }], LIKELY: { value: AccountSort; label: string } = { value: "likely", label: "Most likely to pay" };
const EXPLAIN: Record<AccountStatus, string> = { all: "", active: "Seen in the last 7 days.", quiet: "Seen in the last 30 days, but not in the last 7.", inactive: "Not seen for 30 days or more.", excluded: "Left out of every report, such as demos and your own team." };

export default async function Accounts({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const opened = await openPage(params, searchParams), { site, member, range, query } = opened, now = Date.now(), nouns = plural(site.account_noun), Nouns = nouns.charAt(0).toUpperCase() + nouns.slice(1), asked = newIn(query);
  if (asked) return <Newcomers opened={opened} asked={asked} />;
  asLeft(opened, "accounts");
  const { sort: left } = range.added, rating = await ratingOf(site), known = !!rating?.known, sorts = known ? [...SORTS, LIKELY] : SORTS;
  const status = STATUSES.find(item => item.value === text(query.status))?.value ?? "all", sort = sorts.find(item => item.value === text(query.sort))?.value ?? "last_seen", page = Math.min(10_000, Math.max(1, Math.floor(Number(text(query.p))) || 1)), q = text(query.q) ?? "";
  const { filters, bar, any } = await narrowed(site, member, query, "accounts"), hidden = notSingly(filters);
  const [counts, { rows, total }, silent] = await Promise.all([accountCounts(site, filters), hidden ? { rows: [], total: 0 } : listAccounts(site, { status, sort, page, search: q, filters }), silentAccounts(site, filters)]), nobody = any && !counts.all && !counts.excluded;
  if (!any && !counts.all && !counts.excluded) return <Page title={Nouns}><EmptyState icon={<Icon icon={Building03Icon} size={20} />} title={`No ${nouns} yet`} description={`They come from your database, from identify on the page, or from events your server sends with an account id.`} action={<LinkButton href={carry(`/${site.id}/settings`, query, { tab: "database" })}>Connect a database</LinkButton>} /></Page>;
  return <Page title={Nouns} lead={EXPLAIN[status] || undefined} actions={<>{!hidden && !nobody && <Download href={withQuery(`/api/app/${site.id}/export`, query, { report: "accounts", p: null })} />}<FilterButton {...bar} /></>}>
    {/* The order that somebody left stands in the address as well. There is no period to choose here, so nothing else does. */}
    <Named added={left ? { sort: left } : {}} />
    <FilterBar {...bar} />
    <UnknownAccounts silent={silent} noun={site.account_noun} empty={nobody && !hidden} />
    {!nobody && <div className={cx(ui.row, ui.between)}>
      <QueryTabs name="status" label="Status" fallback="all" value={status} options={STATUSES.map(item => ({ value: item.value, label: `${item.label} ${count(counts[item.value])}` }))} />
      <div className={ui.row} style={{ alignItems: "end" }}><SearchBox label={`Search ${nouns}`} placeholder="Id, plan or channel" /><div style={{ minWidth: 160 }}><QuerySelect name="sort" label="Sort by" fallback="last_seen" value={sort} options={sorts} keep={{ sorts: "accounts" }} /></div></div>
    </div>}
    {rows.length ? <Table label={Nouns} head={[{ label: site.account_noun.charAt(0).toUpperCase() + site.account_noun.slice(1) }, ...(known ? [{ label: "Likely to pay" }] : []), { label: "Last seen" }, { label: "Created" }, { label: "Active days, 30 days", num: true }, { label: "Events, 30 days", num: true }, { label: "Users", num: true }, { label: "Revenue", num: true }, { label: "Channel" }]}>
      {rows.map(row => <tr key={row.id}>
        <td><Link className={ui.rowLink} href={carry(`/${site.id}/accounts/${encodeURIComponent(row.id)}`, query)}>{accountName(site, row.id, row.props)}</Link></td>{known && <td>{row.score !== null && <LikelyStep score={row.score} />}</td>}
        <td className={ui.nowrap}>{ago(row.last_seen_at, now)}</td><td className={ui.nowrap}>{row.created_at ? date(row.created_at, site.timezone) : <span className={ui.muted}>Unknown</span>}</td>
        <td className={ui.num}>{count(row.activeDays)}</td><td className={ui.num}>{count(row.events)}</td><td className={ui.num}>{count(row.users)}</td><td className={ui.num}>{row.revenue ? money(row.revenue, site.currency) : ""}</td><td>{row.channel ?? <span className={ui.muted}>{row.visited ? "Unknown" : "No known visit"}</span>}</td>
      </tr>)}
    </Table> : hidden ? <p className={ui.card}>{hidden}</p> : nobody ? <NothingFits site={site} range={range} query={query} path={`/${site.id}/accounts`} filters={filters} of="accounts" none={`No ${nouns} fit.`} silent={silent} />
      : <EmptyState title={`No ${nouns} match`} description={`Try ${q ? "a shorter search, or " : ""}another status${any ? ", or fewer filters" : ""}.`} />}
    <Pager page={page} perPage={50} total={total} />
    {rating ? <p className={ui.hint}><strong>Likely to pay.</strong> {rating.text}</p> : can(member.role, "manage") && rows.some(row => row.revenue > 0) && <p className={ui.hint}>FrondSight can tell which {nouns} are likely to pay, by what others did before they paid. <Link className={ui.link} href={carry(`/${site.id}/settings`, query)}>Switch it on in Settings</Link>.</p>}
  </Page>;
}
