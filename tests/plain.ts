import { insert, makeSite, sql } from "./helpers.ts";
import type { Site } from "../lib/core/sites.ts";
import { DIMENSIONS, FILTER_KEYS, filterName, filtersFor, filtersOfTests, testsFor, type FilterKey, type Filters } from "../lib/query/filters.ts";
import { sourceName } from "../lib/services.ts";

/**
 * A small made-up site, and the slow way to say whom a filter lets through: every row is looked at on its own, in plain
 * JavaScript, by what the documentation says. Whatever a report says about the same filter has to be the same.
 */
export interface Visit { id: string; visitor_id: string; user_id: string | null; account_id: string | null; started_at: Date; last_at: Date; pageviews: number; custom_events: number; entry_path: string; exit_path: string; channel: string; referrer_host: string | null; utm_source: string | null; utm_medium: string | null; utm_campaign: string | null; utm_content: string | null; utm_term: string | null; campaign_id: string | null; country: string | null; region: string | null; city: string | null; device: string | null; browser: string | null; os: string | null; hostname: string | null }
export interface Happened { id: number; ts: Date; name: string; source: string; visitor_id: string | null; session_id: string | null; user_id: string | null; account_id: string | null; path: string | null; revenue: number | null; currency: string | null; props: Record<string, unknown> }
export interface Account { id: string; props: Record<string, unknown>; created_at: Date | null; excluded: boolean; channel: string | null; referrer_host: string | null; utm_source: string | null; utm_medium: string | null; utm_campaign: string | null; utm_content: string | null; utm_term: string | null; campaign_id: string | null; landing_path: string | null; attributed_by: string | null; country: string | null; region: string | null; device: string | null; browser: string | null; os: string | null; hostname: string | null }
export interface User { id: string; account_id: string | null }
export interface Lead { id: string; at: Date; visitor_id: string | null; session_id: string | null; user_id: string | null; account_id: string | null }
export interface Subscription { id: string; account_id: string | null; status: string; ended_at: Date | null; changes: { at: Date; monthly: number | null; how: string }[] }
export interface World { site: Site; now: Date; visits: Visit[]; events: Happened[]; accounts: Account[]; users: User[]; leads: Lead[]; subscriptions: Subscription[] }

/** The same numbers every time, so that what fails today fails tomorrow. */
function dice(seed: number) { let a = seed; const roll = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296; }; return { roll, below: (n: number) => Math.floor(roll() * n), one: <T>(list: readonly T[]): T => list[Math.floor(roll() * list.length)], often: (share: number) => roll() < share }; }

const CHANNELS = ["Direct", "Email", "Organic search", "Paid search", "Referral"], HOSTS = [null, null, "google.com", "t.co", "news.ycombinator.com", "somewhere.example"], SOURCES = [null, null, "google", "twitter", "newsletter", "x", "50%_off", "o'brien", "back\\slash"];
const PAGES = ["/", "/blog", "/blog/first", "/blogger", "/Blog/Second", "/50%", "/a_b", "/it's", "/back\\slash", "/pricing"], EVENTS = ["signup", "call", "demo_booked", "paid", "lead"];
const PLACES: [string | null, string | null, string | null][] = [["SE", "Stockholm", "Stockholm"], ["SE", "Stockholm", "Solna"], ["US", "Illinois", "Springfield"], ["US", "Missouri", "Springfield"], ["MC", null, "Monaco"], ["DE", "Berlin", "Berlin"], ["SE", null, null], [null, null, null]];
export const DAY = 86_400_000;

