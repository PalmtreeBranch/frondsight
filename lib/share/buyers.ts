import { kept } from "../core/kept.ts";
import { sourceReport } from "../query/attribution.ts";
import { boughtIn, BUYERS_BY, doneBefore, isBuyersBy, onlyDates, originsOf, PEAK_FROM, peakOf, takenOf, type Band, type BuyersBy, type Cell, type Origin } from "../query/buyers.ts";
import { ratedOf } from "../query/outcomes.ts";
import type { Range } from "../query/range.ts";
import { visitorsBy, type Comers } from "../query/returning.ts";
import { anew, asked, CROWD, FEWEST, FROM, speak, type Asked } from "./overview.ts";

/** By what a link splits where buyers come from. */
export const sharedBy = ({ shows }: Pick<Asked, "shows">): BuyersBy[] => BUYERS_BY.filter(by => shows.includes("sources") || !FROM.includes(by));
export const byOf = (it: Pick<Asked, "shows">, wanted: unknown): BuyersBy => (isBuyersBy(wanted) && sharedBy(it).includes(wanted) ? wanted : "channel");

/** What buyers have in common, as far as it stands for enough of them. Nothing here says what one of them did or paid. */
export interface SharedBuyers {
  totals: { visitors: number; customers: number; revenue: number };
  /** Those with enough visitors and customers, the most revenue first, and which of them stand out. An amount is null where it, or the total less all of them, would be what one or two paid. */ rows: (Pick<Origin, "value" | "visitors" | "customers" | "paid"> & Record<"revenue" | "share", number | null>)[]; most: string | null; best: Pick<Origin, "value" | "paid"> | null; usual: number | null;
  /** What customers did in the weeks before they paid. `beside` is there where there are enough others. */ did: { label: string; share: number; times: number; beside: { paid: number; others: number; says: 1 | 0 | -1 } | null }[]; /** Over how many first hours both were compared. */ hours: number | null;
  /** How many first payments came in each part of the week, or on each day when nobody knows the time. Null where it were one or two. */ week: (number | null)[][]; /** Whether a row stands for a whole day. */ whole: boolean; dates: boolean; peak: { day: number; block: number } | null; payments: number;
  /** How long they took. Null when the first visit of too few is known. */ took: { known: number; days: number; visits: number; byDays: Band[]; byVisits: Band[] } | null;
  back: Comers;
}
const sum = (row: Cell[]) => row.reduce((all, cell) => all + cell.payments, 0), enough = (bands: Band[]) => bands.filter(({ customers }) => customers >= FEWEST);
export const sharedBuyers = (it: Asked, range: Range, by: BuyersBy): Promise<SharedBuyers> => kept(it.site.id, asked("share buyers", it, range, {}, by), 60, async () => {
  anew(it);
  const { site } = it, [report, bought, dates, back, part] = await Promise.all([sourceReport(site, range, { by, filters: {}, payers: true }), boughtIn(site, range), onlyDates(site, range), visitorsBy(site, range), ratedOf(site, range, {})]);
  const { rows: before, compared } = await doneBefore(site, range, bought.buyers), { rows, most, best, usual } = originsOf(report, "revenue", part?.totals.customers), { visitors, customers, revenue } = report.totals, taken = takenOf(bought.buyers);
  const amounts = speak([...report.payers!.by].map(([value, who]) => [value, who.size]), report.payers!.all.size);
  const told = (n: number) => (n && n < FEWEST ? null : n), payments = bought.first.reduce((all, row) => all + sum(row), 0);
  // Where most of them came alone in their four hours, whole days say more.
  const parts = bought.first.map(row => row.map(cell => told(cell.payments))), whole = dates || parts.flat().reduce<number>((all, n) => all + (n ?? 0), 0) * 2 < payments;
  return {
    totals: { visitors, customers, revenue }, most: most?.value ?? null, best: best && { value: best.value, paid: best.paid }, usual,
    rows: rows.map(({ value, visitors, customers, paid, revenue, share }) => ({ value, visitors, customers, paid, ...(amounts.has(value) ? { revenue, share } : { revenue: null, share: null }) })),
    did: before.filter(row => row.customers >= FEWEST).map(({ label, share, times, beside }) => ({ label, share, times, beside })), hours: compared?.hours ?? null,
    week: whole ? bought.first.map(row => [told(sum(row))]) : parts, whole, dates, payments, peak: whole || payments < PEAK_FROM ? null : peakOf(bought.first),
    took: taken.known < CROWD ? null : { known: taken.known, days: taken.days!, visits: taken.visits!, byDays: enough(taken.byDays), byVisits: enough(taken.byVisits) }, back: back.totals,
  };
});
