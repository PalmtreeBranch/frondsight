import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sendDue } from "../lib/alerts/due.ts";
import { forgetMessages } from "../lib/alerts/forget.ts";
import { tellWhatHappened } from "../lib/alerts/happen.ts";
import { awaitsOf, type Only } from "../lib/alerts/kinds.ts";
import { happenedSql } from "../lib/alerts/match.ts";
import { MAILS, put } from "../lib/alerts/put.ts";
import { evaluateAlerts, parseRule } from "../lib/alerts/rules.ts";
import { listSent, sendAgain } from "../lib/alerts/sent.ts";
import { placesFor, waysOf } from "../lib/alerts/where.ts";
import { Params, tx } from "../lib/core/db.ts";
import type { Outside } from "../lib/core/outside.ts";
import { encrypt } from "../lib/core/secret.ts";
import { forgetSite, siteById } from "../lib/core/sites.ts";
import { eraseAccount, eraseUser } from "../lib/ingest/erase.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { openChats } from "./chat-services.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { openMailbox } from "./mailbox.ts";

const holder = globalThis as unknown as { __frondsightOutside?: Outside };
let chats: Awaited<ReturnType<typeof openChats>>, box: Awaited<ReturnType<typeof openMailbox>>, back: (() => void)[] = [];
beforeAll(async () => { chats = await openChats(); box = await openMailbox(); });
beforeEach(async () => { for (const undo of back.splice(0)) undo(); await reset(); box.letters.length = 0; vi.stubEnv("PUBLIC_URL", "https://stats.example.com"); vi.stubEnv("SMTP_URL", box.url); vi.stubEnv("MAIL_FROM", "stats@example.com"); holder.__frondsightOutside = { instead: to => chats.instead(to) }; });
afterAll(async () => { for (const undo of back) undo(); vi.unstubAllEnvs(); delete holder.__frondsightOutside; await chats.close(); await box.close(); await stop(); });

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000), quiet = async () => {};
/** A site with a channel in Slack, and a rule that was made an hour ago. */
async function shop(extra = {}) { const slack = chats.slack(), site = await makeSite("s1", { name: "Shop", currency: "EUR", slack_webhook_enc: encrypt(slack.url), ...extra }); return { site, slack }; }
async function rule(kind: string, config: object, over: Record<string, unknown> = {}) {
  const parsed = parseRule({ name: "Rule", kind, config }), row = await insert("alert_rules", { site_id: "s1", name: parsed.name, kind, config: JSON.stringify(parsed.config), awaits: awaitsOf(parsed), created_at: ago(60), ...over });
  forgetSite("s1"); return { row, site: (await siteById("s1", true))! };
}
const happen = async (...events: Record<string, unknown>[]) => recordServerEvents((await siteById("s1"))!, events.map(event => ({ timestamp: new Date().toISOString(), ...event })) as never);
const go = async () => { await tellWhatHappened(); await sendDue(quiet); };
const rows = () => sql("select key, place, events, attempts, delivered_at is not null as sent, last_error, extract(epoch from try_at - now())::int as wait, about, account_id from frondsight.sent order by id");
const EVERY = { event: { event: "signup" }, once: false, only: [] as Only[] };

