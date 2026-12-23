import { type Site } from "../core/sites.ts";
import { count, money } from "../format.ts";
import { valueLabel } from "../labels.ts";
import { ask } from "../query/ask.ts";
import { NONE, notExcluded } from "../query/filters.ts";
import { UNKNOWN } from "../query/attribution-math.ts";
import type { FunnelResult } from "../query/funnels.ts";
import type { ListRow, Outcomes } from "../query/outcomes.ts";
import type { Range } from "../query/range.ts";
import type { WebOverview } from "../query/web.ts";

/** What the summary of a period knows already. */
export interface Known {
  site: Site; range: Range; /** "the week before". */ earlier: string; web: WebOverview; came: Outcomes; lists: Map<string, ListRow[]>;
  /** The first funnel, and how it stood a period earlier. */ funnel?: { id: string; now: FunnelResult; before: FunnelResult };
  /** What the site counts as a success of a visit. */ wanted: "signups" | "customers" | null;
}
/** One sentence or two, and the page where somebody sees more. `query` narrows that page to the same days. */
export interface Advice { text: string; path: string; query?: Record<string, string> }

/** Fewer people than this can be chance. */
const ENOUGH = 20, MORE = 5, LANDED = 100, NEW = 3;

/** The scripts can fall out of a page without anybody noticing. Two empty days at the end of a week, or three at the end of a month, when the same days had visitors before. */
function silent({ web: { series, previousSeries }, range }: Known): Advice | null {
  if (range.bucket !== "day") return null;
  const seen = series.findLastIndex(day => day.visitors > 0), empty = series.length - 1 - seen, first = series[seen + 1];
  const usual = previousSeries.slice(-empty).reduce((sum, day) => sum + day.visitors, 0);
  if (!first || empty < (range.months ? 3 : 2) || usual < 10) return null;
  const day = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${first.at}Z`)).replace(",", "");
  return { text: `Nothing was counted from ${day} on. Check that the script is still on your pages.`, path: "/settings", query: { tab: "install" } };
}

/** A step of the first funnel that loses a third more than before, and more people than chance would have it. */
function leaking({ funnel, earlier }: Known): Advice | null {
  if (!funnel) return null;
  const { now, before } = funnel, lost = (result: FunnelResult, i: number) => result.steps[i].count - result.steps[i + 1].count;
  const found = now.steps.slice(0, -1).map((step, i) => { const was = before.steps[i].count ? lost(before, i) / before.steps[i].count : 0; return { i, step, was, over: lost(now, i) - was * step.count }; })
    .filter(({ i, step, was, over }) => step.count >= ENOUGH && before.steps[i].count >= ENOUGH && lost(now, i) / step.count >= was * 4 / 3 && over >= MORE).sort((a, b) => b.over - a.over)[0];
  if (!found) return null;
  const { i, step } = found, whom = `between "${step.label}" and "${now.steps[i + 1].label}"`;
  return { text: `More people stop ${whom}: ${count(lost(now, i))} of ${count(step.count)}, and ${count(lost(before, i))} of ${count(before.steps[i].count)} ${earlier}.`, path: `/funnels/${funnel.id}` };
}

/** Somewhere that sends few visitors, and good ones. Nobody can look for more visitors from nowhere, so "Direct" is no answer. */
function small({ site, web: { totals }, came, lists }: Known): Advice | null {
  const all = totals.visitors - totals.imported;
  for (const by of ["referrer", "utm_campaign", "channel"] as const) {
    const each = ({ visitors, brought }: ListRow) => (brought?.revenue ?? 0) / visitors, others = (row: ListRow) => (came.totals.revenue - (row.brought?.revenue ?? 0)) / (all - row.visitors);
    const [row] = (lists.get(by) ?? []).filter(row => row.visitors && !row.imported && row.value !== "Direct" && row.visitors < all / 10 && (row.brought?.customers ?? 0) >= NEW && each(row) >= 2 * others(row) && each(row) > 0).sort((a, b) => each(b) - each(a));
    if (!row) continue;
    const cents = (value: number) => money(Math.round(value * 100) / 100, site.currency);
    return { text: `Few visitors came from ${valueLabel(by, row.value)}, but they brought ${cents(each(row))} each on average, against ${cents(Math.max(0, others(row)))} from everybody else. Look for more of them.`, path: "/sources", query: { by } };
  }
  return null;
}

/** A page where many begin and nobody goes on. Pages that customers open to sign in say nothing about new people, so those with many known visitors are left out. */
async function fruitless({ site, range, web: { totals }, came, wanted }: Known): Promise<Advice | null> {
  const all = totals.visitors - totals.imported, rate = wanted && all > 0 ? came.totals[wanted] / all : 0;
  if (!rate) return null;
  const pages = await ask<{ page: string; visitors: number; known: number }>(site.id, `select s.entry_path as page, count(distinct s.visitor_id)::int as visitors, count(distinct s.visitor_id) filter (where s.account_id is not null or s.user_id is not null)::int as known from frondsight.sessions s
    where s.site_id = $1 and s.started_at >= $2 and s.started_at < $3 and s.entry_path is not null and ${notExcluded("s")} group by 1 having count(distinct s.visitor_id) >= ${LANDED} order by 2 desc limit 30`, [site.id, range.from, range.to]);
  const brought = came.by.get("entry"), page = pages.find(({ page, visitors, known }) => known < visitors / 10 && visitors * rate >= NEW && !(brought?.get(page)?.[wanted!] ?? 0));
  return page && page.page !== NONE && page.page !== UNKNOWN ? { text: `${count(page.visitors)} visitors began on ${page.page}, and none of them ${wanted === "signups" ? "signed up" : "became a customer"}. At the usual rate it would have been ${count(page.visitors * rate)}.`, path: "", query: { entry: page.page } } : null;
}

/** The one thing in a period that is most worth a look, or nothing. */
export const advise = async (known: Known): Promise<Advice | null> => silent(known) ?? leaking(known) ?? small(known) ?? await fruitless(known);
