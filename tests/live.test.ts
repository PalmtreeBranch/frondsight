import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { groupsOf } from "../components/map/crowd.tsx";
import { liveDots, standing } from "../components/map/live-map.tsx";
import { doing, tell } from "../components/live/words.ts";
import { forgetKept } from "../lib/core/kept.ts";
import { nameEvent } from "../lib/event-names.ts";
import type { Site } from "../lib/core/sites.ts";
import type { Filters } from "../lib/query/filters.ts";
import { liveBrief, liveHistory, liveNow, liveToday, type LiveEvent, type LiveNow, type LivePerson, type LogOf } from "../lib/query/live.ts";
import { getLive, getLiveHistory } from "../lib/reports/live.ts";
import { keyView, memberView, shareView } from "../lib/share/view.ts";
import { visitorName } from "../lib/visitor.ts";
import { insert, makeSite, reset, sql, stop } from "./helpers.ts";


const me = memberView("admin"), MINUTE = 60_000, id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE);
let site: Site;
/** A visit that began `began` minutes ago and did its last thing `last` minutes ago, with a page view at both ends. */
async function visit(n: number, last: number, more: Record<string, unknown> = {}, began = last) {
  const row = { site_id: "s1", id: id(n), visitor_id: `d${n}`, started_at: ago(began), last_at: ago(last), pageviews: 1, channel: "Direct", entry_path: "/", exit_path: "/", country: "SE", device: "Desktop", browser: "Chrome", ...more } as Record<string, any>;
  await insert("sessions", row);
  for (const [at, path] of new Map([[began, row.entry_path], [last, row.exit_path]])) await event("$pageview", at, { visitor_id: row.visitor_id, session_id: row.id, account_id: row.account_id ?? null, path, country: row.country, device: row.device });
  return row;
}
const event = (name: string, minutes: number, more: Record<string, unknown> = {}) => insert("events", { site_id: "s1", ts: ago(minutes), name, source: "browser", ...more });
const now = (only: { filters?: Filters; visit?: string; log?: LogOf } = {}, viewer = me) => { forgetKept("s1"); return liveNow(site, viewer, only); };
const list = (answer: Pick<LiveNow, "lists">, name: keyof LiveNow["lists"]) => answer.lists[name].map(row => [row.value, row.visitors]);

beforeEach(async () => { await reset(); forgetKept("s1"); site = await makeSite(); });
afterAll(stop);

