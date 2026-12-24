import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { admin, at, from, makeSite, reset, sql, stop } from "./helpers.ts";
import { recordBrowserHit, recordServerEvents } from "../lib/ingest/record.ts";
import { runFunnel, stoppedAt, type Funnel } from "../lib/query/funnels.ts";
import { retention } from "../lib/query/retention.ts";
import { journeys } from "../lib/query/journeys.ts";
import { accountDetail, listAccounts } from "../lib/query/accounts.ts";
import { moneyReport } from "../lib/query/attribution.ts";
import { breakdown, webOverview } from "../lib/query/web.ts";
import { isoDate, resolveRange } from "../lib/query/range.ts";
import { sendDue } from "../lib/alerts/due.ts";
import { evaluateAlerts, matches } from "../lib/alerts/rules.ts";
import { sendWeeklyIfDue, weeklyMessage } from "../lib/alerts/weekly.ts";
import { encrypt } from "../lib/core/secret.ts";
import { siteById } from "../lib/core/sites.ts";
import type { Outside } from "../lib/core/outside.ts";
import { reports } from "../lib/reports/registry.ts";
import { openChats } from "./chat-services.ts";

const holder = globalThis as unknown as { __frondsightOutside?: Outside };
let chats: Awaited<ReturnType<typeof openChats>>;
beforeAll(async () => { chats = await openChats(); holder.__frondsightOutside = { instead: to => chats.instead(to) }; });
beforeEach(reset);
afterAll(async () => { delete holder.__frondsightOutside; await chats.close(); await stop(); });
const range = resolveRange({ from: "2026-12-01", to: "2026-12-10" }, "Europe/Stockholm", at("2026-12-15T12:00:00Z"));
const now = at("2026-12-15T12:00:00Z");
const ev = (accountId: string, event: string, timestamp: string, extra = {}) => ({ accountId, event, timestamp, ...extra });

it("finds who is stuck, who still has time, and splits by a property", async () => {
  const site = await makeSite();
  await recordServerEvents(site, [
    ev("a", "signup", "2026-12-01T10:00:00Z"), ev("a", "call", "2026-12-01T11:00:00Z", { props: { ok: "yes", n: 7 } }), ev("a", "pay", "2026-12-02T10:00:00Z"),
    ev("b", "signup", "2026-12-02T10:00:00Z"), ev("b", "call", "2026-12-02T11:00:00Z", { props: { ok: "no", n: "many" } }),
    ev("c", "signup", "2026-12-10T10:00:00Z"), ev("d", "signup", "2026-11-20T10:00:00Z"), ev("e", "signup", "2026-12-03T10:00:00Z"),
  ], now);
  await sql("update frondsight.accounts set props = '{\"plan\":\"pro\"}' where id in ('a', 'b')");
  await sql("update frondsight.accounts set excluded = true where id = 'e'");
  const funnel = { id: "x", site_id: "s1", name: "F", entity: "account", ordering: "sequential", window_hours: 24 * 7, steps: [{ event: "signup" }, { event: "call" }, { event: "pay" }], position: 0, created_at: now } as Funnel;
  const result = await runFunnel(site, funnel, range, "prop:plan", now);
  expect(result.steps.map(step => [step.count, step.dropped, step.waiting])).toEqual([[3, 0, 1], [2, 1, 0], [1, 0, 0]]);
  expect(result.small).toBe(true);
  expect(result.steps[1].medianSeconds).toBe(3600);
  expect(result.segments).toEqual([{ value: "pro", counts: [2, 2, 1] }, { value: "(none)", counts: [1, 0, 0] }]);
  expect((await stoppedAt(site, funnel, result.progress, 1, now)).map(row => [row.accountId, row.waiting])).toEqual([["b", false]]);
  const filtered = await runFunnel(site, { ...funnel, steps: [{ event: "signup" }, { event: "call", filters: [{ key: "n", op: "gt", value: "5" }] }] }, range, undefined, now);
  expect(filtered.completed).toBe(1);
});

