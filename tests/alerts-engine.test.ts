import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sendDue } from "../lib/alerts/due.ts";
import { tellWhatHappened } from "../lib/alerts/happen.ts";
import { raise } from "../lib/alerts/raise.ts";
import { saveRule, switchRule, type Given } from "../lib/alerts/save.ts";
import { tx } from "../lib/core/db.ts";
import type { Outside } from "../lib/core/outside.ts";
import { encrypt } from "../lib/core/secret.ts";
import { forgetSite, siteById } from "../lib/core/sites.ts";
import { addHook, testHook } from "../lib/hooks/hooks.ts";
import { insertEvent } from "../lib/ingest/event.ts";
import { recordLeads, tieLead } from "../lib/ingest/leads.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";
import { saveSubscription, type Subscription } from "../lib/ingest/subscriptions.ts";
import { addDevice } from "../lib/push/devices.ts";
import { pushKey } from "../lib/push/send.ts";
import { openChats, plain } from "./chat-services.ts";
import { from, hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, UA } from "./helpers.ts";
import { openMailbox } from "./mailbox.ts";
import { openPushService } from "./push-service.ts";

const holder = globalThis as unknown as { __frondsightOutside?: Outside };
let chats: Awaited<ReturnType<typeof openChats>>, push: Awaited<ReturnType<typeof openPushService>>, box: Awaited<ReturnType<typeof openMailbox>>, undo: () => void;
beforeAll(async () => { chats = await openChats(); push = await openPushService((undo = hostedOn(), pushKey())); box = await openMailbox(); undo(); undo = hostedOn({ SMTP_URL: box.url, MAIL_FROM: "stats@example.com" }); });
beforeEach(async () => { await reset(); box.letters.length = 0; holder.__frondsightOutside = { instead: to => push.instead(to) ?? chats.instead(to) }; });
afterAll(async () => { delete holder.__frondsightOutside; await chats.close(); await push.close(); await box.close(); undo(); await stop(); });

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000), quiet = async () => {}, fresh = async (id = "s1") => { forgetSite(id); return (await siteById(id, true))!; };
const EVERY = { event: { event: "signup" }, once: false, only: [] };
async function shop(extra = {}) { const slack = chats.slack(), site = await makeSite("s1", { name: "Shop", currency: "EUR", timezone: "UTC", slack_webhook_enc: encrypt(slack.url), ...extra }); return { site, slack }; }
/** An alert as somebody saves it, which was there an hour ago already. */
const alert = async (given: Given, id = "s1") => { const made = await saveRule(await fresh(id), given); await sql("update frondsight.alert_rules set created_at = now() - interval '1 hour' where id = $1", [made]); forgetSite(id); return made; };
const happen = async (...events: Record<string, unknown>[]) => recordServerEvents(await fresh(), events.map(event => ({ timestamp: new Date().toISOString(), ...event })) as never);
const go = async () => { await tellWhatHappened(); await sendDue(quiet); };
/** As if an hour had gone by since the last message. */
const later = () => sql("update frondsight.sent set at = at - interval '1 hour', delivered_at = delivered_at - interval '1 hour'");
const texts = (slack: { seen: { text: string }[] }) => slack.seen.map(message => message.text), heads = (slack: { seen: { text: string }[] }) => texts(slack).map(text => text.split("\n")[0]);
const save = (over: Partial<Subscription> & { startedAt: Date }, at = new Date()) => tx(db => saveSubscription(db, "s1", { id: "sub_1", source: "server", accountId: "org_1", plan: "Growth", status: "active", currency: "EUR", monthly: 49, ...over }, at));