describe("now", () => {
  it("counts whoever did something in the last five minutes, once each and where they are now", async () => {
    await visit(1, 1, { exit_path: "/pricing", referrer_host: "news.example.com", channel: "Referral" }, 12);
    await visit(2, 4.8, { country: null, device: null, utm_source: "newsletter", referrer_host: "mail.example.com", channel: "Email" });
    // Gone, and one who came back in a second visit.
    await visit(3, 5.2); await visit(4, 40, { visitor_id: "d1" });
    const answer = await now();
    expect(answer.visitors).toBe(2);
    expect(list(answer, "page")).toEqual([["/", 1], ["/pricing", 1]]);
    expect(answer.lists.source).toEqual([{ value: "news.example.com", visitors: 1, key: "referrer" }, { value: "newsletter", visitors: 1, key: "utm_source" }]);
    expect(list(answer, "country")).toEqual([[null, 1], ["SE", 1]]); expect(list(answer, "channel")).toEqual([["Email", 1], ["Referral", 1]]);
    expect(answer.places).toEqual([{ country: "SE", name: "Sweden", visitors: 1, last: expect.any(String) }, { country: null, name: "Unknown place", visitors: 1, last: expect.any(String) }]);
    expect(Math.abs(Date.parse(answer.at) - Date.now())).toBeLessThan(5_000);
    // In each minute the visitors of that minute, the latest last.
    expect(answer.minutes).toHaveLength(30); expect(answer.minutes[28]).toBe(1); expect(answer.minutes[17]).toBe(1); expect(answer.minutes.reduce((a, b) => a + b, 0)).toBe(4);
  });

  it("has nobody", async () => { expect(await now()).toMatchObject({ visitors: 0, people: [], events: [], places: [], lists: { page: [], source: [], country: [] } }); });

  it("shows people without saying who they are", async () => {
    await visit(1, .5, { exit_path: "/docs", pageviews: 3, custom_events: 2, browser: "Firefox", os: "Linux" }, 3);
    const [person] = (await now()).people!;
    expect(person).toMatchObject({ id: id(1), name: visitorName("d1"), lasting: false, account: null, page: "/docs", source: null, place: "Sweden", device: "Desktop", browser: "Firefox", os: "Linux", pages: 3, events: 2 });
    expect(JSON.stringify(await now())).not.toMatch(/"d1"|visitor_id/);
  });

  it("names accounts by the property that was chosen, and only to whoever may see them", async () => {
    await insert("accounts", { site_id: "s1", id: "org1", props: JSON.stringify({ name: "Acme", secret: "no" }) }); await sql("update frondsight.sites set account_label_prop = 'name'");
    site = { ...site, account_label_prop: "name" };
    await visit(1, 1, { account_id: "org1", user_id: "u1" }); await event("export", .5, { account_id: "org1", session_id: id(1), visitor_id: "d1", props: JSON.stringify({ format: "pdf" }) });
    const answer = await now();
    expect(answer.people![0].account).toEqual({ id: "org1", name: "Acme (org1)" }); expect(answer.events![0]).toMatchObject({ name: "export", props: { format: "pdf" }, account: { id: "org1", name: "Acme (org1)" }, visit: id(1), who: visitorName("d1") });
    expect(JSON.stringify(answer)).not.toContain("secret");
    // A key that may read visits, and nothing about accounts or money.
    const stranger = await now({}, keyView(["read", "visits"]));
    expect(stranger.people![0].account).toBeNull(); expect(stranger.events![0]).toMatchObject({ account: null, props: {} }); expect(JSON.stringify(stranger)).not.toMatch(/org1|Acme|pdf/);
  });

  it("leaves out accounts that are excluded", async () => {
    await insert("accounts", { site_id: "s1", id: "ours", excluded: true }); await visit(1, 1, { account_id: "ours" });
    expect(await now()).toMatchObject({ visitors: 0, people: [], events: [] }); expect((await now()).minutes.some(Boolean)).toBe(false); expect(await liveBrief(site)).toMatchObject({ visitors: 0 });
  });

  it("gives no single visit to a link, or where that is switched off", async () => {
    await visit(1, 1);
    for (const [viewer, off] of [[shareView(["overview"]), false], [me, true]] as const) {
      site = { ...site, single_visits: !off }; const answer = await now({ visit: id(1) }, viewer);
      expect(answer).toMatchObject({ visitors: 1, people: null, events: null }); expect(answer).not.toHaveProperty("visit");
      expect(answer.lists.page).toHaveLength(1);
    }
  });
});

describe("narrowed", () => {
  it("leaves one page, source or country everywhere, and the page is the one they are on", async () => {
    await visit(1, 1, { entry_path: "/pricing", exit_path: "/signup" }, 4); await visit(2, 2, { exit_path: "/pricing", country: "DE" }); await visit(3, 3, { exit_path: "/pricing" }); await event("click", 1.5, { visitor_id: "d2", session_id: id(2) });
    await event("payment", 1, { source: "stripe", account_id: "org9" });
    const pricing = await now({ filters: { exit: "/pricing" } });
    expect([pricing.visitors, list(pricing, "country"), pricing.people!.map(person => person.id), pricing.minutes.reduce((a, b) => a + b, 0)]).toEqual([2, [["DE", 1], ["SE", 1]], [id(2), id(3)], 3]);
    expect(pricing.events!.map(row => [row.name, row.visit])).toEqual([["click", id(2)], ["$pageview", id(2)], ["$pageview", id(3)]]);
    const germany = await now({ filters: { "country.not": "SE" } }); expect([germany.visitors, list(germany, "page")]).toEqual([1, [["/pricing", 1]]]);
    expect((await now()).events).toHaveLength(6);
  });

  it("counts somebody where they are, and not where they were before in another visit", async () => {
    await visit(1, 4, { exit_path: "/old" }); await visit(2, 1, { visitor_id: "d1", exit_path: "/new" });
    expect((await now({ filters: { exit: "/old" } })).visitors).toBe(0); expect((await now({ filters: { exit: "/new" } })).visitors).toBe(1);
  });

  it("follows one visit, also when it is over", async () => {
    await visit(1, 1); await visit(2, 50, { exit_path: "/bye", browser: "Safari" }, 60);
    const gone = await now({ visit: id(2) });
    expect(gone).toMatchObject({ visitors: 0, people: [], visit: { id: id(2), page: "/bye", browser: "Safari" } }); expect(gone.events!.map(row => row.path)).toEqual(["/bye", "/"]);
    const there = await now({ visit: id(1) }); expect([there.visitors, there.visit!.id]).toEqual([1, id(1)]);
    // Of another site, or of nobody.
    await makeSite("s2"); await insert("sessions", { site_id: "s2", id: id(9), visitor_id: "d9", started_at: ago(1), last_at: ago(1), channel: "Direct" });
    expect(await now({ visit: id(9) })).toMatchObject({ visitors: 0, visit: null, events: [] });
  });

  it("finds the latest events however many visits there were", async () => {
    for (let n = 1; n <= 60; n++) await visit(n, n / 2, {}, n / 2 + (n % 2 ? 100 : 0));
    const wanted = await sql("select id from frondsight.events order by ts desc, id desc limit 40");
    expect((await now({ filters: { country: "SE" } })).events!.map(row => row.id)).toEqual(wanted.map(row => row.id)); expect((await now()).events!.map(row => row.id)).toEqual(wanted.map(row => row.id));
  });
});

