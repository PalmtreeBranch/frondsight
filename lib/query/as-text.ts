import type { Site } from "../core/sites.ts";
import { date, dateTime, duration, money, several } from "../format.ts";
import { accountName, STATUS } from "../names.ts";
import { onlyPaid } from "../payments/owner.ts";
import type { Viewer } from "../share/view.ts";
import { LINES, wayText } from "../way-text.ts";
import { creditWords } from "../way-here.ts";
import { askOne } from "./ask.ts";
import { accountPath } from "./attribution.ts";
import { accountSubscriptions } from "./recurring.ts";
import { accountVisits, accountWay, countSteps, untilWords, type WayQuestion } from "./timeline.ts";
import { lengthOf, visitOf, type WholeVisit } from "./visits.ts";

/** What is known about a visit besides its steps, by the names that stand on its page. */
export function visitFacts(site: Site, visit: WholeVisit, now: number): [string, string | null][] {
  const { tags } = visit, length = lengthOf(visit, now), known = visit.known === "account" && onlyPaid(visit.account!.id) ? "By their payment" : { account: "Signed in", user: "Signed in", visitor: "On other days too, because they agreed to it", day: "On this day only" }[visit.known];
  return [["Channel", visit.channel], ["Site", visit.referrer], ["Source", tags.source], ["Medium", tags.medium], ["Campaign", tags.campaign], ["Content", tags.content], ["Term", tags.term], ...Object.entries(visit.clickIds).map(([key, value]): [string, string] => [`Click id ${key}`, value]), ["Host", visit.hostname], ["First page", visit.entry], ["Last page", visit.page],
    ["Place", visit.place], ["Device", [visit.device, visit.browser, visit.os].filter(Boolean).join(", ") || null], ["Length", length === null ? "Here now" : duration(length)], ["Pages", String(visit.pages)], ["Has paid", visit.paid ? money(visit.paid, site.currency) : null], ["Recognised", visit.user ? `Signed in as ${visit.user}` : known]];
}

/** One visit as Markdown. Null when it is not there, or may not be looked at. */
export async function visitText(site: Site, viewer: Viewer, id: string): Promise<string | null> {
  const visit = await visitOf(site, viewer, id);
  if (!visit) return null;
  const steps = visit.entries.map(({ open: _, amount = null, currency = null, ...entry }) => ({ ...entry, amount, currency, user: null, visit: null }));
  return wayText({ title: visit.account?.name ?? visit.name, facts: [["Started", dateTime(visit.since, site.timezone)], ...visitFacts(site, visit, Date.now())], way: { steps, visits: [] }, open: new Map(visit.entries.map(entry => [entry.id, entry.open])), left: visit.left, timezone: site.timezone });
}

/** What one account did as Markdown, its latest steps from the first to the last. Null when there is no such account. */
export async function accountText(site: Site, accountId: string, asked: Pick<WayQuestion, "user" | "day"> = {}): Promise<string | null> {
  const account = await askOne<{ props: Record<string, unknown>; created_at: Date | null; attributed_by: string | null; first_seen_at: Date | null; revenue: number }>(site.id, `select a.props, a.created_at, a.attributed_by, a.first_seen_at,
    (select coalesce(sum(e.revenue), 0)::float8 from frondsight.events e where e.site_id = a.site_id and e.account_id = a.id and e.currency = $3) as revenue from frondsight.accounts a where a.site_id = $1 and a.id = $2`, [site.id, accountId, site.currency]);
  if (!account) return null;
  const [path, subscriptions, way] = await Promise.all([accountPath(site, accountId), accountSubscriptions(site.id, accountId), accountWay(site, accountId, { ...asked, limit: LINES })]);
  const [visits, all] = await Promise.all([accountVisits(site, accountId, path), way.more ? countSteps(site, accountId, asked) : 0]);
  const day = (at: Date | null) => at && date(at, site.timezone), first = path.steps[0];
  return wayText({
    title: accountName(site, accountId, account.props), timezone: site.timezone, way, left: all - way.steps.length,
    facts: [["Id", accountId], ["Only the person", asked.user], ["Only the day", asked.day], ["Created", day(account.created_at)], ["Paid", account.revenue ? money(account.revenue, site.currency) : null], ...subscriptions.filter(own => own.status !== "ended").map((own): [string, string] => ["Subscription", `${own.plan ?? "No plan"}, ${STATUS[own.status]}, ${money(Math.round(own.monthly), own.currency)} a month`]),
      ["Came from", first ? [first.channel, first.source, first.medium, first.campaign].filter(Boolean).join(", ") : null], ...Object.entries(account.props).map(([key, value]): [string, string] => [`Property ${key.replace(/[^\w .-]/g, " ").slice(0, 60)}`, String(value)])],
    words: [creditWords(account.attributed_by, { first: visits.first ?? first?.at ?? null, seen: account.first_seen_at, born: account.created_at, timezone: site.timezone }), untilWords(visits.toSignup, "the signup"), untilWords(visits.toPayment, "the first payment"), several(visits.visits, "visit") + "."],
  });
}
