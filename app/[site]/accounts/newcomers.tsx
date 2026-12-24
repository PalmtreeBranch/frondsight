import Link from "next/link";
import { QuerySelect, QueryTabs, RangePicker } from "@/components/app/controls";
import { FilterBar, FilterButton } from "@/components/app/filter-bar";
import { NothingFits } from "@/components/app/nothing-fits";
import { Pager } from "@/components/app/pager";
import { PlacesCredit } from "@/components/app/places-credit";
import { cx, Download, Page, Table, ui } from "@/components/app/ui";
import { sql } from "@/lib/core/db.ts";
import { plural } from "@/lib/core/sites.ts";
import { ago, count, date, money, part, percent } from "@/lib/format.ts";
import { carry, withQuery } from "@/lib/href.ts";
import { valueLabel } from "@/lib/labels.ts";
import { accountName, shortId } from "@/lib/names.ts";
import { narrowed, pageNumber, rangeProps, type Opened } from "@/lib/page.ts";
import { MODELS } from "@/lib/query/attribution-math.ts";
import { SOURCE_BY, type Seen } from "@/lib/query/attribution.ts";
import { asksVisit } from "@/lib/query/filters.ts";
import { newcomers, newRows, type NewQuestion } from "@/lib/query/newcomers.ts";
import { notSingly } from "@/lib/query/singly.ts";

const PER_PAGE = 50, CREDIT = Object.entries(MODELS).map(([value, { label }]) => ({ value, label }));
/** Of whom only some are shown, by how much is known of the way they took. */
const SEEN: Record<Seen, string> = { visit: "came from somewhere we can name", direct: "came directly", told: "have no visit, but said where they came from", never: "were never seen on the website" };
const list = new Intl.ListFormat("en-GB", { type: "disjunction" });

/** The accounts behind one number of the reports about sources, with the same period, filters and credit: /<site>/accounts?new=paid. */
export async function Newcomers({ opened: { site, member, range, query }, asked }: { opened: Opened; asked: NewQuestion }) {
  const { what, seen, row } = asked, { filters, bar, any } = await narrowed(site, member, query, "money"), hidden = notSingly(filters), path = `/${site.id}/accounts`, page = pageNumber(query.p), now = Date.now(), nouns = plural(site.account_noun), paid = what === "paid";
  const { people, sum, truncated } = hidden ? { people: [], sum: 0, truncated: false } : await newcomers(site, range, asked, filters), [rows, names] = await Promise.all([newRows(site, people.slice((page - 1) * PER_PAGE, page * PER_PAGE)), row?.by === "link" ? sql<{ id: string; name: string }>("select id, name from frondsight.links where site_id = $1", [site.id]) : []]);
  const shared = people.some(one => one.part < .995), limited = !!seen || !!row, only = seen ? `Only those who ${list.format(seen.map(one => SEEN[one]))}.` : row ? `Only what the report by ${SOURCE_BY[row.by].label.toLowerCase()} counts under “${valueLabel(row.by, row.value, Object.fromEntries(names.map(({ id, name }) => [id, name])))}”.` : "";
  return <Page title={paid ? `New paying ${nouns}` : `New ${nouns}`} lead={paid ? "Everybody who paid for the first time in this period, the latest first." : "Everybody who signed up in this period, the latest first."} back={{ href: carry(path, query), label: `All ${nouns}` }}
    actions={<>{people.length > 0 && <Download href={withQuery(`/api/app/${site.id}/export`, query, { report: "newcomers", p: null })} />}<FilterButton {...bar} /><RangePicker {...rangeProps(range, site.timezone)} /></>}>
    <FilterBar {...bar} />
    <div className={cx(ui.row, ui.between)}>
      <QueryTabs name="new" label="Which" fallback="" value={what} options={[{ value: "signed_up", label: "Signed up" }, { value: "paid", label: "Paid for the first time" }]} />
      {(asksVisit(filters) || row) && <div style={{ minWidth: 200 }}><QuerySelect name="credit" label="Give the credit to" fallback="first" value={asked.model} options={CREDIT} /></div>}
    </div>
    {limited && <p className={ui.breakAll}>{only} <Link className={ui.link} href={withQuery(path, query, { seen: null, by: null, row: null, p: null })}>Show all of them</Link></p>}
    {row && <PlacesCredit by={row.by} />}
    {hidden ? <p className={ui.card}>{hidden}</p> : !rows.length ? (any && !limited ? <NothingFits site={site} range={range} query={query} path={path} filters={filters} none={paid ? "Nobody paid for the first time in this period." : "Nobody signed up in this period."} /> : <p className={ui.card}>{people.length ? "There is nothing on this page." : limited ? "There is nobody like that in this period." : paid ? "Nobody paid for the first time in this period." : "Nobody signed up in this period."}</p>)
      : <Table label={paid ? `New paying ${nouns}` : `New ${nouns}`} head={[{ label: site.account_noun.charAt(0).toUpperCase() + site.account_noun.slice(1) }, { label: paid ? "Paid first" : "Signed up" }, ...(shared ? [{ label: "Counts for", num: true }] : []), { label: "Last seen" }, { label: "Revenue", num: true }, { label: "Channel" }]}>
        {rows.map(one => <tr key={one.account ?? `user ${one.user}`}>
          <td>{one.account !== null ? <Link className={ui.rowLink} href={carry(`${path}/${encodeURIComponent(one.account)}`, query)}>{accountName(site, one.account, one.known?.props)}</Link> : <span>{shortId(one.user!)}<span className={ui.cellSub}>Paid without {/^[aeiou]/i.test(site.account_noun) ? "an" : "a"} {site.account_noun}</span></span>}</td>
          <td className={ui.nowrap}>{date(new Date(one.at), site.timezone)}</td>{shared && <td className={ui.num}>{percent(one.part)}</td>}
          <td className={ui.nowrap}>{one.known ? ago(one.known.last_seen_at, now) : ""}</td><td className={ui.num}>{one.revenue ? money(one.revenue, site.currency) : ""}</td><td className={ui.nowrap}>{one.channel ?? <span className={ui.muted}>{one.known?.firstVisit ? "Unknown" : "No known visit"}</span>}</td>
        </tr>)}
      </Table>}
    {shared && <p className={ui.hint}>These {count(people.length)} count as {part(sum)}. When several visits led to one of them, only the visits that fit have a share in it.</p>}
    {truncated && <p className={ui.hint}>This period has more {nouns} than one report can follow, so the latest 50,000 are counted. Choose a shorter period for exact numbers.</p>}
    <Pager page={page} perPage={PER_PAGE} total={people.length} />
  </Page>;
}