describe("what happens", () => {
  it("says amounts and renewals, and hides what only the provider understands", async () => {
    await insert("accounts", { site_id: "s1", id: "org1" });
    await event("payment", 2, { source: "stripe", account_id: "org1", revenue: 490, currency: "SEK", props: JSON.stringify({ customer: "cus_1", payment: "pi_1", reason: "renewal", plan: "Pro" }) });
    await event("payment", 1, { source: "polar", account_id: "org1", revenue: 10.5, currency: "EUR", props: JSON.stringify({ reason: "new" }) });
    const [fresh, again] = (await now()).events!;
    expect(again).toMatchObject({ amount: 490, currency: "SEK", renewal: true, props: { plan: "Pro" }, who: null, visit: null }); expect(fresh).toMatchObject({ amount: 10.5, currency: "EUR", props: {} }); expect(fresh).not.toHaveProperty("renewal");
    const poor = (await now({}, { ...me, money: false })).events![0]; expect(poor).not.toHaveProperty("amount"); expect(JSON.stringify({ ...poor, ts: "" })).not.toContain("10.5");
  });

  it("shows signups, payments and everything but pages by themselves, however many pages were opened since", async () => {
    await insert("accounts", { site_id: "s1", id: "org1" });
    site = { ...site, signup_event: "signup" }; await event("signup", 90, { account_id: "org1" }); await event("invoice_paid", 80, { source: "stripe", account_id: "org1", revenue: 29, currency: "EUR" }); await event("import", 70); await event("refund", 60, { source: "stripe", account_id: "org1", revenue: -29, currency: "EUR" });
    await event("signup", 26 * 60); await event("import", -30);
    for (let n = 1; n <= 45; n++) await event("$pageview", n / 2, { path: `/${n}` });
    const names = async (log?: LogOf, viewer = me, more = {}) => { const { events, log: said } = await now({ ...more, ...(log ? { log } : {}) }, viewer); expect(said).toBe(log === "payments" && !viewer.money ? "events" : log ?? "all"); return events!.map(row => row.name); };
    expect(new Set(await names())).toEqual(new Set(["$pageview"])); expect(await names("events")).toEqual(["refund", "import", "invoice_paid", "signup"]); expect(await names("signups")).toEqual(["signup"]); expect(await names("payments")).toEqual(["refund", "invoice_paid"]);
    // Whoever may not see money does not learn which of them were payments. Everything else on the page stays as it is.
    expect(await names("payments", { ...me, money: false })).toEqual(["refund", "import", "invoice_paid", "signup"]); expect((await now({ log: "signups" })).visitors).toBe((await now()).visitors);
    // The forty latest, also when one name has more than that.
    for (let n = 1; n <= 50; n++) await event("click", n); expect(await names("events")).toEqual(Array(40).fill("click"));
  });

  it("tells of everybody what they did last, whatever is listed and however much happens elsewhere", async () => {
    await insert("accounts", { site_id: "s1", id: "org1" }); const own = (n: number, more = {}) => ({ visitor_id: `d${n}`, session_id: id(n), ...more });
    await visit(1, .4, {}, 3); await event("signup", .5, own(1)); await event("export", 2, own(1));
    // Nobody but Stripe told of the payment, so it belongs to an account and to no visit.
    await visit(2, .5, { account_id: "org1" }, 3); await event("invoice_paid", .6, { source: "stripe", account_id: "org1", revenue: 29, currency: "EUR" }); await visit(3, .6); await event("later", -30, own(3));
    const last = async (only: Parameters<typeof now>[0] = {}, viewer = me) => Object.fromEntries((await now(only, viewer)).people!.filter(({ id: visit }) => visit <= id(3)).map(({ id: visit, lastEvent }) => [Number(visit.slice(-3)), lastEvent && [lastEvent.name, lastEvent.amount, lastEvent.currency]]));
    const all = { 1: ["signup", undefined, undefined], 2: ["invoice_paid", 29, "EUR"], 3: undefined };
    for (const log of [undefined, "events", "signups", "payments"] as const) expect(await last({ log }), log).toEqual(all);
    for (let n = 10; n < 55; n++) await visit(n, .1); expect(await last()).toEqual(all); expect((await now({ visit: id(1) })).visit!.lastEvent).toMatchObject({ name: "signup" });
    // Whoever may not see money learns no amount from it, and whoever may not see accounts nothing that only an account tells.
    expect((await last({}, { ...me, money: false }))[2]).toEqual(["invoice_paid", undefined, undefined]); expect((await last({}, { ...me, accounts: false, people: false } as typeof me))[2]).toBeUndefined();
  });

  it("leaves out what the team hid, and shows it in the visit that somebody follows", async () => {
    const own = (n: number) => ({ visitor_id: `d${n}`, session_id: id(n) }); await visit(1, .4, {}, 3); await event("export", .6, own(1)); for (let n = 1; n <= 45; n++) await event("heartbeat", .4 + n / 1_000, own(1)); await nameEvent(site, "heartbeat", { hidden: true });
    for (const only of [{}, { log: "events" as const }, { filters: { country: "SE" } }, { filters: { country: "SE" }, log: "events" as const }]) { const { events, people } = await now(only), names = events!.map(row => row.name); expect(names, JSON.stringify(only)).toContain("export"); expect(names, JSON.stringify(only)).not.toContain("heartbeat"); expect(people![0].lastEvent!.name).toBe("export"); }
    const followed = await now({ visit: id(1) }); expect(followed.visit!.lastEvent!.name).toBe("heartbeat"); expect(followed.events!.map(row => row.name)).toContain("heartbeat"); expect((await now({}, shareView([]))).events).toBeNull();
  });

  it("keeps what a server or a payment company told when the page is narrowed, as far as it fits", async () => {
    await insert("accounts", { site_id: "s1", id: "se", country: "SE", channel: "Direct" }); await insert("accounts", { site_id: "s1", id: "de", country: "DE", channel: "Direct" });
    await visit(1, 5, { account_id: "se", exit_path: "/bill" }, 20); await visit(2, 6, { account_id: "de", country: "DE" }, 20);
    const paid = (minutes: number, account: string, name = "invoice_paid") => event(name, minutes, { source: "stripe", account_id: account, revenue: 29, currency: "EUR" });
    // One during the visit, and one that Stripe told ten minutes later.
    await paid(8, "se"); await paid(2, "se", "checkout_paid"); await paid(3, "de"); await event("call", 4, { source: "server", account_id: "se" });
    const names = async (only: Parameters<typeof now>[0]) => (await now(only)).events!.map(row => row.name);
    expect(await names({ filters: { country: "SE" } })).toEqual(["checkout_paid", "call", "$pageview", "invoice_paid", "$pageview"]); expect(await names({ filters: { country: "SE" }, log: "payments" })).toEqual(["checkout_paid", "invoice_paid"]);
    expect(await names({ filters: { country: "DE" }, log: "events" })).toEqual(["invoice_paid"]); expect(await names({ filters: { country: "FR" } })).toEqual([]);
    // Of one visitor it shows what happened while they were there, and never what belongs to somebody else.
    expect(await names({ visit: id(1) })).toEqual(["$pageview", "invoice_paid", "$pageview"]); expect(await names({ visit: id(2) })).toEqual(["$pageview", "$pageview"]);
  });

  it("says how many visits somebody has made, by what they are known as", async () => {
    await insert("accounts", { site_id: "s1", id: "org1" });
    // Two people of one account, one who agreed to be recognised, and one of today.
    await visit(1, 1, { account_id: "org1", user_id: "jo" }); await visit(2, 400, { account_id: "org1", user_id: "jo", visitor_id: "dx" }); await visit(3, 900, { account_id: "org1", user_id: "al" });
    await visit(4, 2, { visitor_id: "p1" }); await visit(5, 3_000, { visitor_id: "p1" }); await visit(6, 4_000, { visitor_id: "p1" }); await visit(7, 3); await visit(8, 4, { account_id: "org1", visitor_id: "dy" });
    const visits = async (viewer = me) => Object.fromEntries((await now({}, viewer)).people!.map(person => [Number(person.id.slice(-2)), person.visits]));
    expect(await visits()).toEqual({ 1: 2, 4: 3, 7: 1, 8: 4 }); expect(await visits({ ...me, accounts: false })).toEqual({ 1: 1, 4: 3, 7: 1, 8: 1 });
    expect((await now({ visit: id(5) })).visit).toMatchObject({ id: id(5), visits: 3 });
  });

  it("cuts long properties and shows six", async () => {
    await event("import", 1, { props: JSON.stringify({ ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`p${i}`, i])), p0: "x".repeat(500), p1: { deep: [1, 2] }, p2: null }) });
    const { props } = (await now()).events![0]; expect(Object.keys(props)).toHaveLength(6); expect(props.p0).toHaveLength(81); expect(props.p1).toBe("{\"deep\":[1,2]}"); expect(props.p2).toBe("null");
  });

  it("leaves out what is said to happen later, and what is older than a day", async () => {
    await event("later", -30); await event("soon", -.5); await event("old", 25 * 60);
    expect((await now()).events!.map(row => row.name)).toEqual(["soon"]);
  });
});

