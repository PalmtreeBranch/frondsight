import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { FootprintsIcon } from "@hugeicons/core-free-icons";
import { RangePicker } from "@/components/app/controls";
import { Face } from "@/components/app/face";
import { FindId } from "@/components/app/find-id";
import { FilterBar, FilterButton } from "@/components/app/filter-bar";
import { ChanceOf } from "@/components/app/likely";
import { LinkButton } from "@/components/app/link-button";
import { NothingFits } from "@/components/app/nothing-fits";
import { Page, Table, ui } from "@/components/app/ui";
import { Badge } from "@/components/arc/badge/badge";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { PlacesCredit } from "@/components/app/places-credit";
import { Icon } from "@/components/arc/lib/icons";
import { VisitsSince } from "@/components/app/visits-since";
import { can } from "@/lib/auth/roles.ts";
import { date, dateTime, duration, flag, money, several } from "@/lib/format.ts";
import { carry, withQuery } from "@/lib/href.ts";
import { shortId } from "@/lib/names.ts";
import { narrowed, openPage, rangeProps, text, type Search } from "@/lib/page.ts";
import { TOO_FEW } from "@/lib/places/show.ts";
import { aboutOne, findId, lengthOf, listVisits, toIt } from "@/lib/query/visits.ts";

export const metadata: Metadata = { title: "Visits" };
export default async function Visits({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { site, member, range, query } = await openPage(params, searchParams), path = `/${site.id}/visits`, now = Date.now(), after = text(query.after), account = text(query.account), user = text(query.user), visitor = text(query.visitor), find = text(query.find)?.trim(), whose = account ?? user ?? visitor;
  const { filters, bar, viewer, any } = await narrowed(site, member, query, "single"), found = find ? await findId(site, viewer, find) : null;
  if (found) redirect("visit" in found ? carry(`${path}/${found.visit}`, query, {}, "time") : carry(path, query, { ...found, range: "all", from: null, to: null }, "time"));
  const { visits, few, next, until } = await listVisits(site, viewer, range, filters, { after, account, user, visitor }), icon = <Icon icon={FootprintsIcon} size={20} />;
  if (!visits) return <Page title="Visits"><EmptyState icon={icon} title="Visits are not shown one by one here" description={can(member.role, "manage") ? "Somebody switched that off for this site. You can switch it on again in Settings." : "An editor or an admin of this site can switch that on in Settings."} action={can(member.role, "manage") ? <LinkButton href={carry(`/${site.id}/settings`, query)}>Open Settings</LinkButton> : undefined} /></Page>;
  const paid = visits.some(visit => visit.paid), likely = visits.some(visit => visit.chance), did = visits.some(visit => visit.did.length), one = aboutOne(filters), name = account ? visits[0]?.account?.name ?? account : user ? shortId(user) : visits[0]?.name ?? "one browser";
  return <Page title="Visits" lead="Names are made up here. A visitor gets another one every day, unless they signed in or agreed to be recognised." actions={<><FilterButton {...bar} /><RangePicker {...rangeProps(range, site.timezone)} /></>}>
    <FilterBar {...bar} />
    <VisitsSince site={site} range={range} />
    <FindId failed={find ? "Nothing is stored under this id. A made-up name cannot be found, because it is stored nowhere." : undefined} first={find ?? ""} />
    {whose && <p className={ui.hint}>Only visits of {name}. <Link className={ui.link} href={withQuery(path, query, { account: null, user: null, visitor: null, after: null })}>Show everybody</Link></p>}
    {visits.length ? <Table label="Visits" head={[{ label: "Visitor" }, { label: "Came from" }, { label: "Pages" }, ...(did ? [{ label: "What happened" }] : []), ...(one ? [{ label: "Time to it", num: true }, { label: "Done at" }] : []), { label: "Length", num: true }, ...(paid ? [{ label: "Has paid", num: true }] : []), ...(likely ? [{ label: "Likely to pay" }] : []), { label: "Started" }]}>
      {visits.map(visit => { const length = lengthOf(visit, now); return <tr key={visit.id}>
        <td><span className={ui.row} style={{ gap: 10, flexWrap: "nowrap" }}><Face look={visit.look} size={28} /><span className={ui.itemText}><Link className={ui.rowLink} href={carry(`${path}/${visit.id}`, query)}>{visit.account?.name ?? visit.name}</Link><span className={ui.cellSub}>{visit.country && flag(visit.country)} {[visit.place, visit.device, visit.user && (account || !visit.account) && visit.user !== visit.account?.id && shortId(visit.user)].filter(Boolean).join(", ")}</span></span></span></td>
        <td>{visit.source ?? visit.channel}<div className={ui.cellSub}>{[visit.source && visit.channel, visit.campaign].filter(Boolean).join(", ")}</div></td>
        <td className={ui.breakAll} style={{ minWidth: 150 }}>{visit.entry ?? "No page"}<div className={ui.cellSub}>{visit.pages > 1 ? `${visit.page !== visit.entry ? `to ${visit.page}, ` : ""}${several(visit.pages, "page")}` : ""}</div></td>
        {did && <td>{visit.did.join(", ")}{visit.more > 0 && <span className={ui.muted}> and {visit.more} more</span>}</td>}
        {one && <><td className={ui.num}>{toIt(visit)}</td><td className={ui.nowrap}>{visit.doneAt && dateTime(visit.doneAt, site.timezone)}</td></>}
        <td className={ui.num}>{length === null ? <Badge tone="success">Here now</Badge> : duration(length)}</td>{paid && <td className={ui.num}>{visit.paid ? money(visit.paid, site.currency) : ""}</td>}{likely && <td>{visit.chance && <ChanceOf chance={visit.chance} currency={site.currency} />}</td>}
        <td className={ui.nowrap}>{dateTime(visit.since, site.timezone)}</td>
      </tr>; })}
    </Table> : any && !few && !until && !after && !whose ? <NothingFits site={site} range={range} query={query} path={path} filters={filters} none="No visits in this period." /> : <EmptyState icon={icon} title={few ? TOO_FEW : until ? "Nothing found yet" : after ? "No older visits" : range.key === "all" ? "No visits yet" : "No visits in this period"} description={few ? "Choose the country, or a larger place. The overview shows sums for this one." : until ? "None of the visits looked at so far fits." : range.key === "all" ? (any ? "Try fewer filters." : "They show up here as soon as somebody comes.") : any ? "Choose a longer period, or fewer filters." : "Choose a longer period."} action={few ? <LinkButton href={carry(`/${site.id}`, query)}>Open the overview</LinkButton> : undefined} />}
    {(next || after) && <div className={ui.row}>{next && <LinkButton variant="secondary" href={withQuery(path, query, { after: next })}>{until ? "Look further back" : "Older visits"}</LinkButton>}{after && <LinkButton variant="secondary" href={withQuery(path, query, { after: null })}>Back to the latest</LinkButton>}{until && <span className={ui.hint}>Looked back to {date(until, site.timezone)}.</span>}</div>}
    {likely && <p className={ui.hint}>Open a visit to see what “Likely to pay” goes by. What somebody could bring is for one year, and an average.</p>}
    {visits.length > 0 && <PlacesCredit />}
  </Page>;
}
