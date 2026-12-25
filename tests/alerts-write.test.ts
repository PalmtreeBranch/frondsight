import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sentRows } from "../components/app/alert-rows.ts";
import { changed, finished } from "../components/app/alert-when.tsx";
import { choicesFor } from "../lib/alerts/choices.ts";
import { sendDue } from "../lib/alerts/due.ts";
import { formOf, readDraft } from "../lib/alerts/form.ts";
import { tellWhatHappened } from "../lib/alerts/happen.ts";
import { fieldsFor, nameFor, numberIn, wordsFor, wrongNumber } from "../lib/alerts/kinds.ts";
import { previewRule, testRule } from "../lib/alerts/preview.ts";
import { getRule, parseRule, ruleFor } from "../lib/alerts/rules.ts";
import { removeRule, saveRule, switchRule, tallies, type Given } from "../lib/alerts/save.ts";
import { askedOf, lastOf, listSent, sendAgain, type Asked } from "../lib/alerts/sent.ts";
import type { Outside } from "../lib/core/outside.ts";
import { encrypt } from "../lib/core/secret.ts";
import { forgetSite, siteById, type Site } from "../lib/core/sites.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { openChats } from "./chat-services.ts";
import { hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { openMailbox } from "./mailbox.ts";

const holder = globalThis as unknown as { __frondsightOutside?: Outside };
let chats: Awaited<ReturnType<typeof openChats>>, box: Awaited<ReturnType<typeof openMailbox>>, off = () => {};
beforeAll(async () => { chats = await openChats(); box = await openMailbox(); });
beforeEach(async () => { off(); off = () => {}; await reset(); box.letters.length = 0; vi.stubEnv("PUBLIC_URL", "https://stats.example.com"); vi.stubEnv("SMTP_URL", box.url); vi.stubEnv("MAIL_FROM", "stats@example.com"); holder.__frondsightOutside = { instead: to => chats.instead(to) }; });
afterAll(async () => { off(); vi.unstubAllEnvs(); delete holder.__frondsightOutside; await chats.close(); await box.close(); await stop(); });

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000), quiet = async () => {}, fresh = async (id = "s1") => { forgetSite(id); return (await siteById(id, true))!; };
const EVERY = { event: { event: "signup" }, once: false, only: [] };
async function shop(extra = {}) { const slack = chats.slack(), site = await makeSite("s1", { name: "Shop", currency: "EUR", timezone: "UTC", slack_webhook_enc: encrypt(slack.url), ...extra }); return { site, slack }; }
const happen = async (...events: Record<string, unknown>[]) => recordServerEvents(await fresh(), events.map(event => ({ timestamp: new Date().toISOString(), ...event })) as never);
const go = async () => { await tellWhatHappened(); await sendDue(quiet); };
/** As if the rules had been there for an hour. */
const older = () => sql("update frondsight.alert_rules set created_at = now() - interval '1 hour'");
const wrong = (work: () => Promise<unknown>) => work().then(() => "it worked", error => (error as Error).message);