describe("places", () => {
  it("puts people of one place together, and says when something happened there last", async () => {
    await visit(1, 2, { city: "Stockholm", region: "Stockholm" }); await visit(2, 1, { city: "Stockholm", region: "Stockholm" }); await visit(3, 3, { city: "Kiruna", region: "Norrbotten" }); await visit(4, .5, { city: "Boden", region: "Norrbotten" }); await visit(5, 1, { city: "Umeå" });
    const { places: found } = await now();
    expect(found.map(({ name, visitors, lat }) => [name, visitors, lat])).toEqual([["Norrbotten, Sweden", 2, 66.8], ["Stockholm, Sweden", 2, 59.3], ["Sweden", 1, undefined]]);
    expect(Math.round((Date.now() - Date.parse(found[0].last)) / 1000)).toBeLessThan(40);
  });

  it("holds with five thousand at once, and lists the hundred that did something last", async () => {
    await sql(`insert into frondsight.sessions (site_id, id, visitor_id, started_at, last_at, channel, exit_path, country, city, pageviews) select 's1', gen_random_uuid(), 'd' || n, now() - interval '4 minutes', now() - n * interval '40 milliseconds', 'Direct', '/' || n % 40, (array['SE','DE','FR',null])[1 + n % 4], 'c' || n % 900, 1 from generate_series(1, 5000) n`);
    const started = performance.now(), answer = await now();
    expect([answer.visitors, answer.people!.length, answer.lists.page.length, answer.lists.page[0].visitors]).toEqual([5000, 100, 8, 125]);
    expect(answer.people!.every((person, i, all) => !i || person.last <= all[i - 1].last)).toBe(true);
    expect(performance.now() - started).toBeLessThan(3_000); expect(answer).not.toHaveProperty("since");
    // With a filter it looks among the latest five thousand visits, and says so.
    expect(await now({ filters: { country: "SE" } })).not.toHaveProperty("since"); await visit(1, 60); await visit(2, 70);
    const { since, events } = await now({ filters: { country: "SE" } }); expect(Math.round((Date.now() - Date.parse(since!)) / MINUTE)).toBe(60); expect(events!.map(event => event.visit)).toEqual([id(1)]);
  });
});