/** `days` is how far back it goes, and `now` when it ends. */
export async function makeWorld({ seed = 7, visits: count = 150, days = 40, now = new Date("2026-12-22T12:00:00Z") } = {}): Promise<World> {
  const site = await makeSite("s1", { single_visits: true, short_days: 3 }), { roll, below, one, often } = dice(seed), uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const ago = (days: number) => new Date(now.getTime() - days * DAY), from = () => { const channel = one(CHANNELS), direct = channel === "Direct", number = !direct && often(.3); return { channel, referrer_host: direct ? null : one(HOSTS), utm_source: direct ? null : one(SOURCES), utm_medium: direct ? null : one([null, "email", "cpc"]), utm_campaign: direct ? null : number ? one(["123456789", "spring-launch"]) : one([null, "spring_sale", "autumn"]), utm_content: direct ? null : one([null, "blue", "red%"]), utm_term: direct ? null : one([null, "analytics"]), campaign_id: number ? "123456789" : null }; };
  const machine = () => ({ device: one(["Desktop", "Mobile", null]), browser: one(["Chrome", "Safari", null]), os: one(["macOS", "iOS", null]), hostname: one(["example.com", "app.example.com", null]) });

  const accounts: Account[] = Array.from({ length: 24 }, (_, i) => {
    const known = often(.7), place = one(PLACES), props = JSON.parse(one(['{"plan":"Pro"}', '{"plan":"pro","seats":5}', '{"plan":"Free","seats":12,"vip":true}', '{"plan":"50%_o\'ff\\\\"}', '{"__proto__":"x","plan.not":"odd"}', "{}"])) as Record<string, unknown>, { campaign_id, ...source } = from();
    return { id: `a${i}`, props, created_at: often(.85) ? ago(roll() * days) : null, excluded: i % 9 === 8, ...(known ? { ...source, campaign_id, landing_path: one([...PAGES, null]), attributed_by: one(["visit", "signup"]) } : { channel: null, referrer_host: null, utm_source: null, utm_medium: null, utm_campaign: null, utm_content: null, utm_term: null, campaign_id: null, landing_path: null, attributed_by: null }), ...(often(.5) ? { country: place[0], region: place[1], ...machine() } : { country: null, region: null, device: null, browser: null, os: null, hostname: null }) };
  });
  const users: User[] = Array.from({ length: 34 }, (_, i) => ({ id: `u${i}`, account_id: often(.75) ? one(accounts).id : null }));
  for (const account of accounts) await insert("accounts", { site_id: "s1", ...account, props: JSON.stringify(account.props), first_seen_at: account.created_at ?? ago(days), auto_channel: account.channel });
  for (const user of users) await insert("users", { site_id: "s1", ...user });

  const visits: Visit[] = [], events: Happened[] = [], leads: Lead[] = [], subscriptions: Subscription[] = [];
  const happened = async (row: Omit<Happened, "id" | "props"> & { props?: Record<string, unknown> }) => { const made = await insert("events", { site_id: "s1", props: "{}", ...row, ...(row.props ? { props: JSON.stringify(row.props) } : {}) }); events.push({ props: {}, ...row, id: Number(made.id) }); };
  for (let i = 0; i < count; i++) {
    const lasting = often(.4), visitor = lasting ? `p${String(below(25)).padStart(18, "0")}` : `d${String(below(count * .7)).padStart(18, "0")}`, user = often(.45) ? one(users) : null, account = user ? user.account_id : often(.08) ? one(accounts).id : null;
    // A page that stays open on a wall makes a visit that goes on for days. Such ones begin shortly before the last thirty, and so do some that a lead is told of much later.
    const wall = i % 19 === 7, any = ago(roll() * days), started = wall || i % 44 === 36 ? ago(days * .8 + i % 5) : any, pages = Array.from({ length: 1 + below(4) }, () => one(PAGES)), own = Array.from({ length: often(.5) ? 1 + below(2) : 0 }, () => one(EVENTS)), [country, region, city] = one(PLACES), minutes = 60_000 * (1 + below(5)), gap = wall ? 2 * DAY : minutes;
    const visit: Visit = { id: uuid(i + 1), visitor_id: visitor, user_id: user?.id ?? null, account_id: account, started_at: started, last_at: new Date(+started + gap * (pages.length + own.length)), pageviews: pages.length, custom_events: own.length, entry_path: pages[0], exit_path: pages.at(-1)!, ...from(), country, region, city, ...machine() };
    visits.push(visit);
    await insert("sessions", { site_id: "s1", ...visit, auto_channel: visit.channel });
    // Whoever signed in on one page and goes on to one that sends no name is known by the visit, and not by the event.
    const said = () => (often(.7) ? { user_id: visit.user_id, account_id: visit.account_id } : { user_id: null, account_id: null });
    for (const [n, path] of pages.entries()) await happened({ ts: new Date(+started + n * gap), name: "$pageview", source: "browser", visitor_id: visitor, session_id: visit.id, ...said(), path, revenue: null, currency: null });
    for (const [n, name] of own.entries()) await happened({ ts: new Date(+started + (pages.length + n) * gap), name, source: "browser", visitor_id: visitor, session_id: visit.id, ...said(), path: pages.at(-1)!, revenue: null, currency: null });
    // What a server tells while they are there, by the account alone, by somebody else of it, or by them.
    if (account && often(.35)) await happened({ ts: new Date(+started + gap / 2), name: one(["demo_booked", "report_made", "invoice_paid"]), source: "server", visitor_id: null, session_id: null, user_id: one([null, visit.user_id, "u0"]), account_id: account, path: null, revenue: null, currency: null });
    if (often(.1)) { const lead = { id: `l${i}`, at: new Date(+started + gap), visitor_id: visitor, session_id: visit.id, user_id: visit.user_id, account_id: visit.account_id }; leads.push(lead); await insert("leads", { site_id: "s1", ...lead, source: "browser", kind: "Demo", kind_key: "demo", props: "{}" }); }
  }
  // What a server says of a visit with a time of its own: a lead from before it or from after it, and what came of it days later. And what is left of a visit that is gone.
  for (const [i, visit] of visits.entries()) {
    const { visitor_id, user_id, account_id } = visit, of = { source: i % 2 ? "server" : "browser", visitor_id, user_id, account_id, path: null, revenue: null, currency: null }, at = (days: number) => new Date(Math.min(+visit.started_at + days * DAY, +now - 1000));
    if (i % 11 === 3) await happened({ ...of, ts: at(i % 4 < 2 ? 12 : -12), name: "lead", session_id: visit.id });
    if (i % 11 === 4) await happened({ ...of, ts: at(6), name: "call", source: "server", session_id: visit.id });
    if (i % 17 === 5) await happened({ ...of, ts: at(.01), name: one(EVENTS), source: "browser", session_id: uuid(90_000 + i) });
  }
  // Away from every visit: payments, renewals, refunds, and what happened to somebody nobody ever saw.
  for (let i = 0; i < 60; i++) {
    const who = often(.1) ? { user_id: null, account_id: null } : often(.15) ? { user_id: one(users.filter(user => !user.account_id)).id, account_id: null } : { user_id: null, account_id: one(accounts).id };
    const [name, revenue, props] = one<[string, number | null, Record<string, unknown>]>([["invoice_paid", 100, { reason: "renewal" }], ["invoice_paid", 250, {}], ["checkout_paid", 40, {}], ["refund", -30, {}], ["demo_booked", null, {}], ["trial_started", null, {}], ["report_made", null, {}]]);
    await happened({ ts: ago(roll() * days), name, source: revenue === null ? "server" : "stripe", visitor_id: null, session_id: null, ...who, path: null, revenue, currency: revenue === null ? null : "SEK", props });
  }
  for (let i = 0; i < 8; i++) {
    const account = one(accounts), at = ago(roll() * days), short = i % 4 === 3, monthly = i % 3 === 2 ? 0 : 90, ended = short ? new Date(+at + DAY / 2) : null, sub: Subscription = { id: `sub${i}`, account_id: i === 1 ? null : account.id, status: short ? "ended" : "active", ended_at: ended, changes: [{ at, monthly, how: "start" }, ...(ended ? [{ at: ended, monthly: 0, how: "seen" }] : [])] };
    subscriptions.push(sub);
    await insert("subscriptions", { site_id: "s1", id: sub.id, source: "stripe", account_id: sub.account_id, status: sub.status, currency: "SEK", monthly, started_at: at, ended_at: ended, props: "{}" });
    for (const change of sub.changes) await insert("subscription_changes", { site_id: "s1", subscription_id: sub.id, ...change });
  }
  // Subscriptions that began, half of them after a trial, and trials that went on by an event that the site sends itself.
  for (let i = 0; i < 3; i++) await happened({ ts: ago(roll() * days), name: "trial_converted", source: "server", visitor_id: null, session_id: null, user_id: null, account_id: one(accounts).id, path: null, revenue: null, currency: null, props: {} });
  for (let i = 0; i < 12; i++) await happened({ ts: ago(roll() * days), name: "subscription_started", source: "stripe", visitor_id: null, session_id: null, user_id: null, account_id: one(accounts).id, path: null, revenue: null, currency: null, props: i % 2 ? { plan: "Growth", trial: true } : { plan: "Growth" } });
  await sql("analyze frondsight.sessions, frondsight.events, frondsight.accounts, frondsight.users");
  return { site, now, visits, events, accounts, users, leads, subscriptions };
}

