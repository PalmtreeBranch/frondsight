"use client";

/* Arc Pro component. Licensed separately from the rest of this repository. See components/arc-pro/LICENSE.md. */
import { useCallback, useId, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { Tick02Icon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/arc/button/button";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { Icon } from "@/components/arc/lib/icons";
import { Switch } from "@/components/arc/switch/switch";
import { Tooltip } from "@/components/arc/tooltip/tooltip";
import { useAim, useQuery } from "@/components/app/controls";
import type { Changes } from "@/components/app/use-query.ts";
import { useKeep, useView } from "@/components/app/use-view";
import type { Mark } from "@/components/app/series-math.ts";
import type { Result } from "@/lib/aim.ts";
import { count, duration, money, moved, percent, short, times } from "@/lib/format.ts";
import { AD_RETURN, conversionMeans, eachMeans } from "@/lib/meanings.ts";
import { BUCKETS, VERSUS, written, type Bucket, type ChartPeriod } from "@/lib/query/range.ts";
import { MainChart, useEdgeFade, type ChartBars, type Fact, type Metric } from "./chart";
import styles from "./analytics.module.css";

export interface BoardMetric { key: string; label: string; unit: Metric["unit"]; lowerIsBetter?: boolean; /** What a pointer that rests on it is told. */ hint?: string }
export interface BoardPoint { label: string; long: string; /** Where it begins, in the time of the site. */ at: string; /** YYYY-MM-DD, for zooming. */ day: string; values: Record<string, number>; /** Empty where the earlier period was over already. */ previous: Record<string, number> }

const oneDecimal = (value: number) => value.toLocaleString("en", { maximumFractionDigits: 1 });
function write(unit: Metric["unit"], currency: string) {
  if (unit === "percent") return { format: (v: number) => percent(v, 1), axis: (v: number) => `${Math.round(v * 100)}%` };
  if (unit === "seconds") return { format: duration, axis: (v: number) => (v >= 3600 && v % 3600 === 0 ? `${v / 3600}h` : v >= 60 && v % 60 === 0 ? `${v / 60}m` : duration(v)) };
  if (unit === "money") return { format: (v: number) => money(v, currency), axis: short };
  if (unit === "times") return { format: times, axis: (v: number) => `${oneDecimal(v)}x` };
  if (unit === "number") return { format: oneDecimal, axis: oneDecimal };
  return { format: count, axis: short };
}

/** On a tile an amount from a thousand on goes without cents, as everywhere else on the page. With them the last of the tiles is beyond the edge of a laptop. */
const onTile = (unit: Metric["unit"], value: number) => (unit === "money" && Math.abs(value) >= 1000 ? Math.round(value) : value);

/** With few cases, and beyond ten times as much, a change is written as a number and not as a percentage. */
export function Change({ value, previous, unit, currency, lowerIsBetter }: { value: number; previous: number; unit: Metric["unit"]; currency: string; lowerIsBetter?: boolean }) {
  const difference = value - previous;
  if (Math.abs(difference) < (unit === "seconds" ? .5 : unit === "number" ? .05 : unit === "times" ? .005 : .0005)) return <span className={styles.delta}>No change</span>;
  const good = difference > 0 !== !!lowerIsBetter;
  const text = unit === "percent" ? `${Math.abs(difference * 100).toFixed(1)} points` : unit === "seconds" ? duration(Math.abs(difference)) : unit !== "number" && unit !== "times" && previous >= 30 && Math.abs(difference) < previous * 10 ? moved(Math.abs(difference) / previous) : write(unit, currency).format(Math.abs(difference));
  return <span className={styles.delta} data-good={good ? "" : undefined} data-bad={good ? undefined : ""}>{difference > 0 ? "+" : "−"}{text}</span>;
}

const dayBefore = (day: string) => new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);
const STEP: Partial<Record<Bucket, number>> = { minute: 60_000, hour: 3_600_000 };

const GAP = 8;
/** So many equal columns, beside others of the same width in one row. In a `full` one each is as wide as its number needs. */
const wide = (columns: number, full: boolean) => ({ flex: `${columns} 0 ${full ? "auto" : `${(columns - 1) * GAP}px`}`, gridTemplateColumns: `repeat(${columns}, ${full ? "auto" : "minmax(max-content, 1fr)"})` });
/** A row of figures. On a narrow screen it can be pushed to the side as a whole. */
function Strip({ rest = 0, children }: { /** So many columns stay empty, so that the tiles stand under those of the row above. */ rest?: number; children: ReactNode }) {
  const strip = useEdgeFade<HTMLDivElement>("x");
  return <div ref={strip} className={styles.kpiStrip}><div className={styles.kpiRow}>{children}{rest > 0 && <span className={styles.kpiRest} style={{ flex: `${rest} 0 ${(rest - 1) * GAP}px` }} />}</div></div>;
}
/** Figures next to each other, one of them chosen. `tone` is the colour of what it draws, so a figure and its marks belong together. */
function Tiles({ name, items, full = false, chosen, totals, previous, before, since, tone, currency, tab, onChoose }: {
  name: string; items: BoardMetric[]; /** There are more in this row than in the one above. */ full?: boolean; chosen: string; /** What the earlier number is called. */ before: string; /** The day from which on these are known, when the period began sooner. */ since?: string; totals: Record<string, number>; /** Null when there is nothing to hold them against, and a text when there was nothing before. */ previous: Record<string, number> | string | null; tone?: "bars"; currency: string; tab: { id: (key: string) => string; controls: string }; onChoose: (key: string) => void;
}) {
  const at = items.findIndex(item => item.key === chosen), last = items.length - 1;
  const onKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = event.key === "ArrowRight" ? (at + 1) % items.length : event.key === "ArrowLeft" ? (at + last) % items.length : event.key === "Home" ? 0 : event.key === "End" ? last : -1;
    if (next < 0) return;
    event.preventDefault(); onChoose(items[next].key);
    const tile = event.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")[next];
    tile?.focus({ preventScroll: true }); tile?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  return <div className={styles.kpis} role="tablist" aria-label={name} data-tone={tone} onKeyDown={onKeys} style={wide(items.length, full)}>
    {items.map(({ key, label, unit, lowerIsBetter, hint }, i) => { const value = totals[key], was = previous && typeof previous === "object" ? previous[key] : undefined; const tile = <button key={key} type="button" role="tab" id={tab.id(key)} aria-selected={i === at} aria-controls={tab.controls} tabIndex={i === Math.max(0, at) ? 0 : -1} className={styles.kpi} onClick={() => onChoose(key)}>
      <span className={styles.kpiLabel}>{label}</span>
      <span className={styles.kpiValue}>{value === undefined ? "–" : write(unit, currency).format(onTile(unit, value))}</span>
      {since ? <span className={styles.delta}>Since {since}</span> : previous === null ? null : typeof previous === "string" ? <span className={styles.delta}>{previous}</span> : value === undefined || was === undefined ? <span className={styles.delta}>&nbsp;</span> : <Change value={value} previous={was} unit={unit} currency={currency} lowerIsBetter={lowerIsBetter} />}
    </button>, said = [hint, value !== undefined && onTile(unit, value) !== value && `Exactly ${write(unit, currency).format(value)}.`, was !== undefined && value !== undefined && `${before}: ${write(unit, currency).format(was)}.`].filter(Boolean).join(" "); return said ? <Tooltip key={key} content={said} side="bottom">{tile}</Tooltip> : tile; })}
  </div>;
}

/** How many of the visitors, or how much for each. Null without visitors, and where more did it than came, because then somebody from before has a part in it. Of those from another tool nobody knows what they did, so they are left out. */
export const rateOf = (result: Pick<Result, "unit"> & { key: string }, values: Record<string, number>) => { const visitors = (values.visitors ?? 0) - (values.imported ?? 0), amount = values[`of:${result.key}`] ?? values[result.key], rate = visitors > 0 && amount !== undefined ? amount / visitors : null; return rate !== null && result.unit === "count" && rate > 1 ? null : rate; };
/** Both rates always stand there. Each goes by the result that is drawn when it can, and else by the one that says the most: who became a customer, and what was paid. */
export function ratesOf(results: Result[], drawn?: Result): (BoardMetric & { of: Result })[] {
  const by = (unit: Result["unit"], keys: string[]) => (drawn?.unit === unit ? drawn : keys.flatMap(key => results.find(result => result.key === key) ?? [])[0]), count = by("count", ["customers", "signups", "goals", "leads"]), amount = by("money", ["revenue", "recurring"]);
  return [...(count ? [{ key: "conversion", label: "Conversion", unit: "percent", hint: conversionMeans(count.label), of: count } as const] : []), ...(amount ? [{ key: "each", label: "Per visitor", unit: "money", hint: eachMeans(amount.label), of: amount } as const] : [])];
}
/** A rate, and the result that it holds against the visitors. The return on ads holds what they earned against what they cost, and needs no visitors. */
type Rate = BoardMetric & { of?: Result };
const RETURN: Rate = { key: "return", label: "Return on ads", unit: "times", hint: AD_RETURN };
/** With two decimals, because most visitors are worth less than a coin. */
const rated = (rate: Rate, values: Record<string, number>) => { if (!rate.of) return values.adSpent > 0 ? values.adEarned / values.adSpent : undefined; const value = rateOf(rate.of, values); return value === null ? undefined : rate.unit === "money" ? Math.round(value * 100) / 100 : value; };

/**
 * Figures on top, one of them drawn below. Dragging across the chart narrows the period of the whole page. `results` are
 * what came of the visits: a second row of figures, one of them drawn as bars beneath the line. Which one is kept in the
 * address, because the lists on the page show the same one. The two rates stand beside them, and are drawn as the line.
 */
export function MetricBoard({ label, metrics, results = [], aim = null, apart = false, remembers = false, totals, previousTotals, points, period, since, currency = "EUR", canCompare = true, before = VERSUS[period.versus], nothing = period.start === undefined ? "No earlier data" : "Nothing before", openFrom = period.running ? points.length - 1 : null, tools, marks, onMark, onNote, onDay, remark, turns }: { /** As in `MainChart`. */ turns?: { at: number; text: string }[];
  label: string; metrics: BoardMetric[]; results?: Result[]; /** The result that is shown as long as nobody chose another. */ aim?: string | null; /** In one row, results first, and what is chosen here says nothing about the lists of other pages. */ apart?: boolean; /** The figure that somebody chooses is drawn again the next time. Only the overview does that. */ remembers?: boolean; totals: Record<string, number>; previousTotals: Record<string, number>; points: BoardPoint[]; period: ChartPeriod; /** The day of the first visit, when the period began sooner. Rates count from there. */ since?: string; currency?: string; canCompare?: boolean;
  /** What the earlier number is called above the chart. */ before?: string; /** What is said when all of the earlier numbers are zero. For days that mostly means a site that was not there yet, for hours that nobody came. */ nothing?: string; /** The first point that is not over yet. */ openFrom?: number | null; tools?: ReactNode;
  /** What happened, in a row above the chart. */ marks?: Mark[]; /** Gives the first and the last point that a mark stands for. */ onMark?: (from: number, to: number) => void; /** Writes something down for the days of one point. */ onNote?: (from: string, to: string) => void; /** Opens what happened on the days of one point. */ onDay?: (from: string, to: string) => void; /** What was unusual about a point, in a sentence. */ remark?: (index: number) => string | undefined;
}) {
  const uid = useId(), { search, set } = useQuery(), keep = useKeep(), shown = useAim(results, aim), [here, setHere] = useState<string>(), [result, choose] = apart ? [results.find(({ key }) => key === here) ?? results[0], setHere] : shown;
  const [outside, setOutside] = useState<Changes | null>(null), [figure, setFigure] = useView("figure"), [own, setOwn] = useState<string>(), [kept, setCompare] = useView("compare"), compare = kept === true, was = (remembers ? figure : own) ?? metrics[0].key, setChosen = remembers ? (key: string) => setFigure(key === metrics[0].key ? null : key) : setOwn;
  const ads = "adSpent" in totals || "adSpent" in previousTotals, rates = useMemo<Rate[]>(() => [...ratesOf(results, result), ...(ads ? [RETURN] : [])], [results, result, ads]), lines = useMemo(() => [...metrics, ...rates], [metrics, rates]);
  // There was one rate once, of whatever was drawn, and somebody may have left the page with it.
  const chosen = was === "rate" ? (result?.unit === "money" ? "each" : "conversion") : was, base = lines.find(item => item.key === chosen) ?? lines[0];
  // Without anything before it, a period did not go up or down.
  const held = period.versus !== "none", earlier = held && Object.values(previousTotals).some(Boolean);
  const withRates = useCallback((values: Record<string, number>) => ({ ...values, ...Object.fromEntries(rates.flatMap(rate => { const value = rated(rate, values); return value === undefined ? [] : [[rate.key, value]]; })) }) as Record<string, number>, [rates]);
  const metric = useMemo<Metric>(() => ({ ...base, ...write(base.unit, currency) }), [base, currency]);
  const line = useMemo(() => {
    // Nobody converted or paid anything is zero for a day without visitors. A day without costs has no return, and zero would say that ads brought nothing back.
    const rate = rates.find(({ key }) => key === base.key), of = (values: Record<string, number>) => (rate ? Math.max(0, rated(rate, values) ?? 0) : values[base.key]);
    return points.map(point => ({ label: point.label, long: point.long, value: of(point.values) ?? 0, unknown: rate ? rated(rate, point.values) === undefined : !(base.key in point.values), ...((rate ? rate.of || rated(rate, point.values) !== undefined : base.key in point.values) ? {} : { gap: true }), previous: (rate ? rate.of?.key ?? "adSpent" : base.key) in point.previous ? of(point.previous) : undefined }));
  }, [points, base.key, rates]);
  const bars = useMemo<ChartBars | undefined>(() => result && {
    label: result.label, unit: result.unit, ...write(result.unit, currency), parts: result.parts?.map(part => part.label) ?? [result.label],
    points: points.map(({ values, previous }) => ({ total: values[result.key] ?? 0, parts: result.parts?.map(part => values[part.key] ?? 0) ?? [values[result.key] ?? 0], previous: previous[result.key] })),
  }, [points, result, currency]);
  // Hours and minutes go by the clock, where that is allowed, and everything else by day.
  const { bucket, first, last, start } = period, clock = start !== undefined && STEP[bucket], zoom = points.length > 3 && (!!clock || first !== last), opens = points.length > 1 && bucket !== "minute" && (bucket !== "hour" || !!clock);
  const onZoom = (a: number, b: number) => {
    if (b - a >= points.length - 1 || (a === b ? !opens : !zoom)) return;
    const next = points[b + 1]?.day, [from, to] = clock ? [start! + a * clock, start! + (b + 1) * clock].map(at => written(new Date(at))) : [points[a].day < first ? first : points[a].day, bucket === "hour" || bucket === "day" ? points[b].day : next ? dayBefore(next) : last];
    if (!clock && from <= first && to >= last) return;
    // Closer still, and then back to where one began.
    if (search.get("range") !== "custom" || !outside) setOutside({ range: search.get("range"), from: search.get("from"), to: search.get("to"), per: search.get("per") });
    set({ range: "custom", from, to, per: null }, { series: true });
  };
  // What the box of a point says. Beside the pointer stands only what the picture does not show, and in the box that stays open all of it.
  const facts = (index: number): Fact[] => {
    const now = withRates(points[index].values), then = earlier && Object.keys(points[index].previous).length ? withRates(points[index].previous) : null, { long } = points[index];
    // Beside results, of the visits only how many came, what they opened, and what is drawn.
    const web = results.length && !apart ? metrics.filter(({ key }) => key === "visitors" || key === "pageviews" || key === base.key) : metrics;
    return [...web, ...results, ...rates].flatMap(({ key, label, unit }) => { const { format } = write(unit, currency), told = now[key]; return told === undefined && !rates.some(rate => rate.key === key) ? [] : [{ key: `${long} ${key}`, label, value: told === undefined ? "–" : format(told), was: then && then[key] !== undefined ? format(then[key]) : null, brief: key !== base.key && told !== undefined && results.length > 0 && (key === "pageviews" || key === "conversion" || key === "each") }]; });
  };
  const days = (index: number): [string, string] => { const next = points[index + 1]?.day; return [points[index].day < first ? first : points[index].day, bucket === "minute" || bucket === "hour" || bucket === "day" ? points[index].day : next ? dayBefore(next) : last]; };
  const strip = { totals: withRates(totals), previous: !held ? null : earlier ? withRates(previousTotals) : nothing, before, currency, tab: { id: (key: string) => `${uid}-${key}`, controls: `${uid}-chart` } }, picked = lines.length > 1 || results.length > 0;
  return <div className={styles.screen}><section className={styles.chartCard} aria-label={label}>
    {picked && apart && <div className={styles.strips}><Strip>
      <Tiles {...strip} full name="Drawn as bars" items={results} chosen={result!.key} tone="bars" onChoose={choose} />
      <Tiles {...strip} full name="Drawn as a line" items={metrics} chosen={base.key} onChoose={setChosen} />
      {rates.length > 0 && <Tiles {...strip} full name="Rates, drawn as a line" items={rates} chosen={base.key} since={since} onChoose={setChosen} />}
    </Strip></div>}
    {picked && !apart && <div className={styles.strips}>
      <Strip><Tiles {...strip} name={results.length ? "Drawn as a line" : "Metric"} items={metrics} chosen={base.key} onChoose={setChosen} /></Strip>
      {result && <Strip rest={metrics.length - results.length - rates.length}>
        <Tiles {...strip} full={results.length + rates.length > metrics.length} name="Drawn as bars, and shown in the lists" items={results} chosen={result.key} tone="bars" onChoose={choose} />
        {rates.length > 0 && <Tiles {...strip} full={results.length + rates.length > metrics.length} name="Rates, drawn as a line" items={rates} chosen={base.key} since={since} onChoose={setChosen} />}
      </Strip>}
    </div>}
    <div className={styles.chartBody} id={`${uid}-chart`} role={picked ? "tabpanel" : undefined} aria-labelledby={picked ? `${uid}-${base.key}` : undefined}>
      <div className={styles.chartHead}>
        <div className={styles.legend}>
          {!picked && <><span className={styles.heroValue}>{totals[base.key] === undefined ? "–" : metric.format(totals[base.key])}</span>{earlier && totals[base.key] !== undefined && previousTotals[base.key] !== undefined && <Change value={totals[base.key]} previous={previousTotals[base.key]} unit={base.unit} currency={currency} lowerIsBetter={base.lowerIsBetter} />}<span>{(totals[base.key] === 1 ? base.label.replace(/s$/, "") : base.label).toLowerCase()} in this period</span></>}
          {bars && <><span className={styles.key}><i className={styles.swatch} />{base.label}</span>{bars.parts.map((name, k) => (k && !bars.points.some(point => point.parts[k]) ? null : <span key={name} className={styles.key}><i className={styles.barSwatch} data-part={k} />{name}</span>))}</>}
          {strip.previous && typeof strip.previous === "object" && strip.previous[base.key] !== undefined && <span className={styles.prevNote} title={period.against ?? undefined}>{before} <b>{metric.format(strip.previous[base.key])}</b></span>}
        </div>
        <div className={styles.chartTools}>
          {search.get("range") === "custom" ? <Button variant="ghost" size="sm" onClick={() => { setOutside(null); set(outside ?? { range: null, from: null, to: null }); }}>Reset period</Button> : zoom && <span className={styles.chartHint}>{opens ? `Click ${bucket === "hour" ? "an hour" : `a ${bucket}`} to open it, or drag across several` : "Drag across the chart to zoom"}</span>}
          {tools}
          {period.buckets.length > 1 && <DropdownMenu label={BUCKETS[period.bucket]} name={`Points of the chart, ${BUCKETS[period.bucket].toLowerCase()}`} items={period.buckets.map(bucket => ({ label: BUCKETS[bucket], icon: bucket === period.bucket ? <Icon icon={Tick02Icon} size={16} /> : <></>, onSelect: () => { const other = bucket === period.usual ? null : bucket; set({ per: other }); /* What suits an hour or two says nothing about other periods. */ if (!period.buckets.includes("minute")) keep({ per: other }); } }))} />}
          {canCompare && earlier && <Switch className={styles.compare} label="Compare" aria-keyshortcuts="C" aria-label={`Compare with the ${VERSUS[period.versus].toLowerCase()}`} title={period.against ?? undefined} checked={compare} onCheckedChange={on => setCompare(on || null)} />}
        </div>
      </div>
      <MainChart points={line} metric={metric} bars={bars} facts={facts} compare={compare && canCompare && earlier} before={before} openFrom={openFrom ?? undefined} viewKey={`${base.key}-${period.renews ? "now" : points[0]?.at}-${points.length}`} onZoom={onZoom} only={opens ? `Only this ${bucket}` : undefined} onNote={onNote && (index => onNote(...days(index)))} onDay={onDay && (index => onDay(...days(index)))} remark={remark} marks={marks} onMark={onMark} turns={turns} none={base.key !== RETURN.key ? undefined : bucket === "hour" || bucket === "minute" ? "Costs are known by the day, so there is no line for shorter times" : "No costs in this period"} />
    </div>
  </section></div>;
}