describe("the last eight hours", () => {
  const quarter = (n: number) => { const base = Math.floor(Date.now() / (15 * MINUTE)) * 15 * MINUTE; return (Date.now() - base) / MINUTE + n * 15; };
  const past = (only: { filters?: Filters } = {}) => { forgetKept("s1"); return liveHistory(site, only); };

  it("shows who was there at each quarter, and on which page then", async () => {
    // Two quarters ago on the first page, one quarter ago on another. Just outside of the five minutes counts for nothing.
    await visit(1, quarter(1) + 1, { entry_path: "/a", exit_path: "/b" }, quarter(2) + 4); await visit(2, quarter(2) + 5.5, { country: "DE" }); await visit(3, quarter(2) - .5);
    const steps = await past();
    expect(steps).toHaveLength(33); expect(Date.parse(steps[32].at) % (15 * MINUTE)).toBe(0); expect(Date.parse(steps[32].at)).toBeLessThanOrEqual(Date.now());
    expect(steps.map(step => step.visitors).slice(-4)).toEqual([0, 1, 1, 0]); expect([list(steps[30], "page"), list(steps[31], "page")]).toEqual([[["/a", 1]], [["/b", 1]]]);
    expect(steps[30].places).toEqual([{ country: "SE", name: "Sweden", visitors: 1, last: expect.any(String) }]); expect(steps[0]).toMatchObject({ visitors: 0, places: [], lists: { page: [] } });
    expect(JSON.stringify(steps)).not.toContain(id(1));
    expect((await past({ filters: { exit: "/b" } })).map(step => step.visitors).slice(-4)).toEqual([0, 0, 1, 0]); expect((await past({ filters: { country: "DE" } })).every(step => !step.visitors)).toBe(true);
  });
});

