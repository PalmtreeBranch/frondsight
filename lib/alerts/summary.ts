import { aimEvent, mainResult, resultsOf, type Result } from "../aim.ts";
import { publicUrl } from "../core/env.ts";
import { plural, type Site } from "../core/sites.ts";
import { titles } from "../event-names.ts";
import { count, duration, money, percent, several, times } from "../format.ts";
import { withQuery } from "../href.ts";
import { valueLabel } from "../labels.ts";
import type { Line, Message } from "../mail.ts";
import { startOf } from "../names.ts";
import { listNotes } from "../notes/store.ts";
import { productTotals } from "../query/accounts.ts";
import { askOne } from "../query/ask.ts";
import { sourceReport, spendIn, UNKNOWN } from "../query/attribution.ts";
import { NONE } from "../query/filters.ts";
import { listFunnels, runBefore, runFunnel, type Funnel, type FunnelResult } from "../query/funnels.ts";
import { listRows, outcomes, ratedOf, sinceText, type Figure as Brings, type ListRow, type Outcome } from "../query/outcomes.ts";
import { periodOf } from "../query/period.ts";
import { before, isoDate, localDate, resolveRange, type Range } from "../query/range.ts";
import { recurringTotals } from "../query/recurring.ts";
import { breakdown, webOverview, type WebTotals } from "../query/web.ts";
import type { SetupState } from "../setup-steps.ts";
import { setupState } from "../setup.ts";
import { gapText } from "../usage/gaps.ts";
import { refusedDays } from "../usage/meter.ts";
import { advise } from "./advice.ts";
import { countMatches, listRules, looksAtAccounts, waitingRules } from "./rules.ts";

/** What a summary is about. Both say the same things, the one about seven days and the other about a whole month. */
export type Span = "week" | "month";
export interface Summary { message: Message; /** The overview in the days it is about. */ path: string; /** The same for a program, without our wording. */ facts: Record<string, unknown> }

const dayName = (at: Date, timeZone: string, year = false) => new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "long", ...(year ? { year: "numeric" } : {}) }).format(at);
const monthName = (at: Date, timeZone: string, year = false) => new Intl.DateTimeFormat("en-GB", { timeZone, month: "long", ...(year ? { year: "numeric" } : {}) }).format(at);
const listed = (words: string[]) => new Intl.ListFormat("en-GB").format(words);

/** The last week from Monday to Sunday, or the last whole month, by the calendar where the site is. */
export function lastPeriod(span: Span, timeZone: string, now = new Date()): Range {
  const { year, month, day, weekday } = localDate(now, timeZone), monday = day - (weekday + 6) % 7, iso = (...[y, m, d]: [number, number, number]) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
  return resolveRange(span === "week" ? { from: iso(year, month, monday - 7), to: iso(year, month, monday - 1) } : { from: iso(year, month - 1, 1), to: iso(year, month, 0) }, timeZone, now);
}

/** Reports give up on a site with far too much to look through. The summary then goes without that part, and says so. */
export const tooMuch = (error: unknown) => error instanceof Error && (/^There was too much to look through/.test(error.message) || (error as Error & { code?: string }).code === "57014");

export interface Figure { key: string; label: string; /** Null where nobody knows, such as a share of no visitors at all. */ now: number | null; before: number | null; write: (value: number) => string; /** The number in a sentence. */ say: (value: string, n: number) => string; /** What stands behind it where there is no table. */ more?: string }
/**
 * What came of the visits of one time beside another, as the overview shows it, in the words of a message. What is nothing both
 * times is left out, unless it is what the site is set to.
 */