describe("saving an alert", () => {
  it("names it after what it is about, keeps its words and places, and waits for its event", async () => {
    const { site } = await shop(), jo = await makeMember("jo@example.com", "admin", site.workspace_id), id = await saveRule(site, { kind: "event", config: EVERY, subject: " {{event}}  from {{country}} ", body: "Hello\r\n{{account}}", where: ["slack", `mail:${jo.id}`, "hook:nobody"] });
    expect(await getRule("s1", id)).toMatchObject({ name: "Signup", kind: "event", awaits: ["signup"], enabled: true, subject: "{{event}} from {{country}}", body: "Hello\n{{account}}", to_whom: { slack: true, members: [jo.id] } });
    expect(await ruleFor("s1", "signup")).toEqual({ id, enabled: true }); expect(await ruleFor("s1", "other")).toBeUndefined();
    // Another change leaves the places alone unless it names some. Null is where all alerts go.
    await saveRule(site, { name: "Mine", kind: "event", config: EVERY }, { id }); expect(await getRule("s1", id)).toMatchObject({ name: "Mine", subject: null, body: null, to_whom: { slack: true } });
    await saveRule(site, { kind: "event", config: EVERY, where: null }, { id }); expect((await getRule("s1", id))!.to_whom).toEqual({});
  });
  it("says what is missing or wrong, and stores nothing then", async () => {
    const { site } = await shop(), save = (given: Given, more = {}) => wrong(() => saveRule(site, given, more));
    expect(await save({})).toBe("Choose what the alert is about."); expect(await save({ kind: "event", config: { event: {} } })).toBe("Choose an event or a page.");
    expect(await save({ kind: "event", config: EVERY, subject: "{{contry}}" })).toMatch(/There is no field \{\{contry\}\}.*\{\{country\}\}/); expect(await save({ kind: "event", config: EVERY, body: "x".repeat(2_001) })).toMatch(/2,000 letters/);
    expect(await save({ kind: "event", config: EVERY, where: [] })).toBe("Choose at least one place."); expect(await save({ kind: "event", config: EVERY, where: ["mail:somebody"] })).toBe("Choose at least one place.");
    expect(await save({ kind: "payment", config: { which: "all", from: "a lot" } })).toBe('"a lot" is not an amount. Write a number such as 100.'); expect(await save({ kind: "traffic", config: {} })).toMatch(/^Choose at least one of the two/);
    expect(await save({ kind: "event", config: { ...EVERY, only: [{ field: "country", op: "is", value: "" }] } })).toBe("Choose a country, or take the condition away."); expect(await save({ kind: "event", config: { ...EVERY, only: [{ field: "country", op: "is", value: "XX" }] } })).toBe("Choose a country from the list.");
    expect(await save({ kind: "event", config: { ...EVERY, only: Array(6).fill({ field: "country", op: "is", value: "SE" }) } })).toBe("5 conditions are the most."); expect(await save({ kind: "event", config: { ...EVERY, only: [{ field: "password", op: "is", value: "x" }] } })).toMatch(/^Choose what the condition looks at/);
    expect(await save({ kind: "event", config: EVERY }, { id: "nonsense" })).toBe("This alert no longer exists."); expect(await save({ kind: "event", config: EVERY }, { id: "10000000-0000-4000-8000-000000000001" })).toBe("This alert no longer exists.");
    // Numbers that leave the workspace need the right to share.
    expect(await save({ kind: "event", config: EVERY, where: ["slack"] }, { share: false })).toMatch(/^Only people can be chosen here/); expect(await sql("select 1 from frondsight.alert_rules")).toEqual([]);
  });
  it("reads an amount the way somebody writes it, and asks where it could be two", async () => {
    // "1,000" was one, so an alert for large payments told of every payment.
    for (const [text, n] of [["1000", 1000], ["1,000", 1000], ["1,234.50", 1234.5], ["1.234,50", 1234.5], ["1 234,50", 1234.5], ["1\u00a0234", 1234], ["1\u202f234", 1234], ["12'500", 12500], ["1.234.567", 1234567], ["1,234,567.89", 1234567.89], ["1,50", 1.5], ["1.5", 1.5], ["0,125", .125], ["0.125", .125], ["1000.125", 1000.125], [" 7 ", 7], ["-3,5", -3.5], ["999 999 999 999", 999999999999], [1.234, 1.234], [.1 + .2, .3]] as const) expect(numberIn(text), String(text)).toBe(n);
    for (const text of ["", " ", "a lot", "1.000", "12.500", "-1.000", "1,00,000", "1,234,5", "1.234.5", "1e3", "0x10", "EUR 5", "5 €", "--5", "1 2", "Infinity", "٣", "1234567890123", null, undefined, true, {}, [5], NaN, Infinity, 1e12]) expect(numberIn(text), String(text)).toBeNaN();
    expect(wrongNumber("1.000", true)).toBe('"1.000" can mean two numbers. Write 1000 or 1.0000.'); expect(wrongNumber("-5", true)).toBe('"-5" is not an amount. Write a number such as 100.'); expect(wrongNumber("-5")).toBeUndefined(); expect(wrongNumber("1,000", true)).toBeUndefined();
    const { site } = await shop(), from = async (from: unknown) => (await getRule("s1", await saveRule(site, { kind: "payment", config: { which: "all", from } })))!, only = async (one: object) => ((await getRule("s1", await saveRule(site, { kind: "event", config: { ...EVERY, only: [one] } })))!.config as unknown as typeof EVERY).only[0];
    expect(await from("1,000")).toMatchObject({ name: "Every payment from EUR 1,000", config: { from: 1000 } }); expect(await from(0)).toMatchObject({ name: "Every payment", config: { from: null } }); expect(await wrong(() => from("1.000"))).toBe('"1.000" can mean two numbers. Write 1000 or 1.0000.'); expect(await wrong(() => from(-1))).toBe("-1 is not an amount. Write a number such as 100."); expect(await wrong(() => from({ least: 5 }))).toBe('{"least":5} is not an amount. Write a number such as 100.');
    expect(await only({ field: "amount", op: "at_least", value: "2,500" })).toEqual({ field: "amount", op: "at_least", value: "2500" }); expect(await only({ field: "property:change", op: "at_least", value: "-3" })).toMatchObject({ value: "-3" }); expect(await wrong(() => only({ field: "amount", op: "is", value: "" }))).toBe("Write an amount, or take the condition away.");
    // What was saved can be saved again as it stands there.
    const kept = await only({ field: "property:score", op: "at_least", value: 1.234 }); expect(kept).toMatchObject({ value: "1.2340" }); expect(await only(kept)).toEqual(kept);
  });
  it("counts in the preview what can be read already, and begins an amount with the least", () => {
    const amount = { field: "amount", op: "at_least" } as const, plan = { field: "plan", op: "is", value: "pro" } as const;
    expect(finished({ which: "all", from: "1,000", only: [{ ...amount, value: "2,500" }, { ...amount, value: "2.500" }, { ...amount, value: "" }, { ...plan, value: " " }, plan] })).toEqual({ which: "all", from: "1,000", only: [{ ...amount, value: "2,500" }, plan] }); expect(finished({ from: "1.000" }).from).toBeNull(); expect(finished({ from: "-" }).from).toBeNull();
    expect(changed({ field: "country", op: "is", value: "SE" }, "amount", "is")).toEqual({ ...amount, value: "" }); expect(changed({ ...amount, value: "5" }, "amount", "is")).toEqual({ field: "amount", op: "is", value: "5" }); expect(changed({ ...amount, value: "5" }, "property:seats", "at_least")).toEqual({ field: "property:seats", op: "is", value: "" });
    expect(changed({ field: "country", op: "is_not", value: "SE" }, "source", "is_not")).toEqual({ field: "source", op: "is_not", value: "" }); expect(changed({ field: "source", op: "contains", value: "news" }, "country", "contains")).toEqual({ field: "country", op: "is", value: "" }); expect(changed(plan, "plan", "contains")).toEqual({ ...plan, op: "contains" });
  });
  it("stores no sign that Postgres refuses or nobody sees, and is named by what it is about", async () => {
    const { site } = await shop(), id = await saveRule(site, { kind: "event", config: { event: { event: "sign\u0000up" }, only: [{ field: "property:pl\u0000an", op: "is", value: `${"x".repeat(199)}😀` }, { field: "source", op: "is", value: "goo\u202egle" }] } });
    expect(await getRule("s1", id)).toMatchObject({ name: "Signup", awaits: ["signup"], config: { event: { event: "signup" }, only: [{ field: "property:plan", value: "x".repeat(199) }, { value: "google" }] } });
    expect((await getRule("s1", await saveRule(site, { name: `Al\u0000l ${"x".repeat(95)}😀`, kind: "event", config: EVERY })))!.name).toBe(`All ${"x".repeat(95)}`); expect((await getRule("s1", await saveRule(site, { name: { a: 1 }, kind: "event", config: EVERY })))!.name).toBe("Signup");
    for (const event of [["signup"], { a: 1 }, 7, "\u0000", "\u200b"]) expect(await wrong(() => saveRule(site, { kind: "event", config: { event: { event } } })), JSON.stringify(event)).toBe("Choose an event or a page.");
  });
  it("changes only what belongs to the site", async () => {
    const { site } = await shop(), other = await makeSite("s2"), id = await saveRule(site, { kind: "event", config: EVERY });
    expect(await wrong(() => saveRule(other, { name: "Taken", kind: "event", config: EVERY }, { id }))).toBe("This alert no longer exists."); expect(await wrong(() => switchRule("s2", id, false))).toBe("This alert no longer exists."); await removeRule("s2", id);
    expect(await getRule("s1", id)).toMatchObject({ name: "Signup", enabled: true }); expect(await getRule("s2", id)).toBeUndefined();
  });
  it("starts afresh when it is switched on, or is about something else", async () => {
    const { slack } = await shop(), id = await saveRule(await fresh(), { kind: "event", config: EVERY }); await older(); await switchRule("s1", id, false); await happen({ event: "signup", accountId: "while_off" }); await go(); expect(slack.seen).toEqual([]);
    await switchRule("s1", id, true); await go(); expect(slack.seen).toEqual([]); const made = async () => (await sql<{ at: Date }>("select created_at as at from frondsight.alert_rules"))[0].at.getTime();
    // Switching on what is on already changes nothing, and neither do other words.
    await older(); const before = await made(); await switchRule("s1", id, true); await saveRule(await fresh(), { name: "New name", kind: "event", config: EVERY, subject: "Hi" }, { id }); expect(await made()).toBe(before);
    await saveRule(await fresh(), { kind: "event", config: { ...EVERY, event: { event: "other" } } }, { id }); expect(await made()).toBeGreaterThan(before);
  });
  it("drops what still waits when it is switched off or deleted, and keeps what was sent", async () => {
    const { slack } = await shop(), id = await saveRule(await fresh(), { kind: "event", config: EVERY }); await older(); await happen({ event: "signup", accountId: "a" }); await go(); await happen({ event: "signup", accountId: "b" }); await go(); expect(slack.seen).toHaveLength(1);
    await switchRule("s1", id, false); const [waited] = await sql("select try_at, last_error, delivered_at from frondsight.sent order by id desc limit 1"); expect(waited).toEqual({ try_at: null, delivered_at: null, last_error: "The alert was switched off before this could be sent." });
    await removeRule("s1", id); const { rows } = await listSent(await fresh()); expect(rows.map(row => [row.rule, row.places[0].state])).toEqual([[{ id: null, name: "Signup" }, "failed"], [{ id: null, name: "Signup" }, "sent"]]);
  });
  it("has room for so many on a service, and for as many as somebody likes on an install of one's own", async () => {
    off = hostedOn({ SMTP_URL: box.url }); const site = await makeSite("s1", { workspace_id: await workspaceIn("trial") }); for (let n = 0; n < 20; n++) await saveRule(site, { kind: "event", config: EVERY });
    expect(await wrong(() => saveRule(site, { kind: "event", config: EVERY }))).toMatch(/20 alerts/); off(); off = () => {}; await saveRule(await fresh(), { kind: "event", config: EVERY });
  });
});