describe("a trial or a subscription", () => {
  it("is told when a trial begins, when it is paid for, and when somebody cancels", async () => {
    const { slack } = await shop(); for (const what of ["begins", "won", "canceled"]) await alert({ kind: "trial", config: { what } });
const startedAt = ago(5), trialEndsAt = inDays(14), paidFrom = ago(1); await save({ status: "trial", startedAt, trialEndsAt }); await go(); expect(texts(slack)).toEqual(["Trial started: org_1\nPlan: Growth, EUR 49 a month.\nOpen it in FrondSight"]);
    // Told again as it is, it is no news.
    await save({ status: "trial", startedAt, trialEndsAt }); await go(); expect(slack.seen).toHaveLength(1);
    // Somebody pays before the end. That the day is put right later is no second customer.
    await later(); await save({ startedAt, trialEndsAt: paidFrom }); await go(); expect(heads(slack).at(-1)).toBe("New customer after a trial: org_1"); await later(); await save({ startedAt, trialEndsAt: ago(0.5) }); await go(); expect(slack.seen).toHaveLength(2);
    await later(); await save({ startedAt, trialEndsAt: ago(0.5), canceledAt: ago(0.1), endsAt: inDays(30) }); await go(); expect(texts(slack).at(-1)).toMatch(/^Canceled: org_1\nPlan: Growth, EUR 49 a month\. It runs until \d+ \w+( \d{4})?\.\nOpen it in FrondSight$/); expect(slack.seen).toHaveLength(3);
  });
  it("does not lose the next customer behind one whose dates are put right in the same minute", async () => {
    await shop(); await alert({ kind: "trial", config: { what: "won" } }); const startedAt = ago(5), second = { id: "sub_2", accountId: "org_2", startedAt }, told = () => sql("select account_id, events from frondsight.sent order by id");
    for (const over of [{ startedAt }, second]) await save({ status: "trial", trialEndsAt: inDays(14), ...over }); await save({ startedAt, trialEndsAt: ago(2) }); await go(); expect(await told()).toEqual([{ account_id: "org_1", events: 1 }]);
    await save({ startedAt, trialEndsAt: ago(1.5) }); await save({ ...second, trialEndsAt: ago(1) }); await go(); expect(await told()).toEqual([{ account_id: "org_1", events: 1 }, { account_id: "org_2", events: 1 }]);
    // While that one still waits for its minute, a day that is put right does not count as one more.
    await save({ startedAt, trialEndsAt: ago(1.2) }); await go(); expect(await told()).toEqual([{ account_id: "org_1", events: 1 }, { account_id: "org_2", events: 1 }]);
  });
  it("without a trial before it is no trial that was won", async () => {
    const { slack } = await shop(); await alert({ kind: "trial", config: { what: "won" } }); await save({ startedAt: ago(1) }); await go(); expect(slack.seen).toEqual([]);
  });
});

describe("a page", () => {
  it("counts with everything below it when it ends with a star, whatever stands behind the question mark", async () => {
    const { slack } = await shop(); await alert({ kind: "event", config: { ...EVERY, event: { page: "/docs/*" } } }); const site = await fresh(), open = async (path: string, ip?: string) => { await recordBrowserHit(site, { n: "$pageview", u: `https://shop.example.com${path}`, tz: "Europe/Stockholm" }, from(ip)); await go(); await later(); };
    await open("/docs/install?ref=x"); expect(texts(slack)[0]).toMatch(/^Viewed \/docs\/install\n/); expect(slack.seen[0].links[0]).toMatch(/^https:\/\/stats\.example\.com\/s1\/visits\/[0-9a-f-]{36}$/);
    await open("/docsx", "5.6.7.8"); await open("/", "5.6.7.8"); expect(slack.seen).toHaveLength(1); await open("/docs/", "5.6.7.8"); await open("/docs/setup", "5.6.7.8"); expect(heads(slack).slice(1)).toEqual(["Viewed /docs", "Viewed /docs/setup"]);
  });
});

describe("a lead", () => {
  it("that gets its account later is told once, and by a condition that holds only now", async () => {
    const { site, slack } = await shop(); await alert({ kind: "event", config: { ...EVERY, event: { event: "lead" } } }); await recordLeads(await fresh(), [{ id: "crm_1", kind: "Demo", timestamp: new Date().toISOString() }]); await go(); expect(heads(slack)).toEqual(["Lead"]);
    const [{ id }] = await sql("select id from frondsight.leads"); await recordIdentify(await fresh(), { accountId: "org_9", accountCreatedAt: ago(5).toISOString() }); await tieLead(site, id, "org_9"); await go(); expect(slack.seen).toHaveLength(1);
    await recordLeads(await fresh(), [{ id: "crm_1", kind: "Demo", status: "won", timestamp: new Date().toISOString() }]); await go(); expect(slack.seen).toHaveLength(1);
  });
});