export async function broughtBy(site: Site, has: SetupState, goal: string | null, now: Outcome, then: Outcome): Promise<{ results: Result[]; main: Brings | null; figures: Figure[] }> {
  const nouns = plural(site.account_noun), noun = (n: number) => (n === 1 ? site.account_noun : nouns), results = resultsOf(has, nouns, goal, await titles(site.id)), main = mainResult(results, site.aim);
  // Where no account says when it began, nobody knows how many are new, and a zero would be a guess.
  const born = now.signups || then.signups || (has.account && !!(await askOne(site.id, "select 1 from frondsight.accounts where site_id = $1 and created_at is not null limit 1", [site.id])));
  const words = (key: Brings, label: string): Pick<Figure, "write" | "say"> | null => {
    if (key === "goals") return { write: count, say: value => `${label}: ${value}` };
    if (key === "leads") return { write: count, say: (value, n) => `${value} ${n === 1 ? "lead" : "leads"}` };
    if (key === "signups") return born ? { write: count, say: (value, n) => `${value} new ${noun(n)}` } : null;
    if (key === "customers") return { write: count, say: (value, n) => `${value} new paying ${noun(n)}` };
    return key === "revenue" ? { write: value => money(Math.round(value), site.currency), say: value => `${value} in revenue` } : null;
  };
  return { results, main, figures: results.flatMap(({ key, label }) => { const said = words(key, label); return said && (now[key] || then[key] || main === key) ? [{ key, label, now: now[key], before: then[key], ...said }] : []; }) };
}
/** What the overview and the page about sources show in lists, in the words of a mail. */
const LISTS = [["channel", "Channels"], ["referrer", "Referring sites"], ["utm_campaign", "Campaigns"], ["page", "Pages"], ["country", "Countries"]] as const;
/** So many rows are looked at for the best three, and for the advice. */
const LOOK = 30, BEST = 3, NOTES = 5, FUNNELS = 3, ALERTS = 5;

/**
 * What happened in the last week or month: the figures of the overview, each beside the period before, the three best of every
 * list, and what is worth a look. It names the same numbers as the pages do, because it asks the same questions.
 */
