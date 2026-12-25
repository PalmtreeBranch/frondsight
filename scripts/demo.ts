import { createHash } from "node:crypto";
import { PAYMENT } from "../lib/alerts/kinds.ts";
import { gatherStatistics, tx, type Queryable } from "../lib/core/db.ts";
import { DEMO } from "../lib/demo/open.ts";
import { kindKey } from "../lib/ingest/leads.ts";
import { toldBy, type Fact, type Subscription } from "../lib/ingest/subscriptions.ts";
import { middleOf } from "../lib/places/show.ts";
import { homeWorkspace } from "../lib/workspace/workspaces.ts";

/** The address where the made-up product is. Nobody can have a name that ends like that. */
const HOST = "demo.example";
const day = 86_400_000, /** How many sign up on a day that is still to come. */ DAILY = 6;
/** The same thing has the same id each time it is made, so that a link to it goes on. */
export const idOf = (what: string) => { const hex = createHash("sha256").update(`demo ${what}`).digest("hex"); return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`; };

/** The pages of the product itself, and how often each is opened. */
export const appPages: [string, number][] = [["/app/inbox", 34], ["/app/calls", 26], ["/app/bookings", 18], ["/app/settings", 9], ["/app/reports", 13]];
/** The alert about whoever got stuck, for a link to it. */
export const STUCK = idOf("alert stuck");

/** Somebody who works with the product every day. */
export interface Regular { visitor: string; user: string; account: string; /** Country, device, browser and system. */ traits: unknown[]; /** Region, city and where it lies. */ place: unknown[] }
/**
 * A made-up product with six months of history, so every report has something to show. Nothing in it is real. It is the same
 * every time for the same `now`. With `until` it goes on after that, for a day that is still to come: see lib/demo/day.ts.
 */
export function madeUp(now: Date, until = now) {
  const id = DEMO, horizon = until.getTime(), ahead = (horizon - now.getTime()) / day;
  let state = 20_261, named = 77_003;
  const random = () => { state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296; return state / 4_294_967_296; };
  const chance = (p: number) => random() < p, between = (a: number, b: number) => a + random() * (b - a);
  const pick = <T>(rows: [T, number][]): T => { let left = random() * rows.reduce((sum, row) => sum + row[1], 0); for (const [value, weight] of rows) if ((left -= weight) <= 0) return value; return rows[0][0]; };
  const digits = () => { named = (named * 1_664_525 + 1_013_904_223) % 4_294_967_296; return named.toString(16).padStart(8, "0"); };
  const uuid = () => { const hex = digits() + digits() + digits() + digits(); return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`; };

  type Source = { channel: string; auto?: string; referrer?: string; source?: string; medium?: string; campaign?: string; content?: string; term?: string; number?: string; unnamed?: boolean };
  /** What the ad account calls each campaign, by its number. */
  const numbers: Record<string, [number: string, title: string]> = { bookings: ["21837465910", "bookings-search-nordics"], restaurants: ["21837465911", "restaurants-search-nordics"], brand: ["21837465912", "brand-exact"], "autumn-video": ["120218374659100042", "autumn-video"] };
  const search = (campaign: string, content: string, term?: string): Source => ({ channel: "Paid search", referrer: "google.com", source: "google", medium: "cpc", campaign, content, term, number: numbers[campaign][0] });
  /** An ad without tags. Its campaign is known by the number that Google adds, and nobody has given it a name yet. */
  const untagged: Source = { channel: "Paid search", referrer: "google.com", source: "google", campaign: "21840011873", number: "21840011873", unnamed: true };
  // The guides in `content/guides` say what these numbers show: the newsletter earns the most for each visitor, social ads bring leads and no customers, the podcast has not paid for itself, and the step with the phone number loses the most. Look at them when you change something here.
  const podcast: Source = { channel: "Podcast", auto: "Other campaign", source: "kitchen-table", medium: "sponsor", campaign: "autumn-season" };
  const news = (campaign: string, content: string): Source => ({ channel: "Email", source: "newsletter", medium: "email", campaign, content });
  const sources: [Source, number][] = [
    [{ channel: "Organic search", referrer: "google.com" }, 27], [{ channel: "Organic search", referrer: "duckduckgo.com" }, 3], [{ channel: "Direct" }, 22],
    [search("bookings", "never-miss-a-call", "answering service"), 7], [search("bookings", "open-all-night", "answering service"), 4], [search("restaurants", "table-for-two", "restaurant phone bookings"), 4],
    [{ channel: "Paid social", referrer: "instagram.com", source: "instagram", medium: "paid_social", campaign: "autumn-video", content: "kitchen-rush", number: numbers["autumn-video"][0] }, 7], [{ channel: "Organic social", referrer: "linkedin.com" }, 7], [{ channel: "Organic social", referrer: "instagram.com" }, 3],
    [{ channel: "Referral", referrer: "producthunt.com" }, 4], [{ channel: "Referral", referrer: "restaurantnews.example" }, 3], [{ channel: "AI assistants", referrer: "chatgpt.com" }, 5], [{ channel: "AI assistants", referrer: "claude.ai" }, 3], [podcast, 3], [untagged, 2], [news("autumn-update", "top-button"), 2],
  ];
  /** What brings somebody back before they sign up. */
  const returns: [Source, number][] = [[{ channel: "Direct" }, 38], [{ channel: "Organic search", referrer: "google.com" }, 24], [news("autumn-update", "top-button"), 9], [news("getting-started", "video"), 9], [search("brand", "official-site", "demo product"), 14], [{ channel: "Organic social", referrer: "linkedin.com" }, 6]];
  const countries: [string, number][] = [["SE", 46], ["NO", 13], ["DK", 11], ["DE", 10], ["GB", 8], ["US", 7], ["FI", 5]], browsers: [string, number][] = [["Chrome", 55], ["Safari", 28], ["Edge", 10], ["Firefox", 7]];
  /** Where in a country they are: region, city, and how many. Those of a small place are only known by their country. */
  const towns: Record<string, [[region: string, city: string] | null, number][]> = {
    SE: [[["Stockholm", "Stockholm"], 40], [["Västra Götaland", "Gothenburg"], 18], [["Skåne", "Malmö"], 12], [["Uppsala", "Uppsala"], 6], [["Östergötland", "Linköping"], 5], [["Skåne", "Helsingborg"], 4], [["Örebro", "Örebro"], 4], [null, 11]],
    NO: [[["Oslo", "Oslo"], 45], [["Vestland", "Bergen"], 20], [["Trøndelag", "Trondheim"], 14], [["Rogaland", "Stavanger"], 11], [null, 10]],
    DK: [[["Capital Region", "Copenhagen"], 48], [["Central Jutland", "Aarhus"], 20], [["South Denmark", "Odense"], 11], [["North Denmark", "Aalborg"], 9], [null, 12]],
    DE: [[["Berlin", "Berlin"], 28], [["Hamburg", "Hamburg"], 18], [["Bavaria", "Munich"], 17], [["North Rhine-Westphalia", "Cologne"], 12], [["Hesse", "Frankfurt am Main"], 10], [null, 15]],
    GB: [[["England", "London"], 48], [["England", "Manchester"], 15], [["Scotland", "Edinburgh"], 10], [["Scotland", "Glasgow"], 8], [null, 19]],
    US: [[["New York", "New York"], 28], [["California", "San Francisco"], 18], [["California", "Los Angeles"], 12], [["Illinois", "Chicago"], 12], [["Texas", "Austin"], 12], [["Washington", "Seattle"], 8], [null, 10]],
    FI: [[["Uusimaa", "Helsinki"], 52], [["Pirkanmaa", "Tampere"], 17], [["Southwest Finland", "Turku"], 14], [null, 17]],
  };
  /** Whoever has an account is always in the same place. It draws no number, so that all others stay as they are. */
  const near = (country: string, account?: string) => {
    const rows = towns[country]; let left = Number.parseInt(account?.slice(0, 8) ?? digits(), 16) / 4_294_967_296 * rows.reduce((sum, row) => sum + row[1], 0);
    const [region, city] = (rows.find(row => (left -= row[1]) < 0) ?? rows[0])[0] ?? [null, null], at = middleOf({ country, region, city });
    return [region, city, at?.lat ?? null, at?.lon ?? null];
  };
  const pages: [string, number][] = [["/", 40], ["/pricing", 22], ["/features/calls", 14], ["/customers", 9], ["/blog/missed-calls", 9], ["/blog/opening-hours", 6]];

  /** Who is at work in it every day, and who signs up on a day that is still to come. */
  const regulars: Regular[] = [], coming: { visitor: string; user: string; account: string }[] = [];
  const sessions: unknown[][] = [], events: unknown[][] = [], accounts: unknown[][] = [], users: unknown[][] = [], subscriptions: unknown[][] = [], changes: unknown[][] = [], leads: unknown[][] = [];
  const event = (ts: number, name: string, source: string, rest: { visitor?: string; session?: string; user?: string; account?: string; path?: string; channel?: string; country?: string; device?: string; props?: object; revenue?: number; dedupe?: string } = {}) => {
    if (ts > horizon) return;
    events.push([id, new Date(ts), name, source, rest.visitor ?? null, rest.session ?? null, rest.user ?? null, rest.account ?? null, rest.path ?? null, rest.channel ?? null, rest.country ?? null, rest.device ?? null, JSON.stringify(rest.props ?? {}), rest.revenue ?? null, rest.revenue === undefined ? null : "EUR", rest.dedupe ?? null]);
  };
  /** Somebody who raised a hand, on a page or, with a source of its own, by calling the number in an ad. */
  const lead = (at: number, kind: string, { from, visitor, session, user, account, path, status, ...rest }: { from?: Source; visitor?: string; session?: string; user?: string; account?: string; path?: string; channel?: string; country?: string; device?: string; status?: string; props?: object }) => {
    if (at > horizon) return;
    // A form is saved on the server too, which knows it by a number of its own. A tap on a phone number is only seen on the page.
    const own = kind !== "Phone", key = own ? `s:${1000 + leads.length}` : `${session}:${kindKey(kind)}`;
    leads.push([id, key, own ? "server" : "browser", new Date(at), kind, kindKey(kind), visitor ?? null, session ?? null, user ?? null, account ?? null, path ?? null, status ?? null, JSON.stringify(rest.props ?? {}), from?.channel ?? null, from ? from.auto ?? from.channel : null, from?.referrer ?? null, from?.source ?? null, from?.medium ?? null, from?.campaign ?? null, from?.content ?? null, from?.term ?? null, from?.number ?? null]);
    event(at, "lead", own ? "server" : "browser", { ...rest, visitor, session, user, account, path, channel: rest.channel ?? from?.channel, props: { ...rest.props, kind }, dedupe: `l:${key}` });
  };
  const rooms = () => ({ size: pick<string>([["1 place", 6], ["2 to 5 places", 3], ["More than 5", 1]]) });
  /** How far somebody got who never signed up. The latest ones have not heard anything yet. */
  const reached = (at: number) => (now.getTime() - at < 4 * day ? "new" : pick<string>([["no answer", 4], ["in touch", 3], ["not for them", 3]]));
  const visit = (start: number, from: Source, path: [string, number][], length: number, who: { visitor?: string; user?: string; account?: string; country?: string; device?: string } = {}, asks?: { kind: string; status?: string }) => {
    if (start > horizon) return start;
    const visitor = who.visitor ?? `demo-${uuid()}`, session = uuid(), country = who.country ?? pick(countries), device = who.device ?? pick([["Desktop", 58], ["Mobile", 38], ["Tablet", 4]]), browser = pick(browsers);
    let at = start, first = "", last = "", views = 0;
    for (let i = 0; i < length; i++) {
      const next = pick(path); if (next === last && i) continue;
      last = next; first ||= next; views++;
      event(at, "$pageview", "browser", { visitor, session, user: who.user, account: who.account, path: next, channel: from.channel, country, device });
      at += between(12, 150) * 1000;
    }
    if (path === pages && last === "/pricing" && chance(.24)) event(at, "signup_clicked", "browser", { visitor, session, path: last, channel: from.channel, country, device });
    else if (path === pages && views > 2 && chance(.12)) event(at, "demo_played", "browser", { visitor, session, path: last, channel: from.channel, country, device });
    // Most of those who ask for something never sign up, and what brought them says how likely it is.
    const kind = asks?.kind ?? (path === pages && !who.account && views > 1 && chance(({ "Paid search": .06, "Paid social": .025, Referral: .05, "AI assistants": .05 } as Record<string, number>)[from.channel] ?? .03) ? pick<string>([["Demo request", 5], ["Phone", 4], ["Contact form", 2]]) : null);
    // The visit goes on until then.
    if (kind) lead(at += 20_000, kind, { visitor, session, user: who.user, account: who.account, path: last, channel: from.channel, country, device, status: kind === "Phone" ? undefined : asks?.status ?? reached(at), props: kind === "Demo request" ? rooms() : {} });
    at = Math.min(at, horizon);
    sessions.push([session, id, visitor, who.user ?? null, who.account ?? null, new Date(start), new Date(at), views, first, last, from.channel, from.auto ?? from.channel, from.referrer ?? null, from.source ?? null, from.medium ?? null, from.campaign ?? null, from.content ?? null, from.term ?? null, country, device, browser, device === "Mobile" ? pick([["iOS", 6], ["Android", 4]]) : pick([["macOS", 5], ["Windows", 5]]), from.number ?? null, from.unnamed ?? false, ...near(country, who.account)]);
    return at;
  };

  let visits = 0;
  for (let back = 180; back >= -Math.ceil(ahead); back--) {
    const date = new Date(now.getTime() - back * day), midnight = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    const weekend = [0, 6].includes(date.getUTCDay()), growth = 1 + (180 - back) / 150;
    const today = Math.round((weekend ? 24 : 46) * growth * between(.8, 1.2)); visits += today;
    for (let i = 0; i < today; i++) visit(midnight + (6 + random() * 9 + random() * 6) * 3_600_000, pick(sources), pages, chance(.46) ? 1 : 2 + Math.floor(random() * 5));
  }
  // A few people right now, so the live view is not empty. When it goes on, others see to that.
  if (!ahead) for (let i = 0; i < 9; i++) visit(now.getTime() - between(.5, 4) * 60_000, pick(sources), pages, 1);
  if (!ahead) for (let i = 0; i < 40; i++) visit(now.getTime() - between(5, 30) * 60_000, pick(sources), pages, 1 + Math.floor(random() * 3));

  /** One subscription with everything that happened to it, and the events that tell about it. */
  const subscribe = (sub: Omit<Subscription, "source" | "currency">, facts: Fact[]) => {
    const past = facts.filter(fact => fact.at <= now || fact.how === "planned");
    subscriptions.push([id, sub.id, "stripe", sub.accountId, sub.customerId ?? null, sub.plan, sub.status, "EUR", sub.monthly, sub.startedAt, sub.trialEndsAt ?? null, sub.canceledAt ?? null, sub.endsAt ?? null, sub.endedAt ?? null, JSON.stringify(sub.props ?? {})]);
    for (const fact of past) changes.push([id, sub.id, fact.at, fact.monthly, fact.plan, fact.how]);
    for (const told of toldBy({ ...sub, source: "stripe", currency: "EUR" }, past, now)) event(told.at.getTime(), told.name, "stripe", { account: sub.accountId!, props: told.props });
  };

  /** What each plan costs. A twelfth of a year is a whole number too, or the rounded amounts in a report would not add up. */
  const plans = { Starter: { month: 49, year: 480 }, Pro: { month: 129, year: 1260 }, Business: { month: 349, year: 3420 } }, total = 260;
  for (let n = 0; n < total + Math.floor(DAILY * ahead); n++) {
    const comes = n >= total, account = idOf(`account ${n}`), user = idOf(`user ${n}`), from = pick(sources), country = pick(countries), start = comes ? now.getTime() + (n - total + random()) / DAILY * day : now.getTime() - (between(0, 1) ** 1.35) * 172 * day - 2 * 3_600_000;
    const good = ({ Referral: .14, Email: .16, Podcast: .2, "AI assistants": .08, "Paid search": -.1, "Paid social": -.2 } as Record<string, number>)[from.channel] ?? 0;
    const chosen = pick<keyof typeof plans>([["Starter", 52], ["Pro", 36], ["Business", 12]]), device = pick<string>([["Desktop", 8], ["Mobile", 2]]), who = { visitor: `demo-${idOf(`visitor ${n}`)}`, user, account, country, device };
    const first = sessions.length;
    if (comes) coming.push(who);
    // Most people look around more than once before they sign up.
    const looks = comes ? 0 : pick<number>([[0, 34], [1, 26], [2, 18], [3, 12], [5, 7], [8, 3]]), gap = between(.4, 9) * day, came = pick(returns);
    const asks = looks && chance(.34) ? { kind: pick<string>([["Demo request", 6], ["Phone", 2], ["Contact form", 2]]), status: "won" } : undefined, asksAt = chance(.6) ? looks : 1;
    for (let i = looks; i > 0; i--) visit(start - i * gap - between(1, 9) * 3_600_000, i === looks ? from : i === 1 ? came : pick(returns), pages, 1 + Math.floor(random() * 4), who, i === asksAt ? asks : undefined);
    // Some see the ad, call the number in it, and only then go to the website.
    if (!comes && from.campaign === "autumn-video" && chance(.45)) lead(start - (looks * gap + between(2, 60) * 3_600_000), "Phone call", { from, account, user, status: "won", props: { minutes: Math.round(between(2, 9)) } });
    const end = visit(start - 9 * 60_000, looks ? (chance(.5) ? { channel: "Direct" } : came) : from, [["/", 3], ["/pricing", 5], ["/signup", 2]], 4, comes ? { visitor: who.visitor, country, device } : who);
    event(end, "signup_completed", "server", { user, account, props: { plan: chosen } });
    let plan = chosen;
    // A connected calendar goes together with getting live, and whoever stops reads about keeping their number.
    const calendar = chance(.42), more = calendar ? .14 : -.12, direct: Source = { channel: "Direct" };
    let at = end + between(2, 40) * 60_000, live = false, last = end;
    const look = (hours: [number, number], path: [string, number][], length: number) => { const seen = visit(at + between(...hours) * 3_600_000, direct, path, length, who); if (seen < now.getTime()) last = Math.max(last, seen); };
    const step = (name: string, p: number, hours: [number, number], props?: object) => { if (!chance(Math.min(.98, p + good))) return false; at += between(...hours) * 3_600_000; event(at, name, "server", { user, account, props }); if (at < now.getTime()) last = Math.max(last, at); return true; };
    look([.01, .02], [["/app/setup", 6], ["/app/settings", 2], ["/help/first-steps", 2]], 3);
    if (step("website_imported", .9, [.02, .4], { pages: Math.round(between(4, 60)) })) {
      if (calendar) event(at + between(.05, .4) * 3_600_000, "calendar_connected", "server", { user, account, props: { calendar: pick<string>([["Google", 6], ["Outlook", 4]]) } });
      if (step("test_call_made", .78 + more / 2, [.5, 30])) {
        if (chance(.2)) event(at + between(.1, 9) * 3_600_000, "teammate_invited", "server", { user, account });
        if (step("number_connected", .66 + more, [1, 90], { provider: pick<string>([["Existing number", 6], ["New number", 4]]) })) live = step("first_real_call", .86, [2, 60]);
        else look([1, 40], [["/help/keep-your-number", 7], ["/app/setup", 3], ["/help/contact", 3]], 4);
      } else look([1, 30], [["/help/test-calls", 5], ["/app/setup", 4], ["/pricing", 2]], 3);
    }
    if (live) {
      const loyal = random(), lifetime = loyal < .08 ? between(5, 13) * day : loyal < .46 ? between(32, 120) * day : 400 * day, pace = between(.5, 3.4);
      for (let t = at + day * .3; t < horizon && t < at + lifetime; t += between(.2, 1.8) * day / pace * 2) {
        const calls = 1 + Math.floor(random() * 4);
        for (let c = 0; c < calls; c++) { const moment = t + c * between(4, 50) * 60_000; event(moment, "call_answered", "sync", { account, props: { minutes: Math.round(between(1, 7)), outcome: pick<string>([["Booked", 4], ["Answered", 5], ["Passed on", 1]]) } }); if (chance(.4)) event(moment + 60_000, "booking_created", "sync", { account }); last = Math.min(now.getTime(), moment); }
        if (chance(.4)) visit(t + 3 * 3_600_000, { channel: "Direct" }, appPages, 2 + Math.floor(random() * 4), who);
        if (chance(.05)) event(t + 4 * 3_600_000, "report_exported", "browser", { user, account, props: { format: "pdf" } });
      }
      // Two weeks for free from the day it goes live. After that every month, or a whole year at once for less.
      // No number at Stripe has a hyphen, so no page leads there to look for somebody who was made up.
      const yearly = chance(.16), interval = yearly ? "year" : "month", customerId = `cus_demo-${n}`, worth = () => plans[plan][interval] / (yearly ? 12 : 1);
      const charge = (from: number, until: number, first: "new" | "renewal" | "change" = "new") => { for (let t = from; t < horizon && t < until; t += (yearly ? 365 : 30) * day) event(t, "invoice_paid", "stripe", { account, revenue: plans[plan][interval], props: { plan, interval, customer: customerId, reason: t === from ? first : "renewal" } }); };
      const trialEnds = at + 14 * day, stays = chance(.8 + good), over = Math.min(stays ? at + lifetime : trialEnds, lifetime < 14 * day ? trialEnds : Infinity), began = { id: `sub_demo${n}`, accountId: account, customerId, startedAt: new Date(at), trialEndsAt: new Date(trialEnds), props: { interval } };
      const facts: Fact[] = [{ at: began.startedAt, monthly: 0, plan, how: "start" }], tell = (when: number, monthly: number) => facts.push({ at: new Date(when), monthly, plan, how: "seen" });
      if (over > trialEnds) {
        tell(trialEnds, worth());
        const names = Object.keys(plans) as (keyof typeof plans)[], next = trialEnds + between(25, 110) * day, other = names[names.indexOf(plan) + (chance(.8) ? 1 : -1)];
        if (!yearly && other && next < Math.min(over, now.getTime()) && chance(.4)) { const more = names.indexOf(other) > names.indexOf(plan); charge(trialEnds, next); plan = other; tell(next, worth()); charge(next, over, more ? "change" : "renewal"); }
        else charge(trialEnds, over);
        if (over < now.getTime()) tell(over, 0);
      }
      if (over < now.getTime()) {
        subscribe({ ...began, plan, status: "ended", monthly: worth(), canceledAt: new Date(over - between(1, 9) * day), endedAt: new Date(over) }, facts);
        // Some who left come back, with a new subscription.
        const back = over + between(16, 60) * day;
        if (over > trialEnds && back < now.getTime() && chance(.3)) { charge(back, Infinity); subscribe({ id: `sub_demo${n}b`, accountId: account, customerId, plan, status: "active", monthly: worth(), startedAt: new Date(back), props: { interval } }, [{ at: new Date(back), monthly: worth(), plan, how: "start" }]); }
      } else {
        const paying = trialEnds < now.getTime(), leaves = paying && chance(.04) ? now.getTime() + between(3, 25) * day : null;
        if (paying && !leaves && over > horizon) regulars.push({ visitor: who.visitor, user, account, traits: sessions[first].slice(18, 22), place: sessions[first].slice(24, 28) });
        if (leaves) facts.push({ at: new Date(leaves), monthly: 0, plan, how: "planned" });
        subscribe({ ...began, plan, status: !paying ? "trial" : !leaves && chance(.03) ? "late" : "active", monthly: worth(), canceledAt: leaves ? new Date(now.getTime() - between(1, 6) * day) : null, endsAt: leaves ? new Date(leaves) : null }, facts);
      }
    }
    accounts.push([id, account, JSON.stringify({ plan, country, team_size: pick<string>([["1", 5], ["2-5", 4], ["6-20", 2]]), sold_by: pick<string>([["Website", 6], ["Sales", 3], ["Partner", 2]]) }), new Date(end), new Date(start), new Date(Math.min(last, now.getTime())), n === 0, n === 0 ? "manual" : null, from.channel, from.auto ?? from.channel, from.referrer ?? null, from.source ?? null, from.medium ?? null, from.campaign ?? null, from.content ?? null, from.term ?? null, "/", "visit", from.unnamed ? from.number : null, ...sessions[first].slice(18, 22)]);
    users.push([id, user, account, new Date(start), new Date(Math.min(last, now.getTime()))]);
  }

  // Calls from the ad that led to nothing, or not yet.
  for (let i = 0; i < 46; i++) { const at = now.getTime() - between(.1, 88) * day; lead(at, "Phone call", { from: sources.find(([source]) => source.campaign === "autumn-video")![0], status: reached(at), props: { minutes: Math.round(between(1, 6)) } }); }

  // Bots that read the pages, by the hour. Those of the assistants come more often from month to month, and two files are not there.
  const crawls = new Map<string, unknown[]>(), readers: [bot: string, proof: string, aDay: number, grows: boolean][] = [
    ["chatgpt-user", "list", 19, true], ["oai-searchbot", "list", 9, true], ["gptbot", "list", 14, false], ["claude-user", "list", 7, true], ["claudebot", "list", 11, false], ["claude-searchbot", "list", 4, true], ["perplexity-user", "list", 4, true], ["perplexitybot", "list", 3, true],
    ["googlebot", "list", 24, false], ["bingbot", "list", 9, false], ["applebot", "list", 3, false], ["bytespider", "list", 5, false], ["ccbot", "list", 1, false], ["ahrefsbot", "list", 8, false], ["semrushbot", "name", 5, false], ["linkedinbot", "name", 2, false], ["slackbot", "none", 1, false], ["gptbot", "failed", 1, false],
  ], read: [string, number][] = [["/", 20], ["/pricing", 14], ["/restaurants", 7], ["/features", 7], ["/robots.txt", 6], ["/sitemap.xml", 4], ["/blog/missed-calls-cost", 6], ["/blog/opening-hours", 4], ["/docs/connect-a-number", 5], ["/llms.txt", 3], ["/careers", 1]];
  for (let back = 89; back >= -Math.floor(ahead); back--) for (const [bot, proof, aDay, grows] of readers) for (let left = Math.round(aDay * between(.5, 1.5) * (grows ? 1.4 - back / 75 : 1)); left > 0; ) {
    const at = now.getTime() - back * day - between(0, 1) * day, hour = new Date(Math.floor(at / 3_600_000) * 3_600_000), path = pick(read), status = ["/llms.txt", "/careers"].includes(path) ? 404 : 200, hits = Math.min(left, Math.ceil(between(0, 4))), key = `${hour.getTime()} ${bot} ${proof} ${path}`, row = crawls.get(key);
    if (row) row[6] = Number(row[6]) + hits; else crawls.set(key, [id, hour, bot, proof, path, status, hits]);
    left -= hits;
  }

  const spend: unknown[][] = [];
  for (let back = 180; back >= 0; back--) for (const [channel, source, campaign, low, high, since] of [["Paid search", "google", "bookings", 6, 14, 180], ["Paid search", "google", "restaurants", 3, 7, 120], ["Paid search", "google", "brand", 1, 3, 180], ["Paid social", "instagram", "autumn-video", 5, 12, 90]] as [string, string, string, number, number, number][]) {
    const date = new Date(now.getTime() - back * day).toISOString().slice(0, 10);
    if (back <= since) spend.push([id, date, date, channel, channel, source, campaign, ...numbers[campaign].toReversed(), Math.round(between(low, high) * 100) / 100]);
  }
  spend.push([id, new Date(now.getTime() - 75 * day).toISOString().slice(0, 10), now.toISOString().slice(0, 10), "Podcast", "Other campaign", "kitchen-table", "autumn-season", "autumn-season", null, 900]);

  events.sort((a, b) => Number(a[1]) - Number(b[1]));
  return { numbers, sessions, events, accounts, users, subscriptions, changes, leads, crawls: [...crawls.values()], spend, regulars, coming, total, visits };
}
export type MadeUp = ReturnType<typeof madeUp>;