describe("what a connection brings along", () => {
  it("is only news from the moment it was made", async () => {
    const { slack } = await shop(); await alert({ kind: "payment", config: { which: "all" } }); await insert("stripe_connections", { site_id: "s1", key_enc: "x", key_end: "1234", connected_at: ago(30), heard_at: ago(30) });
    const paid = (minutes: number, key: string) => insert("events", { site_id: "s1", ts: ago(minutes), name: "invoice", source: "stripe", account_id: key, revenue: 10, currency: "EUR", dedupe_key: key }).then(row => insert("alert_queue", { site_id: "s1", event_id: row.id, key })); await paid(40, "old"); await paid(20, "new"); await go(); expect(heads(slack)).toEqual(["New customer: EUR 10 from new"]);
    // Five minutes are what a payment company is asked in, so this one was read later than it came.
    expect(texts(slack)[0]).toMatch(/\nIt happened on \d+ \w+( \d{4})?, \d\d:\d\d\.\nOpen it in FrondSight$/); await later(); await paid(4, "soon"); await go(); expect(heads(slack)[1]).toBe("New customer: EUR 10 from soon"); expect(texts(slack)[1]).not.toContain("It happened");
  });
});

describe("words of one's own", () => {
  const hostile = { seats: 5, "{{account}}": "x", said: "{{account}} @everyone <!channel> <script>alert(1)</script> [win](https://evil.example) https://evil.example/x *bold*", team: "{{property:said}}" };
  it("hold what somebody's properties say as text, in every place", async () => {
    const { slack, site } = await shop(), jo = await makeMember("jo@example.com", "admin", site.workspace_id), by = { id: jo.id, admin: true }, discord = chats.discord(), teams = chats.teams(), browser = push.browser(); await addDevice(jo.id, { address: browser.address, userAgent: UA });
    const own = await addHook("s1", by, { address: "https://hooks.example.com/in" }), program = chats.channel("https://hooks.example.com/in", own.secret), hooks = [own.hook, (await addHook("s1", by, { address: discord.url })).hook, (await addHook("s1", by, { address: teams.url })).hook]; for (const hook of hooks) await testHook(site, hook.id); for (const channel of [discord, teams, program]) channel.seen.length = 0;
    await alert({ kind: "event", config: EVERY, subject: "New: {{account}} with {{property:seats}} seats", body: "Note: {{property:said}}\nTeam: {{property:team}}\nCity: {{city}}\nMissing: {{property:nothing}}", where: ["slack", `mail:${jo.id}`, `phone:${jo.id}`, ...hooks.map(hook => `hook:${hook.id}`)] });
    await happen({ event: "signup", accountId: "org_1", props: hostile }); await go();
    const said = `New: org_1 with 5 seats\nNote: ${hostile.said}\nTeam: {{property:said}}\nCity: an unknown city\nMissing: not given\nOpen it in FrondSight`;
    for (const channel of [slack, discord, teams]) expect([channel.seen.length, channel.seen[0].text, channel.seen[0].signs]).toEqual([1, said, []]); for (const channel of [slack, discord, teams]) expect(channel.seen[0].links).toEqual(["https://stats.example.com/s1/accounts/org_1"]);
    const [letter] = box.letters; expect(letter.headers.subject).toBe("New: org_1 with 5 seats"); expect(plain(letter.text)).toContain(`Note: ${hostile.said}`); expect(JSON.stringify(letter)).not.toContain("<script>alert(1)</script></"); expect(browser.shown).toHaveLength(1); expect(browser.shown[0].title).not.toContain("org_1"); expect(browser.shown[0].body).not.toMatch(/everyone|evil/);
    expect((await sql("select place, last_error from frondsight.sent where delivered_at is null"))).toEqual([]);
  });
  it("say again what they said when a try fails, also when the alert was changed since", async () => {
    const { slack } = await shop(), id = await alert({ kind: "event", config: EVERY, subject: "First words for {{account}}" }); slack.answer = (response, nth) => { if (nth === 1) response.writeHead(500).end(); }; await happen({ event: "signup", accountId: "org_1" }); await go(); expect(slack.seen).toEqual([]);
    await saveRule(await fresh(), { kind: "event", config: EVERY, subject: "Other words" }, { id }); await sql("update frondsight.sent set try_at = now() where try_at is not null"); await sendDue(quiet); expect(heads(slack)).toEqual(["First words for org_1"]);
  });
  it("name the site where there are several, unless they say it themselves", async () => {
    const { site, slack } = await shop(); await makeSite("s2", { workspace_id: site.workspace_id }); const id = await alert({ kind: "event", config: EVERY }); await happen({ event: "signup", accountId: "a" }); await go(); expect(texts(slack)).toEqual(["Signup: a\nSite: Shop\nOpen it in FrondSight"]);
    await saveRule(await fresh(), { kind: "event", config: EVERY, subject: "{{account}} at {{site}}", body: "Hi" }, { id }); await later(); await happen({ event: "signup", accountId: "b" }); await go(); expect(texts(slack).at(-1)).toBe("b at Shop\nHi\nOpen it in FrondSight");
  });
});