describe("something happens", () => {
  it("is told once, with what is known about it and nothing that is not", async () => {
    const { slack } = await shop(); await rule("event", EVERY);
    await happen({ event: "signup", accountId: "org_1042", id: "e1", props: { seats: 5, plan: "Growth" } }); await go(); await go();
    expect(slack.seen.map(message => message.text)).toEqual(["Signup: org_1042\nPlan: Growth.\nSeats: 5\nOpen it in FrondSight"]);
    expect(await rows()).toMatchObject([{ place: "slack", events: 1, sent: true, last_error: null, wait: null, account_id: "org_1042", about: { type: "alert.event", path: "/s1/accounts/org_1042", went: { subject: "Signup: org_1042" }, facts: { event: "signup", account: "org_1042", plan: "Growth", properties: { seats: 5, plan: "Growth" } } } }]);
    // The same event sent again is stored once and told once.
    await happen({ event: "signup", accountId: "org_1042", id: "e1" }); await go(); expect(slack.seen).toHaveLength(1);
    await eraseAccount("s1", "org_1042"); expect(await rows()).toEqual([]);
  });
  it("knows where somebody came from, and names no small town", async () => {
    const { slack } = await shop(); await rule("event", EVERY);
    const visit = { site_id: "s1", visitor_id: "v1", account_id: "org_1", started_at: ago(60 * 24 * 40), last_at: ago(5), channel: "Organic search", referrer_host: "www.google.com", country: "SE", region: "Skåne", city: "Smalltown", device: "Desktop", browser: "Chrome", os: "Windows", entry_path: "/pricing", utm_campaign: null };
    await insert("accounts", { site_id: "s1", id: "org_1", first_seen_at: ago(60 * 24 * 40), channel: "Organic search", referrer_host: "www.google.com" }); await insert("sessions", { id: "10000000-0000-4000-8000-000000000001", ...visit });
    await happen({ event: "signup", accountId: "org_1" }); await go();
    expect(slack.seen[0].text).toMatch(/^Signup: org_1\nCame from Google, first visit on \d+ \w+( \d{4})?\. Sweden, desktop\.\nOpen it in FrondSight$/); expect(JSON.stringify(await rows())).not.toContain("Smalltown");
  });
  it("sends the first at once and what follows within the minute as one", async () => {
    const { slack } = await shop(); await rule("event", EVERY);
    await happen(...Array.from({ length: 15 }, (_, i) => ({ event: "signup", accountId: `a${i}`, timestamp: ago(1 - i / 100).toISOString() }))); await go();
    expect(slack.seen.map(message => message.text.split("\n")[0])).toEqual(["Signup: a0"]); expect((await rows()).map(row => [row.events, row.sent, row.wait === null || row.wait > 50])).toEqual([[1, true, true], [14, false, true]]);
    // More of them go into the one that waits.
    await happen({ event: "signup", accountId: "late" }); await go(); expect((await rows()).map(row => row.events)).toEqual([1, 15]);
    await sql("update frondsight.sent set try_at = now() where try_at is not null"); await sendDue(quiet);
    expect(slack.seen.at(-1)!.text).toBe("Signup: a1, and 14 more\n14 more came within the minute\nOpen it in FrondSight");
    // The next one within a minute of that is collected again, and one that comes later goes at once.
    await happen({ event: "signup", accountId: "next" }); await go(); expect(slack.seen).toHaveLength(2); await sql("update frondsight.sent set at = at - interval '2 minutes', delivered_at = delivered_at - interval '2 minutes', try_at = null");
    await happen({ event: "signup", accountId: "later" }); await go(); expect(slack.seen.at(-1)!.text).toMatch(/^Signup: later\n/);
  });
  it("counts after twenty messages in an hour, and says how many at its end", async () => {
    const { slack } = await shop(); const { row } = await rule("event", EVERY);
    for (let n = 0; n < 23; n++) { await happen({ event: "signup", accountId: `a${n}` }); await go(); await sql("update frondsight.sent set at = at - interval '2 minutes', delivered_at = delivered_at - interval '2 minutes'"); }
    expect(slack.seen).toHaveLength(20); const [held] = (await rows()).filter(row => row.about.held); expect(held).toMatchObject({ events: 3, sent: false }); expect(held.wait).toBeGreaterThan(0); expect(held.wait).toBeLessThanOrEqual(3_600);
    await sql("update frondsight.sent set try_at = now() where try_at is not null"); await sendDue(quiet);
    expect(slack.seen.at(-1)!.text).toBe('3 alerts were held back\nMore came from "Rule" in an hour than anybody can read, so this is one message for the rest of them.\nSee all of them'); expect((await rows()).at(-1)!.about.path).toBe(`/s1/alerts?tab=sent&rule=${row.id}`);
  });
  it("tells nothing about before: not what is old, not what came before the rule, not what a new connection brings", async () => {
    const { slack } = await shop(); await rule("event", EVERY, { created_at: ago(10) });
    await happen({ event: "signup", accountId: "before", timestamp: ago(11).toISOString() }, { event: "signup", accountId: "old", timestamp: ago(60 * 25).toISOString() }, { event: "signup", accountId: "now" }); await go();
    expect(slack.seen.map(message => message.text.split("\n")[0])).toEqual(["Signup: now"]); expect(await sql("select * from frondsight.alert_queue where done_at is null")).toEqual([]);
  });
  it("tells nothing that a connection brings along from before it was made, whichever one it is, and nothing of an account that is left out", async () => {
    const { slack } = await shop(), at = ago(5), kept = { site_id: "s1", key_enc: "x", key_end: "1234", connected_at: at, heard_at: at }, { id } = await insert("sources", { site_id: "s1", name: "Our database", url_env: "SOURCE_X_URL", mapping: "{}", created_at: at });
    await insert("stripe_connections", kept); await insert("payment_connections", { ...kept, provider: "polar" }); await rule("event", { ...EVERY, event: { event: "order" } }); await insert("accounts", { site_id: "s1", id: "ours", excluded: true });
    for (const [source, key] of [["stripe", "st:in_"], ["polar", "polar:"], ["sync", `y:${id}:orders:`], ["sync", `l:y:${id}:leads:`], ["server", "s:"]]) {
      const brings = async (account_id: string, minutes: number) => insert("alert_queue", { site_id: "s1", event_id: (await insert("events", { site_id: "s1", name: "order", source, account_id, ts: ago(minutes), dedupe_key: key + account_id })).id });
      await brings("before", 6); await brings("ours", 1); await brings("after", 4); await go(); expect([source, key, slack.seen.splice(0).map(message => message.text.split("\n")[0]), (await rows()).reduce((sum, row) => sum + row.events, 0)]).toEqual([source, key, ...(source === "server" ? [["Order: before"], 2] : [["Order: after"], 1])]);
      await sql("delete from frondsight.sent"); await sql("delete from frondsight.events");
    }
  });
  it("tells of an account once when that is what somebody asked for", async () => {
    const { slack } = await shop(); await rule("event", { ...EVERY, once: true });
    await happen({ event: "signup", accountId: "seen", timestamp: ago(60 * 24 * 9).toISOString() }); await sql("delete from frondsight.alert_queue");
    await happen({ event: "signup", accountId: "seen" }, { event: "signup", accountId: "new" }, { event: "signup", accountId: "new" }); await go(); expect(slack.seen.map(message => message.text.split("\n")[0])).toEqual(["Signup: new"]);
    // Also when its history was deleted for its age.
    await sql("delete from frondsight.events"); await sql("update frondsight.sent set at = at - interval '1 hour', delivered_at = delivered_at - interval '1 hour'"); await happen({ event: "signup", accountId: "new" }, { event: "signup", accountId: "other" }); await go();
    expect(slack.seen.map(message => message.text.split("\n")[0])).toEqual(["Signup: new", "Signup: other"]);
  });
  it("asks for conditions, and what is not known passes none but one that leaves something out", async () => {
    const check = async (only: Only[], ...events: Record<string, unknown>[]) => {
      await reset(); await shop(); await rule("event", { ...EVERY, only }); await happen(...events.map((event, i) => ({ event: "signup", accountId: `a${i}`, ...event }))); await tellWhatHappened();
      for (let more = true; more;) { await sql("update frondsight.sent set try_at = now() where try_at is not null"); more = (await rows()).some(row => row.wait !== null); await sendDue(quiet); }
      return (await rows()).reduce((sum, row) => sum + row.events, 0);
    };
    const props = (props: object) => ({ props });
    expect(await check([{ field: "property:seats", op: "at_least", value: "10" }], props({ seats: 9 }), props({ seats: 10 }), props({ seats: "12" }), props({ seats: "many" }), {})).toBe(2);
    expect(await check([{ field: "property:kind", op: "is", value: "demo" }], props({ kind: "Demo" }), props({ kind: "demos" }), {})).toBe(1);
    expect(await check([{ field: "property:kind", op: "is_not", value: "demo" }], props({ kind: "Demo" }), props({ kind: "other" }), {})).toBe(2);
    expect(await check([{ field: "property:kind", op: "contains", value: "em" }, { field: "plan", op: "is", value: "PRO" }], props({ kind: "Demo", plan: "pro" }), props({ kind: "demo", plan: "free" }))).toBe(1);
    expect(await check([{ field: "amount", op: "at_least", value: "100" }], { revenue: 99.99, currency: "EUR" }, { revenue: 100, currency: "EUR" }, {})).toBe(1);
  });
  it("knows a source by each of the names that people have for it", async () => {
    const { site } = await shop(), came = { tweet: { referrer_host: "t.co" }, tagged: { utm_source: "Twitter" }, phone: { referrer_host: "m.facebook.com" }, search: { referrer_host: "www.google.co.uk" }, ad: { utm_source: "google" }, other: { referrer_host: "notgoogle.com" }, direct: { channel: "Direct" } }, all = Object.keys(came);
    for (const [id, over] of Object.entries(came)) await insert("accounts", { site_id: "s1", id, first_seen_at: ago(9), channel: "Referral", ...over }); await happen(...all.map(accountId => ({ event: "signup", accountId })));
    const who = async (op: Only["op"], value: string) => { const params = new Params(), text = happenedSql(params, site, { kind: "event", config: { ...EVERY, only: [{ field: "source", op, value }] } }, "e.account_id", () => "true"); const found = (await sql(text, params.values)).map(row => row.account_id); return all.filter(id => found.includes(id)); };
    for (const value of ["x.com", "twitter", "X", "t.co"]) expect(await who("is", value), value).toEqual(["tweet", "tagged"]); for (const value of ["Facebook", "m.facebook.com", "fb", "sv-se.facebook.com"]) expect(await who("is", value), value).toEqual(["phone"]); for (const value of ["Google", "google.com", "www.google.de"]) expect(await who("is", value), value).toEqual(["search", "ad"]);
    expect(await who("is", "NotGoogle.com")).toEqual(["other"]); expect(await who("is", "direct")).toEqual(["direct"]); expect(await who("is_not", "google")).toEqual(["tweet", "tagged", "phone", "other", "direct"]); expect(await who("contains", "GOOG")).toEqual(["search", "ad", "other"]);
  });
});