describe("the same answer for all", () => {
  it("is kept for a moment, but never given to somebody who may see less", async () => {
    await insert("accounts", { site_id: "s1", id: "org1" }); await visit(1, 1, { account_id: "org1" });
    expect((await liveNow(site, me)).people![0].account).toEqual({ id: "org1", name: "org1" });
    await visit(2, 1);
    expect((await liveNow(site, me)).visitors).toBe(1); expect((await liveNow(site, shareView([]))).people).toBeNull();
    expect((await liveNow(site, keyView(["read", "visits"]))).people![0].account).toBeNull(); expect((await liveNow(site, me, { filters: { country: "SE" } })).visitors).toBe(2);
    expect((await liveBrief(site)).visitors).toBe(2); await visit(3, 1); expect((await liveBrief(site)).visitors).toBe(2);
  });
});

describe("today, for a screen on the wall", () => {
  // A tenth of a second ago, because the period ends at this very moment and leaves it out.
  it("has what a site has, and no amounts for whoever may not see them", async () => {
    expect(await liveToday(site, me)).toEqual({ visitors: 0, pageviews: 0, results: [], currency: "SEK" });
    await insert("accounts", { site_id: "s1", id: "org1", created_at: ago(.002) }); await visit(1, .002, { account_id: "org1", user_id: "u1" }); await visit(2, .002, { visitor_id: "d8", user_id: "u1", account_id: "org1" });
    await event(site.signup_event, .002, { account_id: "org1", source: "server" }); await event("payment", .002, { account_id: "org1", source: "server", revenue: 490, currency: "SEK" }); forgetKept("s1");
    const rich = await liveToday(site, me); expect([rich.visitors, rich.pageviews]).toEqual([1, 2]); expect(rich.results.map(({ key, value }) => [key, value])).toEqual(expect.arrayContaining([["signups", 1], ["revenue", 490]]));
    const poor = await liveToday(site, shareView([])); expect(poor.results.map(result => result.key)).toEqual(["signups"]);
  });
});