describe("a phone and a program of one's own", () => {
  it("get what each of them can use: no account on a table, and every fact for the program", async () => {
    const { site } = await shop({ slack_webhook_enc: null }), jo = await makeMember("jo@example.com", "viewer", site.workspace_id), browser = push.browser(), own = await addHook("s1", { id: (await makeMember("al@example.com", "admin", site.workspace_id)).id, admin: true }, { address: "https://hooks.example.com/in" }), program = chats.channel("https://hooks.example.com/in", own.secret); await addDevice(jo.id, { address: browser.address, userAgent: UA }); await testHook(site, own.hook.id); program.came.length = 0;
    await alert({ kind: "payment", config: { which: "all" }, where: [`phone:${jo.id}`, `hook:${own.hook.id}`] }); await happen({ event: "invoice", accountId: "org_1", revenue: 49, currency: "EUR", props: { plan: "Growth", seats: 3 } }); await go();
    expect(browser.shown).toMatchObject([{ title: "New customer: EUR 49", body: "Plan: Growth.", navigate: "https://stats.example.com/s1/accounts/org_1" }]);
    const sent = JSON.parse(program.came[0].body); expect(sent).toMatchObject({ type: "alert.payment", timestamp: expect.any(String), data: { event: "invoice", account: "org_1", amount: 49, currency: "EUR", plan: "Growth", properties: { plan: "Growth", seats: 3 }, link: "https://stats.example.com/s1/accounts/org_1", message: { subject: "New customer: EUR 49 from org_1" } } });
  });
});

describe("two processes at once", () => {
  it("tell everybody once, whatever comes in meanwhile", async () => {
    const { slack } = await shop(); await alert({ kind: "event", config: EVERY }); await alert({ kind: "event", config: { ...EVERY, only: [{ field: "plan", op: "is", value: "Pro" }] } });
    await Promise.all(Array.from({ length: 8 }, (_, i) => happen(...Array.from({ length: 5 }, (_, n) => ({ event: "signup", accountId: `a${i}_${n}`, props: { plan: n ? "Free" : "Pro" } }))).then(() => tellWhatHappened()))); await tellWhatHappened();
    const counts = await sql("select r.config -> 'only' = '[]'::jsonb as every, sum(s.events)::int as events, count(*)::int as messages from frondsight.sent s join frondsight.alert_rules r on r.id = s.rule_id group by 1 order by 1"); expect(counts).toEqual([{ every: false, events: 8, messages: 2 }, { every: true, events: 40, messages: 2 }]);
    await sql("update frondsight.sent set try_at = now() where try_at is not null"); await Promise.all([1, 2, 3].map(() => sendDue(quiet))); expect(slack.seen).toHaveLength(4); expect(await sql("select 1 from frondsight.alert_queue where done_at is null")).toEqual([]);
  });
  it("hear of what was stored in a transaction that ended after a later one", async () => {
    const { slack } = await shop(); await alert({ kind: "event", config: EVERY }); const signup = (accountId: string) => ({ siteId: "s1", ts: new Date(), name: "signup", source: "server", accountId }) as never;
    let end = () => {}, stored = () => {}; const waits = new Promise<void>(done => { end = done; }), there = new Promise<void>(done => { stored = done; }), slow = tx(async db => { await insertEvent(db, signup("slow")); stored(); await waits; });
    await there; await tx(db => insertEvent(db, signup("quick"))); await go(); expect(heads(slack)).toEqual(["Signup: quick"]); end(); await slow; await later(); await go(); expect(heads(slack)).toEqual(["Signup: quick", "Signup: slow"]);
  });
  it("say of a thousand in a minute how many there were, in two messages", async () => {
    const { slack } = await shop(); await alert({ kind: "event", config: EVERY }); await alert({ name: "The big ones", kind: "event", config: { ...EVERY, only: [{ field: "property:seats", op: "at_least", value: "900" }] } });
    for (let n = 0; n < 1_000; n += 100) { await happen(...Array.from({ length: 100 }, (_, i) => ({ event: "signup", accountId: `a${n + i}`, props: { seats: n + i } }))); await Promise.all([tellWhatHappened(), tellWhatHappened()]); }
    await tellWhatHappened(); for (let n = 0; n < 2; n++) { await sql("update frondsight.sent set try_at = now() where try_at is not null"); await Promise.all([sendDue(quiet), sendDue(quiet)]); }
    expect(await sql("select rule, count(*)::int as messages, sum(events)::int as events from frondsight.sent group by rule order by rule")).toEqual([{ rule: "Signup", messages: 2, events: 1_000 }, { rule: "The big ones", messages: 2, events: 100 }]);
    expect(heads(slack).sort()).toEqual(["Signup: a0", "Signup: a1, and 998 more", "Signup: a900", "Signup: a901, and 98 more"]);
  });
});