type Test = "is" | "not" | "has" | "hasnt" | "least" | "most";
export interface Wanted { key: string; test: Test; values: string[] }
const NONE = "(none)";
/** "/blog/*" is every page below, and the page itself. */
const isPage = (value: string, wanted: string) => value === wanted || (wanted.endsWith("*") && (value.startsWith(wanted.slice(0, -1)) || (wanted.endsWith("/*") && wanted !== "/*" && value === wanted.slice(0, -2))));
const contains = (value: string, wanted: string) => value.toLowerCase().includes(wanted.toLowerCase());

/** One judge for a world. Each answers for one row, with everything that a filter asks. */
export function judge({ site, now, visits, events, accounts, users, leads, subscriptions }: World) {
  const byId = <T extends { id: string }>(list: T[]) => new Map(list.map(row => [row.id, row])), visitOf = byId(visits), accountOf = byId(accounts), userOf = byId(users), excluded = (id: string | null) => id !== null && !!accountOf.get(id)?.excluded;
  const inside = (visit: Visit) => events.filter(event => event.session_id === visit.id || (event.session_id === null && event.account_id !== null && event.account_id === visit.account_id && +event.ts >= +visit.started_at && +event.ts <= +visit.last_at + 60_000 && (event.user_id === null || visit.user_id === null || event.user_id === visit.user_id)));
  const FROM: Record<string, "channel" | "referrer_host" | "utm_source" | "utm_medium" | "utm_campaign" | "utm_content" | "utm_term"> = { channel: "channel", referrer: "referrer_host", utm_source: "utm_source", utm_medium: "utm_medium", utm_campaign: "utm_campaign", utm_content: "utm_content", utm_term: "utm_term" };
  const REST: Record<string, "country" | "region" | "device" | "browser" | "os" | "hostname"> = { country: "country", region: "region", device: "device", browser: "browser", os: "os", host: "hostname" };

  /** What a visit or an account says about a field. Undefined when it cannot say anything. */
  function said(row: Visit | Account, key: string, whole: boolean): string | null | undefined {
    const source = row.utm_source ?? row.referrer_host, visit = "started_at" in row ? row : null;
    if (key === "service") return source === null ? null : sourceName(source);
    if (key === "entry") return visit ? visit.entry_path : (row as Account).landing_path;
    if (key === "exit") return visit?.exit_path;
    if (key === "city") return !visit ? undefined : visit.city === null || !whole ? visit.city : visit.country === null ? null : `${visit.country}:${visit.region ?? ""}:${visit.city}`;
    if (key === "region" && whole) return row.region === null || row.country === null ? null : `${row.country}:${row.region}`;
    return key in FROM ? row[FROM[key]] : row[REST[key]];
  }
  function field(row: Visit | Account, { key, test, values }: Wanted): boolean {
    if (test === "not" || test === "hasnt") return !field(row, { key, test: test === "not" ? "is" : "has", values });
    const place = key === "region" || key === "city", bare = said(row, key, false), whole = said(row, key, true);
    if (bare === undefined) return false;
    if (test === "has") return bare !== null && values.some(value => contains(bare, value));
    return values.some(value => (value === NONE ? whole === null : whole === null || bare === null ? place && bare !== null && !value.includes(":") && bare.toLowerCase() === value.toLowerCase()
      : place && !value.includes(":") ? bare.toLowerCase() === value.toLowerCase() : key === "entry" || key === "exit" ? isPage(whole!, value) : whole === value)
      || (key === "utm_campaign" && /^\d+$/.test(value) && row.campaign_id === value));
  }
  function deep(visit: Visit, { key, test, values }: Wanted): boolean {
    if (test === "not" || test === "hasnt") return !deep(visit, { key, test: test === "not" ? "is" : "has", values });
    return inside(visit).some(event => (key === "page" ? event.name === "$pageview" && event.path !== null && values.some(value => (test === "has" ? contains(event.path!, value) : isPage(event.path!, value))) : event.name !== "$pageview" && values.some(value => (test === "has" ? contains(event.name, value) : event.name === value))));
  }

  /** A person as the filters know them. */
  interface Who { account: string | null; user: string | null; visitor: string | null }
  const whoSaid = (row: { account_id: string | null; user_id: string | null; visitor_id: string | null }): Who => ({ account: row.account_id, user: row.user_id, visitor: row.visitor_id });
  /** Whoever did it: with their account, their user and the visitor they were, as far as anything says so. */
  function doers(name: string): Who[] {
    const from = (row: { session_id: string | null; account_id: string | null; user_id: string | null; visitor_id: string | null }): Who => { const visit = row.session_id ? visitOf.get(row.session_id) : undefined, user = row.user_id ?? visit?.user_id ?? null; return { account: row.account_id ?? visit?.account_id ?? (user ? userOf.get(user)?.account_id ?? null : null), user, visitor: row.visitor_id }; };
    const paid = () => subscriptions.filter(sub => sub.account_id && sub.changes.some(change => (change.monthly ?? 0) > 0 && change.how !== "planned" && +change.at <= Date.now() && !(sub.status === "ended" && sub.ended_at && +sub.ended_at < +change.at + site.short_days * DAY))).map(sub => ({ account: sub.account_id, user: null, visitor: null }));
    return name === "signed_up" ? [...accounts.map(({ id }) => ({ account: id, user: null, visitor: null })), ...visits.filter(visit => visit.account_id).map(whoSaid)] : name === "lead" ? leads.map(from)
      : name === "paid" ? [...events.filter(event => (event.revenue ?? 0) > 0).map(from), ...paid()] : events.filter(event => (name === "renewed" ? (event.revenue ?? 0) > 0 && event.props.reason === "renewal" : name === "refunded" ? (event.revenue ?? 0) < 0 : name === "trial_converted" ? event.name === name || (event.name === "subscription_started" && event.props.trial === true) : event.name === name)).map(from);
  }
  /** What an account did that is left out of the reports was done by that account, and by nobody else. */
  const reached = ({ account, user, visitor }: Who, name: string) => doers(name).some(did => (account !== null ? did.account === account : !excluded(did.account) && (user !== null ? did.user === user || (did.account !== null && did.account === userOf.get(user)?.account_id) : visitor !== null && did.visitor === visitor)));
  function person(who: Who, { key, test, values }: Wanted): boolean {
    if (key === "reached") return values.some(value => reached(who, value)) === (test === "is");
    if (key === "visits") {
      const mine = who.account !== null ? visits.filter(visit => visit.account_id === who.account) : who.user !== null ? visits.filter(visit => visit.user_id === who.user) : who.visitor?.startsWith("p") ? visits.filter(visit => visit.visitor_id === who.visitor) : [], n = mine.length;
      return n > 0 && (test === "least" ? n >= Number(values[0]) : test === "most" ? n <= Number(values[0]) : values.includes(String(n)) === (test === "is"));
    }
    const id = who.account ?? (who.user !== null ? userOf.get(who.user)?.account_id ?? null : null), account = id === null ? undefined : accountOf.get(id), name = key.slice("account:".length);
    if (!account) return false;
    const raw = Object.hasOwn(account.props, name) ? account.props[name] : null, value = raw === null ? null : String(raw), found = values.some(wanted => (test === "has" || test === "hasnt" ? value !== null && contains(value, wanted) : wanted === NONE ? value === null : value === wanted));
    return found === (test === "is" || test === "has");
  }
  const people = (key: string) => key === "reached" || key === "visits" || key.startsWith("account:");
  const ofVisit = (visit: Visit, item: Wanted) => (people(item.key) ? person(whoSaid(visit), item) : item.key === "page" || item.key === "event" ? deep(visit, item) : field(visit, item));
  const unknown = ({ test }: Wanted) => test === "not" || test === "hasnt";
  const ofAccount = (account: Account, item: Wanted) => (people(item.key) ? person({ account: account.id, user: null, visitor: null }, item) : item.key === "page" || item.key === "event" ? unknown(item) : field(account, item));
  /** Whether an account cannot say anything about a field: without a channel nobody saw the visit that brought it, and the rest can be missing alone. */
  const lacks = (id: string | null, key: string) => { const account = id === null ? undefined : accountOf.get(id); return !account || (key in REST ? account[REST[key]] : account.channel) === null; };
  /** Of how many of these rows nobody knows what a filter wants that leaves them out. `mute` says so for one row and one field. */
  function silent(rows: ((key: string) => boolean)[], wanted: Wanted[]) {
    const asked = [...new Set(wanted.filter(({ key, test, values }) => (key in FROM || key in REST || key === "service" || key === "entry") && (test === "has" || (test === "is" && !values.includes(NONE)))).map(({ key }) => key))].sort(), many = rows.filter(mute => asked.some(mute)).length;
    return many ? { keys: asked.filter(key => rows.some(mute => mute(key))), many, of: rows.length } : null;
  }
  return {
    excluded, whoSaid, person, said, lacks, silent, visit: (visit: Visit, wanted: Wanted[]) => !excluded(visit.account_id) && wanted.every(item => ofVisit(visit, item)),
    account: (account: Account, wanted: Wanted[], out = false) => account.excluded === out && wanted.every(item => ofAccount(account, item)),
    /** Something that belongs to an account, or to nobody. */
    linked: (id: string | null, wanted: Wanted[]) => (id === null ? wanted.every(item => unknown(item) && item.key !== "visits" && !item.key.startsWith("account:")) : !excluded(id) && wanted.every(item => ofAccount(accountOf.get(id)!, item))),
    /** A user by their account, and by their first visit when they have none. */
    user: (user: User, wanted: Wanted[]) => {
      const account = user.account_id ? accountOf.get(user.account_id)! : undefined, first = visits.filter(visit => visit.user_id === user.id).sort((a, b) => +a.started_at - +b.started_at)[0];
      return !account?.excluded && wanted.every(item => (people(item.key) ? person({ account: user.account_id, user: user.id, visitor: null }, item) : account ? ofAccount(account, item) : first ? ofVisit(first, item) : unknown(item)));
    },
    event: (event: Happened, wanted: Wanted[]) => {
      const visit = event.session_id ? visitOf.get(event.session_id) : undefined, account = event.account_id ? accountOf.get(event.account_id) : undefined;
      return !excluded(event.account_id) && wanted.every(item => (people(item.key) ? person(whoSaid(visit ?? event), item) : visit ? ofVisit(visit, item) : account ? ofAccount(account, item) : unknown(item)));
    },
    /** How many visitors these visits are: whoever signed in counts once, and everybody else once a day. */
    visitors: (list: Visit[]) => { const known = new Set(list.filter(visit => visit.user_id).map(visit => visit.visitor_id)); return new Set(list.flatMap(visit => (visit.user_id ? [`u:${visit.user_id}`] : known.has(visit.visitor_id) ? [] : [visit.visitor_id]))).size; },
    inside, visitOf, accountOf, userOf, now,
  };
}
export type Judge = ReturnType<typeof judge>;