describe("asked from outside", () => {
  const ask = (viewer = keyView(["read", "visits", "money"]), args: Record<string, unknown> = {}) => { forgetKept("s1"); return getLive.run(site, args, viewer) as Promise<Record<string, any>>; };
  it("still has every field it had before, and the new ones next to them", async () => {
    await insert("accounts", { site_id: "s1", id: "org1", props: JSON.stringify({ name: "Acme" }) });
    await visit(1, 1, { account_id: "org1", user_id: "u1", utm_source: "newsletter", channel: "Email" }); await event("invoice_paid", .5, { source: "stripe", account_id: "org1", revenue: 49, currency: "SEK", props: JSON.stringify({ reason: "renewal", customer: "cus_1", plan: "Pro" }) });
    const answer = await ask();
    expect(answer).toMatchObject({ visitors: 1, pages: [{ path: "/", visitors: 1 }], sources: [{ source: "newsletter", visitors: 1 }], channels: [{ channel: "Email", visitors: 1 }], countries: [{ country: "SE", visitors: 1 }], devices: [{ device: "Desktop", visitors: 1 }] });
    expect(answer.minutes).toHaveLength(30); expect(answer.people).toEqual([expect.objectContaining({ id: id(1), name: visitorName("d1"), account: { id: "org1", name: "org1" } })]);
    expect(answer.events[0]).toMatchObject({ name: "invoice_paid", source: "stripe", path: null, accountId: "org1", accountProps: { name: "Acme" }, amount: 49, currency: "SEK", renewal: true, props: { plan: "Pro" } });
    expect(JSON.stringify(answer)).not.toMatch(/cus_1|"d1"/); expect(Object.keys(answer).sort()).toEqual(Object.keys(getLive.output).sort());
  });

  it("says which events it listed, also when others were asked for", async () => {
    await visit(1, 1); await event("export", 1); expect(await ask(undefined, { log: "payments" })).toMatchObject({ log: "payments", events: [] });
    const poor = await ask(keyView(["read", "visits"]), { log: "payments" }); expect(poor.log).toBe("events"); expect(poor.events.map((row: { name: string }) => row.name)).toEqual(["export"]); expect((await ask()).log).toBe("all");
  });

  it("leaves out what a key may not read, and takes filters", async () => {
    await insert("accounts", { site_id: "s1", id: "org1", props: JSON.stringify({ name: "Acme" }) }); await visit(1, 1, { account_id: "org1" }); await visit(2, 1, { country: "DE" });
    expect(await ask(keyView(["read"]))).toMatchObject({ visitors: 2, people: null, events: null }); expect(JSON.stringify(await ask(keyView(["read", "visits"])))).not.toMatch(/org1|Acme/);
    expect(await ask(undefined, { filters: { country: "DE" } })).toMatchObject({ visitors: 1, countries: [{ country: "DE", visitors: 1 }] }); await expect(ask(undefined, { filters: { nothing: "x" } })).rejects.toThrow("There is no filter called");
  });

  it("tells of the last eight hours in few words", async () => {
    for (let n = 1; n < 8; n++) await visit(n, 20, { exit_path: `/${n}`, entry_path: `/${n}` });
    const { steps } = (await getLiveHistory.run(site, {}, me)) as { steps: { at: string; visitors: number; pages: unknown[] }[] };
    expect(steps).toHaveLength(33); expect(steps.every(step => step.pages.length <= 3)).toBe(true); expect(JSON.stringify(steps).length).toBeLessThan(9_000);
  });
});

describe("a screen that everybody in the room can read", () => {
  const seen = { id: id(1), name: "Merry wren", look: {} as never, lasting: false, account: { id: "org1", name: "Acme" }, page: "/secret", source: "google.com", channel: "Organic search", country: "US", place: "Austin, United States", device: "Desktop", browser: "Chrome", os: null, since: "2026-12-23T10:00:00.000Z", last: "2026-12-23T10:04:00.000Z", pages: 2, events: 0 };
  const did = (n: number, name: string, more: Partial<LiveEvent> = {}): LiveEvent => ({ id: n, ts: `2026-12-23T10:05:0${n}.000Z`, name, source: "browser", path: "/secret", country: "SE", device: "Desktop", visit: id(1), who: "Merry wren", account: { id: "org1", name: "Acme" }, props: { plan: "Pro" }, amount: null, currency: null, ...more });
  it("says what happened and never to whom", () => {
    const told = tell({ people: [seen, { ...seen, id: id(2), source: null, country: null }], events: [
      did(1, "signed_up"), did(2, "$pageview"), did(3, "invoice_paid", { source: "stripe", country: null, amount: 49, currency: "EUR" }), did(4, "invoice_paid", { source: "stripe", amount: 49, currency: "EUR", renewal: true }), did(5, "subscription_canceled", { source: "stripe" }), did(6, "refund", { source: "stripe", amount: -49, currency: "EUR" }), did(7, "report_exported"), did(8, "trial_started", { source: "sync", country: null }),
    ] }, "signed_up");
    expect(told.map(item => item.text)).toEqual(["Somebody started a trial", "Somebody from Sweden: Report exported", "A subscription was renewed", "Somebody paid", "Somebody from Sweden signed up", "Somebody from the United States came from google.com", "Somebody came by"]);
    expect(told.map(item => item.rings ?? null)).toEqual([null, null, null, "payment", "signup", null, null]); expect(told[3].amount).toMatch(/49/);
    expect(JSON.stringify(told)).not.toMatch(/Acme|org1|secret|Merry|Pro\b/);
  });
  it("has nothing to tell where single visits are not shown", () => expect(tell({ people: null, events: null }, "signed_up")).toEqual([]));
});

