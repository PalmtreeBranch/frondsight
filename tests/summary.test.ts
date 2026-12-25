import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sendDue } from "../lib/alerts/due.ts";
import { listSent } from "../lib/alerts/sent.ts";
import { lastPeriod, summaryOf } from "../lib/alerts/summary.ts";
import { sendWeeklyIfDue } from "../lib/alerts/weekly.ts";
import { tx } from "../lib/core/db.ts";
import type { Outside } from "../lib/core/outside.ts";
import { encrypt } from "../lib/core/secret.ts";
import { siteById, type Site } from "../lib/core/sites.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { saveSubscription } from "../lib/ingest/subscriptions.ts";
import { renderEmail } from "../lib/mail.ts";
import { openChats } from "./chat-services.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { openMailbox } from "./mailbox.ts";

/** What takes too long, or goes wrong, in a test. */
const fails = vi.hoisted(() => ({ funnels: null as Error | null, web: null as Error | null }));
vi.mock("../lib/query/funnels.ts", async load => { const real = await load<typeof import("../lib/query/funnels.ts")>(); return { ...real, runFunnel: (...args: Parameters<typeof real.runFunnel>) => (fails.funnels ? Promise.reject(fails.funnels) : real.runFunnel(...args)) }; });
vi.mock("../lib/query/web.ts", async load => { const real = await load<typeof import("../lib/query/web.ts")>(); return { ...real, webOverview: (...args: Parameters<typeof real.webOverview>) => (fails.web ? Promise.reject(fails.web) : real.webOverview(...args)) }; });

const holder = globalThis as unknown as { __frondsightOutside?: Outside };
let chats: Awaited<ReturnType<typeof openChats>>, off = () => {};
beforeAll(async () => { chats = await openChats(); });
beforeEach(async () => { off(); off = () => {}; fails.funnels = fails.web = null; await reset(); vi.unstubAllEnvs(); vi.stubEnv("PUBLIC_URL", "https://stats.example.com"); holder.__frondsightOutside = { instead: to => chats.instead(to) }; });
afterAll(async () => { off(); vi.unstubAllEnvs(); delete holder.__frondsightOutside; await chats.close(); await stop(); });

/** A Monday morning. The week before it went from the 14th to the 20th. */
const MONDAY = new Date("2026-12-21T08:00:00Z"), at = (text: string) => new Date(text), noon = (day: number, month = 12) => new Date(Date.UTC(2026, month - 1, day, 11));
let n = 0;
/** So many visitors at noon of a day, each with one visit. */
const come = (when: Date, count: number, over: Record<string, unknown> = {}, site = "s1") => sql(`insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, pageviews, entry_path, exit_path, channel, referrer_host, utm_source, utm_campaign, country, device, browser, os, account_id)
  select gen_random_uuid(), $1, $2 || i, $3, $3::timestamptz + interval '1 minute', $4, $5, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14 from generate_series(1, $15::int) i`,
  [site, `v${++n}_`, when, over.pages ?? 1, over.page ?? "/", over.channel ?? "Direct", over.referrer ?? null, over.source ?? null, over.campaign ?? null, over.country ?? "SE", over.device ?? "Desktop", over.browser ?? "Chrome", over.os ?? "Windows", over.account ?? null, count]);
/** Somebody who comes once, signs up in that visit, and pays when `paid` is given. */
async function join(site: Site, account: string, when: Date, over: Record<string, unknown> = {}, paid?: number) {
  await come(when, 1, { ...over, account }, site.id);
  await recordServerEvents(site, [{ event: "signup", accountId: account, timestamp: when.toISOString() }, ...(paid ? [{ event: "order", accountId: account, timestamp: new Date(when.getTime() + 60_000).toISOString(), revenue: paid, currency: site.currency }] : [])], MONDAY);
  await sql("update frondsight.accounts set created_at = first_seen_at where site_id = $1 and id = $2", [site.id, account]);
}
const said = async (site: Site, now = MONDAY, span: "week" | "month" = "week") => (await summaryOf(site, span, now)).message;
const texts = (message: { lines: { text: string }[] }) => message.lines.map(line => line.text);
const fresh = async (id = "s1") => (await siteById(id, true))!;