/** What is worth asking a field: values that are there, one that is not, signs that mean something elsewhere, nothing at all, and two at once. */
function values(world: World, key: string): string[][] {
  if (key === "reached") return [["demo_booked"], ["paid"], ["renewed"], ["refunded"], ["trial_started"], ["trial_converted"], ["subscription_started"], ["signed_up"], ["lead"], ["report_made", "call"], ["invoice_paid"], ["nobody_did_this"], ["paid", "signup"]];
  if (key === "visits") return [["1"], ["3"], ["2", "4"], ["1000"]];
  if (key.startsWith("account:")) return [["Pro"], ["50%_o'ff\\"], ["(none)"], ["Pro", "(none)"], ["x"], ["5", "true"], ["o"], ["%"]];
  const odd = [["%"], ["_"], ["'"], ["\\"], ["nothing like it"]];
  if (key === "page" || key === "entry" || key === "exit") return [["/"], ["/blog"], ["/blog/*"], ["/blog*"], ["/*"], ["/50%"], ["/a_b"], ["/it's", "/back\\slash"], ["BLOG"], ...(key === "page" ? [] : [["(none)"]]), ...odd];
  if (key === "event") return [["signup"], ["call", "report_made"], ["invoice_paid"], ["paid"], ["lead"], ["a"], ["PAID"], ...odd];
  if (key === "region") return [["SE:Stockholm"], ["stockholm"], ["US:Illinois", "(none)"], ["(none)"], ["ill"], ["SE:stockholm"], ...odd];
  if (key === "city") return [["US:Illinois:Springfield"], ["Springfield"], ["MC::Monaco"], ["(none)"], ["SPRING", "ON"], ["SE:Stockholm:Solna", "berlin"], ...odd];
  const column = DIMENSIONS[key as keyof typeof DIMENSIONS].column, there = column ? [...new Set(world.visits.flatMap(visit => (visit as unknown as Record<string, string | null>)[column] ?? []))] : ["Google", "X", "newsletter", "somewhere.example"];
  return [...there.map(value => [value]), ["(none)"], [there[0], "(none)"], there.slice(0, 2), ...(key === "utm_campaign" ? [["123456789"], ["123456789", "autumn"]] : []), ...odd];
}
export const KEYS = [...FILTER_KEYS, "account:plan", "account:seats", "account:vip", "account:__proto__", "account:plan.not", "account:missing"] as FilterKey[];
/** Every field with every way to compare and everything that is worth asking. */
export const singles = (world: World): Wanted[] => KEYS.flatMap(key => testsFor(key).flatMap(test => values(world, key).map(list => ({ key, test, values: test === "least" || test === "most" ? list.slice(0, 1) : list }) as Wanted)));
/** With `named`, the first so many of them come with a segment, and the others stand on top of it. */
export function filtersOf(wanted: Wanted[], named = 0): Filters {
  const of = (some: Wanted[]) => filtersOfTests(some.map(({ key, test, values }) => ({ name: filterName(key as FilterKey, test), values })));
  return named ? filtersFor("visits", { accounts: true }, of(wanted.slice(named)), of(wanted.slice(0, named))).filters : of(wanted);
}
/** Two filters of one name with other values, which only a segment with one on top of it can ask for. */
export function twice(all: Wanted[], n: number): Wanted[] { const first = all[(n * 7919) % all.length], others = all.filter(item => item.key === first.key && item.test === first.test && item !== first); return others.length ? [first, others[n % others.length]] : [first]; }
/** The nth mixture of up to three of them, the same every time. */
export function mixed(all: Wanted[], n: number, most = 3): Wanted[] { return [...new Map(Array.from({ length: most }, (_, i) => all[(n * 7919 + i * 104_729) % all.length]).map(item => [`${item.key} ${item.test}`, item])).values()]; }
