import { aimEvent, resultsOf } from "../aim.ts";
import { escapeHtml } from "../alerts/fill.ts";
import { stillMay } from "../auth/rights.ts";
import { one, sql, tx } from "../core/db.ts";
import { randomId } from "../core/secret.ts";
import { plural, siteById, type Site } from "../core/sites.ts";
import { titles } from "../event-names.ts";
import { count, money } from "../format.ts";
import { askOne } from "../query/ask.ts";
import { notExcluded } from "../query/filters.ts";
import { liveBrief } from "../query/live.ts";
import { outcomes } from "../query/outcomes.ts";
import { periodOf } from "../query/period.ts";
import type { Bucket } from "../query/range.ts";
import { boardOf } from "../query/board.ts";
import { webOverview } from "../query/web.ts";
import { setupState } from "../setup.ts";
import { roomFor } from "../workspace/caps.ts";
import { standing } from "../workspace/standing.ts";
import { besideOf, paintsOf, periodIn, periodOfWish, type Choice, type Period, type Wish } from "./looks.ts";

/**
 * Small figures of a site for its owner's own website. A widget is a page of its own in a frame: plain HTML that loads
 * nothing, sets nothing on the visitor's device and cannot read the page around it.
 */
const MOST = 5_000, HOUR = 3_600_000;
/** After how many seconds the numbers are worked out again. A page that many people open asks our memory and not the database. */
const EVERY = { live: 30, minutes: 30, week: 300, chart: 300 } as const;
/** A long period takes longer to work out, and an hour changes less of it. */
const secondsOf = (wish: Wish) => (["90d", "12m"].includes(periodOfWish(wish) ?? "") ? 3_600 : EVERY[wish.look]);
/** How much time one bar stands for, so that none gets too thin. */
const STEP: Record<Period, Bucket> = { "7d": "day", "30d": "day", "90d": "week", "12m": "month" };

/** What a site has to show: visits, and what came of them. */
export async function choicesOf(site: Site): Promise<Choice[]> {
  const results = resultsOf(await setupState(site), plural(site.account_noun), aimEvent(site.aim), await titles(site.id));
  return [{ key: "visitors", label: "Visitors", money: false }, { key: "pageviews", label: "Page views", money: false }, ...results.map(({ key, label, unit }) => ({ key, label, money: unit === "money" || key === "customers" }))];
}

export interface Widget { id: string; name: string; wish: Wish; seen: string | null }
export async function listWidgets(siteId: string): Promise<Widget[]> {
  const rows = await sql("select id, name, settings, seen_at from frondsight.shares where site_id = $1 and kind = 'widget' order by created_at desc, id", [siteId]);
  return rows.map(row => ({ id: row.id, name: row.name, wish: row.settings as Wish, seen: row.seen_at?.toISOString() ?? null }));
}
export async function makeWidgetFor(siteId: string, by: string, name: string, wish: Wish, choices: Choice[]): Promise<string> {
  const id = randomId(22), paid = choices.some(({ key, money }) => money && wish.figures.includes(key));
  await tx(async db => {
    await stillMay(db, siteId, by, "share");
    await roomFor("shares", siteId, db);
    await db.query("insert into frondsight.shares (id, site_id, kind, name, shows, settings, created_by) values ($1, $2, 'widget', $3, $4, $5, $6)", [id, siteId, name, ["web", ...(paid ? ["money"] : [])], wish, by]);
  });
  return id;
}

const HERE = (n: number) => (n === 0 ? "Nobody here right now" : `<b>${count(n)}</b> ${n === 1 ? "person" : "people"} here now`);
const bars = (label: string, values: { value: number; title: string }[], kind = "") => {
  const top = Math.max(1, ...values.map(({ value }) => value));
  return `<div class="bars${kind}" role="img" aria-label="${escapeHtml(label)}">${values.map(({ value, title }) => `<i style="height:${value > 0 ? Math.max(4, Math.round((value / top) * 100)) : 0}%" title="${escapeHtml(title)}"></i>`).join("")}</div>`;
};

