import { sql } from "../core/db.ts";
import { kept } from "../core/kept.ts";
import type { Site } from "../core/sites.ts";
import { date } from "../format.ts";
import { taggedUrl, type Tags } from "../links.ts";
import { ask } from "../query/ask.ts";
import { load, NONE, pathOf, sourceReport, wayTo, type Step } from "../query/attribution.ts";
import { notExcluded } from "../query/filters.ts";
import { visitorsSql } from "../query/people.ts";
import { isoDate, localMidnight, type Range } from "../query/range.ts";
import type { Viewer } from "../share/view.ts";
import { isFrom, linkOf, serviceAt, SERVICES, type Service } from "./links.ts";
import { isDomain } from "./texts.ts";
import type { Note } from "./types.ts";

/**
 * What a note brought: the 48 hours after it beside the 48 hours before. For a post these are the visitors that its service
 * sent, and what came of them, as the page about sources counts it: everything goes to the first visit. Somebody else can have
 * written there on the same day, and apps often keep to themselves where a visitor comes from, so that is an estimate. Only a
 * post with a tagged link of its own is told from all others. For everything else, such as a release, it is the whole site.
 */
const HOURS = 48, HOUR = 3_600_000;
export interface Figures {
  visitors: number; /** Those who came directly, or from an app that does not say so. */ direct: number;
  leads: number; signups: number; customers: number; /** In the currency of the site. Null for whoever may see no amounts. */ revenue: number | null;
}
export interface Brought {
  /** What was counted: the visits over one saved link, those from one service, or all of them. */ of: "link" | "service" | "site"; /** The name of the link or of the service. */ name: string | null; estimate: boolean;
  /** How much of the 48 hours has passed. The hours before are as many, so the two can be held against each other. */ hours: number; running: boolean;
  from: string; after: Figures; before: Figures;
}
const period = (from: Date, to: Date): Range => ({ key: "custom", from, to, label: "", days: 2, months: 0, previousFrom: from, previousTo: from, versus: "none", bucket: "day", buckets: [], usual: "day" });
const said = (value: string | null | undefined) => (value && value !== NONE ? value : null);

async function visitorsOf(site: Site, range: Range, service: Pick<Service, "hosts" | "sources"> | null): Promise<Pick<Figures, "visitors" | "direct">> {
  // The same as `isFrom`, in the words of the database.
  const mine = service ? "(s.utm_source = any($5::text[]) or exists (select 1 from unnest($4::text[]) h where h in (s.referrer_host, s.utm_source) or right(s.referrer_host, length(h) + 1) = '.' || h or right(s.utm_source, length(h) + 1) = '.' || h))" : "true";
  const count = (which: string) => `(select ${visitorsSql("s")} from frondsight.sessions s where s.site_id = $1 and s.started_at >= $2 and s.started_at < $3 and ${notExcluded("s")} and ${which})`;
  const [row] = await ask<Pick<Figures, "visitors" | "direct">>(site.id, `select ${count(mine)} as visitors, ${count("s.channel = 'Direct'")} as direct`, [site.id, range.from, range.to, ...(service ? [service.hosts, service.sources] : [])]);
  return row;
}
async function figures(site: Site, range: Range, service: Pick<Service, "hosts" | "sources"> | null): Promise<Figures> {
  const [visits, { people, payments, customers, signups, leads }] = await Promise.all([visitorsOf(site, range, service), load(site, range, { by: service ? ["referrer", "utm_source"] : [], signups: true, leads: true })]);
  const counts = (path: Step[]) => !service || !!path[0] && isFrom(service, said(path[0].values[0]), said(path[0].values[1])), way = (who: string | null, end: number) => { const person = who === null ? undefined : people.get(who); return person ? pathOf(person, end) : []; };
  return {
    ...visits, leads: leads.filter(lead => counts(wayTo(lead, people))).length, signups: [...signups].filter(([who, at]) => counts(way(who, at))).length, customers: customers.filter(({ who, at }) => counts(way(who, at))).length,
    revenue: payments.reduce((sum, { who, won, revenue }) => sum + (counts(won === null ? [] : way(who, won)) ? revenue : 0), 0),
  };
}
async function linkFigures(site: Site, range: Range, linkId: string): Promise<Figures> {
  const { rows, direct } = await sourceReport(site, range, { by: "link" }), row = rows.find(({ value }) => value === linkId);
  return { visitors: row?.visitors ?? 0, direct, leads: row?.leads ?? 0, signups: row?.signups ?? 0, customers: row?.customers ?? 0, revenue: row?.revenue ?? 0 };
}