it("puts a dot where somebody is, and in the middle of the country when only that is known", () => {
  const at = "2026-12-23T10:05:00.000Z", place = { country: "SE", visitors: 2, last: "2026-12-23T10:04:55.000Z" };
  const { dots, rows } = liveDots([{ ...place, name: "Stockholm, Sweden", lat: 59.3, lon: 18.1 }, { ...place, name: "Sweden", visitors: 1, last: "2026-12-23T10:01:00.000Z" }, { country: null, name: "Unknown place", visitors: 4, last: at }, { country: "ZZ", name: "ZZ", visitors: 1, last: at }], at);
  expect(dots).toHaveLength(2); expect(dots[0]).toMatchObject({ lon: 18.1, lat: 59.3, n: 2, said: "2 visitors", fresh: place.last }); expect(dots[1]).toMatchObject({ n: 1, said: "1 visitor" }); expect(dots[1]).not.toHaveProperty("fresh"); expect(dots[1].lat).toBeGreaterThan(55);
  expect(rows.find(row => row.country === "SE")).toEqual({ country: "SE", value: 3, said: "3 visitors" });
});

describe("faces on the globe", () => {
  const look = { hue: 0, ears: 0, head: 0, cheeks: 0, eyes: 0, mouth: 0 }, at = "2027-03-14T12:00:00.000Z";
  const person = (id: string, country: string | null, place: string, more: Partial<LivePerson> = {}): LivePerson => ({ id, name: `Name ${id}`, look, lasting: false, account: null, page: `/${id}`, source: null, channel: "Direct", country, place, device: null, browser: null, os: null, since: at, last: at, pages: 1, events: 0, ...more });
  const did = (visit: string, name: string, seconds: number, more: Partial<LiveEvent> = {}): LiveEvent => ({ id: 1, ts: new Date(Date.parse(at) + seconds * 1000).toISOString(), name, source: "browser", path: null, country: null, device: null, visit, who: null, account: null, props: {}, ...more });

  it("puts everybody at the dot of their place, and those too close together into one group until somebody goes nearer", () => {
    const { dots } = liveDots([{ country: "SE", name: "Stockholm, Sweden", lat: 59.3, lon: 18.1, visitors: 5, last: at }, { country: "SE", name: "Uppsala, Sweden", lat: 59.9, lon: 17.6, visitors: 2, last: at }, { country: "US", name: "United States", visitors: 1, last: at }, { country: null, name: "Unknown place", visitors: 1, last: at }], at);
    const people = standing([person("1", "SE", "Uppsala, Sweden"), person("2", "SE", "Stockholm, Sweden", { account: { id: "org", name: "Acme" } }), person("3", "US", "United States"), person("4", null, "Unknown place"), person("5", "SE", "Stockholm, Sweden")], one => one.page ?? undefined);
    expect(people[1]).toEqual({ id: "2", at: "SE Stockholm, Sweden", look, name: "Acme", did: "/2" });
    const said = (radius: number) => groupsOf(dots, people, radius).map(group => [group.dot.name, group.people.map(one => one.id).join(""), group.n]);
    // The group stands where something happened last, and counts everybody there, also those who are not in the list of people.
    expect(said(280)).toEqual([["Uppsala, Sweden", "125", 7], ["United States", "3", 1]]); expect(said(280 * 40)).toEqual([["Uppsala, Sweden", "1", 2], ["Stockholm, Sweden", "25", 5], ["United States", "3", 1]]);
    expect(groupsOf([], people, 280)).toEqual([]); expect(groupsOf(dots, [], 280)).toEqual([]);
  });

  it("says below a face what they did last, and on a wall no page and no amount", () => {
    const jo = person("1", "SE", "Sweden", { page: "/pricing" }), say = (lastEvent?: LiveEvent, aloud = false) => doing({ ...jo, lastEvent }, "signup", { import_done: "First import" }, aloud);
    expect(say()).toBe("/pricing"); expect(say(did("1", "signup", 0))).toBe("Signed up");
    expect(say(did("1", "invoice_paid", 0, { amount: 29, currency: "EUR" }))).toBe("Paid EUR 29"); expect(say(did("1", "invoice_paid", 0))).toBe("Invoice paid"); expect(say(did("1", "import_done", 0))).toBe("First import"); expect(say(did("1", "export", 0))).toBe("Export"); expect(say(did("1", "refund", 0, { amount: -29, currency: "EUR" }))).toBe("Refund");
    // They have gone on to another page since.
    expect(say(did("1", "signup", -60))).toBe("/pricing"); expect(doing({ ...jo, page: null }, "signup", {})).toBeUndefined();
    expect(say(undefined, true)).toBeUndefined(); expect(say(did("1", "invoice_paid", -60, { amount: 29, currency: "EUR" }), true)).toBe("Paid"); expect(say(did("1", "signup", -180), true)).toBeUndefined();
  });
});