describe("a message that comes late", () => {
  it("says when it happened, and is left out after two days", async () => {
    const { slack } = await shop(); await rule("event", EVERY); slack.answer = (response, nth) => { if (nth === 1) response.writeHead(503).end(); };
    await happen({ event: "signup", accountId: "a" }); await go(); expect(slack.seen).toEqual([]); await sql("update frondsight.sent set at = at - interval '1 hour', try_at = now()"); await go();
    expect(slack.seen.map(message => message.text)).toEqual([expect.stringMatching(/^Signup: a\nIt happened on \d+ \w+( \d{4})?, \d\d:\d\d, and could not be sent before\.\nOpen it in FrondSight$/)]);
    // Whoever has it already and wants it once more learns when it happened as well, and not that it never came.
    const site = (await siteById("s1", true))!, [{ id }] = await sql("select id from frondsight.sent"); expect(await sendAgain(site, id)).toEqual({ ok: true }); expect(slack.seen.pop()!.text).toMatch(/^Signup: a\nIt happened on \d+ \w+( \d{4})?, \d\d:\d\d\.\nOpen it in FrondSight$/);
    expect(JSON.stringify((await listSent(site)).rows[0].words)).not.toContain("could not be sent");
    await happen({ event: "signup", accountId: "b" }); await tellWhatHappened(); await sql("update frondsight.sent set at = at - interval '49 hours' where delivered_at is null"); await go(); expect(slack.seen).toHaveLength(1); expect((await rows()).at(-1)).toMatchObject({ sent: false, wait: null, last_error: "It could not be sent within two days, so it was left out." });
  });
  it("is told by its event, however long the server slept", async () => {
    const { slack } = await shop(); await rule("event", EVERY, { created_at: ago(600) }); await happen({ event: "signup", accountId: "a", timestamp: ago(180).toISOString() }); await go(); expect(slack.seen[0].text).toMatch(/^Signup: a\nIt happened on \d+ \w+/);
    // Somebody sends it once more an hour later. The sentence stands there already.
    await sql("update frondsight.sent set at = at - interval '1 hour'"); const [{ id }] = await sql("select id from frondsight.sent"); expect(await sendAgain((await siteById("s1", true))!, id)).toEqual({ ok: true }); expect(slack.seen.pop()!.text.match(/It happened on/g)).toHaveLength(1);
  });
});

