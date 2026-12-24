import { RIGHTS, type Right } from "../auth/roles.ts";
import { aboutMoney } from "../query/meaning.ts";
import { keyView, type Viewer } from "../share/view.ts";
import { Wrong } from "./wrong.ts";

/**
 * What each report tells beyond sums, so that a key or an app that may only read sums learns nothing else. `wants` is what
 * somebody needs to ask it at all. `money` and `visits` are fields, at any depth, that stay out for whoever lacks that right,
 * and `leftOut` in the answer says so. A report that does not stand in here is only for those who may read everything.
 */
interface Asks { wants?: readonly Right[]; money?: readonly string[]; visits?: readonly string[] }
const PAID = ["customers", "recurring", "payments", "revenue", "conversionRate", "revenuePerVisitor", "refunds", "firstPayments", "laterPayments", "paying", "newCustomers", "ads", "cost"];
const SUMS: Asks = {}, PEOPLE: Asks = { wants: ["read", "money"] };
export const ASKS: Record<string, Asks> = {
  get_overview: { money: PAID }, get_breakdown: { money: PAID }, get_sources: { money: PAID }, get_event: { money: ["revenue", "most", "latest"], visits: ["latest"] },
  get_visits: { wants: ["read", "visits"] }, get_visit: { wants: ["read", "visits"] }, get_live: SUMS, get_live_history: SUMS,
  get_leads: PEOPLE, get_revenue: PEOPLE, get_recurring: PEOPLE, list_accounts: PEOPLE, get_account: PEOPLE, get_stuck_accounts: PEOPLE, get_sent_messages: PEOPLE, draft_alert: PEOPLE,
  get_alerts: { money: ["matching", "accounts", "where"] }, list_events: SUMS, list_funnels: SUMS, suggest_funnels: SUMS, run_funnel: SUMS, explain_funnel: SUMS, get_retention: SUMS, get_journeys: SUMS,
  get_bots: SUMS, get_bot_pages: SUMS, list_segments: SUMS, list_notes: SUMS, get_data_status: SUMS, get_domain: SUMS,
  whoami: { wants: [] }, list_sites: SUMS, get_plan: SUMS, list_keys: { wants: ["keys"] },
  list_links: SUMS, list_exclusions: SUMS, get_search_terms: SUMS, get_ad_costs: PEOPLE,
};
const EVERYTHING: readonly Right[] = ["read", "visits", "money"];
export const wants = (name: string): readonly Right[] => (Object.hasOwn(ASKS, name) ? ASKS[name].wants ?? ["read"] : EVERYTHING);
/** The first right that is missing for a report. */
export const lacks = (name: string, rights: readonly Right[]): Right | undefined => wants(name).find(right => !rights.includes(right));

/** What somebody who may not see customers cannot ask for either, because the answer would tell it all the same. */
function refuse(args: Record<string, any>, viewer: Viewer): void {
  if (viewer.money) return;
  const no = (what: string) => { throw new Wrong("no_right", `${what} is about customers. It needs the right "${RIGHTS.money.label}".`); };
  if (/^(account|prop):/.test(String(args.by ?? ""))) no("A property of an account");
  for (const name of ["event", "goal"]) if (typeof args[name] === "string" && aboutMoney(args[name])) no(`The event ${args[name]}`);
}

/** A report, as far as these rights reach. The numbers are worked out the same way for everybody, and what is not theirs is taken out of the answer. */
export async function reportFor<T>(report: { name: string; run(site: T, args: Record<string, any>, viewer: Viewer): Promise<unknown> }, site: T, args: Record<string, any>, rights: readonly Right[]): Promise<unknown> {
  const missing = lacks(report.name, rights), viewer = keyView(rights), { money = [], visits = [] } = ASKS[report.name] ?? {};
  if (missing) throw new Wrong("no_right", `${report.name} needs the right "${RIGHTS[missing].label}".`);
  refuse(args, viewer);
  const answer = await report.run(site, args, viewer), hidden = new Map<string, Right>([...(viewer.visits ? [] : visits).map(name => [name, "visits"] as const), ...(viewer.money ? [] : money).map(name => [name, "money"] as const)]);
  if (!hidden.size) return answer;
  const found = new Map<string, Right>(), kept = without(answer, hidden, found);
  if (!found.size || !kept || typeof kept !== "object" || Array.isArray(kept)) return kept;
  return { ...kept, leftOut: { fields: [...found.keys()], why: `It needs ${[...new Set(found.values())].map(right => `the right "${RIGHTS[right].label}"`).join(" and ")}.` } };
}
/** `props` holds words of the customer, where a name of ours means something else. */
function without(value: unknown, hidden: Map<string, Right>, found: Map<string, Right>): unknown {
  if (Array.isArray(value)) return value.map(item => without(item, hidden, found));
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value).flatMap(([name, item]) => { const right = hidden.get(name); if (right) { found.set(name, right); return []; } return [[name, name === "props" ? item : without(item, hidden, found)]]; }));
}