describe("the preview", () => {
  const look = async (rule: { kind: string; config: object }, words = {}, site?: Site) => previewRule(site ?? await fresh(), parseRule(rule), words);
  it("counts what would have been sent, and shows the message with what really happened last", async () => {
    await shop(); await happen(...[1, 2, 3].map(n => ({ event: "signup", accountId: `a${n}`, timestamp: ago(60 * n).toISOString() })), { event: "signup", accountId: "b", timestamp: ago(60).toISOString() }, { event: "signup", accountId: "ancient", timestamp: ago(60 * 24 * 40).toISOString() });
    const seen = await look({ kind: "event", config: EVERY }, { subject: "Hello {{account}}", body: "" }); expect(seen.often).toEqual({ times: 4, messages: 4 }); expect(seen.message).toMatchObject({ subject: "Hello b", link: "Open it in FrondSight" }); expect(seen.message!.from).toMatch(/^With what happened (today|yesterday) at \d\d:\d\d\.$/); expect(seen.problems).toBeUndefined();
    // Our own words are those that went out an hour ago, and not those of a message that comes too late.
    expect((await look({ kind: "event", config: EVERY })).message).toMatchObject({ subject: "Signup: b", body: [] });
    // Nobody is told of this, and it is no message.
    expect(await sql("select 1 from frondsight.sent")).toEqual([]);
  });
  it("makes up an example that meets the conditions when nothing has happened yet, and fills every field", async () => {
    await shop(); const seen = await look({ kind: "event", config: { ...EVERY, only: [{ field: "country", op: "is", value: "NO" }, { field: "property:seats", op: "at_least", value: "10" }] } }, { subject: "{{event}} in {{country}}", body: "{{property:seats}} {{property:team}} {{campaign}} {{plan}}" });
    expect(seen.often).toEqual({ times: 0, messages: 0 }); expect(seen.message!.subject).toBe("Signup in Norway"); expect(seen.message!.body.map(part => part.text).join("")).toBe("10 [team] spring-sale Growth"); expect(seen.message!.from).toBe("With a made-up example, because nothing like it has happened here in the last 90 days.");
  });
  it.each([["paid", "Paid: EUR 49 from acct_1024"], ["renewed", "Renewed: EUR 49 from acct_1024"], ["refunded", "Refunded: EUR 49 to acct_1024"], ["trial_converted", "Trial went on to pay: acct_1024"], ["signup", "Signup: acct_1024"]])("makes up an amount for a word that is about one: %s", async (event, subject) => {
    await shop(); expect((await look({ kind: "event", config: { event: { event } } })).message!.subject).toBe(subject);
  });
  it("names what is wrong with the words, and shows ours in their place", async () => {
    await shop(); const seen = await look({ kind: "payment", config: { which: "all" } }, { subject: "{{amont}}", body: "{{country}}" }); expect(seen.problems).toEqual({ subject: expect.stringContaining("{{amont}}") }); expect(seen.message!.subject).toMatch(/EUR 49 from acct_1024$/);
  });
  it("only counts what single visitors do where nobody may look at them", async () => {
    const { site } = await shop({ single_visits: false }), half = Math.floor(Date.now() / 3_600_000) * 3_600_000 - 1_800_000;
    for (let n = 0; n < 9; n++) await insert("events", { site_id: "s1", ts: new Date(half + n * 1_000), name: "signup", source: "browser", visitor_id: `v${n}` });
    const seen = await look({ kind: "event", config: EVERY }, {}, site); expect(seen.often).toEqual({ times: 9, messages: 1 }); expect(JSON.stringify(seen)).not.toMatch(/visits\//); expect((await formOf(site, "admin")).visits).toBe(false);
  });
  it("counts accounts that match, and shows the traffic of the last hour", async () => {
    await shop(); await insert("accounts", { site_id: "s1", id: "slow", created_at: inDays(-5), first_seen_at: inDays(-5), last_seen_at: inDays(-5) });
    expect(await look({ kind: "stuck", config: { after: "created", until: { event: "done" }, hours: 24 } })).toMatchObject({ accounts: 1, message: { subject: 'Stuck before "Done": 1 account', from: "With an account that matches now.", lines: [expect.stringMatching(/^slow, since /)] } });
    expect(await look({ kind: "quiet", config: { event: { event: "done" }, days: 7 } })).toMatchObject({ accounts: 0, message: { from: "With a made-up example, because no account matches now." } });
    expect(await look({ kind: "traffic", config: { jump: true } })).toMatchObject({ traffic: { hour: 0, usual: null }, message: { subject: "412 visitors in the last hour, usually 30" } });
    // One that is only about silence shows no jump, which it never sends.
    const { subject, body } = (await look({ kind: "traffic", config: { stop: true } })).message!; expect(subject).toMatch(/^Nobody has come since (\d+ \w+(,| at) )?\d\d:\d\d$/); expect(body.map(part => part.text).join("")).toMatch(/^At this time there are usually 30 visitors in two hours\./);
  });
  it("shows the words of whatever another part notices, and one's own in their place", async () => {
    await shop(); const text = (body: { text: string }[]) => body.map(part => part.text).join("");
    for (const kind of ["traffic", "likely", "broken"] as const) {
      const ours = (await look({ kind, config: { jump: true } })).message!, { subject, body } = wordsFor(kind, true); expect(ours, kind).toMatchObject({ subject: expect.stringMatching(/\S/), from: expect.stringMatching(/^With a made-up example/) });
      // What the form begins with says the same as ours do.
      expect(fieldsFor(kind, true).length).toBeGreaterThan(3); expect((await look({ kind, config: { jump: true } }, { subject, body })).message).toEqual(ours);
      const own = (await look({ kind, config: { jump: true } }, { subject: "Look: {{event}}", body: "{{time}}, {{site}}" })).message!; expect(own.subject).toMatch(/^Look: \S/); expect(text(own.body)).toMatch(/^\d+ \w+, \d\d:\d\d, Shop$/);
      expect((await look({ kind, config: { jump: true } }, { subject: "{{nothing}}" })).problems).toEqual({ subject: expect.stringMatching(/There is no field/) });
    }
  });
});

describe("a test", () => {
  it("goes to the places that are chosen, says so, and is no message in the list", async () => {
    const { slack, site } = await shop(), jo = await makeMember("jo@example.com", "admin", site.workspace_id);
    expect(await testRule(site, { kind: "event", config: EVERY, where: ["slack", `mail:${jo.id}`] })).toEqual([{ name: "Slack", ok: true }, { name: "jo@example.com", ok: true }]);
    expect(slack.seen[0].text).toMatch(/^Test: Signup: acct_1024\n/); expect(box.letters[0].headers.subject).toBe("Test: Signup: acct_1024"); expect(await sql("select 1 from frondsight.sent")).toEqual([]); expect(await sql("select 1 from frondsight.alert_rules")).toEqual([]);
  });
  it("names the place that did not take it, and why", async () => {
    const { slack, site } = await shop(); slack.answer = response => { response.writeHead(404).end("no_service"); }; const [one] = await testRule(site, { kind: "event", config: EVERY }); expect(one).toMatchObject({ name: "Slack", ok: false }); expect(one.why).toMatch(/Slack/);
    await sql("update frondsight.sites set slack_webhook_enc = null"); expect(await wrong(async () => testRule(await fresh(), { kind: "event", config: EVERY }))).toBe("No place is set up under Settings, Notifications.");
  });
  it("cannot be used to write to somebody without end", async () => {
    const { site } = await shop(), said = new Set<string>(); for (let n = 0; n < 40; n++) said.add(await wrong(() => testRule(site, { kind: "traffic", config: { jump: true } }))); expect([...said]).toEqual(["it worked", "That was a lot of tests. Wait a minute, then try again."]);
  });
});

describe("the form", () => {
  it("offers what is known: sources by their names, countries and plans", async () => {
    const { site } = await shop(), visit = (over: object) => insert("sessions", { id: crypto.randomUUID(), site_id: "s1", visitor_id: "v", started_at: ago(60), last_at: ago(60), entry_path: "/", exit_path: "/", channel: "Referral", ...over });
    await visit({ referrer_host: "t.co", country: "SE" }); await visit({ referrer_host: "x.com", country: "SE" }); await visit({ utm_source: "newsletter", country: "NO" }); await visit({ channel: "Direct" }); await visit({ referrer_host: "old.example.com", started_at: inDays(-40) }); await insert("subscriptions", { site_id: "s1", id: "s", source: "server", account_id: "a", plan: "Pro", status: "active", currency: "EUR", monthly: 10, started_at: ago(5) });
    const { country, source, plan } = await choicesFor(site.id); expect(country).toEqual([{ value: "SE", label: "Sweden", count: 2 }, { value: "NO", label: "Norway", count: 1 }]); expect(plan).toEqual([{ value: "Pro", label: "Pro", count: 1 }]); expect(source.map(one => [one.label, one.count])).toContainEqual(["X", 2]); expect(source.map(one => one.label)).not.toContain("old.example.com");
  });
  it("offers no kind that nothing here could notice, and says what is missing for the others", async () => {
    const { site } = await shop(), form = await formOf(site, "viewer"); expect(form.kinds).toEqual(["event", "payment", "trial", "traffic", "stuck", "quiet", "shield", "broken"]); expect(form).toMatchObject({ paid: false, plans: false, share: false, currency: "EUR" }); expect((await formOf(site, "admin", "likely")).kinds).toContain("likely");
    await insert("payment_connections", { site_id: "s1", provider: "polar", key_enc: "x", key_end: "1234" }).catch(() => insert("stripe_connections", { site_id: "s1", key_enc: "x", key_end: "1234" })); expect(await formOf(site, "admin")).toMatchObject({ paid: true, plans: true, share: true });
  });
  it("begins with what a link carries, and with nothing that could not be saved", async () => {
    const { site } = await shop(), form = await formOf(site, "admin"), draft = (given: unknown) => readDraft({ draft: typeof given === "string" ? given : JSON.stringify(given) }, form);
    expect(draft({ kind: "event", config: EVERY, text: "Hi {{account}}", where: ["slack", "hook:foreign"] })).toEqual({ draft: { name: "", kind: "event", config: EVERY, subject: "", body: "Hi {{account}}", where: ["slack"] } });
    expect(draft("{")).toMatchObject({ draft: { kind: "event" }, problem: "The link is not complete." }); expect(draft({ kind: "likely" })).toMatchObject({ problem: "Nothing on this site could notice that yet." }); expect(draft("null").problem).toBe("Choose what the alert is about."); expect(draft({ kind: "event", config: EVERY, subject: "{{nothing}}" }).problem).toMatch(/There is no field/);
    expect(readDraft({ kind: "payment" }, form).draft).toMatchObject({ kind: "payment", config: { which: "all" } }); expect(readDraft({ kind: "nonsense" }, form).draft.kind).toBe("event");
  });
  it("calls an alert after what it is about, and begins one's own words with fields that this site knows", () => {
    expect(nameFor("event", EVERY, { titles: { signup: "Signed up" } })).toBe("Signed up"); expect(nameFor("payment", { which: "first", from: "100" }, { currency: "EUR" })).toBe("First payments only from EUR 100"); expect(nameFor("traffic", { jump: true })).toBe("Traffic jumps"); expect(nameFor("stuck", { until: { page: "/done" } })).toBe('Stuck before "Viewed /done"'); expect(nameFor("quiet", {})).toBe("Gone quiet");
    for (const kind of ["event", "payment", "trial"] as const) for (const visits of [true, false]) for (const named of [true, false]) { const { subject, body } = wordsFor(kind, visits, named); expect(subject).toBeTruthy(); expect(body).toBeTruthy(); if (!visits) expect(body).not.toMatch(/source|country/); }
  });
});

describe("the list of what was sent", () => {
  const message = (key: string, place: string, over: Record<string, unknown> = {}) => insert("sent", { site_id: "s1", kind: "event", rule: "Signup", key, place, at: ago(30), delivered_at: ago(29), try_at: null, attempts: 1, about: JSON.stringify({ type: "alert.event", path: "/s1/accounts/a", account: "a", words: { subject: `Signup: ${key}`, body: "Hello", ready: true } }), ...over });
  const heads = async (asked: Asked) => (await listSent(await fresh(), asked)).rows.map(row => row.words?.subject ?? row.key);
  it("has one line for each message, with every place and what became of it there", async () => {
    const { site } = await shop(), jo = await makeMember("jo@example.com", "admin", site.workspace_id); await message("one", "slack"); await message("one", `mail:${jo.id}`, { delivered_at: null, last_error: "The mail server said no." }); await message("one", "mail:10000000-0000-4000-8000-000000000009"); await message("hidden", "raised"); await message("two", "slack", { at: ago(10), delivered_at: null, try_at: inDays(1) });
    await insert("sent", { site_id: (await makeSite("s2")).id, kind: "event", key: "foreign", place: "slack", at: ago(1), about: "{}" }); const { rows, total } = await listSent(await fresh()); expect(total).toBe(2);
    expect(rows.map(row => [row.words!.subject, row.places.map(place => [place.name, place.state, place.why, place.again])])).toEqual([["Signup: two", [["Slack", "waiting", null, true]]], ["Signup: one", [["Slack", "sent", null, true], ["jo@example.com", "failed", "The mail server said no.", true], ["Somebody who is not here any more", "sent", null, false]]]]);
    // Why it did not arrive names only those who may open the site now. That a mail server writes the address into its answer does not change it.
    const why = async (last_error: string) => { await sql("update frondsight.sent set last_error = $1 where delivered_at is null and place <> 'slack'", [last_error]); return (await listSent(await fresh())).rows[1].places[1].why; };
    for (const said of ["jo@example.com stopped alerts.", "Email: 550 5.1.1 <jo@example.com>: unknown"]) expect(await why(said)).toBe(said);
    expect(await why("kim@example.com stopped alerts.")).toBe("This address stopped alerts."); expect(await why('Email: 550 5.1.1 <joanna.jo@example.com>, "x@y.z": unknown')).toBe('Email: 550 5.1.1 <this address>, "this address": unknown');
    // Whoever only reads learns that it went, and neither to whom nor why not.
    const seen = JSON.stringify(sentRows(site, "viewer", rows)); expect(seen).not.toMatch(/jo@|mail server/); expect(seen).toContain('"Mail"'); expect(JSON.stringify(sentRows(site, "admin", rows))).toContain("jo@example.com");
    // Which chat it was is no secret, as long as that one is there.
    const { id: chat } = await insert("hooks", { site_id: "s1", name: "The room of jo@example.com", url_enc: encrypt(chats.discord().url), secret_enc: encrypt("x") }); await message("three", `hook:${chat}`, { at: ago(1) }); await message("three", "hook:10000000-0000-4000-8000-000000000008", { at: ago(1) });
    const [three] = (await listSent(await fresh())).rows; expect(sentRows(site, "viewer", [three])[0].places.map(place => place.name)).toEqual(["Discord", "Web address"]); expect(sentRows(site, "admin", [three])[0].places.map(place => place.name)).toEqual(["The room of jo@example.com", "A web address that was removed"]);
  });
  it("shows what somebody asks for, page by page", async () => {
    const { site } = await shop(), id = await saveRule(site, { kind: "event", config: EVERY }); await message("a", "slack", { rule_id: id, at: ago(9) }); await message("b", "slack", { at: ago(8), delivered_at: null, last_error: "No" }); await message("c", "slack", { kind: "weekly", at: ago(7) }); await message(`${id}:held:1`, "slack", { at: ago(6) }); await message("d", "slack", { at: ago(6), delivered_at: null, try_at: inDays(1) });
    expect(await heads({})).toEqual(["Signup: d", `Signup: ${id}:held:1`, "Signup: c", "Signup: b", "Signup: a"]); expect(await heads(askedOf({ rule: id }))).toEqual(["Signup: a"]); expect(await heads(askedOf({ rule: "summaries" }))).toEqual(["Signup: c"]); expect(await heads(askedOf({ result: "failed" }))).toEqual(["Signup: b"]); expect(await heads(askedOf({ result: "waiting" }))).toEqual(["Signup: d"]); expect(await heads(askedOf({ result: "held" }))).toEqual([`Signup: ${id}:held:1`]);
    expect(askedOf({ rule: "nonsense", result: "constructor" })).toEqual({ rule: null, summaries: false, result: null }); expect(await heads({ from: ago(7.5), to: ago(6.5) })).toEqual(["Signup: c"]);
    // Whoever reads on begins after the last one that they have.
    const pages: string[] = []; for (let after: number | undefined; ;) { const { rows } = await listSent(await fresh(), { limit: 2, after }); if (!rows.length) break; pages.push(...rows.map(row => row.key)); after = lastOf(rows); } expect(pages).toEqual(["d", `${id}:held:1`, "c", "b", "a"]);
    expect((await tallies("s1")).get(id)).toMatchObject({ sent: 1 });
  });
  it("sends one again to one place, or to those that are set up now", async () => {
    const { site, slack } = await shop(), lost = await message("one", "slack", { delivered_at: null, last_error: "No" }); expect(await sendAgain(site, lost.id)).toEqual({ ok: true }); expect(slack.seen[0].text).toMatch(/^Signup: one\n/); expect((await listSent(site)).rows[0].places[0]).toMatchObject({ state: "sent", why: null });
    slack.answer = response => { response.writeHead(500).end(); }; expect(await sendAgain(site, lost.id)).toMatchObject({ ok: false, why: expect.stringMatching(/Slack/) });
    delete slack.answer; const nowhere = await message("two", "none", { delivered_at: null, last_error: "No place is set up." }); expect(await sendAgain(site, nowhere.id)).toEqual({ ok: true }); expect((await sql("select place from frondsight.sent where key = 'two'"))).toEqual([{ place: "slack" }]);
  });
  it("sends nothing of another site, nothing without words, and nothing twice at once", async () => {
    const { slack } = await shop(), other = await makeSite("s2"), one = await message("one", "slack"), gone = await message("old", "slack", { about: null }), said = "This message cannot be sent again. Its words are kept for 30 days.";
    expect(await wrong(() => sendAgain(other, one.id))).toBe(said); expect(await wrong(async () => sendAgain(await fresh(), gone.id))).toBe(said); for (const id of ["x", 0, -1, 1.5, null, 1e99]) expect(await wrong(async () => sendAgain(await fresh(), id))).toBe(said); expect(slack.seen).toEqual([]);
    slack.answer = response => { setTimeout(() => response.writeHead(200).end("ok"), 200); }; const site = await fresh();
    // Whether it had arrived, or had failed and waits for its next try: two who ask at once get one message. The second asks a little later, when nothing is locked any more.
    for (const { id } of [one, await message("late", "slack", { delivered_at: null, last_error: "No", attempts: 1, try_at: inDays(1) })]) {
      const before = slack.came.length, first = wrong(() => sendAgain(site, id)); await new Promise(resolve => setTimeout(resolve, 80));
      expect(await wrong(() => sendAgain(site, id))).toBe("This message is being sent right now. Load the page again in a moment."); expect(await first).toBe("it worked"); expect(slack.came).toHaveLength(before + 1);
    }
  });
  it("goes to nobody who may no longer see the site", async () => {
    const { site } = await shop(), jo = await makeMember("jo@example.com", "viewer", site.workspace_id), mine = await message("one", `mail:${jo.id}`); await sql("delete from frondsight.workspace_members"); expect(await wrong(async () => sendAgain(await fresh(), mine.id).then(({ why }) => { throw new Error(why); }))).toMatch(/./); expect(box.letters).toEqual([]);
  });
  it("cannot be used to write to somebody without end", async () => {
    const { site } = await shop(), one = await message("one", "slack"); vi.spyOn(limits.connect, "allow").mockReturnValueOnce(false); expect(await wrong(() => sendAgain(site, one.id))).toBe("That was a lot at once. Wait a minute, then try again.");
  });
});