/** The columns of the tables that get more rows during the day, see lib/demo/day.ts. */
const SHAPES = {
  sessions: ["id, site_id, visitor_id, user_id, account_id, started_at, last_at, pageviews, entry_path, exit_path, channel, auto_channel, referrer_host, utm_source, utm_medium, utm_campaign, utm_content, utm_term, country, device, browser, os, campaign_id, auto_campaign, region, city, lat, lon", ["uuid", "text", "text", "text", "text", "timestamptz", "timestamptz", "int", ...Array(15).fill("text"), "boolean", "text", "text", "real", "real"]],
  accounts: ["site_id, id, props, created_at, first_seen_at, last_seen_at, excluded, excluded_by, channel, auto_channel, referrer_host, utm_source, utm_medium, utm_campaign, utm_content, utm_term, landing_path, attributed_by, campaign_id, country, device, browser, os", ["text", "text", "jsonb", "timestamptz", "timestamptz", "timestamptz", "boolean", ...Array(16).fill("text")]],
  users: ["site_id, id, account_id, first_seen_at, last_seen_at", ["text", "text", "text", "timestamptz", "timestamptz"]],
  events: ["site_id, ts, name, source, visitor_id, session_id, user_id, account_id, path, channel, country, device, props, revenue, currency, dedupe_key", ["text", "timestamptz", "text", "text", "text", "uuid", "text", "text", "text", "text", "text", "text", "jsonb", "numeric", "text", "text"]],
  leads: ["site_id, id, source, at, kind, kind_key, visitor_id, session_id, user_id, account_id, path, status, props, channel, auto_channel, referrer_host, utm_source, utm_medium, utm_campaign, utm_content, utm_term, campaign_id", ["text", "text", "text", "timestamptz", "text", "text", "text", "uuid", "text", "text", "text", "text", "jsonb", ...Array(9).fill("text")]],
  crawls: ["site_id, hour, bot, proof, path, status, hits", ["text", "timestamptz", "text", "text", "text", "int", "int"]],
} satisfies Record<string, [columns: string, types: string[]]>;
/** Five thousand rows at a time. `then` is what comes after them, such as what to do with one that is there already. */
async function insertAll(db: Queryable, table: string, columns: string, types: string[], rows: unknown[][], then = ""): Promise<any[]> {
  const back: any[] = [];
  for (let i = 0; i < rows.length; i += 5000) { const part = rows.slice(i, i + 5000); back.push(...(await db.query(`insert into frondsight.${table} (${columns}) select * from unnest(${types.map((type, c) => `$${c + 1}::${type}[]`).join(", ")}) ${then}`, types.map((_, c) => part.map(row => row[c])))).rows); }
  return back;
}
export const fill = (db: Queryable, table: keyof typeof SHAPES, rows: unknown[][], then?: string): Promise<any[]> => insertAll(db, table, ...(SHAPES[table] as [string, string[]]), rows, then);