async function inside(site: Site, wish: Wish): Promise<string> {
  if (wish.look === "live") { const { visitors } = await liveBrief(site); return `<p class="live"><i${visitors ? "" : ' class="off"'}></i><span>${HERE(visitors)}</span></p>`; }
  if (wish.look === "minutes") {
    const [{ minutes }, all] = await Promise.all([liveBrief(site), askOne<{ n: number }>(site.id, `select count(distinct s.visitor_id)::int as n from frondsight.sessions s where s.site_id = $1 and s.last_at > now() - interval '30 minutes' and ${notExcluded("s")}`, [site.id])]), n = all!.n;
    return `<p><b>${count(n)}</b> ${n === 1 ? "visitor" : "visitors"} in the last 30 minutes</p>${bars("Visitors by minute", minutes.map((value, i) => ({ value, title: `${i === 29 ? "Now" : `${29 - i} min ago`}: ${count(value)}` })))}`;
  }
  const choices = await choicesOf(site), period = periodOfWish(wish)!, range = await periodOf(site, { range: period, per: STEP[period] });
  // A figure can go, for example when the site is set to another event. Then the others stay, or visitors take its place.
  const kept = choices.filter(({ key }) => wish.figures.includes(key)), shown = kept.length ? kept : choices.slice(0, 1), results = shown.some(({ key }) => key !== "visitors" && key !== "pageviews");
  const [web, came] = await Promise.all([webOverview(site, range, {}), results ? outcomes(site, range, { goal: aimEvent(site.aim) }) : null]), board = boardOf(range, web, came, null);
  const written = (key: string, value = 0) => escapeHtml(key === "revenue" || key === "recurring" ? money(value, site.currency) : count(value));
  const when = periodIn(wish), named = wish.named ? `<p class="named"><b>${escapeHtml(site.name)}</b> <span class="soft">${when.toLowerCase()}</span></p>` : "";
  if (wish.look === "week") return `${named || `<p class="soft">${when}</p>`}<dl>${shown.map(({ key, label }) => `<div><dt>${escapeHtml(label)}</dt><dd>${written(key, board.totals[key])}</dd></div>`).join("")}</dl>`;
  // In the order that somebody chose. Two figures have a chart each, one below the other, because no scale fits both.
  const drawnOnes = shown.sort((a, b) => wish.figures.indexOf(a.key) - wish.figures.indexOf(b.key)), two = drawnOnes.length > 1;
  return `${named}${drawnOnes.map(({ key, label }, i) => {
    const plain = (value: number) => (key === "revenue" || key === "recurring" ? money(value, site.currency) : count(value));
    return `<p>${two ? `<i class="dot${i ? " two" : ""}"></i>` : ""}<b>${written(key, board.totals[key])}</b> <span class="soft">${escapeHtml(label)}${named || i ? "" : `, ${when.toLowerCase()}`}</span></p>${bars(`${label} by ${STEP[period]}`, board.points.map((point, at) => ({ value: Number(point.values[key] ?? 0), title: `${point.label}: ${plain(Number(point.values[key] ?? 0))}${at === board.points.length - 1 ? " so far" : ""}` })), i ? " two" : "")}`;
  }).join("")}`;
}

