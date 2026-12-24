import { days, HOURS, hundred, outOf, Says, Week, WEEKDAYS } from "@/app/[site]/buyers/parts";
import { QueryTabs } from "@/components/app/controls";
import { PlacesCredit } from "@/components/app/places-credit";
import { SourceName } from "@/components/app/source-name";
import { Bars, cx, Section, Stat, Stats, Table, ui } from "@/components/app/ui";
import type { Site } from "@/lib/core/sites.ts";
import { count, money, part, percent, several, span } from "@/lib/format.ts";
import { valueLabel } from "@/lib/labels.ts";
import { SOURCE_BY } from "@/lib/query/attribution.ts";
import { PEAK_FROM, type BuyersBy } from "@/lib/query/buyers.ts";
import type { SharedBuyers } from "@/lib/share/buyers.ts";
import { CROWD, FEWEST } from "@/lib/share/overview.ts";

const Nothing = ({ children }: { children: string }) => <p className={cx(ui.card, ui.hint)}>{children}</p>;
/** The page Buyers for whoever has a link: the same sums without a way into the app, and nothing that stands for one or two customers. */
export function Buyers({ site, shown, by, splits }: { site: Site; shown: SharedBuyers; by: BuyersBy; splits: BuyersBy[] }) {
  const { totals, rows, most, best, usual, did, hours, week, whole, dates, payments, peak, took, back } = shown, write = (value: number) => money(value, site.currency), called = (value: string) => valueLabel(by, value);
  const clear = did.filter(row => row.beside?.says === 1).sort((a, b) => b.beside!.paid - b.beside!.others - (a.beside!.paid - a.beside!.others))[0], known = back.new + back.returning, all = known + back.unknown, beside = did.some(row => row.beside);
  return <>
    <Stats>
      <Stat label="Visitors" value={count(totals.visitors)} />
      <Stat label="New customers" value={part(totals.customers)} note={totals.visitors && totals.customers <= totals.visitors ? `${percent(totals.customers / totals.visitors, 1)} of visitors` : undefined} />
      <Stat label="Revenue" value={write(Math.round(totals.revenue))} />
      {totals.visitors > 0 && <Stat label="Per visitor" value={write(Math.round((totals.revenue / totals.visitors) * 100) / 100)} />}
    </Stats>
    <Section title="Where they come from" hint="Of the visitors in this period, who paid for the first time. The credit goes to the first visit.">
      <div className={ui.tableScroll}><QueryTabs name="by" label="Split by" fallback="channel" value={by} options={splits.map(value => ({ value, label: SOURCE_BY[value].label }))} /></div>
      {rows.length ? <>
        {(most || best) && <Says>{most && `Most money came from ${called(most)}.`}{best && usual !== null && ` The largest share paid among visitors from ${called(best.value)}: ${percent(best.paid!, 1)}, against ${percent(usual, 1)} of all.`}</Says>}
        <Table label="Where buyers come from" names head={[{ label: SOURCE_BY[by].label }, { label: "Visitors", num: true }, { label: "Customers", num: true }, { label: "Paid", num: true }, { label: "Revenue", num: true }, { label: "Share of revenue", num: true }]}>
          {rows.slice(0, 10).map(row => <tr key={row.value}><td><SourceName by={by} value={row.value} /></td><td className={ui.num}>{count(row.visitors)}</td><td className={ui.num}>{part(row.customers)}</td><td className={ui.num}>{row.paid === null ? "" : percent(row.paid, 1)}</td><td className={ui.num}>{row.revenue === null ? "" : write(Math.round(row.revenue))}</td><td className={ui.num}>{row.share === null ? "" : percent(row.share)}</td></tr>)}
        </Table>
        <p className={ui.hint}>What brought fewer than 30 visitors or {FEWEST} customers is left out.{rows.some(({ revenue }) => revenue === null) && " An amount is missing where it would tell, together with the total, what one or two customers paid."}</p><PlacesCredit by={by} />
      </> : <Nothing>{`Nothing here brought 30 visitors and ${FEWEST} customers in this period.`}</Nothing>}
    </Section>
    <Section title="What they did before" hint="In the 90 days before their first payment.">
      {did.length ? <>
        {clear && <Says>“{clear.label}” goes together with paying the most.</Says>}
        <Table label="What customers did before they paid" names head={[{ label: "What" }, { label: "Of those who paid", num: true }, { label: "How often", num: true }, ...(beside ? [{ label: "Paid later", num: true }, { label: "Others", num: true }] : [])]}>
          {did.map(row => <tr key={row.label}><td>{row.label}</td><td className={ui.num}>{percent(row.share)}</td><td className={ui.num}>{part(row.times)} {part(row.times) === "1" ? "time" : "times"}</td>{beside && <><td className={ui.num}>{row.beside ? `${hundred(row.beside.paid)} of 100` : ""}</td><td className={ui.num}>{row.beside ? `${hundred(row.beside.others)} of 100` : ""}</td></>}</tr>)}
        </Table>
        {beside && hours !== null && <p className={ui.hint}>The last two say how many did it in their first {span(Math.max(1, Math.round(hours)))}, of those who paid later and of those who did not. It shows what goes together, never why.</p>}
      </> : <Nothing>{`Nothing that ${FEWEST} customers did is known.`}</Nothing>}
    </Section>
    <Section title="When they pay" hint={`First payments, by the clock of the site, ${site.timezone.replace(/_/g, " ")}.`}>
      {payments < PEAK_FROM ? <Nothing>{`From ${PEAK_FROM} first payments on, this says when most of them come.`}</Nothing> : <>
        {peak && <Says>Most pay on {WEEKDAYS[peak.day]}s between {HOURS[peak.block].join(" and ")}.</Says>}
        <div className={ui.card}><Week dates={whole} rows={week.map(row => row.map(value => ({ value: value ?? 0, text: value ? count(value) : "", says: value ? several(value, "payment") : `Fewer than ${FEWEST} payments` })))} /></div>
        <p className={ui.hint}>A field without a number stands for fewer than {FEWEST}.{dates && " These payments come without a time of day, so only the weekdays stand here."}</p>
      </>}
    </Section>
    <Section title="How long they take" hint="From the first visit that is known to the first payment.">
      {took ? <>
        <Says>Half of them pay {days(took.days)}, and within {several(Math.ceil(took.visits), "visit")}.</Says>
        <div className={ui.columns}>{([["Days to the first payment", took.byDays], ["Visits to the first payment", took.byVisits]] as const).map(([title, bands]) => <section key={title} className={cx(ui.card, ui.stack)} aria-label={title}><h3 className={ui.cardTitle}>{title}</h3>{bands.length ? <Bars rows={bands.map(({ label, customers }) => ({ label, value: customers }))} /> : <p className={ui.hint}>Too few to tell.</p>}</section>)}</div>
        <p className={ui.hint}>Known of {several(took.known, "customer")}. What fewer than {FEWEST} have in common is left out.</p>
      </> : <Nothing>{`From ${CROWD} customers on whose first visit is known, this says how long they take.`}</Nothing>}
    </Section>
    <Section title="Who comes back" hint="All visitors of this period, and whether they had been here before.">
      {known ? <><Says>{back.returning >= FEWEST ? `${outOf(back.returning, known)} had been here before.` : "Hardly anybody had been here before."} That is known of {percent(known / all)} of visitors.</Says>
        <Stats><Stat label="New" value={count(back.new)} /><Stat label="Returning" value={count(back.returning)} /><Stat label="Not known" value={count(back.unknown)} /></Stats></> : <Nothing>{all ? "Without consent everybody is new on the next day, so nobody can say who comes back." : "No visitors in this period."}</Nothing>}
    </Section>
  </>;
}