it("says where somebody who stopped came from, also without an account", async () => {
  const site = await makeSite(), t = (hour: number) => at(`2026-12-05T${hour}:00:00Z`), hit = (ip: string, hour: number, extra: Record<string, unknown> = {}) => recordBrowserHit(site, { n: "$pageview", u: "https://x.se/pricing", ...extra } as any, from(ip), t(hour));
  await hit("1.1.1.1", 10, { r: "https://www.google.com" }); await hit("1.1.1.1", 12, { us: "news", um: "email" }); await hit("2.2.2.2", 13); await hit("3.3.3.3", 14, { us: "news", um: "email", uid: "u3" }); await hit("4.4.4.4", 15, { uid: "u4", aid: "org4" });
  await sql("update frondsight.users set account_id = null where id = 'u3'"); await sql("update frondsight.sessions set account_id = null where user_id = 'u3'"); await sql("update frondsight.events set account_id = null where user_id = 'u3'"); await sql("update frondsight.accounts set channel = 'Referral' where id = 'org4'");
  const stuck = async (entity: "visitor" | "mixed" | "user") => { const funnel = { entity, ordering: "sequential" as const, window_hours: 72, steps: [{ page: "/pricing" }, { event: "signup" }] }, { progress } = await runFunnel(site, funnel, range, undefined, now); return (await stoppedAt(site, funnel, progress, 0, now)).map(row => [row.accountId, row.channel]); };
  expect(await stuck("visitor")).toEqual([[null, "Direct"], [null, "Email"], [null, "Direct"], [null, "Organic search"]]);
  expect(await stuck("mixed")).toEqual([["org4", "Referral"], [null, "Email"], [null, "Direct"], [null, "Organic search"]]); expect(await stuck("user")).toEqual([["org4", "Referral"], [null, "Email"]]);
});

it("follows someone from an anonymous first visit to a server event", async () => {
  const site = await makeSite(), t = (minute: number) => new Date(at("2026-12-05T10:00:00Z").getTime() + minute * 60_000);
  await recordBrowserHit(site, { n: "$pageview", u: "https://x.se/pricing" }, from("1.1.1.1"), t(0));
  await recordBrowserHit(site, { n: "$pageview", u: "https://x.se/pricing" }, from("2.2.2.2"), t(0));
  await recordBrowserHit(site, { n: "signup_completed", u: "https://x.se/signup", aid: "org1" }, from("1.1.1.1"), t(5));
  await recordServerEvents(site, [ev("org1", "live", "2026-12-06T10:00:00Z")], now);
  const result = await runFunnel(site, { entity: "mixed", ordering: "sequential", window_hours: 72, steps: [{ page: "/pri*" }, { event: "signup_completed" }, { event: "live" }] }, range, undefined, now);
  expect(result.steps.map(step => step.count)).toEqual([2, 1, 1]);
  const web = await webOverview(site, range);
  expect(web.totals).toMatchObject({ visitors: 2, visits: 2, pageviews: 2, bounceRate: .5 });
  expect(web.series).toHaveLength(10);
  expect(web.series.reduce((sum, point) => sum + point.visitors, 0)).toBe(2);
  expect(await breakdown(site, range, "page")).toEqual([{ value: "/pricing", visitors: 2, extra: 2, share: 1 }]);
  expect((await webOverview(site, range, { event: "signup_completed" })).totals.visitors).toBe(1);
  expect((await webOverview(site, range, { channel: "'; drop table frondsight.events; --" })).totals.visitors).toBe(0);
});

it("builds cohorts, and leaves the running period out of the average", async () => {
  const site = await makeSite();
  const week = 7 * 86_400_000, current = Date.now(), monday = (back: number) => { const day = new Date(current - back * week); const shift = (day.getUTCDay() + 6) % 7; return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() - shift, 12)); };
  const add = async (id: string, start: number, ...active: number[]) => { await sql("insert into frondsight.accounts (site_id, id, created_at) values ('s1', $1, $2)", [id, monday(start)]); await recordServerEvents(site, active.map(back => ev(id, "x", new Date(Math.min(monday(back).getTime() + 3_600_000, current)).toISOString()))); };
  await Promise.all([add("a", 3, 3, 2, 1), add("b", 3, 3), add("c", 2, 2, 1)]);
  const on = await retention(site, { entity: "account", period: "week", cohorts: 4, start: "created", back: "any", mode: "on" });
  expect(on.cohorts.map(cohort => [cohort.size, cohort.counts])).toEqual([[2, [2, 1, 1, 0]], [1, [1, 1, 0, null]]]);
  expect(on.average.slice(0, 3)).toEqual([1, 2 / 3, .5]);
  expect(on.average[3]).toBe(null);
  const after = await retention(site, { entity: "account", period: "week", cohorts: 4, start: { event: "x" }, back: "any", mode: "after" });
  expect(after.cohorts[0].counts).toEqual([2, 1, 1, 0]);
});

