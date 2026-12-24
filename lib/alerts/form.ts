import { can, type Role } from "../auth/roles.ts";
import { one } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { scoreOn } from "../insights/score.ts";
import { known, type Known } from "../query/known.ts";
import { checkWords } from "./fill.ts";
import { isKind, KINDS, type Kind } from "./kinds.ts";
import { parseRule, type Rule } from "./rules.ts";
import { ticked, waysOf, type Way } from "./where.ts";

/** What stands in the form of an alert. */
export interface AlertDraft { name: string; kind: Kind; config: Record<string, unknown>; /** Words of one's own. Empty: ours. */ subject: string; body: string; /** Its own places, or null for where all alerts of the site go. */ where: string[] | null }
export type Place = Omit<Way, "stopped">;
export interface FormProps {
  siteId: string; known: Known; noun: string; currency: string; kinds: Kind[]; places: Place[];
  /** Single visits may be looked at here, so a message can say where somebody came from. */ visits: boolean;
  /** Whoever writes it may send numbers to a channel or a web address, and not only to people. */ share: boolean;
  /** Something tells this site about payments, and about subscriptions. */ paid: boolean; plans: boolean;
  /** What each kind begins with. */ start: Record<Kind, Record<string, unknown>>;
}

const START: Record<Kind, Record<string, unknown>> = {
  event: { event: { event: "" }, once: false, only: [] }, payment: { which: "all", from: null, only: [] }, trial: { what: "begins", only: [] }, traffic: { jump: true, stop: true },
  stuck: { after: "created", until: { event: "" }, hours: 48 }, quiet: { event: "any", days: 7 }, likely: {}, shield: {}, broken: {},
};

/** What there is to choose on some site. Nothing notices a rush of fake visits yet, so nobody is offered that. */
export const OFFERED: Kind[] = (Object.keys(KINDS) as Kind[]).filter(kind => kind !== "shield");
/** Only what something here can notice. Nobody waits for a message that never comes. `now` is the kind of an alert that is there already, which stays in the list whatever else does. */
export const kindsOf = (site: Site, now?: Kind): Kind[] => (Object.keys(KINDS) as Kind[]).filter(kind => kind === now || (OFFERED.includes(kind) && (kind !== "likely" || scoreOn(site))));

/** Everything that the form needs to know about a site. */
export async function formOf(site: Site, role: Role, now?: Kind): Promise<FormProps> {
  const [names, ways, money] = await Promise.all([known(site.id), waysOf(site), one<{ paid: boolean; plans: boolean }>(`select connected or exists (select 1 from frondsight.events where site_id = $1 and revenue is not null) as paid, connected or exists (select 1 from frondsight.subscriptions where site_id = $1) as plans
    from (select exists (select 1 from frondsight.stripe_connections where site_id = $1) or exists (select 1 from frondsight.payment_connections where site_id = $1) as connected) c`, [site.id])]);
  return { siteId: site.id, known: names, noun: site.account_noun, currency: site.currency, kinds: kindsOf(site, now), places: ways.map(({ stopped: _, ...way }) => way), visits: site.single_visits, share: can(role, "share"), ...money!, start: START };
}

export const draftOf = (rule: Rule, places: Place[]): AlertDraft => ({ name: rule.name, kind: rule.kind, config: rule.config as unknown as Record<string, unknown>, subject: rule.subject ?? "", body: rule.body ?? "", where: ticked(rule.to_whom, places) });

const short = (value: string | undefined) => (value ?? "").trim();
/**
 * A link can carry a whole alert, which is how an assistant hands one over, or only what it begins with, as from the page of
 * an event. Nothing is saved before somebody has looked at it.
 */
export function readDraft(query: { draft?: string; kind?: string; event?: string; page?: string }, { places, kinds }: Pick<FormProps, "places" | "kinds">): { draft: AlertDraft; problem?: string } {
  const empty = (kind: Kind, config = START[kind]): AlertDraft => ({ name: "", kind, config, subject: "", body: "", where: null });
  if (query.draft) {
    try {
      const { name, subject, text, body, where, ...rest } = JSON.parse(query.draft) ?? {}, rule = parseRule({ ...rest, name: name || "Alert" });
      if (!kinds.includes(rule.kind)) throw new Error("Nothing on this site could notice that yet.");
      return { draft: { name: name ? rule.name : "", kind: rule.kind, config: rule.config as unknown as Record<string, unknown>, subject: checkWords(subject, "subject"), body: checkWords(text ?? body, "text"), where: Array.isArray(where) ? where.filter(place => places.some(way => way.place === place)) : null } };
    } catch (error) { return { draft: empty("event"), problem: error instanceof SyntaxError ? "The link is not complete." : (error as Error).message }; }
  }
  const event = short(query.event), page = short(query.page), kind = isKind(query.kind) && kinds.includes(query.kind) ? query.kind : "event";
  return { draft: empty(kind, kind === "event" && (event || page) ? { ...START.event, event: page ? { page: page.slice(0, 300) } : { event: event.slice(0, 80) } } : undefined) };
}