export async function summaryOf(site: Site, span: Span, now = new Date()): Promise<Summary> {
  const range = lastPeriod(span, site.timezone, now), zone = site.timezone, last = new Date(range.to.getTime() - 1), was = before(range), earlier = `the ${span} before`, base = publicUrl(), home = `/${encodeURIComponent(site.id)}`;
  const period = { range: "custom", from: isoDate(range.from, zone), to: isoDate(last, zone) }, page = (path: string, query: Record<string, string> = {}) => (base ? withQuery(base + home + path, {}, query) : undefined), missing: string[] = [];
  const part = async <T>(name: string, work: () => Promise<T>): Promise<T | null> => { try { return await work(); } catch (error) { if (!tooMuch(error)) throw error; if (!missing.includes(name)) missing.push(name); return null; } };
  const nouns = plural(site.account_noun), whole = (value: number) => money(Math.round(value), site.currency), goal = aimEvent(site.aim);

  // The figures have to be there. Everything after them can be missing.
  const [has, begun, web, came, past, product, once, rated, ratedThen] = await Promise.all([
    setupState(site), periodOf(site, { range: "all" }, now).then(all => all.from), webOverview(site, range), outcomes(site, range, { by: [...LISTS.map(([key]) => key), "entry"], goal }), outcomes(site, was, { goal }),
    productTotals(site, range.from, range.to), productTotals(site, was.from, was.to), ratedOf(site, range, { goal }), ratedOf(site, was, { goal }),
  ]);
  const seen = has.visit || has.past, { results, main, figures: brought } = await broughtBy(site, has, goal, came.totals, past.totals), complete = begun <= range.from, comparable = begun <= was.from;
  const rate = (amount: number, { visitors, imported }: Pick<WebTotals, "visitors" | "imported">, most = Infinity) => { const share = visitors > imported ? amount / (visitors - imported) : null; return share === null || share < 0 || share > most ? null : share; };
  const best = (key: "channel", figure: Brings) => [...came.by.get(key)!].filter(([value, row]) => value !== UNKNOWN && value !== NONE && row[figure] >= 1).sort((a, b) => b[1][figure] - a[1][figure] || (a[0] < b[0] ? -1 : 1))[0];

  const figures: Figure[] = [], add = (figure: Omit<Figure, "write"> & { write?: Figure["write"] }) => figures.push({ write: count, ...figure });
  const either = (key: Brings) => came.totals[key] !== 0 || past.totals[key] !== 0 || main === key;
  if (seen) {
    const visits = (totals: WebTotals, value: number) => (totals.visits ? value : null);
    add({ key: "visitors", label: "Visitors", now: web.totals.visitors, before: web.previous.visitors, say: (value, n) => `${value} ${n === 1 ? "visitor" : "visitors"}` });
    add({ key: "visits", label: "Visits", now: web.totals.visits, before: web.previous.visits, say: (value, n) => `${value} ${n === 1 ? "visit" : "visits"}` });
    add({ key: "bounceRate", label: "Bounce rate", now: visits(web.totals, web.totals.bounceRate), before: visits(web.previous, web.previous.bounceRate), write: percent, say: value => `${value} left at once` });
    add({ key: "duration", label: "Visit time", now: visits(web.totals, web.totals.duration), before: visits(web.previous, web.previous.duration), write: duration, say: value => `${value} on the site at a time` });
  }
  for (const { key } of results) {
    const figure = brought.find(one => one.key === key), top = key === "leads" || (key === "revenue" && seen && main !== key) ? best("channel", key) : undefined;
    if (figure) figures.push({ ...figure, ...(top && { more: `Most came from ${top[0]} (${figure.write(top[1][key as Brings])})` }) });
    if (key === "signups" && (product.active || once.active)) add({ key: "active", label: `Active ${nouns}`, now: product.active, before: once.active, say: (value, n) => `${value} active ${n === 1 ? site.account_noun : nouns}` });
  }
  if (seen && results.length) {
    const cents = (value: number) => money(Math.round(value * 100) / 100, site.currency), paid = has.paid || has.recurring, by: Brings = paid ? "customers" : has.account ? "signups" : goal ? "goals" : "leads";
    // As on the overview: what was sold before the first visit has no visitors beside it.
    const here = rated?.totals ?? came.totals, there = ratedThen?.totals ?? past.totals, day = sinceText(rated, web.totals.visitors, zone), since = day ? ` since ${day}` : "";
    if (has.paid && either("revenue")) add({ key: "perVisitor", label: `Revenue per visitor${since}`, now: rate(here.revenue, web.totals), before: rate(there.revenue, web.previous), write: cents, say: value => `${value} in revenue per visitor${since}` });
    if (either(by)) add({ key: "conversion", label: `Conversion${since}`, now: rate(here[by], web.totals, 1), before: rate(there[by], web.previous, 1), write: value => percent(value, 1), say: value => `${value} of visitors${since} ${by === "customers" ? "became paying" : by === "signups" ? "signed up" : by === "leads" ? "became leads" : `did "${results[0].label}"`}` });
  }
  const spent = await part("ad costs", async () => { const [here, there] = await Promise.all([range, was].map(async one => { const costs = await spendIn(site, one, "channel"); return costs && { spent: [...costs.values()].reduce((sum, amount) => sum + amount, 0), ads: (await sourceReport(site, one)).ads }; })); return here || there ? { here, there } : null; });
  if (spent) {
    add({ key: "adSpend", label: "Ad spend", now: spent.here?.spent ?? 0, before: spent.there?.spent ?? 0, write: whole, say: value => `${value} spent on ads` });
    // Of what was spent before the first visit came nobody knows what it brought, so the return can leave some of it out.
    const returned = (there: typeof spent.here) => there?.ads ? there.ads.earned / there.ads.spent : null;
    if (has.paid) add({ key: "adReturn", label: "Return on ad spend", now: returned(spent.here), before: returned(spent.there), write: times, say: value => `${value} of the ad spend came back` });
  }

  const told = figures.filter(({ now: value }) => value !== null), columns = span === "week" ? ["", "Last week", "Week before"] : ["", monthName(range.from, zone), monthName(was.from, zone)];
  const lines: Line[] = told.map((figure, i) => {
    const { label, now: value, before: then, write, say, more } = figure, held = comparable && then !== null, text = write(value!);
    const beside = !held ? "" : write(then) === text ? `, the same as ${earlier}` : `, ${write(then)} ${earlier}`;
    return { text: `${say(text, value!)}${beside}${more ? `. ${more}` : ""}`, ...(i ? {} : { head: comparable ? columns : columns.slice(0, 2) }), rows: [{ cells: comparable ? [label, text, then === null ? "" : write(then)] : [label, text] }] };
  });

  const result = results.find(({ key }) => key === main), amount = (row: ListRow) => row.brought?.[main!] ?? 0, write = (value: number) => (result!.unit === "money" ? whole(value) : count(value));
  const lists = new Map<string, ListRow[]>(), read = seen ? await Promise.all(LISTS.map(([key, name]) => part(name.toLowerCase(), () => listRows(site, range, key, { limit: LOOK, brought: results.length ? came.by.get(key) : undefined })))) : [];
  read.forEach((rows, i) => lists.set(LISTS[i][0], (rows ?? []).filter(({ value }) => value !== UNKNOWN && value !== NONE).sort((a, b) => (result ? amount(b) - amount(a) : 0) || b.visitors - a.visitors)));
  const [tech, funnels, stuck, recurring, notes] = await Promise.all([
    seen ? part("devices", () => Promise.all((["browser", "device", "os"] as const).map(key => breakdown(site, range, key, {}, 2).then(rows => rows.find(({ value }) => value !== NONE && value !== UNKNOWN))))) : null,
    part("funnels", () => listFunnels(site.id).then(all => funnelsIn(site, all.filter(funnel => !funnel.off_at), range, now))),
    part("alerts", () => stuckNow(site)),
    has.recurring ? part("recurring revenue", () => recurringTotals(site, range)) : null,
    listNotes(site, { from: period.from, to: period.to, kinds: ["note", "release", "mention", "source"], limit: NOTES + 1 }, { kind: "member", role: null, money: true, visits: true, accounts: true }).then(found => found.notes),
  ]);

  const gaps = await refusedDays(site.workspace_id), gap = gapText(gaps, range);
  // Out of numbers that are not whole nobody should learn anything.
  const first = funnels?.[0], funnel = comparable && first?.earlier ? { id: first.funnel.id, now: first.result, before: first.earlier } : undefined;
  const advice = gap || !complete || !seen ? null : await part("advice", () => advise({ site, range, earlier, web, came, lists, funnel, wanted: has.account ? "signups" : has.paid || has.recurring ? "customers" : null }));
  if (advice) lines.push({ text: advice.text, url: page(advice.path, { ...(advice.query?.tab ? {} : period), ...advice.query }), head: ["Worth a look"] });

  for (const [key, name] of LISTS) {
    const rows = (lists.get(key) ?? []).slice(0, BEST).filter(row => row.visitors || (result && amount(row)));
    if (!rows.length) continue;
    const called = (row: ListRow) => { const label = valueLabel(key, row.value); return label.length > 80 ? `${startOf(label, 79)}…` : label; };
    lines.push({
      text: `${name}: ${rows.map(row => `${called(row)} (${[several(row.visitors, "visitor"), ...(result && amount(row) ? [result.unit === "money" ? write(amount(row)) : `${result.label}: ${write(amount(row))}`] : [])].join(", ")})`).join(", ")}`,
      head: [name, "Visitors", ...(result ? [result.label] : [])], rows: rows.map(row => ({ cells: [called(row), count(row.visitors), ...(result ? [write(amount(row))] : [])] })),
    });
  }
  const used = (tech ?? []).filter(row => row !== undefined);
  if (used.length) lines.push({ text: `Most used: ${listed(used.map(row => `${row.value} (${percent(row.share)})`))}`, head: ["Most used", "Visitors"], rows: used.map(row => ({ cells: [row.value, percent(row.share)] })) });

  if (recurring) {
    const { opening, closing, moves } = recurring.totals, more = Math.round(closing) - Math.round(opening);
    const said = [[moves.new.payers, "new"], [moves.returned.payers, "came back"], [moves.upgraded.payers, "upgraded"], [moves.downgraded.payers, "downgraded"], [moves.lost.payers, "left"]].filter(([payers]) => payers).map(([payers, word]) => `${count(payers as number)} ${word}`);
    lines.push({ text: `${whole(closing)} in recurring revenue a month, ${more ? `${whole(Math.abs(more))} ${more > 0 ? "more" : "less"} than a ${span} earlier` : `the same as a ${span} earlier`}${said.length ? `. ${listed(said)}` : ""}`, url: page("/revenue", { ...period, view: "recurring" }), head: ["Recurring revenue"] });
  }
  const group = (name: string, all: { text: string; url?: string }[]) => all.forEach((line, i) => lines.push({ ...line, ...(i ? {} : { head: [name] }) }));
  group("Funnels", (funnels ?? []).map(({ funnel, result: { entered, completed, steps } }) => {
    const worst = steps.map((step, i) => ({ lost: step.dropped + step.waiting, next: steps[i + 1] })).filter(item => item.next).sort((a, b) => b.lost - a.lost)[0];
    return { text: `${funnel.name}: ${count(completed)} of ${count(entered)} finished${worst?.lost ? `. ${count(worst.lost)} ${worst.lost === 1 ? "has" : "have"} not reached "${worst.next!.label}"` : ""}`, url: page(`/funnels/${funnel.id}`, period) };
  }));
  group("Alerts", (stuck ?? []).map(({ id, name, n }) => ({ text: `${name}: ${several(n, site.account_noun, nouns)} right now`, url: page(`/alerts/${id}`) })));
  group("Notes", [...notes.slice(0, NOTES).reverse().map(note => ({ text: `${dayName(new Date(`${note.day}T12:00:00Z`), "UTC")}: ${note.title}`, url: note.link ?? page("/notes") })), ...(notes.length > NOTES ? [{ text: "And more", url: page("/notes") }] : [])]);

  const footer = [
    gap, !comparable && (begun <= range.from ? `Counting began on ${dayName(begun, zone)}, so there is no whole ${span} before to hold this against.` : `Counting began on ${dayName(begun, zone)}, so this is not a whole ${span}.`),
    came.truncated && `There were more ${nouns} than one report can follow, so what came of the visits counts the latest 50,000.`, missing.some(name => name !== "advice") && `There was too much to look through for ${listed(missing.filter(name => name !== "advice"))}, so that is missing here.`,
  ].filter(Boolean).join(" ");
  return {
    path: withQuery(home, {}, period),
    message: {
      subject: `${site.name}, ${span === "week" ? `week of ${dayName(range.from, zone)}` : monthName(range.from, zone, true)}`, intro: span === "week" ? "What happened last week, Monday to Sunday." : `What happened in ${monthName(range.from, zone)}.`,
      lines, ...(footer ? { footer } : {}), ...(base ? { link: { label: "Open the overview", url: page("", period)! } } : {}),
    },
    facts: {
      period: { from: period.from, to: period.to, timezone: zone }, currency: site.currency, figures: Object.fromEntries(told.map(({ key, now: value, before: then }) => [key, { now: exact(value!), before: comparable && then !== null ? exact(then) : null }])),
      best: Object.fromEntries([...lists].filter(([, rows]) => rows.length).map(([key, rows]) => [key, rows.slice(0, BEST).map(row => ({ name: valueLabel(key, row.value), visitors: row.visitors, ...(result ? { [result.key]: exact(amount(row)) } : {}) }))])),
      ...(recurring ? { recurring: { now: exact(recurring.totals.closing), before: exact(recurring.totals.opening) } } : {}), ...(advice ? { advice: advice.text } : {}), link: page("", period) ?? null,
    },
  };
}
/** Sums of amounts have long tails of nines. */
const exact = (value: number) => Math.round(value * 10_000) / 10_000;

/** The first funnels that anybody entered, and the first of all as it stood a period earlier. */
async function funnelsIn(site: Site, all: Funnel[], range: Range, now: Date): Promise<{ funnel: Funnel; result: FunnelResult; earlier?: FunnelResult }[]> {
  const found = [];
  for (const [i, funnel] of all.slice(0, FUNNELS).entries()) {
    const result = await runFunnel(site, funnel, range, undefined, now);
    if (result.entered) found.push({ funnel, result, ...(i ? {} : { earlier: await runBefore(site, funnel, range, now) }) });
  }
  return found;
}
/** How many are stuck or quiet at this moment, for each alert that looks for them. */
async function stuckNow(site: Site): Promise<{ id: string; name: string; n: number }[]> {
  const rules = await listRules(site.id), waiting = await waitingRules(site, rules), found = [];
  for (const rule of rules.filter(looksAtAccounts).filter(rule => rule.enabled && !waiting.has(rule.id)).slice(0, ALERTS)) {
    const n = await countMatches(site.id, rule);
    if (n) found.push({ id: rule.id, name: rule.name, n });
  }
  return found;
}