it("maps journeys with ends and folded repeats", async () => {
  const site = await makeSite();
  await recordServerEvents(site, [ev("a", "one", "2026-12-02T10:00:00Z"), ev("a", "one", "2026-12-02T10:01:00Z"), ev("a", "two", "2026-12-02T10:02:00Z"), ev("a", "three", "2026-12-02T10:03:00Z"), ev("b", "zero", "2026-12-02T09:00:00Z"), ev("b", "one", "2026-12-02T10:00:00Z")], now);
  const result = await journeys(site, range, { unit: "account", show: "events", start: "one", depth: 3 });
  expect(result.paths).toEqual(expect.arrayContaining([{ steps: ["One", "Two", "Three"], count: 1 }, { steps: ["One"], count: 1 }]));
  expect(result.nodes.filter(node => node.column === 1).map(node => node.label).sort()).toEqual(["Stopped", "Two"]);
  expect(result.total).toBe(2);
});

it("splits revenue by first channel, keeps currencies apart and leaves out excluded accounts", async () => {
  const site = await makeSite();
  await recordServerEvents(site, [ev("a", "paid", "2026-12-03T10:00:00Z", { revenue: 1000 }), ev("a", "refund", "2026-12-04T10:00:00Z", { revenue: -200 }), ev("b", "paid", "2026-12-03T10:00:00Z", { revenue: 50, currency: "EUR" }), ev("demo", "paid", "2026-12-03T10:00:00Z", { revenue: 9999 }), ev("c", "paid", "2026-12-03T10:00:00Z", { revenue: 300 })], now);
  await sql("update frondsight.accounts set channel = 'Email', created_at = '2026-12-01T10:00:00Z' where id = 'a'");
  await sql("update frondsight.accounts set excluded = true where id = 'demo'");
  const report = await moneyReport(site, range);
  expect(report.rows).toEqual([expect.objectContaining({ value: "Email", revenue: 800, customers: 1 }), expect.objectContaining({ value: "(unknown)", revenue: 300, customers: 1 })]);
  expect(report.otherCurrencies).toEqual([{ currency: "EUR", revenue: 50 }]);
  expect(report.totals).toMatchObject({ revenue: 1100, payers: 2, refunds: -200 });
  expect(report.timing.days).toBe(2);
  expect((await listAccounts(site, { status: "excluded" })).rows.map(row => row.id)).toEqual(["demo"]);
  expect((await listAccounts(site, { search: "email", sort: "revenue" })).rows[0]).toMatchObject({ id: "a", revenue: 800 });
});