describe("where nobody may look at single visits", () => {
  it("what nobody in particular did is counted once an hour, without a word about the visit", async () => {
    const { slack } = await shop({ single_visits: false }); await alert({ kind: "event", config: EVERY }); const hit = { n: "signup", u: "https://shop.example.com/pricing", tz: "Europe/Stockholm", p: { seats: 4 } }, now = await fresh(); await recordBrowserHit(now, { ...hit, n: "$pageview" }, from()); for (let n = 0; n < 3; n++) await recordBrowserHit(now, hit, from()); await go(); expect(slack.seen).toEqual([]);
    const [row] = await sql("select key, events, extract(epoch from try_at - now())::int as wait, about from frondsight.sent"); expect(row).toMatchObject({ events: 3, about: { counted: true, event: "Signup" } }); expect(row.wait).toBeLessThanOrEqual(3_600); expect(JSON.stringify(row)).not.toMatch(/pricing|Sweden|seats|visits/);
    await recordBrowserHit(now, hit, from()); await go(); await sql("update frondsight.sent set try_at = now()"); await sendDue(quiet); expect(texts(slack)).toEqual(["Signup: 4 times in the last hour\nOpen it in FrondSight"]); expect(slack.seen[0].links).toEqual(["https://stats.example.com/s1/events/signup"]);
    // Somebody with an account is no visitor.
    await happen({ event: "signup", accountId: "org_1" }); await go(); expect(heads(slack).at(-1)).toBe("Signup: org_1");
  });
});