describe("the period", () => {
  it("is the last whole week or month by the calendar of the site, also when the clocks changed in it", () => {
    const days = (span: "week" | "month", zone: string, now: string) => { const { from, to } = lastPeriod(span, zone, at(now)); return [from.toISOString(), to.toISOString()]; };
    expect(days("week", "Europe/Stockholm", "2026-12-21T07:00:00Z")).toEqual(["2026-12-13T23:00:00.000Z", "2026-12-20T23:00:00.000Z"]);
    // The night to Monday, 30 March, comes after the shorter Sunday, and half an hour past midnight is still Monday.
    expect(days("week", "Europe/Stockholm", "2026-03-29T22:30:00Z")).toEqual(["2026-03-22T23:00:00.000Z", "2026-03-29T22:00:00.000Z"]);
    expect(days("week", "Europe/Stockholm", "2026-10-25T23:30:00Z")).toEqual(["2026-10-18T22:00:00.000Z", "2026-10-25T23:00:00.000Z"]);
    // In Auckland it is Monday while it is Sunday in London.
    expect(days("week", "Pacific/Auckland", "2026-12-20T19:00:00Z")).toEqual(["2026-12-13T11:00:00.000Z", "2026-12-20T11:00:00.000Z"]);
    expect(days("month", "Europe/Stockholm", "2027-01-01T07:00:00Z")).toEqual(["2026-11-30T23:00:00.000Z", "2026-12-31T23:00:00.000Z"]);
    expect(lastPeriod("month", "UTC", at("2026-03-01T08:00:00Z"))).toMatchObject({ previousFrom: at("2026-01-01T00:00:00Z"), previousTo: at("2026-02-01T00:00:00Z"), months: 1 });
  });
});

