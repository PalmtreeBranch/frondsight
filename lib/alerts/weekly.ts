import { sql } from "../core/db.ts";
import { publicUrl } from "../core/env.ts";
import { plural, type Site } from "../core/sites.ts";
import { productTotals } from "../query/accounts.ts";
import { moneyReport, UNKNOWN } from "../query/attribution.ts";
import { listFunnels, runFunnel } from "../query/funnels.ts";
import { isoDate, localDate, resolveRange } from "../query/range.ts";
import { leadReport } from "../query/leads.ts";
import { hasSubscriptions, recurringTotals } from "../query/recurring.ts";
import { webOverview } from "../query/web.ts";
import { money } from "../format.ts";
import { gapText } from "../usage/gaps.ts";
import { refusedDays } from "../usage/meter.ts";
import { standing } from "../workspace/standing.ts";
import { countMatches, listRules, waitingRules } from "./rules.ts";
import type { Message } from "../mail.ts";
import { canReach, notify } from "./notify.ts";

const number = new Intl.NumberFormat("en-GB");
const change = (now: number, before: number) => (before === now ? "the same as the week before" : `${number.format(before)} the week before`);

/** Last Monday to Sunday, in plain sentences. Counts come first, because at this size a percentage says little. */
export async function weeklyMessage(site: Site, now = new Date()): Promise<Message> {
  const today = localDate(now, site.timezone), sinceMonday = (today.weekday + 6) % 7;
  const date = (back: number) => isoDate(new Date(now.getTime() - back * 86_400_000), site.timezone);
  const range = resolveRange({ from: date(sinceMonday + 7), to: date(sinceMonday + 1) }, site.timezone, now);
  const nouns = plural(site.account_noun), counted = (n: number, word: string) => `${number.format(n)} ${word} ${n === 1 ? site.account_noun : nouns}`;
  const [web, product, before, revenue, funnels, rules, recurring] = await Promise.all([
    webOverview(site, range), productTotals(site, range.from, range.to), productTotals(site, range.previousFrom, range.previousTo), moneyReport(site, range), listFunnels(site.id), listRules(site.id), hasSubscriptions(site.id).then(has => (has ? recurringTotals(site, range) : null)),
  ]);
  const lines: Message["lines"] = [
    { text: `${counted(product.created, "new")}, ${change(product.created, before.created)}` },
    { text: `${counted(product.active, "active")}, ${change(product.active, before.active)}` },
    { text: `${number.format(web.totals.visitors)} ${web.totals.visitors === 1 ? "visitor" : "visitors"}, ${change(web.totals.visitors, web.previous.visitors)}` },
  ];
  if (product.leads || before.leads) {
    const top = (await leadReport(site, range, {}, now)).rows.find(row => row.value !== UNKNOWN && row.leads >= 1);
    lines.push({ text: `${number.format(product.leads)} ${product.leads === 1 ? "lead" : "leads"}, ${change(product.leads, before.leads)}${top ? `. Most came from ${top.value} (${number.format(Math.round(top.leads))})` : ""}`, url: publicUrl() ? `${publicUrl()}/${site.id}/leads` : undefined });
  }
  if (product.revenue || before.revenue) {
    const top = revenue.rows.find(row => row.value !== UNKNOWN && row.revenue > 0);
    lines.push({ text: `${money(product.revenue, site.currency)} in revenue, ${money(before.revenue, site.currency)} the week before${top ? `. Most came from ${top.value} (${money(top.revenue, site.currency)})` : ""}` });
  }
  if (recurring) {
    const { opening, closing, moves } = recurring.totals, write = (value: number) => money(Math.round(value), site.currency), more = Math.round(closing) - Math.round(opening);
    const said = [[moves.new.payers, "new"], [moves.returned.payers, "came back"], [moves.upgraded.payers, "upgraded"], [moves.downgraded.payers, "downgraded"], [moves.lost.payers, "left"]].filter(([payers]) => payers).map(([payers, word]) => `${number.format(payers as number)} ${word}`);
    lines.push({ text: `${write(closing)} in recurring revenue a month, ${more ? `${write(Math.abs(more))} ${more > 0 ? "more" : "less"} than a week earlier` : "the same as a week earlier"}${said.length ? `. ${new Intl.ListFormat("en-GB").format(said)}` : ""}`, url: publicUrl() ? `${publicUrl()}/${site.id}/revenue?view=recurring` : undefined });
  }
  for (const funnel of funnels.slice(0, 3)) {
    const result = await runFunnel(site, funnel, range, undefined, now);
    if (!result.entered) continue;
    const worst = result.steps.map((step, i) => ({ step, next: result.steps[i + 1] })).filter(item => item.next).sort((a, b) => b.step.dropped + b.step.waiting - a.step.dropped - a.step.waiting)[0];
    const lost = worst ? worst.step.dropped + worst.step.waiting : 0;
    lines.push({ text: `${funnel.name}: ${result.completed} of ${result.entered} finished${lost ? `. ${lost} have not reached "${worst.next!.label}"` : ""}`, url: publicUrl() ? `${publicUrl()}/${site.id}/funnels/${funnel.id}` : undefined });
  }
  const waiting = await waitingRules(site, rules);
  for (const rule of rules.filter(rule => rule.enabled && !waiting.has(rule.id)).slice(0, 5)) {
    const stuck = await countMatches(site.id, rule);
    if (stuck) lines.push({ text: `${rule.name}: ${number.format(stuck)} ${stuck === 1 ? site.account_noun : nouns} right now`, url: publicUrl() ? `${publicUrl()}/${site.id}/alerts/${rule.id}` : undefined });
  }
  return { subject: `${site.name}, week of ${isoDate(range.from, site.timezone)}`, intro: "What happened last week, Monday to Sunday.", lines, footer: gapText(await refusedDays(site.workspace_id), range), link: publicUrl() ? { label: "Open the overview", url: `${publicUrl()}/${site.id}` } : undefined };
}

export async function sendWeeklyIfDue(site: Site, now = new Date()): Promise<boolean> {
  const local = localDate(now, site.timezone);
  if (!site.weekly_summary || local.weekday !== 1 || local.hour < 8 || !(await canReach(site)) || !(await standing(site.workspace_id)).reports) return false;
  const today = isoDate(now, site.timezone);
  // Claim the day first, so two processes cannot both send. A failed send gives the day back.
  const claimed = await sql("update frondsight.sites set last_weekly_on = $2 where id = $1 and last_weekly_on is distinct from $2::date returning id", [site.id, today]);
  if (!claimed.length) return false;
  try { await notify(site, await weeklyMessage(site, now), "weekly", { type: "summary.week" }); return true; }
  catch (error) {
    await sql("update frondsight.sites set last_weekly_on = $2 where id = $1", [site.id, site.last_weekly_on]);
    throw error;
  }
}