it("alerts once per stalled account, never for old ones, and waits while a sync is broken", async () => {
  const hour = 3_600_000, ago = (hours: number) => new Date(Date.now() - hours * hour).toISOString();
  const slack = chats.slack();
  await makeSite("s1", { slack_webhook_enc: encrypt(slack.url) });
  const site = (await siteById("s1", true))!;
  await recordServerEvents(site, [ev("old", "signup", ago(300)), ev("new", "signup", ago(30)), ev("fine", "signup", ago(30)), ev("fine", "live", ago(20)), ev("fresh", "signup", ago(1))]);
  const config = { after: { event: "signup" }, until: { event: "live" }, hours: 24 };
  await sql("insert into frondsight.alert_rules (site_id, name, kind, config, created_at) values ('s1', 'Not live', 'stuck', $1, now() - interval '10 hours')", [JSON.stringify(config)]);
  expect((await matches("s1", { kind: "stuck", config } as any)).map(match => match.account_id)).toEqual(["new", "old"]);
  await sql("insert into frondsight.sources (site_id, name, url_env, mapping, last_ok_at) values ('s1', 'DB', 'SOURCE_X_URL', '{}', now() - interval '3 hours')");
  expect((await evaluateAlerts(site)).skipped).toMatch(/DB/);
  await sql("update frondsight.sources set last_ok_at = now()");
  slack.answer = (response, nth) => { if (nth === 1) response.writeHead(500).end(); };
  expect(await evaluateAlerts(site)).toEqual({ fired: 1, delivered: 1 });
  expect(await evaluateAlerts(site)).toEqual({ fired: 0, delivered: 0 });
  // It is tried again after five minutes, not at once, and the page can say why it is late.
  for (let i = 0; i < 2; i++) await sendDue(async () => {});
  expect(await sql("select attempts, last_error, delivered_at from frondsight.sent")).toEqual([{ attempts: 1, last_error: expect.stringMatching(/500/), delivered_at: null }]);
  await sql("update frondsight.sent set try_at = now()");
  for (let i = 0; i < 2; i++) await sendDue(async () => {});
  expect(await evaluateAlerts(site)).toEqual({ fired: 0, delivered: 0 });
  expect(slack.came).toHaveLength(2);
  expect(slack.seen.map(message => message.text)).toEqual([expect.stringMatching(/^Not live: 1 account[\s\S]*new, since/)]);
});

it("alerts again when an account goes quiet a second time", async () => {
  const site = await makeSite(), ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  await sql("insert into frondsight.alert_rules (site_id, name, kind, config, created_at) values ('s1', 'Quiet', 'quiet', '{\"event\":{\"event\":\"call\"},\"days\":3}', now() - interval '20 days')");
  await recordServerEvents(site, [ev("a", "call", ago(10))]);
  expect((await evaluateAlerts(site)).fired).toBe(1);
  await recordServerEvents(site, [ev("a", "call", ago(4))]);
  expect((await evaluateAlerts(site)).fired).toBe(1);
  expect((await evaluateAlerts(site)).fired).toBe(0);
});

it("does not alert again when the last sign of life was deleted, and an older one comes to light", async () => {
  const site = await makeSite(), ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  await sql("insert into frondsight.alert_rules (site_id, name, kind, config, created_at) values ('s1', 'Quiet', 'quiet', '{\"event\":{\"event\":\"call\"},\"days\":3}', now() - interval '20 days')");
  await recordServerEvents(site, [ev("a", "call", ago(12)), ev("a", "call", ago(10)), ev("b", "call", ago(12))]);
  expect((await evaluateAlerts(site)).fired).toBe(2);
  await sql("delete from frondsight.events where account_id = 'a' and ts > now() - interval '11 days'");
  expect((await evaluateAlerts(site)).fired).toBe(0);
  // Whoever comes back and goes quiet once more is told of all the same.
  await recordServerEvents(site, [ev("a", "call", ago(4))]);
  expect((await evaluateAlerts(site)).fired).toBe(1);
});

it("sends one weekly summary, on Monday morning local time", async () => {
  const slack = chats.slack();
  await makeSite("s1", { slack_webhook_enc: encrypt(slack.url), weekly_summary: true });
  const site = (await siteById("s1", true))!;
  await recordServerEvents(site, [ev("a", "signup", "2026-12-16T10:00:00Z", { revenue: 500 }), ev("b", "signup", "2026-12-01T10:00:00Z")], at("2026-12-20T10:00:00Z"));
  const message = await weeklyMessage(site, at("2026-12-21T08:00:00Z"));
  expect(message.subject).toBe("Test, week of 14 December");
  expect(message.lines.map(line => line.text).join("\n")).toMatch(/1 active account, 0 the week before[\s\S]*SEK\s500/);
  // It is worked out from five in the morning on, and leaves at eight.
  expect(await sendWeeklyIfDue(site, at("2026-12-21T03:59:00Z"))).toBe(false);
  expect(await sendWeeklyIfDue(site, at("2026-12-22T08:00:00Z"))).toBe(false);
  expect(await sendWeeklyIfDue(site, at("2026-12-21T07:30:00Z"))).toBe(true);
  expect(await sendWeeklyIfDue(site, at("2026-12-21T07:35:00Z"))).toBe(false);
  await sendDue(async () => {});
  expect(slack.seen).toHaveLength(1);
});