/** The service whose visitors a note can have brought. A release at GitHub is not there to send any. */
function serviceBehind({ kind, link, word }: Pick<Note, "kind" | "link" | "word">): Service | null {
  if (kind === "source") return word ? serviceAt(word) : null;
  const linked = link ? linkOf(link) : null;
  return linked && (linked.post || kind === "mention") ? linked.service : null;
}
/** What a note brought, or null when it is about a time that has yet to come. */
export async function brought(site: Site, note: Pick<Note, "kind" | "link" | "word" | "day" | "at" | "linkId">, viewer: Pick<Viewer, "money">, now = new Date()): Promise<Brought | null> {
  const [year, month, day] = note.day.split("-").map(Number), start = note.at ? new Date(note.at) : localMidnight(year, month, day, site.timezone), passed = Math.min(HOURS * HOUR, now.getTime() - start.getTime()), running = passed < HOURS * HOUR;
  if (passed <= 0) return null;
  const [link] = note.linkId ? await sql<{ name: string }>("select name from frondsight.links where site_id = $1 and id = $2", [site.id, note.linkId]) : [], service = link ? null : serviceBehind(note);
  const figuresOf = (range: Range) => (link ? linkFigures(site, range, note.linkId!) : figures(site, range, service));
  // The same for everybody, and the amounts are taken out for whoever may not see them.
  const { after, before } = await kept(site.id, `brought ${start.toISOString()} ${running} ${link ? note.linkId : service ? [...service.hosts, ...service.sources] : "all"}`, running ? 60 : 300, async () => {
    const [after, before] = await Promise.all([figuresOf(period(start, new Date(start.getTime() + passed))), figuresOf(period(new Date(start.getTime() - passed), start))]);
    return { after, before };
  });
  const shown = (all: Figures): Figures => ({ ...all, revenue: viewer.money ? all.revenue : null });
  return { of: link ? "link" : service ? "service" : "site", name: link?.name ?? service?.label ?? null, estimate: !!service, hours: Math.max(1, Math.round(passed / HOUR)), running, from: start.toISOString(), after: shown(after), before: shown(before) };
}

/**
 * A tagged link for the next post on a service, ready to be saved, so that what the post brings can be told from everything
 * else there. Each one gets a campaign of its own with the day in it. `address` is the page that the post leads to.
 */
export async function nextLink(site: Site, on: keyof typeof SERVICES, address?: string, now = new Date()): Promise<{ name: string; url: string; tags: Tags }> {
  const { label, sources: [source], medium } = SERVICES[on], home = site.hostnames.find(isDomain);
  if (!address && !home) throw new Error("Say which page the post leads to.");
  const name = `${source}-${isoDate(now, site.timezone)}`, taken = new Set((await sql<{ name: string }>("select utm_campaign as name from frondsight.links where site_id = $1 and utm_source = $2 and starts_with(utm_campaign, $3)", [site.id, source, name])).map(link => link.name));
  let n = 1;
  while (taken.has(n === 1 ? name : `${name}-${n}`)) n++;
  const tags: Tags = { utm_source: source, utm_medium: medium, utm_campaign: n === 1 ? name : `${name}-${n}` };
  return { name: `${label}, ${date(now, site.timezone)}${n === 1 ? "" : ` (${n})`}`, url: taggedUrl(address || `https://${home}/`, tags), tags };
}