describe("somebody pays", () => {
  const pays = (accountId: string | undefined, revenue: number, over = {}) => ({ event: "invoice", accountId, revenue, currency: "EUR", ...over }), heads = (slack: { seen: { text: string }[] }) => slack.seen.map(message => message.text.split("\n")[0]);
  it("tells every payment, and the first one of somebody as a new customer", async () => {
    const { slack } = await shop(); await rule("payment", { which: "all" }); await happen(pays("org_1", 49)); await go(); await sql("update frondsight.sent set at = at - interval '1 hour', delivered_at = delivered_at - interval '1 hour'"); await happen(pays("org_1", 49.5)); await go();
    expect(heads(slack)).toEqual(["New customer: EUR 49 from org_1", "Payment: EUR 49.50 from org_1"]);
  });
  it("goes by what the shop told where only the amount of a payment provider counts, and does not tell that payment twice", async () => {
    const { slack } = await shop(); await rule("payment", { which: "all" }); await rule("event", { ...EVERY, event: { event: "order" }, only: [{ field: "amount", op: "at_least", value: "100" }] });
    for (const [account_id, was] of [["small", 99], ["big", 120]]) await insert("alert_queue", { site_id: "s1", event_id: (await insert("events", { site_id: "s1", name: "order", source: "server", account_id, ts: new Date(), was, was_currency: "EUR" })).id });
    await go(); expect(heads(slack)).toEqual(["Order: EUR 120 from big"]);
  });
  it("tells only first payments, only refunds, or only from an amount on", async () => {
    const send = async (config: object, ...events: Record<string, unknown>[]) => { await reset(); const { slack } = await shop(); await rule("payment", config); for (const event of events) { await happen(event); await go(); await sql("update frondsight.sent set at = at - interval '1 hour', delivered_at = delivered_at - interval '1 hour'"); } return heads(slack); };
    expect(await send({ which: "first" }, pays("a", 10), pays("a", 10), pays("b", 20), pays(undefined, 5, { userId: "u1" }), pays(undefined, 5, { userId: "u1" }))).toEqual(["New customer: EUR 10 from a", "New customer: EUR 20 from b", "New customer: EUR 5"]);
    expect(await send({ which: "refund" }, pays("a", 10), pays("a", -10))).toEqual(["Refund: EUR 10 to a"]);
    expect(await send({ which: "all", from: "100,50" }, pays("a", 100), pays("a", 100.5))).toEqual(["Payment: EUR 100.50 from a"]);
    // What a provider calls a renewal is no first payment, also when nobody read what came before it. Without a rate nobody knows how much something is, so it is told.
    expect(await send({ which: "first" }, pays("a", 10, { props: { reason: "renewal" } }), pays("b", 10, { props: { reason: "new" } }))).toEqual(["New customer: EUR 10 from b"]);
    expect(await send({ which: "all", from: "100" }, pays("a", 50), pays("b", 50, { currency: "XAF" }), pays("c", 100))).toEqual([expect.stringMatching(/^New customer: XAF 50 from b$/), "New customer: EUR 100 from c"]);
  });
  it("calls nobody a new customer whom it does not know", async () => {
    // A payment link that anybody can open names no customer.
    for (const which of ["all", "first"]) { await reset(); const { slack } = await shop(); await rule("payment", { which }); await insert("alert_queue", { site_id: "s1", event_id: (await insert("events", { site_id: "s1", name: "invoice", source: "server", ts: new Date(), revenue: 5, currency: "EUR" })).id }); await go(); expect(heads(slack)).toEqual(["Payment: EUR 5"]); }
  });
  it("adds what a day has when a site sends more than it", async () => {
    back.push(hostedOn({ SMTP_URL: box.url, MAIL_FROM: "stats@example.com" })); await reset(); const { site } = await shop(), jo = await makeMember("jo@example.com", "admin", site.workspace_id), { row } = await rule("payment", { which: "all" }, { to_whom: JSON.stringify({ members: [jo.id] }) });
    // Half of them came from an alert that somebody has deleted since, which leaves its name.
    for (let n = 0; n < 200; n++) await insert("sent", { site_id: "s1", rule_id: n % 2 ? row.id : null, rule: "Rule", kind: "payment", key: `x${n}`, place: "slack", at: ago(120), delivered_at: ago(120), about: "{}", try_at: null });
    await happen(pays("a", 10), pays("b", 20)); await tellWhatHappened(); const [held] = (await rows()).filter(row => row.about.held); expect(held).toMatchObject({ events: 2, place: `mail:${jo.id}`, account_id: null }); expect(held.key).toMatch(/^held:\d{4}-\d\d-\d\d$/);
    await sql("update frondsight.sent set try_at = now() where try_at is not null"); await sendDue(quiet); expect(box.letters.at(-1)!.headers.subject).toBe("2 alerts were held back"); expect(box.letters.at(-1)!.text).toContain("Shop has sent as many messages as fit into a day");
  });
  it("keeps to the mails that a workspace has for a day, each person counted, and tells every other place at once", async () => {
    back.push(hostedOn({ SMTP_URL: box.url, MAIL_FROM: "stats@example.com" })); await reset(); const { site, slack } = await shop(), people = [await makeMember("jo@example.com", "admin", site.workspace_id), await makeMember("kim@example.com", "admin", site.workspace_id)].map(({ id }) => id);
    // The alerts of another site of theirs have sent nearly all of them. What went to a chat is not counted, and neither are summaries, what other customers sent, or what is older than a day.
    await makeSite("s2", { workspace_id: site.workspace_id }); await makeSite("s3");
    for (const [id, rule, place, n, at] of [["s2", "Paid", "mail:x", MAILS - 2, 60], ["s2", null, "mail:z", 5, 60], ["s2", "Paid", "slack", 5, 60], ["s2", "Paid", "mail:y", 5, 60 * 25], ["s3", "Paid", "mail:x", 5, 60]] as const)
      await sql("insert into frondsight.sent (site_id, rule, kind, key, place, at, delivered_at, try_at) select $1, $2, case when $2::text is null then 'week' else 'payment' end, $3 || n, $3, $5, $5, null from generate_series(1, $4::int) n", [id, rule, place, n, ago(at)]);
    await rule("payment", { which: "all" }, { to_whom: JSON.stringify({ slack: true, members: people }) }); await happen(pays("a", 10)); await go(); expect([slack.seen.length, box.letters.length]).toEqual([1, 2]);
    await sql("update frondsight.sent set at = at - interval '1 hour', delivered_at = delivered_at - interval '1 hour' where site_id = 's1'"); await happen(pays("b", 20)); await go(); expect([slack.seen.length, box.letters.length]).toEqual([2, 2]);
    // The next one waits for the end of the minute, and the one after it joins that message, which has no mail that could tell of it.
    for (const account of ["c", "d"]) { await happen(pays(account, 30)); await tellWhatHappened(); }
    const held = (await rows()).filter(row => row.about?.held); expect(held.map(row => [row.place, row.events, row.about.mails]).sort()).toEqual(people.map(id => [`mail:${id}`, 3, true]).sort()); expect((await rows()).at(-1)).toMatchObject({ place: "slack", events: 2 });
    await sql("update frondsight.sent set try_at = now() where try_at is not null"); await sendDue(quiet); expect([slack.seen.length, box.letters.length]).toEqual([3, 4]); expect(box.letters.at(-1)!.headers.subject).toBe("3 alerts were held back"); expect(box.letters.at(-1)!.text).toContain("Your workspace has sent as many mails as fit into a day");
    // What is wrong with the site itself waits for no other day.
    const { row } = await rule("traffic", { stop: true }), here = (await siteById("s1"))!, target = placesFor(await waysOf(here), { members: people }), said = { words: { subject: "Nobody came for two hours", body: "Look at it." }, type: "alert.traffic", path: "/s1/live" };
    await tx(db => put(db, here, row as never, [{ key: "silence:x", said }], target, { alone: true })); await sendDue(quiet); expect(box.letters.slice(4).map(letter => letter.headers.subject)).toEqual(Array(2).fill("Nobody came for two hours"));
  });
});