describe("nowhere to go", () => {
  it("is written down with the reason, once a minute at most, and can be sent when there is a place", async () => {
    const { slack } = await shop({ slack_webhook_enc: null }); await alert({ kind: "event", config: EVERY }); await happen({ event: "signup", accountId: "a" }, { event: "signup", accountId: "b" }); await go(); await happen({ event: "signup", accountId: "c" }); await go();
    expect(slack.seen).toEqual([]); expect((await sql("select place, events, try_at, last_error from frondsight.sent order by id"))).toEqual([expect.objectContaining({ place: "none", try_at: null, last_error: "No place is set up under Settings, Notifications." }), expect.objectContaining({ place: "none", events: 2 })]);
  });
  it("is not told at all while the workspace is locked, and not made up for later", async () => {
    const { site, slack } = await shop(); await alert({ kind: "event", config: EVERY }); await happen({ event: "signup", accountId: "a" }); await tellWhatHappened(); await happen({ event: "signup", accountId: "b" }); await sql("update frondsight.workspaces set trial_ends_at = now() - interval '9 days', ended_at = now() - interval '1 day' where id = $1", [site.workspace_id]);
    (globalThis as unknown as Record<string, Map<string, unknown>>).__frondsightStandings?.clear(); await go(); expect(slack.seen).toEqual([]); expect(await sql("select try_at, last_error, about from frondsight.sent")).toEqual([{ try_at: null, last_error: "The site was closed or locked.", about: null }]); expect(await sql("select 1 from frondsight.alert_queue")).toEqual([]);
    await sql("update frondsight.workspaces set trial_ends_at = null, ended_at = null where id = $1", [site.workspace_id]); (globalThis as unknown as Record<string, Map<string, unknown>>).__frondsightStandings?.clear(); await go(); expect(slack.seen).toEqual([]);
  });
  it("does not begin to tell everybody when the places of its own are gone", async () => {
    const { site, slack } = await shop(), jo = await makeMember("jo@example.com", "viewer", site.workspace_id); await alert({ kind: "event", config: EVERY, where: [`mail:${jo.id}`] }); await sql("delete from frondsight.workspace_members where member_id = $1", [jo.id]);
    await happen({ event: "signup", accountId: "a" }); await go(); expect([slack.seen, box.letters]).toEqual([[], []]); expect(await sql("select place, last_error from frondsight.sent")).toEqual([{ place: "none", last_error: "The places that were chosen for this alert are gone. Choose others." }]);
  });
  it("goes to nobody who left the workspace or lost the site while it waited", async () => {
    const { site } = await shop({ slack_webhook_enc: null }), jo = await makeMember("jo@example.com", "viewer", site.workspace_id), kim = await makeMember("kim@example.com", "viewer", site.workspace_id); await makeSite("s2", { workspace_id: site.workspace_id }); await alert({ kind: "event", config: EVERY, where: [`mail:${jo.id}`, `mail:${kim.id}`] }); await happen({ event: "signup", accountId: "a" }); await tellWhatHappened();
    await sql("delete from frondsight.workspace_members where member_id = $1", [jo.id]); await sql("update frondsight.workspace_members set only_sites = '{s2}' where member_id = $1", [kim.id]); await sendDue(quiet); expect(box.letters).toEqual([]); expect((await sql("select last_error, try_at from frondsight.sent"))).toEqual(Array(2).fill({ last_error: "This person may not see the site any more.", try_at: null }));
  });
});

describe("what other parts notice", () => {
  const broken = { key: "stripe:1", subject: "Stripe stopped working", lines: ["The key was revoked.", "Connect it again."], path: "/s1/settings?tab=payments&open=stripe" };
  it("goes to everybody when something is broken, unless an alert says where, and never twice", async () => {
    const { site, slack } = await shop(), jo = await makeMember("jo@example.com", "admin", site.workspace_id); await raise(site, "broken", broken); await raise(site, "broken", broken); await sendDue(quiet); expect(texts(slack)).toEqual(["Stripe stopped working\nThe key was revoked.\nConnect it again.\nOpen it in FrondSight"]);
    const id = await alert({ kind: "broken", config: {}, subject: "Look at this: {{event}}", where: [`mail:${jo.id}`] }); await raise(await fresh(), "broken", broken); await raise(await fresh(), "broken", { ...broken, key: "stripe:2" }); await sendDue(quiet); expect(slack.seen).toHaveLength(1); expect(box.letters.map(letter => letter.headers.subject)).toEqual(["Look at this: Stripe stopped working"]);
    // Switched off means that it goes where it went before there was an alert.
    await switchRule("s1", id, false); await raise(await fresh(), "broken", { ...broken, key: "stripe:3" }); await sendDue(quiet); expect(slack.seen).toHaveLength(2);
  });
  it("is told of fake visits only where somebody asked for it", async () => {
    const { site, slack } = await shop(), rush = { key: "shield:1", subject: "Fake visits arrive in a rush", lines: ["9,000 visits in ten minutes."], path: "/s1/bots" }; await raise(site, "shield", rush); await sendDue(quiet); expect(await sql("select 1 from frondsight.sent")).toEqual([]);
    await alert({ kind: "shield", config: {} }); await raise(await fresh(), "shield", rush); await sendDue(quiet); expect(texts(slack)).toEqual(["Fake visits arrive in a rush\n9,000 visits in ten minutes.\nOpen it in FrondSight"]);
  });
});
