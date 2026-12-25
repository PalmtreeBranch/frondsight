import type { Site } from "../core/sites.ts";
import { accountName } from "../names.ts";
import { sourceReport } from "../query/attribution.ts";
import { boughtIn, BUYERS_BY, doneBefore, ENOUGH, isBuyersBy, likelyNext, onlyDates, originsOf, PEAK_FROM, peakOf, takenOf, type Cell, type Origin } from "../query/buyers.ts";
import { alsoFor, type Filters } from "../query/filters.ts";
import { ratedOf } from "../query/outcomes.ts";
import { slotsOf, type Range } from "../query/range.ts";
import { visitorsBy } from "../query/returning.ts";
import { notSingly } from "../query/singly.ts";
import { whom } from "../query/whom.ts";
import type { Viewer } from "../share/view.ts";

/** What people who pay have in common, for programs and assistants: the parts of the page Buyers, with the same numbers. */
export const BUYER_PARTS = ["where", "before", "when", "time", "back", "likely"] as const;
type PartName = (typeof BUYER_PARTS)[number];
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"], hours = (block: number) => `${String(block * 4).padStart(2, "0")}:00-${String(block * 4 + 4).padStart(2, "0")}:00`;

export async function buyersAnswer(site: Site, range: Range, viewer: Viewer, filters: Filters, asked: { by?: unknown; parts?: unknown }) {
  // In an address it is one text with commas, and some programs send it as JSON.
  const by = asked.by || "channel", named: unknown[] = Array.isArray(asked.parts) ? asked.parts : String(asked.parts ?? "").replace(/[[\]"]/g, "").split(",").map(part => part.trim()).filter(Boolean), parts: readonly unknown[] = named.length ? named : BUYER_PARTS;
  if (!isBuyersBy(by)) throw new Error(`by must be one of ${BUYERS_BY.join(", ")}.`);
  const wrong = parts.find(part => !BUYER_PARTS.includes(part as PartName));
  if (wrong !== undefined) throw new Error(`parts can hold ${BUYER_PARTS.join(", ")}, and not ${String(wrong).slice(0, 40)}.`);
  const has = (...names: PartName[]) => names.some(name => parts.includes(name)), own = alsoFor("accounts", viewer, filters), [left] = own.left;
  const theirs = has("before", "likely") && !left ? await whom(site, viewer, own.filters) : null, listed = notSingly(filters);
  const [report, bought, dates, back, likely, part] = await Promise.all([
    sourceReport(site, range, { by, filters }), has("before", "when", "time") ? boughtIn(site, range, filters) : null, has("when") && onlyDates(site, range),
    has("back") ? visitorsBy(site, range, filters) : null, has("likely") && theirs && !listed ? likelyNext(site, theirs) : null, has("where") ? ratedOf(site, range, { filters }) : null,
  ]), before = bought && has("before") ? await doneBefore(site, range, bought.buyers, theirs) : null;
  const { visitors, customers, payments, revenue } = report.totals, share = (value: number | null) => (value === null ? null : Math.round(value * 10_000) / 100), out: Record<string, unknown> = {};
  if (has("where")) {
    const { rows, few, most, best, usual, untold } = originsOf(report, "revenue", part?.totals.customers), said = ({ value, visitors, customers, revenue, paid, share: part, perVisitor }: Origin) => ({ value, visitors, customers, percentPaid: share(paid), revenue, percentOfRevenue: share(part), revenuePerVisitor: perVisitor });
    out.where = { by, percentPaidOfAll: share(usual), ...(part ? { ratesSince: part.since } : {}), mostRevenue: most?.value ?? null, largestSharePaid: best?.value ?? null, rows: rows.slice(0, 50).map(said), tooFewToTell: few.slice(0, 50).map(said), withoutKnownVisit: untold };
  }
  if (before) out.before = { customers: before.customers, compared: before.compared && { paidLater: before.compared.paid, others: before.compared.others, firstHours: before.compared.hours, enough: !before.compared.thin }, rows: before.rows.map(({ label, share: part, customers, times, revenue, beside }) => ({ what: label, customers, percentOfCustomers: share(part), timesEach: times, revenue, besideOthers: beside && { percentOfThosePaidLater: share(beside.paid), percentOfOthers: share(beside.others), says: beside.says > 0 ? "more often" : beside.says < 0 ? "less often" : "no difference" } })) };
  if (bought && has("when")) {
    const cells = (week: Cell[][]) => week.map((row, day) => ({ weekday: WEEKDAYS[day], ...(dates ? { payments: row.reduce((sum, cell) => sum + cell.payments, 0), revenue: row.reduce((sum, cell) => sum + cell.revenue, 0) } : { hours: Object.fromEntries(row.map((cell, block) => [hours(block), cell])) }) })), peak = dates ? null : peakOf(bought.first);
    out.when = { timezone: site.timezone, onlyDates: dates, firstPayments: cells(bought.first), allPayments: cells(bought.all), peakOfFirstPayments: peak && { weekday: WEEKDAYS[peak.day], hours: hours(peak.block) }, peakNeeds: PEAK_FROM };
  }
  if (bought && has("time")) { const { days, visits, known, customers, atOnce, byDays, byVisits } = takenOf(bought.buyers); out.time = { customers, firstVisitKnown: known, usualDays: days, usualVisits: visits, paidOnFirstVisit: atOnce, byDays, byVisits }; }
  if (back) {
    const { totals, points, pages } = back, known = totals.new + totals.returning, slots = slotsOf(range, site.timezone);
    out.back = { ...totals, percentReturning: known ? share(totals.returning / known) : null, percentKnown: known ? share(known / (known + totals.unknown)) : null, pagesPerNew: totals.new ? pages.new / totals.new : null, pagesPerReturning: totals.returning ? pages.returning / totals.returning : null, points: points.map((point, i) => ({ at: slots[i].at, ...point })) };
  }
  if (has("likely")) out.likely = left || listed ? { accounts: [], why: left?.why ?? listed } : likely ? { accounts: likely.rows.map(({ id, props, score, name, signs, couldBring, last }) => ({ id, name: accountName(site, id, props), likely: score, step: name, signs: signs.map(({ text }) => text), couldBring, lastSeen: last })), why: likely.text } : { accounts: [], why: "Switched off in Settings." };
  return { visitors, customers, payments, revenue, enough: visitors >= ENOUGH.visitors && payments >= ENOUGH.payments, needs: ENOUGH, ...out, empty: !visitors && !customers && !payments };
}