describe("somebody who is erased", () => {
  it("takes along what was said, also where only the user is known, and what is still on the list", async () => {
    const { slack } = await shop(); await rule("event", EVERY); await happen({ event: "signup", userId: "u1", accountId: "org_1", id: "x" }, { event: "signup", userId: "u2" }); await go(); expect(slack.seen).toHaveLength(1); expect(await rows()).toHaveLength(2);
    expect((await sql("select key from frondsight.alert_queue")).length).toBe(1); await eraseUser("s1", "u2"); expect(JSON.stringify(await rows())).not.toContain("u2"); await eraseAccount("s1", "org_1"); expect(await rows()).toEqual([]); expect(await sql("select * from frondsight.alert_queue")).toEqual([]);
  });
  it("takes along what was said about a visitor, of whom only the id in the browser is known", async () => {
    await shop(); await rule("event", EVERY); for (const visitor_id of ["p1", "p2"]) await insert("alert_queue", { site_id: "s1", event_id: (await insert("events", { site_id: "s1", name: "signup", source: "browser", visitor_id, ts: new Date() })).id });
    await go(); const about = async () => (await rows()).map(row => row.about.ids); expect(await about()).toEqual([{ visitor: "p1" }, { visitor: "p2" }]); await tx(db => forgetMessages(db, "s1", [], [], ["p1"])); expect(await about()).toEqual([{ visitor: "p2" }]);
  });
});