it("answers every report on an empty site and on one with data", async () => {
  const site = await makeSite();
  const [funnel] = await sql("insert into frondsight.funnels (site_id, name, steps) values ('s1', 'F', '[{\"event\":\"signup\"},{\"event\":\"live\"}]') returning id");
  const args: Record<string, object> = { get_breakdown: { by: "channel" }, run_funnel: { funnel_id: funnel.id }, explain_funnel: { funnel_id: funnel.id }, get_stuck_accounts: { funnel_id: funnel.id, step: 1 }, get_account: { account_id: "a" }, get_event: { event: "signup" }, draft_alert: { kind: "payment" } };
  for (const report of reports) if (!["get_account", "get_event", "get_visit", "get_search_terms"].includes(report.name)) await expect(report.run(site, args[report.name] ?? {}), report.name).resolves.toBeDefined();
  await recordServerEvents(site, [ev("a", "signup", new Date().toISOString(), { props: { plan: "pro" } })]);
  await recordBrowserHit(site, { n: "$pageview", u: "https://x.se/" }, from());
  args.get_visit = { visit_id: (await sql("select id from frondsight.sessions"))[0].id };
  // Search terms are held against a made-up Google in tests/search.test.ts.
  for (const report of reports) if (report.name !== "get_search_terms") await expect(report.run(site, args[report.name] ?? {}), report.name).resolves.toBeDefined();
  expect((await accountDetail(site, "a"))?.funnels).toMatchObject([{ reached: 1, steps: ["Signup", "Live"] }]);
  expect(admin).toBeTruthy();
});

it("says of the visitors who is new, what they are worth, and of how many customers a visit is known", async () => {
  const site = await makeSite(), run = (name: string, args: Record<string, unknown> = {}) => reports.find(report => report.name === name)!.run(site, { range: "7d", ...args }) as Promise<any>, ago = (days: number) => new Date(Date.now() - days * 86_400_000);
  const view = (vid: string | undefined, address: string, days: number, extra = {}) => recordBrowserHit(site, { n: "$pageview", u: "https://x.se/pricing", ...(vid ? { vid: `${vid}xxxxxxxxxxxxxxxx` } : {}), ...extra }, from(address), ago(days));
  // One came a month ago and again now, one came now for the first time, and one never agreed to be recognised.
  await view("one", "1.1.1.1", 30, { us: "x", um: "social" }); await view("one", "1.1.1.1", 2, { us: "x", um: "social" }); await view("two", "2.2.2.2", 2, { us: "x", um: "social", uc: "autumn", aid: "a", uid: "u" }); await view(undefined, "3.3.3.3", 2);
  await recordServerEvents(site, [ev("a", "signup_completed", ago(2).toISOString()), ev("b", "signup_completed", ago(2).toISOString()), ev("a", "order", ago(1).toISOString(), { revenue: 60 }), ev("a", "order", ago(.5).toISOString(), { revenue: 30 }), ev("b", "order", ago(1).toISOString(), { revenue: 10 })], new Date());
  const { web, results, series } = await run("get_overview");
  expect([web.visitors, web.visitorsBy]).toEqual([3, { new: 1, returning: 1, unknown: 1 }]); expect(results).toMatchObject({ signups: 2, customers: 2, payments: 3, revenue: 100, signupRate: .6667, conversionRate: .6667, revenuePerVisitor: 33.33 });
  for (const point of series) expect(Object.values(point.visitorsBy as Record<string, number>).reduce((sum, count) => sum + count, 0), point.at).toBe(point.visitors);
  expect(series.reduce((sum: number, point: any) => sum + point.payments, 0)).toBe(3); expect(series.find((point: any) => !point.visitors)).toMatchObject({ conversionRate: null, revenuePerVisitor: null }); expect(Object.hasOwn(results, "goalRate")).toBe(false); expect((await run("get_overview", { goal: "order" })).results.goalRate).toBe(.6667);
  // The three rows of get_sources are the two who agreed under one source, whoever did not, and the customer whom no visit is known of.
  const sources = await run("get_sources", { by: "service" }), of = (value: string) => sources.rows.find((row: any) => row.value === value);
  expect(of("X")).toMatchObject({ visitors: 2, customers: 1, payments: 2, revenue: 90, conversionRate: .5, revenuePerVisitor: 45 }); expect(of("(unknown)")).toMatchObject({ visitors: 0, customers: 1, payments: 1, conversionRate: null, revenuePerVisitor: null });
  expect(sources.known).toEqual({ newAccounts: { total: 2, visitKnown: 1, onlyDirectVisits: 0, toldWithoutVisit: 0, neverSeen: 1 }, newCustomers: { total: 2, visitKnown: 1, onlyDirectVisits: 0, toldWithoutVisit: 0, neverSeen: 1 } }); expect(Object.hasOwn(await run("get_sources", { filters: { service: "X" } }), "known")).toBe(false);
  // A whole link says its parts one by one, and what is missing is null.
  for (const name of ["get_sources", "get_breakdown", "get_leads", "get_revenue"]) { const { rows } = await run(name, { by: "whole_link" }), row = rows.find((row: any) => row.campaign === "autumn"); if (name === "get_leads") expect(rows).toEqual([]); else expect(row, name).toMatchObject({ value: "/pricing?utm_source=x&utm_medium=social&utm_campaign=autumn", page: "/pricing", source: "x", medium: "social", campaign: "autumn", ad: null, term: null }); }
  // Places by name a file of their own, and there can be a thousand rows, but not more.
  expect(await run("get_breakdown", { by: "city" })).toMatchObject({ note: expect.stringMatching(/estimate/i) }); expect((await run("get_breakdown", { by: "country" })).places_from).toBeUndefined();
  for (const name of ["get_sources", "get_breakdown"]) { await expect(run(name, { by: "city", limit: 1000 })).resolves.toBeDefined(); expect((reports.find(report => report.name === name)!.input.properties as any).limit.maximum).toBe(1000); }
});