describe("what a summary says", () => {
  it("puts the figures of the overview beside those of the week before, and names the best of every list", async () => {
    const site = await makeSite("s1", { name: "Shop" }); await come(noon(1), 3);
    await come(noon(8), 10, { pages: 2 }); await join(site, "old", noon(9), {}, 100);
    await come(noon(15), 20, { channel: "Organic search", referrer: "google.com", pages: 2 }); await come(noon(16), 5, { channel: "Email", source: "letter", campaign: "winter", country: "NO", device: "Mobile", browser: "Safari", os: "iOS" });
    await join(site, "ann", noon(17), { channel: "Organic social", referrer: "reddit.com", country: "NO", page: "/start" }, 500); await join(site, "bo", noon(18));
    const message = await said(site), all = texts(message);
    expect(message).toMatchObject({ subject: "Shop, week of 14 December", intro: "What happened last week, Monday to Sunday.", link: { label: "Open the overview", url: "https://stats.example.com/s1?range=custom&from=2026-12-14&to=2026-12-20" } }); expect(message.footer).toBeUndefined();
    expect(all.slice(0, 10)).toEqual([
      "27 visitors, 11 the week before", "27 visits, 11 the week before", "26% left at once, 9.1% the week before", "1m 0s on the site at a time, the same as the week before", "2 new accounts, 1 the week before", "2 active accounts, 1 the week before",
      "1 new paying account, the same as the week before", expect.stringMatching(/^SEK\s500 in revenue, SEK\s100 the week before$/), expect.stringMatching(/^SEK\s18\.52 in revenue per visitor, SEK\s9\.09 the week before$/), "3.7% of visitors became paying, 9.1% the week before",
    ]);
    expect(all.slice(10).map(text => text.replace(/\s/g, " "))).toEqual([
      "Channels: Organic social (1 visitor, SEK 500), Organic search (20 visitors), Email (5 visitors)", "Referring sites: reddit.com (1 visitor, SEK 500), google.com (20 visitors)", "Campaigns: winter (5 visitors)",
      "Countries: Norway (6 visitors, SEK 500), Sweden (21 visitors)", "Most used: Chrome (81%), Desktop (81%) and Windows (81%)",
    ]);
    const { html, text } = renderEmail(message); expect(html).toContain(">Last week</th>"); expect(html.match(/<table/g)).toHaveLength(6); expect(html).toMatch(/>Norway<\/td><td[^>]*>6<\/td><td[^>]*>SEK\s500<\/td>/); expect(text).toContain("- 27 visitors, 11 the week before\n");
  });
  it("cuts a long name between two signs, or Postgres would refuse the whole summary", async () => {
    const slack = chats.slack(), site = await makeSite("s1", { name: "Shop", slack_webhook_enc: encrypt(slack.url), weekly_summary: true }); await come(noon(15), 2, { channel: "Email", source: "letter", campaign: `${"c".repeat(78)}\u{1f600} and more` });
    expect(texts(await said(site)).find(text => text.startsWith("Campaigns"))).toBe(`Campaigns: ${"c".repeat(78)}… (2 visitors)`);
    expect(await sendWeeklyIfDue(site, MONDAY)).toBe(true); expect((await sql("select kind from frondsight.sent"))).toEqual([{ kind: "weekly" }]);
  });
  it("tells a program the same in numbers", async () => {
    const site = await makeSite(); await come(noon(1), 1); await come(noon(8), 4); await come(noon(15), 3); await join(site, "ann", noon(17), { channel: "Email" }, 90);
    expect((await summaryOf(site, "week", MONDAY)).facts).toMatchObject({
      period: { from: "2026-12-14", to: "2026-12-20", timezone: "Europe/Stockholm" }, currency: "SEK", link: "https://stats.example.com/s1?range=custom&from=2026-12-14&to=2026-12-20",
      figures: { visitors: { now: 4, before: 4 }, signups: { now: 1, before: 0 }, customers: { now: 1, before: 0 }, revenue: { now: 90, before: 0 }, perVisitor: { now: 22.5, before: 0 }, conversion: { now: .25, before: 0 } },
      best: { channel: [{ name: "Email", visitors: 1, revenue: 90 }, { name: "Direct", visitors: 3, revenue: 0 }] },
    });
  });
  it("holds a month against the month before, with their names", async () => {
    const site = await makeSite(); await come(noon(20, 9), 1); await come(noon(3, 10), 8); await come(noon(30, 11), 5); await come(noon(1, 12), 70);
    const message = await said(site, at("2026-12-01T07:30:00Z"), "month"); expect(message).toMatchObject({ subject: "Test, November 2026", intro: "What happened in November." }); expect(texts(message)[0]).toBe("5 visitors, 8 the month before"); expect(message.lines[0].head).toEqual(["", "November", "October"]);
  });
  it("compares with nothing that was not there, and says why", async () => {
    const site = await makeSite(); await come(noon(14), 5); await come(noon(16), 1);
    let message = await said(site); expect(texts(message).slice(0, 2)).toEqual(["6 visitors", "6 visits"]); expect(message.lines[0]).toMatchObject({ head: ["", "Last week"], rows: [{ cells: ["Visitors", "6"] }] }); expect(message.footer).toBe("Counting began on 14 December, so there is no whole week before to hold this against.");
    await come(noon(10), 1); expect((await said(site)).footer).toBe("Counting began on 10 December, so there is no whole week before to hold this against."); await sql("delete from frondsight.sessions where started_at < '2026-12-15'");
    message = await said(site); expect(message.footer).toBe("Counting began on 16 December, so this is not a whole week."); expect(texts(message)[0]).toBe("1 visitor");
    await come(noon(7), 3); message = await said(site); expect(message.footer).toBeUndefined(); expect(texts(message)[0]).toBe("1 visitor, 3 the week before");
  });
  it("keeps quiet about visits where only a server tells of them, and about money where nobody pays", async () => {
    const site = await makeSite("s1", { account_noun: "company" }); await recordServerEvents(site, [["a", 1], ["a", 8], ["b", 15], ["a", 16]].map(([accountId, day]) => ({ event: "call", accountId, timestamp: noon(day as number).toISOString() })) as any, MONDAY);
    expect(texts(await said(site))).toEqual(["2 active companies, 1 the week before"]);
    await sql("update frondsight.accounts set created_at = first_seen_at"); expect(texts(await said(site))).toEqual(["1 new company, 0 the week before", "2 active companies, 1 the week before"]);
    await makeSite("s2"); await come(noon(1), 1, {}, "s2"); await come(noon(15), 2, {}, "s2"); expect(texts(await said(await fresh("s2"))).join(" ")).not.toMatch(/SEK|account|paying|revenue/);
  });
  it("leaves sums from another tool out of the rates, because nobody knows what those visitors did", async () => {
    const site = await makeSite(), { id } = await insert("imports", { site_id: "s1", source: "csv", first_day: "2026-12-01", last_day: "2026-12-15", ready: true });
    for (const [day, visitors] of [["2026-12-01", 5], ["2026-12-08", 40], ["2026-12-15", 30]] as const) for (const row of [{ kind: "all" }, { kind: "source", channel: "Organic search", auto_channel: "Organic search" }]) await insert("imported", { import_id: id, site_id: "s1", day, visitors, visits: visitors, pageviews: visitors, bounces: 0, seconds: 0, ...row });
    await come(noon(17), 3); await join(site, "ann", noon(17), {}, 90); const message = await said(site), all = texts(message).map(text => text.replace(/\s/g, " "));
    expect(all).toEqual(expect.arrayContaining(["34 visitors, 40 the week before", "SEK 22.50 in revenue per visitor since 17 Dec", "25.0% of visitors since 17 Dec became paying"])); expect(all.find(text => text.startsWith("Channels"))).toBe("Channels: Direct (4 visitors, SEK 90), Organic search (30 visitors)"); expect(message.footer).toBeUndefined();
  });
  it("shows the goal of the site, its ads, what subscriptions are worth, and the notes of the week", async () => {
    const site = await makeSite("s1", { aim: "event:demo_booked" }); await come(noon(1), 1); await come(noon(15), 9); await join(site, "ann", noon(17), { channel: "Paid search", source: "google" }, 300);
    await recordServerEvents(site, [{ event: "demo_booked", accountId: "ann", timestamp: noon(18).toISOString() }], MONDAY);
    await insert("spend", { site_id: "s1", first_day: "2026-12-14", last_day: "2026-12-20", channel: "Paid search", auto_channel: "Paid search", utm_source: "google", amount: 150 });
    for (const [body, day, hidden] of [["Version 2", 16, false], ["New prices", 14, false], ["Nobody sees this", 15, true], ["Later", 21, false]] as const) await insert("notes", { site_id: "s1", kind: "note", day: `2026-12-${day}`, body, made_by: "person", hidden });
    const all = texts(await said(site)).map(text => text.replace(/\s/g, " ")); expect(all).toEqual(expect.arrayContaining(["Demo booked: 1, 0 the week before", "SEK 150 spent on ads, SEK 0 the week before", "2.00x of the ad spend came back", "14 December: New prices", "16 December: Version 2"]));
    expect(all.join()).not.toMatch(/Nobody sees|Later/); expect(all.indexOf("14 December: New prices")).toBeLessThan(all.indexOf("16 December: Version 2")); expect(all.some(text => text.startsWith("Channels: Paid search (1 visitor, Demo booked: 1)"))).toBe(true);
  });
  it("leads from a funnel and from subscriptions to the same days, where the same numbers stand", async () => {
    const site = await makeSite(); await come(noon(1), 1); await join(site, "old", noon(8)); await recordServerEvents(site, [{ event: "call", accountId: "old", timestamp: noon(9).toISOString() }], MONDAY); await join(site, "ann", noon(16));
    const { id } = await insert("funnels", { site_id: "s1", name: "Start", steps: JSON.stringify([{ event: "signup" }, { event: "call" }]) }), days = "range=custom&from=2026-12-14&to=2026-12-20";
    await tx(db => saveSubscription(db, "s1", { id: "sub_1", source: "server", accountId: "ann", plan: "Starter", status: "active", currency: site.currency, monthly: 100, startedAt: noon(16), props: {}, byDates: true }, noon(16), noon(16)));
    expect((await said(site)).lines.filter(({ text }) => /recurring|finished/.test(text)).map(({ text, url }) => [text.replace(/\s/g, " "), url])).toEqual([
      ["SEK 100 in recurring revenue a month, SEK 100 more than a week earlier. 1 new", `https://stats.example.com/s1/revenue?${days}&view=recurring`], ['Start: 0 of 1 finished. 1 has not reached "Call"', `https://stats.example.com/s1/funnels/${id}?${days}`],
    ]);
  });
  it("says what is missing when a part takes too long, and is not sent at all when something is wrong", async () => {
    const slack = chats.slack(), site = await makeSite("s1", { weekly_summary: true, slack_webhook_enc: encrypt(slack.url) }); await come(noon(1), 1); await come(noon(15), 2); await join(site, "ann", noon(16));
    await insert("funnels", { site_id: "s1", name: "Start", steps: JSON.stringify([{ event: "signup" }, { event: "call" }]) }); const whole = await said(site); expect(whole.footer).toBeUndefined(); expect(texts(whole)).toContain('Start: 0 of 1 finished. 1 has not reached "Call"');
    for (const error of [new Error("There was too much to look through for one round. The rest has to wait for the next one."), Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" })]) {
      fails.funnels = error; const message = await said(site); expect(message.footer).toBe("There was too much to look through for funnels, so that is missing here."); expect(texts(message)).toEqual(texts(whole).filter(text => !text.startsWith("Start")));
    }
    // A mistake of ours, or figures that are not there, are no reason for half a message. The next round tries again.
    fails.funnels = new Error("column does not exist"); await expect(sendWeeklyIfDue(await fresh(), MONDAY)).rejects.toThrow("column does not exist"); fails.funnels = null; fails.web = Object.assign(new Error("timeout"), { code: "57014" }); await expect(sendWeeklyIfDue(await fresh(), MONDAY)).rejects.toThrow("timeout");
    expect(await sql("select last_weekly_on from frondsight.sites")).toEqual([{ last_weekly_on: null }]); expect(await sql("select 1 from frondsight.sent")).toEqual([]); fails.web = null; expect(await sendWeeklyIfDue(await fresh(), MONDAY)).toBe(true);
  });
});

describe("the advice", () => {
  const advice = async (site: Site, now = MONDAY, span: "week" | "month" = "week") => (await said(site, now, span)).lines.find(line => line.head?.[0] === "Worth a look");
  it("notices that nothing is counted any more, but not a site that rests on weekends", async () => {
    const site = await makeSite(); await come(noon(1), 1); for (const day of [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]) await come(noon(day), 6);
    expect(await advice(site)).toEqual({ text: "Nothing was counted from Friday 18 December on. Check that the script is still on your pages.", url: "https://stats.example.com/s1/settings?tab=install", head: ["Worth a look"] });
    expect(renderEmail(await said(site)).text).toMatch(/\n\nWorth a look\n- Nothing was counted [^\n]+\n\n- Channels: /);
    await come(noon(20), 1); expect(await advice(site)).toBeUndefined(); await sql("delete from frondsight.sessions where started_at >= '2026-12-19' or (started_at >= '2026-12-12' and started_at < '2026-12-14')"); await come(noon(18), 6); expect(await advice(site)).toBeUndefined();
  });
  it("finds the few that are worth more than the rest", async () => {
    const site = await makeSite(); await come(noon(1), 1); await come(noon(8), 100); await come(noon(15), 100); await come(noon(20), 1); for (const who of ["a", "b", "c"]) await join(site, who, noon(16), { channel: "Organic social", referrer: "reddit.com" }, 200);
    expect(await advice(site)).toMatchObject({ text: expect.stringMatching(/^Few visitors came from reddit\.com, but they brought SEK\s200 each on average, against SEK\s0 from everybody else\. Look for more of them\.$/), url: "https://stats.example.com/s1/sources?range=custom&from=2026-12-14&to=2026-12-20&by=referrer" });
    await sql("delete from frondsight.events where account_id = 'c' and revenue is not null"); expect(await advice(site)).toBeUndefined();
  });
  it("finds a page where many begin and nobody signs up, unless customers use it", async () => {
    const site = await makeSite(); await come(noon(1), 1); await come(noon(8), 10); await come(noon(15), 120, { page: "/blog/tips" }); await come(noon(16), 100, { page: "/login", account: "old" }); await come(noon(20), 20); for (let i = 0; i < 10; i++) await join(site, `n${i}`, noon(17), { page: "/start" });
    expect((await advice(site))?.text).toBe("120 visitors began on /blog/tips, and none of them signed up. At the usual rate it would have been 5."); await join(site, "one", noon(17), { page: "/blog/tips" }); expect(await advice(site)).toBeUndefined();
  });
  it("finds the step of the first funnel where more people stop than before", async () => {
    const site = await makeSite(); await come(noon(1), 1); await come(noon(20), 1); await insert("funnels", { site_id: "s1", name: "Start", steps: JSON.stringify([{ event: "signup" }, { event: "call" }]) });
    const events = (day: number, count: number, calls: number) => recordServerEvents(site, Array.from({ length: count }, (_, i) => [{ event: "signup", accountId: `${day}-${i}`, timestamp: noon(day).toISOString() }, ...(i < calls ? [{ event: "call", accountId: `${day}-${i}`, timestamp: noon(day).toISOString().replace("11:", "12:") }] : [])]).flat() as any, MONDAY);
    await events(8, 30, 24); await events(15, 30, 23); expect(await advice(site)).toBeUndefined(); await events(16, 10, 0);
    expect((await advice(site))?.text).toBe('More people stop between "Signup" and "Call": 17 of 40, and 6 of 30 the week before.');
  });
  it("is not drawn from a week that is not whole", async () => {
    const site = await makeSite(); for (const day of [15, 16, 17]) await come(noon(day), 6); for (const who of ["a", "b", "c"]) await join(site, who, noon(16), { channel: "Email" }, 200); await come(noon(18), 100); await come(noon(20), 1); expect(await advice(site)).toBeUndefined();
  });
});

describe("when they go out", () => {
  const shop = async (extra = {}, id = "s1") => { const slack = chats.slack(), site = await makeSite(id, { name: "Shop", slack_webhook_enc: encrypt(slack.url), weekly_summary: true, ...extra }); return { site: await fresh(site.id), slack }; };
  const rows = () => sql<{ site_id: string; kind: string; key: string; place: string; try_at: Date }>("select site_id, kind, key, place, try_at from frondsight.sent order by id");
  it("is eight in the morning where the site is, however early they were worked out", async () => {
    const { site } = await shop({ timezone: "Pacific/Auckland" }); await come(noon(15), 1);
    // Five in the morning of Monday, 21 December, is four in the afternoon of Sunday in London.
    expect(await sendWeeklyIfDue(site, at("2026-12-20T15:59:00Z"))).toBe(false); expect(await sendWeeklyIfDue(site, at("2026-12-20T16:00:00Z"))).toBe(true); expect(await sendWeeklyIfDue(site, at("2026-12-20T16:05:00Z"))).toBe(false);
    expect(await rows()).toMatchObject([{ kind: "weekly", key: "week:2026-12-21", place: "slack" }]);
    // What was due while nobody was there goes at once, and what comes later waits.
    const next = lastPeriod("week", "Pacific/Auckland", new Date()).to; await sql("update frondsight.sites set last_weekly_on = null"); await sql("delete from frondsight.sent"); await come(new Date(next.getTime() + 6 * 86_400_000), 1);
    const monday = new Date(next.getTime() + 7 * 86_400_000 + 6 * 3_600_000); expect(await sendWeeklyIfDue(await fresh(), monday)).toBe(true); const [{ try_at }] = await rows(), local = new Intl.DateTimeFormat("en-GB", { timeZone: "Pacific/Auckland", weekday: "long", hour: "2-digit", minute: "2-digit" }).format(try_at); expect(local).toBe("Monday, 08:00".replace(",", local.includes(",") ? "," : ""));
  });
  it("is once for a week and once for a month, also when both end on the same day and three processes look at once", async () => {
    const { site, slack } = await shop({ timezone: "UTC", monthly_summary: true }); await come(at("2026-05-20T12:00:00Z"), 3); await come(at("2026-05-30T12:00:00Z"), 2);
    // The first of June is a Monday.
    const now = at("2026-06-01T08:10:00Z"), done = await Promise.all([1, 2, 3].map(() => sendWeeklyIfDue(site, now))); expect(done.filter(Boolean).length).toBeGreaterThanOrEqual(1); expect((await rows()).map(row => row.key).sort()).toEqual(["month:2026-06-01", "week:2026-06-01"]);
    await sendDue(async () => {}); expect(slack.seen.map(message => message.text.split("\n")[0]).sort()).toEqual(["Shop, May 2026", "Shop, week of 25 May"]); expect(await sendWeeklyIfDue(await fresh(), at("2026-06-01T18:00:00Z"))).toBe(false);
    await come(at("2026-06-28T12:00:00Z"), 1); expect(await sendWeeklyIfDue(await fresh(), at("2026-07-01T08:00:00Z"))).toBe(true); expect((await rows()).at(-1)).toMatchObject({ kind: "monthly", key: "month:2026-07-01" });
  });
  it("stand in the list of what was sent with a way to the very days they are about", async () => {
    const { site } = await shop({ timezone: "UTC", monthly_summary: true }); await come(at("2026-05-30T12:00:00Z"), 2); await sendWeeklyIfDue(site, at("2026-06-01T09:00:00Z")); await sendDue(async () => {});
    expect((await listSent(site)).rows.map(({ kind, words }) => [kind, words?.path]).sort()).toEqual([["monthly", "/s1?range=custom&from=2026-05-01&to=2026-05-31"], ["weekly", "/s1?range=custom&from=2026-05-25&to=2026-05-31"]]);
  });
  it("is never for whoever did not ask, has no place, or never saw a visit", async () => {
    const { site } = await shop({ weekly_summary: false }); await come(noon(15), 1); expect(await sendWeeklyIfDue(site, MONDAY)).toBe(false);
    await makeSite("s2", { weekly_summary: true }); await come(noon(15), 1, {}, "s2"); expect(await sendWeeklyIfDue(await fresh("s2"), MONDAY)).toBe(false);
    const empty = await shop({}, "s3"); expect(await sendWeeklyIfDue(empty.site, MONDAY)).toBe(false);
    // What began this morning has no week behind it yet.
    await come(at("2026-12-21T01:00:00Z"), 3, {}, "s3"); expect(await sendWeeklyIfDue(empty.site, MONDAY)).toBe(false); expect(await rows()).toEqual([]); await come(at("2026-12-20T20:00:00Z"), 1, {}, "s3"); expect(await sendWeeklyIfDue(empty.site, MONDAY)).toBe(true);
  });
  it("does not begin with what was brought along from another tool, only with a visit of its own", async () => {
    const { site } = await shop(), { id } = await insert("imports", { site_id: "s1", source: "csv", first_day: "2026-11-01", last_day: "2026-12-20", ready: true }); for (const day of ["2026-12-08", "2026-12-15"]) await insert("imported", { import_id: id, site_id: "s1", day, kind: "all", visitors: 40, visits: 40, pageviews: 40, bounces: 0, seconds: 0 });
    expect(await sendWeeklyIfDue(site, MONDAY)).toBe(false); await come(at("2026-12-20T20:00:00Z"), 1); expect(await sendWeeklyIfDue(site, MONDAY)).toBe(true);
  });
  it("ends after four weeks without anything, with one last message, and begins again by itself", async () => {
    const { site, slack } = await shop({ monthly_summary: true, timezone: "UTC" }); await come(at("2026-05-03T12:00:00Z"), 4);
    expect(await sendWeeklyIfDue(site, at("2026-05-25T09:00:00Z"))).toBe(true); expect(await sendWeeklyIfDue(await fresh(), at("2026-06-01T09:00:00Z"))).toBe(true); expect((await rows()).map(row => row.key)).toEqual(["week:2026-05-25", "week:2026-06-01"]);
    await sendDue(async () => {}); expect(slack.seen.at(-1)!.text).toBe("Shop: the last summary for now\nNothing has come in for four weeks, so the summaries stop here. They start again by themselves with the next visit or event.\nDoes this surprise you? Check that the script is still on your pages.\nOpen it in FrondSight"); expect(slack.seen.at(-1)!.links).toEqual(["https://stats.example.com/s1/settings?tab=install", "https://stats.example.com/s1"]);
    expect(await sendWeeklyIfDue(await fresh(), at("2026-06-01T10:00:00Z"))).toBe(false); expect(await sendWeeklyIfDue(await fresh(), at("2026-06-08T09:00:00Z"))).toBe(false); expect((await fresh()).summaries_ended_at).not.toBeNull();
    // A server that tells of what happens is a sign of life as well.
    await recordServerEvents(await fresh(), [{ event: "call", accountId: "a", timestamp: "2026-06-10T12:00:00Z" }], at("2026-06-10T12:00:00Z")); expect(await sendWeeklyIfDue(await fresh(), at("2026-06-15T09:00:00Z"))).toBe(true); expect((await fresh()).summaries_ended_at).toBeNull();
  });
  it("goes to each person alone, with a link that stops only this one, and to nobody of a locked workspace", async () => {
    off = hostedOn(); const box = await openMailbox(); off(); off = hostedOn({ SMTP_URL: box.url, MAIL_FROM: "stats@example.com" });
    try {
      const workspace = await workspaceIn("active"), ann = await makeMember("ann@example.com", "admin", workspace), site = await makeSite("s1", { workspace_id: workspace, name: "Shop", alert_emails: [ann.email], weekly_summary: true, monthly_summary: true, timezone: "UTC" }); await come(at("2026-05-30T12:00:00Z"), 2);
      expect(await sendWeeklyIfDue(site, at("2026-06-01T09:00:00Z"))).toBe(true); await sendDue(async () => {}); const kinds = box.letters.map(letter => /unsubscribe\?t=s1\.(\w+)\./.exec(letter.text)?.[1]); expect(kinds.sort()).toEqual(["monthly", "weekly"]);
      const other = await workspaceIn("ended"), bo = await makeMember("bo@example.com", "admin", other), locked = await makeSite("s2", { workspace_id: other, alert_emails: [bo.email], weekly_summary: true, timezone: "UTC" }); await come(at("2026-05-30T12:00:00Z"), 2, {}, "s2"); expect(await sendWeeklyIfDue(locked, at("2026-06-01T09:00:00Z"))).toBe(false); expect(box.letters).toHaveLength(2);
    } finally { await box.close(); }
  });
});