describe("an alert that cannot be worked out", () => {
  // Such as one that a newer version wrote before somebody went back to this one.
  const broken = () => rule("event", EVERY, { config: JSON.stringify({ event: { event: "signup" }, only: null }), created_at: ago(120) }), left = () => sql("select done_at is null as open, cardinality(told) as told from frondsight.alert_queue order by id");
  it("silences none of the others, and is tried again until its events are given up", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {}), { slack } = await shop(), { row } = await broken(); await rule("event", EVERY); await happen({ event: "signup", accountId: "org_1", id: "a" }, { event: "signup", accountId: "org_2" }); await go();
    expect(slack.seen.map(message => message.text.split("\n")[0])).toEqual(["Signup: org_1"]); expect(await left()).toEqual([{ open: true, told: 1 }, { open: true, told: 1 }]); expect(said.mock.calls.map(([text]) => text)).toEqual([`[frondsight] the alert ${row.id} of s1 could not look at what happened:`]);
    // Nobody hears of anything twice in the meantime, and once it is right again it tells what it missed.
    await go(); expect((await rows()).map(one => one.events)).toEqual([1, 1]); await sql("update frondsight.alert_rules set config = $2 where id = $1", [row.id, JSON.stringify(EVERY)]); await go(); expect((await sql("select sum(events)::int as n from frondsight.sent group by rule_id")).map(one => one.n)).toEqual([2, 2]); expect(await left()).toEqual([{ open: false, told: 2 }]);
    await sql("update frondsight.alert_rules set config = jsonb_set(config, '{only}', 'null') where id = $1", [row.id]); await happen({ event: "signup", accountId: "org_3" }, { event: "signup", accountId: "org_4", id: "b" }); await sql("update frondsight.alert_queue set at = now() - interval '11 minutes'"); await go(); expect(await left()).toEqual([{ open: false, told: 2 }, { open: false, told: 1 }]); said.mockRestore();
  });
  it("does not go round and round when more waits than fits into one look", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {}); await shop(); await broken(); await happen(...Array.from({ length: 501 }, (_, n) => ({ event: "signup", accountId: `org_${n}` }))); await tellWhatHappened(); expect(said).toHaveBeenCalledTimes(1); expect(await left()).toHaveLength(501); said.mockRestore();
  });
});
describe("a trial", () => {
  const sub = (over: Record<string, unknown>) => insert("subscriptions", { site_id: "s1", id: "sub_1", source: "server", account_id: "org_1", plan: "Growth", status: "trial", currency: "EUR", monthly: 49, started_at: ago(60 * 24 * 11), trial_ends_at: new Date(Date.now() + 3 * 86_400_000 - 60_000), ...over });
  it("that ends in three days is told once for that end", async () => {
    const { slack, site } = await shop(); await rule("trial", { what: "ends" }); await sub({}); await sub({ id: "gone", canceled_at: ago(5) }); await sub({ id: "short", started_at: new Date() }); await sub({ id: "before", account_id: "org_2", trial_ends_at: new Date(Date.now() + 2 * 86_400_000) });
    expect(await evaluateAlerts(site)).toEqual({ fired: 1, delivered: 1 }); expect(await evaluateAlerts(site)).toEqual({ fired: 0, delivered: 0 }); await sendDue(quiet);
    expect(slack.seen).toHaveLength(1); expect(slack.seen[0].text).toMatch(/^Trial ends in three days: org_1\nPlan: Growth, EUR 49 a month\. It ends on \d+ \w+( \d{4})?\.\nOpen it in FrondSight$/);
    // Somebody made it longer: the new end is news again when it comes near.
    await sql("update frondsight.subscriptions set trial_ends_at = trial_ends_at + interval '10 seconds' where id = 'sub_1'"); expect(await evaluateAlerts(site)).toMatchObject({ fired: 1 });
  });
  it("is told while a database cannot be read, unless it stands in that one, and then says how long is really left", async () => {
    const { slack } = await shop(), ends = (days: number) => new Date(Date.now() + days * 86_400_000), heads = () => slack.seen.map(message => message.text.split("\n")[0]); await rule("trial", { what: "ends" }, { created_at: ago(60 * 24 * 9) });
    await rule("stuck", { after: "created", until: { event: "done" }, hours: 1 }); await insert("accounts", { site_id: "s1", id: "org_9", created_at: ago(90) });
    await insert("sources", { site_id: "s1", name: "Our database", url_env: "SOURCE_X_URL", mapping: "{}", last_ok_at: ago(60 * 30) }); await sub({}); await sub({ id: "mapped", source: "sync", account_id: "org_2", trial_ends_at: ends(1.9) });
    const site = (await siteById("s1"))!; expect(await evaluateAlerts(site)).toEqual({ fired: 1, delivered: 1, skipped: '"Our database" has not synced in two hours' }); await sendDue(quiet); expect(heads()).toEqual(["Trial ends in three days: org_1"]);
    await sql("update frondsight.sources set last_ok_at = now()"); expect(await evaluateAlerts(site)).toMatchObject({ fired: 2 }); await sql("update frondsight.sent set try_at = now() where try_at is not null"); await sendDue(quiet); expect(heads().slice(1).sort()).toEqual(["Rule: 1 account", "Trial ends in two days: org_2"]);
    for (const [days, words] of [[1.2, "in one day"], [.3, "in a few hours"], [2.6, "in three days"]] as const) { await sql("delete from frondsight.sent"); await sub({ id: `in ${days}`, account_id: "org_3", trial_ends_at: ends(days) }); await evaluateAlerts(site); await sendDue(quiet); expect(heads().at(-1)).toBe(`Trial ends ${words}: org_3`); }
  });
  it("is told although another alert cannot be worked out, and the page of the work in the background hears of that one", async () => {
    const { slack, site } = await shop(); await rule("trial", { what: "ends" }, { config: JSON.stringify({ what: "ends", only: null }), created_at: ago(90) }); await rule("trial", { what: "ends" }); await sub({});
    await expect(evaluateAlerts(site)).rejects.toThrow(); await sendDue(quiet); expect(slack.seen).toHaveLength(1);
  });
});