const LIGHT = "--ink:#1b1c1a;--soft:#5b5e58;--back:#fff;--line:#dfe1dc", DARK = "--ink:#f1f2ef;--soft:#a7aaa3;--back:#161715;--line:#33352f";
function page(title: string, wish: Wish, body: string): string {
  const [light, dark] = paintsOf(wish.color), [beside, besideDark] = besideOf(wish.color), day = `main{${LIGHT};--mark:${light};--two:${beside}}`, night = `main{${DARK};--mark:${dark};--two:${besideDark}}`, again = EVERY[wish.look] < 60;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title>${again ? '<meta http-equiv="refresh" content="60">' : ""}<style>
*{box-sizing:border-box;margin:0}html{font:400 ${wish.size}px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;-webkit-text-size-adjust:100%}
${wish.theme === "dark" ? night : day}${wish.theme === "auto" ? `@media(prefers-color-scheme:dark){${night}}` : ""}
main{height:100vh;overflow:hidden;display:flex;flex-direction:column;justify-content:center;gap:.6em;padding:${wish.look === "live" ? "0 1em" : ".9em 1em"};color:var(--ink);background:var(--back);border:1px solid var(--line);border-radius:${wish.round ? ".75em" : "0"}}
p{flex:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}b{font-weight:600;font-variant-numeric:tabular-nums}.soft,dt{color:var(--soft)}
.named{display:flex;gap:.4em}.named b{overflow:hidden;text-overflow:ellipsis}.named .soft{flex:none}
.live{display:flex;align-items:center;gap:.6em}.live span{overflow:hidden;text-overflow:ellipsis}.live i{flex:none;width:.6em;height:.6em;border-radius:50%;background:var(--mark)}.live i.off{background:var(--soft)}
dl div{display:flex;justify-content:space-between;gap:1em;line-height:1.7}dt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}dd{font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}
.bars{flex:1;min-height:0;display:flex;align-items:flex-end;gap:2px;border-bottom:1px solid var(--line)}.bars i{flex:1;background:var(--mark);border-radius:2px 2px 0 0}.bars i:hover{opacity:.7}.dot{display:inline-block;width:.6em;height:.6em;margin-right:.5em;border-radius:50%;background:var(--mark)}.dot.two,.bars.two i{background:var(--two)}
@media(prefers-reduced-motion:no-preference){.live i:not(.off){animation:here 2s ease-in-out infinite}@keyframes here{50%{opacity:.45}}}
</style></head><body><main>${body}</main></body></html>`;
}

/** What a widget stands on: itself, its site, and a workspace that may see its reports. */
async function ground(id: string): Promise<{ site: Site; wish: Wish } | null> {
  const row = await one<{ site_id: string; settings: Wish }>("select site_id, settings from frondsight.shares where id = $1 and kind = 'widget' and (expires_at is null or expires_at > now())", [id]), site = row && (await siteById(row.site_id));
  return row && site && (await standing(site.workspace_id)).reports ? { site, wish: row.settings } : null;
}
async function draw(id: string): Promise<{ html: string; seconds: number } | null> {
  const on = await ground(id);
  return on && { html: page(on.site.name, on.wish, await inside(on.site, on.wish)), seconds: secondsOf(on.wish) };
}

interface Drawn { html?: string | null; until: number; /** When it was last looked whether it still has anything to stand on. */ looked: number; work?: Promise<string | null>; /** When it was last noted that somebody saw it. */ noted: number }
const holder = globalThis as unknown as { __frondsightWidgets?: Map<string, Drawn> };
const drawn = () => (holder.__frondsightWidgets ??= new Map());
export const forgetWidget = (id: string) => { drawn().delete(id); };

/** The numbers of a long period hold for an hour. A site that was deleted must not stand on somebody's website for that long. */
const LOOK = 60_000;
/** The page of a widget, or null when there is none. While it is worked out anew, others get the last one, and when that fails, everybody does. */
export async function widgetPage(id: string, now = Date.now()): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) return null;
  const all = drawn(), there = all.get(id);
  if (there && (there.work || now < Math.min(there.until, there.looked + LOOK))) return there.html === undefined ? there.work! : there.html;
  const mine: Drawn = { html: there?.html, until: there?.until ?? 0, looked: now, noted: there?.noted ?? 0 }, holds = !!mine.html && now < mine.until;
  mine.work = (holds ? ground(id).then(on => on && { html: mine.html!, seconds: (mine.until - now) / 1_000 }) : draw(id)).then(found => { Object.assign(mine, { html: found?.html ?? null, until: now + (found?.seconds ?? 30) * 1_000, work: undefined }); return mine.html!; }, error => {
    mine.work = undefined; if (!holds) mine.until = now + 10_000;
    if (mine.html === undefined) { all.delete(id); throw error; }
    return mine.html;
  });
  all.delete(id); all.set(id, mine);
  if (all.size > MOST) all.delete(all.keys().next().value!);
  return mine.work;
}
/** Notes once an hour that a widget is still in use somewhere. Not by whom, and not how often. */
export function widgetSeen(id: string, now = Date.now()): void {
  const it = drawn().get(id);
  if (!it?.html || now - it.noted < HOUR) return;
  it.noted = now;
  void sql("update frondsight.shares set seen_at = now() where id = $1", [id]).catch(() => { it.noted = 0; });
}