/** Puts it in the place of what was there before, in this workspace or in the one that `workspace` finds. Nobody sees half of it. */
export async function store({ numbers, sessions, events, accounts, users, subscriptions, changes, leads, crawls, spend }: MadeUp, workspace: string | ((db: Queryable) => Promise<string>), now: Date): Promise<void> {
  const id = DEMO;
  await tx(async db => {
    const home = typeof workspace === "string" ? workspace : await workspace(db);
    await db.query("delete from frondsight.sites where id = $1", [id]);
    await db.query("insert into frondsight.sites (id, workspace_id, name, hostnames, timezone, currency, account_label_prop, setup_hidden, own_accounts, created_at) values ($1, $2, 'Demo', $3, 'Europe/Stockholm', 'EUR', 'plan', true, true, $4)", [id, home, [HOST], now]);
    const many = (table: string, columns: string, types: string[], rows: unknown[][]) => insertAll(db, table, columns, types, rows);
    await fill(db, "sessions", sessions);
    await fill(db, "accounts", accounts);
    await fill(db, "users", users);
    await fill(db, "events", events);
    await fill(db, "leads", leads);
    await many("subscriptions", "site_id, id, source, account_id, customer_id, plan, status, currency, monthly, started_at, trial_ends_at, canceled_at, ends_at, ended_at, props", [...Array(8).fill("text"), "numeric", ...Array(5).fill("timestamptz"), "jsonb"], subscriptions);
    await many("subscription_changes", "site_id, subscription_id, at, monthly, plan, how", ["text", "text", "timestamptz", "numeric", "text", "text"], changes);
    await many("spend", "site_id, first_day, last_day, channel, auto_channel, utm_source, utm_campaign, title, campaign_id, amount", ["text", "date", "date", "text", "text", "text", "text", "text", "text", "numeric"], spend);
    await fill(db, "crawls", crawls);
    await many("campaigns", "site_id, id, title, name", ["text", "text", "text", "text"], Object.entries(numbers).map(([name, [number, title]]) => [id, number, title, name]));
    await db.query("insert into frondsight.channel_rules (site_id, field, op, value, channel) values ($1, 'utm_source', 'is', 'kitchen-table', 'Podcast')", [id]);
    for (const [name, page, source, medium, campaign, content] of [["Podcast, autumn season", "", "kitchen-table", "sponsor", "autumn-season", null], ["Newsletter, autumn", "pricing", "newsletter", "email", "autumn-update", "top-button"], ["Welcome email, video", "", "newsletter", "email", "getting-started", "video"], ["Instagram ad, kitchen rush", "", "instagram", "paid_social", "autumn-video", "kitchen-rush"]])
      await db.query("insert into frondsight.links (site_id, name, url, utm_source, utm_medium, utm_campaign, utm_content) values ($1, $2, $3, $4, $5, $6, $7)", [id, name, `https://demo.example/${page}?utm_source=${source}&utm_medium=${medium}&utm_campaign=${campaign}${content ? `&utm_content=${content}` : ""}`, source, medium, campaign, content]);
    const funnels: [string, string, number, object[]][] = [
      ["Signup to first real call", "account", 336, [{ event: "signup_completed" }, { event: "website_imported" }, { event: "test_call_made" }, { event: "number_connected" }, { event: "first_real_call" }]],
      ["Pricing to paying customer", "mixed", 1440, [{ page: "/pricing", label: "Viewed pricing" }, { event: "signup_completed" }, { event: "first_real_call" }, { event: "invoice_paid" }]],
    ];
    for (const [i, [name, entity, hours, steps]] of funnels.entries()) await db.query("insert into frondsight.funnels (site_id, name, entity, window_hours, steps, position, id) values ($1, $2, $3, $4, $5, $6, $7)", [id, name, entity, hours, JSON.stringify(steps), i, idOf(`funnel ${i}`)]);
    for (const [back, kind, body] of [[74, "note", "The podcast episode is out"], [48, "release", "Version 2.3"], [20, "release", "Version 2.4"], [9, "note", "New prices"]] as const) await db.query("insert into frondsight.notes (site_id, day, kind, body, made_by) values ($1, $2, $3, $4, 'person')", [id, new Date(now.getTime() - back * day).toISOString().slice(0, 10), kind, body]);
    for (const [name, title, note, color, hidden] of [["test_call_made", "Made a test call", "They called their own assistant to hear how it sounds.", "purple", false], ["first_real_call", "First call from a guest", "From here on the assistant is in use.", "green", false], ["signup_clicked", null, null, null, true]] as const)
      await db.query("insert into frondsight.event_names (site_id, name, title, note, color, hidden) values ($1, $2, $3, $4, $5, $6)", [id, name, title, note, color, hidden]);
    await db.query("insert into frondsight.alert_rules (site_id, name, kind, config, id) values ($1, 'Stuck before connecting a number', 'stuck', $2, $4), ($1, 'Gone quiet', 'quiet', $3, $5), ($1, 'New customer', 'payment', $6, $7)", [id, JSON.stringify({ after: { event: "test_call_made" }, until: { event: "number_connected" }, hours: 48 }), JSON.stringify({ event: "any", days: 7 }), STUCK, idOf("alert quiet"), JSON.stringify({ which: "first", from: null, only: [] }), idOf("alert customer")]);
    await db.query("update frondsight.alert_rules set awaits = $2 where site_id = $1 and kind = 'payment'", [id, [PAYMENT]]);
  });
  await gatherStatistics(["events", "sessions", "accounts", "users", "spend", "subscriptions", "subscription_changes", "leads", "crawls"]);
}

/** The demo of an install of one's own, as it is at this moment. Done again, it replaces the one before. */
export async function demo(now = new Date()): Promise<{ id: string; accounts: number; visits: number }> {
  const workspace = await homeWorkspace(), made = madeUp(now);
  await store(made, workspace, now);
  return { id: DEMO, accounts: made.total, visits: made.visits };
}