it("lets the API choose the period, what it is compared with, and how long a point is", async () => {
  const site = await makeSite(), run = (name: string, args: Record<string, unknown> = {}) => reports.find(report => report.name === name)!.run(site, args) as Promise<any>;
  const today = Date.now(), ago = (days: number) => new Date(today - days * 86_400_000);
  await recordServerEvents(site, [ev("a", "signup", ago(0).toISOString()), ev("b", "signup", ago(40).toISOString()), ev("c", "signup", ago(400).toISOString())], new Date());
  // One of these is in the last 30 days, one in the 30 days before, and one lies beyond a year.
  const usual = await run("get_overview");
  expect([usual.product.active, usual.per, usual.series.length]).toEqual([1, "day", 30]);
  expect(Object.keys(usual)).toEqual(expect.arrayContaining(["webBefore", "productBefore"]));
  const event = { event: "signup" }, before = (await run("get_event", event)), alone = await run("get_event", { ...event, versus: "none" }), year = await run("get_event", { ...event, versus: "year" });
  expect([before.totals.count, before.before.count]).toEqual([1, 1]);
  expect([Object.hasOwn(alone, "before"), alone.period.comparedWith]).toEqual([false, null]);
  expect(new Date(year.period.comparedWith.from).getTime()).toBeLessThan(ago(390).getTime());
  // All time begins with the first event, and knows no time before.
  const all = await run("get_event", { ...event, range: "all" });
  expect([all.totals.count, Object.hasOwn(all, "before"), all.per]).toEqual([3, false, "month"]);
  expect(Math.abs(new Date(all.period.from).getTime() - ago(400).getTime())).toBeLessThan(2 * 86_400_000);
  // A longer point holds as much as the shorter ones in it.
  const days = await run("get_event", { ...event, range: "90d" }), weeks = await run("get_event", { ...event, range: "90d", per: "week" }), sum = (series: any[]) => series.reduce((total, point) => total + point.count, 0);
  expect([days.per, weeks.per, sum(weeks.series)]).toEqual(["day", "week", sum(days.series)]);
  expect(weeks.series.length).toBeLessThan(16);
  for (const [name, args] of [["get_leads", {}], ["get_revenue", {}], ["get_recurring", {}], ["run_funnel", { steps: [{ event: "signup" }, { event: "pay" }] }], ["get_overview", {}]] as const) {
    const without = await run(name, { ...args, versus: "none" }), text = JSON.stringify(without);
    expect(without.period.comparedWith, name).toBeNull();
    expect(text, name).not.toMatch(/"(before|webBefore|productBefore|previous)":/);
    expect(JSON.stringify(await run(name, args)), name).toMatch(/"(before|webBefore|productBefore|previous)":/);
  }
  await expect(run("get_overview", { per: "hour" })).rejects.toThrow("only per day or per week");
  await expect(run("get_overview", { per: "minute" })).rejects.toThrow("This period cannot be cut into one entry per minute"); await expect(run("get_overview", { per: "second" })).rejects.toThrow("per must be one of minute, hour, day, week, month.");
  await expect(run("get_overview", { versus: "last" })).rejects.toThrow("versus must be one of before, year, none.");
  await expect(run("get_overview", { range: "decade" })).rejects.toThrow("range must be one of");
  // The last half hour comes minute by minute, and any stretch can be asked for with two moments.
  const half = await run("get_event", { ...event, range: "30m" }), minute = (hours: number, minutes = 0) => new Date(Math.floor(ago(0).getTime() / 3_600_000 - hours) * 3_600_000 + minutes * 60_000).toISOString();
  expect([half.per, half.series.length, half.totals.count, half.series.at(-2).count + half.series.at(-1).count]).toEqual(["minute", 30, 1, 1]);
  const stretch = await run("get_event", { ...event, from: minute(3), to: minute(1) }), hours = await run("get_event", { ...event, from: minute(9), to: minute(-1) });
  expect([stretch.period.from, stretch.period.to, stretch.period.comparedWith.from, stretch.per, stretch.series.length, stretch.totals.count]).toEqual([minute(3), minute(1), minute(5), "minute", 120, 0]); expect([hours.per, hours.totals.count]).toEqual(["hour", 1]);
  await expect(run("get_overview", { from: "2026-12-01T09:00:00", to: "2026-12-01T10:00:00" })).rejects.toThrow("Write the time with its zone"); await expect(run("get_overview", { from: "2026-12-01T10:00:00Z", to: "2026-12-01T09:00:00Z" })).rejects.toThrow("with from first");
  await expect(run("get_overview", { from: "2026-12-01T10:00:00Z" })).rejects.toThrow("Give both from and to"); await expect(run("get_overview", { from: "last week", to: "today" })).rejects.toThrow("must be days written as YYYY-MM-DD, or moments such as");
  // A month that a program asks for up to its 31st day is not made longer without a word.
  await expect(run("get_overview", { from: "2026-02-01", to: "2026-02-31" })).rejects.toThrow("that the calendar has"); expect((await run("get_overview", { from: "2026-02-01", to: "2026-02-28" })).period.to).toBe("2026-02-28T23:00:00.000Z");
  for (const [range, months] of [["3m", 3], ["6m", 6]] as const) { // By the calendar of the site: in Stockholm a month begins while Greenwich is still in the one before.
    const { period } = await run("get_event", { ...event, range }), [from, now] = [new Date(period.from), new Date()].map(at => isoDate(at, site.timezone).split("-").map(Number)); expect([from[2], (now[0] - from[0]) * 12 + now[1] - from[1]], range).toEqual([1, months - 1]); }
  // One that shows no chart and compares nothing does not know these words, so nobody thinks they did something.
  const asked = (name: string) => Object.keys((reports.find(report => report.name === name)!.input as { properties: object }).properties);
  expect([asked("get_overview"), asked("get_event")].map(names => ["per", "versus"].every(name => names.includes(name)))).toEqual([true, true]);
  expect(["get_breakdown", "find_accounts"].flatMap(name => reports.some(report => report.name === name) ? asked(name) : []).filter(name => name === "per" || name === "versus")).toEqual([]);
});
