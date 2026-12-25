import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/api/v1/changes/[name]/route.ts";
import { GET } from "../app/api/v1/reports/[name]/route.ts";
import { sendDue } from "../lib/alerts/due.ts";
import { formOf, readDraft } from "../lib/alerts/form.ts";
import { tellWhatHappened } from "../lib/alerts/happen.ts";
import { getRule, listRules } from "../lib/alerts/rules.ts";
import { saveRule } from "../lib/alerts/save.ts";
import { createKey } from "../lib/auth/keys.ts";
import { encrypt } from "../lib/core/secret.ts";
import { forgetSite, siteById, type Site } from "../lib/core/sites.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { everyChange } from "../lib/reports/all.ts";
import { changes } from "../lib/reports/changes.ts";
import { reports } from "../lib/reports/registry.ts";
import { forgetStanding } from "../lib/workspace/standing.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { openMailbox } from "./mailbox.ts";

/* Alerts over HTTP: read with a read key, changed with the key of a server. An assistant only writes one down for somebody else to save. */

const EVERY = { event: { event: "signup" }, once: false, only: [] }, CHANNEL = "https://hooks.slack.com/services/T0/B0/x";
let site: Site, ann: { id: string }, box: Awaited<ReturnType<typeof openMailbox>>, off = () => {};
beforeEach(async () => {
  await reset(); (globalThis as Record<string, unknown>).__frondsightLines = undefined; box = await openMailbox(); vi.stubEnv("PUBLIC_URL", "https://stats.example.com"); vi.stubEnv("SMTP_URL", box.url); vi.stubEnv("MAIL_FROM", "stats@example.com");
  site = await makeSite("s1", { name: "Shop", currency: "EUR", timezone: "Europe/Stockholm", alert_emails: ["ann@example.com"] }); ann = await makeMember("ann@example.com", "admin", site.workspace_id);
});
afterEach(async () => { off(); off = () => {}; vi.unstubAllEnvs(); await box.close(); });
afterAll(stop);

const fresh = async (id = "s1") => { forgetSite(id); return (await siteById(id, true))!; };
const read = async (name: string, query: Record<string, string> = {}, id = "s1") => { const answer = await GET(new Request(`http://localhost/api/v1/reports/${name}?${new URLSearchParams(query)}`, { headers: { authorization: `Bearer ${await createKey(id, "Reader", "read")}` } }), { params: Promise.resolve({ name }) }); return { status: answer.status, body: await answer.json() as any }; };
/** What a script sends, and with which key. */
const send = async (name: string, body: unknown, key?: string | null) => {
  const bearer = key === undefined ? await createKey("s1", "Server", "write") : key;
  const answer = await POST(new Request(`http://localhost/api/v1/changes/${name}`, { method: "POST", headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, body: typeof body === "string" ? body : JSON.stringify(body) }), { params: Promise.resolve({ name }) });
  return { status: answer.status, body: await answer.json() as any };
};
const names = async () => (await listRules("s1")).map(rule => rule.name), draftIn = (open: string) => new URL(open).searchParams.get("draft")!;

describe("reading alerts", () => {
  it("says what each is about for people and for programs, where it goes, and how often it came", async () => {
    await sql("update frondsight.sites set slack_webhook_enc = $1 where id = 's1'", [encrypt(CHANNEL)]); await insert("hooks", { site_id: "s1", name: "Robot", url_enc: encrypt("https://robot.example.com/in?key=hidden"), secret_enc: encrypt("hidden") }); const [{ id: hook }] = await sql("select id from frondsight.hooks");
    const id = await saveRule(await fresh(), { name: "Signups", kind: "event", config: EVERY, subject: "{{account}} is here", where: ["slack", `mail:${ann.id}`, `hook:${hook}`] }); await sql("update frondsight.alert_rules set created_at = now() - interval '1 hour'");
    await saveRule(await fresh(), { name: "Gone quiet", kind: "quiet", config: { event: "any", days: 7 } });
    const row = { site_id: "s1", rule_id: id, kind: "event", at: new Date(Date.now() - 60_000), delivered_at: new Date() }; await insert("sent", { ...row, key: "a", place: "slack" }); await insert("sent", { ...row, key: "a", place: `mail:${ann.id}` }); await insert("sent", { ...row, key: "b", place: "slack", delivered_at: null });
    const { status, body } = await read("get_alerts"); expect(status).toBe(200);
    expect(body).toEqual([
      { id, name: "Signups", enabled: true, kind: "event", rule: expect.any(String), conditions: EVERY, subject: "{{account}} is here", text: null, sent30: 1, lastSent: expect.any(String), open: `https://stats.example.com/s1/alerts/${id}`, where: [{ place: "slack", kind: "slack" }, { place: `mail:${ann.id}`, kind: "mail" }, { place: `hook:${hook}`, kind: "hook", name: "Robot" }] },
      expect.objectContaining({ name: "Gone quiet", kind: "quiet", conditions: { event: "any", days: 7 }, where: null, sent30: 0, lastSent: null, matching: 0, accounts: [] }),
    ]);
    // Neither the address of a colleague nor that of a program is in there.
    expect(JSON.stringify(body)).not.toMatch(/ann@|hidden|hooks\.slack/);
  });
  it("lists what was sent with its words, page by page, and why something did not arrive", async () => {
    const id = await saveRule(await fresh(), { name: "Signups", kind: "event", config: EVERY }); await sql("update frondsight.alert_rules set created_at = now() - interval '1 hour'"); box.refuse = address => address === "ann@example.com";
    for (const accountId of ["acct_1", "acct_2", "acct_3"]) { await recordServerEvents(await fresh(), [{ event: "signup", accountId, timestamp: new Date().toISOString() }] as never); await tellWhatHappened(); await sendDue(async () => {}); await sql("update frondsight.sent set at = at - interval '2 minutes'"); }
    await insert("sent", { site_id: "s1", kind: "weekly", key: "weekly:1", place: "none", at: new Date(Date.now() - 86_400_000), try_at: null, last_error: "No place is set up." });
    const { body } = await read("get_sent_messages", { limit: "2" }); expect(body.messages.map((message: any) => message.account_id)).toEqual(["acct_3", "acct_2"]);
    expect(body.messages[0]).toEqual({ id: expect.any(Number), at: expect.any(String), kind: "event", alert: { id, name: "Signups" }, events: 1, account_id: "acct_3", subject: expect.stringContaining("acct_3"), text: expect.any(String), lines: expect.any(Array), places: [{ kind: "mail", state: expect.stringMatching(/^(failed|waiting)$/), at: body.messages[0].places[0].at, why: expect.any(String) }] });
    expect(JSON.stringify(body)).not.toContain("ann@"); expect(body.next).toBe(body.messages[1].id);
    const rest = (await read("get_sent_messages", { limit: "2", after: String(body.next) })).body; expect(rest.messages.map((message: any) => [message.kind, message.account_id])).toEqual([["event", "acct_1"], ["weekly", null]]); expect(rest.next).toBeNull();
    expect(rest.messages[1]).toMatchObject({ about: "Summary of the week", alert: null, subject: null, text: null, lines: null, places: [{ kind: "none", state: "failed", why: "No place is set up." }] });
    expect((await read("get_sent_messages", { rule: "summaries" })).body.messages).toHaveLength(1); expect((await read("get_sent_messages", { rule: id })).body.messages).toHaveLength(3); expect((await read("get_sent_messages", { result: "sent" })).body.messages).toEqual([]);
  });
  it("goes by the days of the site, and refuses what it does not understand", async () => {
    // Half past eleven at night in Stockholm on the first of December.
    await insert("sent", { site_id: "s1", kind: "weekly", key: "k", place: "slack", at: new Date("2026-12-01T22:30:00Z"), delivered_at: new Date("2026-12-01T22:31:00Z") }); const many = async (query: Record<string, string>) => (await read("get_sent_messages", query)).body.messages.length;
    expect([await many({ from: "2026-12-01", to: "2026-12-01" }), await many({ from: "2026-12-02" }), await many({ to: "2026-11-30" }), await many({ to: "2026-12-01" })]).toEqual([1, 0, 0, 1]);
    for (const [query, why] of [[{ from: "2026-02-31" }, "from must be a day written as YYYY-MM-DD."], [{ to: "yesterday" }, "to must be a day written as YYYY-MM-DD."], [{ result: "lost" }, "result must be one of sent, waiting, failed, held."], [{ rule: "Signups" }, 'rule must be the id of an alert, or "summaries".'], [{ after: "x" }, "after must be what an answer gave as next."]] as const) expect(await read("get_sent_messages", query)).toEqual({ status: 400, body: expect.objectContaining({ error: why }) });
  });
  it("shows nothing of another site", async () => {
    const other = await makeSite("s2", { workspace_id: site.workspace_id }), id = await saveRule(other, { name: "Theirs", kind: "event", config: EVERY }); await insert("sent", { site_id: "s2", rule_id: id, kind: "event", key: "x", place: "slack", delivered_at: new Date() }); const [{ id: sent }] = await sql("select id from frondsight.sent");
    expect((await read("get_alerts")).body).toEqual([]); for (const query of [{}, { rule: id }, { after: String(Number(sent) + 1) }] as Record<string, string>[]) expect((await read("get_sent_messages", query)).body).toEqual({ messages: [], next: null });
  });
});

describe("an alert that an assistant writes", () => {
  it("is shown with what it would have sent, and saved by nobody", async () => {
    await recordServerEvents(site, [{ event: "signup", accountId: "acct_7", timestamp: new Date(Date.now() - 3_600_000).toISOString() }] as never);
    const { status, body } = await read("draft_alert", { kind: "event", conditions: JSON.stringify({ event: { event: "signup" } }), subject: "{{account}} signed up" });
    expect(status).toBe(200); expect(body).toMatchObject({ name: "Signup", last30Days: { times: 1, messages: 1 }, message: { subject: "acct_7 signed up", madeWith: expect.stringContaining("With what happened") } }); expect(await names()).toEqual([]);
    // Whoever opens the address finds all of it in the form.
    const form = await formOf(await fresh(), "admin"); expect(readDraft({ draft: draftIn(body.open) }, form)).toEqual({ draft: { name: "Signup", kind: "event", config: EVERY, subject: "{{account}} signed up", body: "", where: null } }); expect(body.open).toMatch(/^https:\/\/stats\.example\.com\/s1\/alerts\/new\?draft=/); expect(body).not.toHaveProperty("leftOut");
  });
  it("needs no more than what goes without saying", async () => {
    for (const [args, name] of [[{ kind: "payment" }, "Every payment"], [{ kind: "traffic" }, expect.any(String)], [{ kind: "broken" }, expect.any(String)], [{ kind: "payment", conditions: '{"from":100}' }, expect.any(String)], [{ kind: "stuck", conditions: '{"until":{"event":"done"},"hours":24}' }, expect.any(String)], [{ kind: "quiet", conditions: '{"days":14}' }, expect.any(String)]] as const) {
      const { status, body } = await read("draft_alert", args); expect([status, body.name]).toEqual([200, name]); expect(readDraft({ draft: draftIn(body.open) }, await formOf(site, "admin")).problem).toBeUndefined();
    }
  });
  it("says what is wrong with it", async () => {
    const why = async (args: Record<string, string>) => { const { status, body } = await read("draft_alert", args); expect(status).toBe(400); return body.error; };
    expect(await why({})).toMatch(/^kind is missing\. It is one of event, .*payment/); expect(await why({ kind: "weather" })).toMatch(/^kind must be one of event, .*payment/); expect(await why({ kind: "event" })).toBe("Choose an event or a page.");
    for (const conditions of ["{", "[]", '"x"', "7"]) expect(await why({ kind: "event", conditions })).toMatch(/^conditions must be an object/); expect(await why({ kind: "payment", text: "{{nme}}" })).toMatch(/\{\{nme\}\}/);
  });
  it("leaves out words that no address could hold, and says so", async () => {
    const long = "é".repeat(1_500), { body } = await read("draft_alert", { kind: "payment", text: long }); expect(body.open.length).toBeLessThan(4_000); expect(body.leftOut).toBe("The subject and the text are too long for an address. Copy them into the form."); expect(body.message.text).toBe(long);
    expect(readDraft({ draft: draftIn(body.open) }, await formOf(site, "admin")).draft).toMatchObject({ kind: "payment", body: "" }); expect((await read("draft_alert", { kind: "payment", text: "word ".repeat(390) })).body).not.toHaveProperty("leftOut");
  });
});

describe("changing alerts from a program", () => {
  it("adds one, and changes it when the script runs again", async () => {
    const first = await send("save_alert", { name: "Signups", kind: "event", conditions: { event: { event: "signup" } }, subject: "Hello", where: ["ANN@example.com"] }); expect(first).toEqual({ status: 200, body: { id: expect.any(String), added: true, name: "Signups", rule: expect.any(String), enabled: true, open: `https://stats.example.com/s1/alerts/${first.body.id}` } });
    expect(await getRule("s1", first.body.id)).toMatchObject({ name: "Signups", kind: "event", awaits: ["signup"], subject: "Hello", to_whom: { members: [ann.id] }, enabled: true });
    // What is left out stays, and null takes away.
    expect((await send("save_alert", { name: " Signups ", text: "To {{account}}" })).body).toMatchObject({ id: first.body.id, added: false }); expect(await getRule("s1", first.body.id)).toMatchObject({ subject: "Hello", body: "To {{account}}", config: EVERY, to_whom: { members: [ann.id] } });
    expect((await send("save_alert", { id: first.body.id, name: "New signups", subject: null, where: null, enabled: false })).body).toMatchObject({ added: false, name: "New signups", enabled: false }); expect(await getRule("s1", first.body.id)).toMatchObject({ name: "New signups", subject: null, to_whom: {}, enabled: false }); expect(await names()).toEqual(["New signups"]);
  });
  it("begins switched off when it is told to, and does nothing with dry", async () => {
    expect((await send("save_alert", { name: "Paid", kind: "payment", dry: true })).body).toEqual({ dry: true, would: "add", id: null, name: "Paid", rule: expect.any(String), enabled: true }); expect(await names()).toEqual([]);
    const { body: { id } } = await send("save_alert", { name: "Paid", kind: "payment", enabled: false }); expect((await getRule("s1", id))!.enabled).toBe(false);
    for (const [name, body, answer] of [["save_alert", { name: "Paid", kind: "traffic" }, { would: "change", id }], ["switch_alert", { id, on: true }, { enabled: true, changed: true }], ["delete_alert", { name: "Paid" }, { deleted: false, id }], ["save_weekly", { week: true }, { week: true }]] as const) expect((await send(name, { ...body, dry: true })).body, name).toMatchObject({ dry: true, ...answer });
    expect(await listRules("s1")).toMatchObject([{ kind: "payment", enabled: false }]); expect((await fresh()).weekly_summary).toBe(false);
  });
  it("switches one, deletes one, and says which one is meant", async () => {
    const { body: { id } } = await send("save_alert", { name: "Paid", kind: "payment" }); expect((await send("switch_alert", { name: "Paid", on: false })).body).toEqual({ id, name: "Paid", enabled: false, changed: true }); expect((await send("switch_alert", { id, on: false })).body.changed).toBe(false); expect((await getRule("s1", id))!.enabled).toBe(false);
    for (const [name, body, why] of [["switch_alert", { name: "Other", on: true }, 'No alert is called "Other".'], ["delete_alert", {}, "Give the id of the alert, or its name."], ["delete_alert", { id: "x" }, "No alert has that id. get_alerts gives those there are."], ["switch_alert", { id }, "on is missing."], ["switch_alert", { id, on: "yes" }, "on must be true or false."], ["save_alert", { kind: "payment" }, "Give the alert a name. The same name again changes that alert, and adds no second one."], ["save_weekly", {}, "Give week, month or both."], ["save_weekly", { week: "on" }, "week must be true or false."]] as const) expect(await send(name, body), name).toEqual({ status: why.startsWith("No alert") ? 404 : 400, body: expect.objectContaining({ error: why }) });
    await saveRule(site, { name: "Paid", kind: "payment", config: { which: "refund" } }); expect((await send("delete_alert", { name: "Paid" })).body.error).toBe('2 alerts are called "Paid". Give the id of the one that is meant.'); expect((await send("delete_alert", { id })).body).toEqual({ id, name: "Paid", deleted: true }); expect(await listRules("s1")).toMatchObject([{ config: { which: "refund" } }]);
  });
  it("switches the summaries, each by itself", async () => {
    expect((await send("save_weekly", { week: true })).body).toEqual({ week: true, month: false }); expect((await send("save_weekly", { month: true })).body).toEqual({ week: true, month: true }); expect(await fresh()).toMatchObject({ weekly_summary: true, monthly_summary: true });
    // What waited goes nowhere any more.
    await insert("sent", { site_id: "s1", kind: "weekly", key: "w", place: `mail:${ann.id}`, try_at: new Date(Date.now() + 3_600_000) }); expect((await send("save_weekly", { week: false })).body).toEqual({ week: false, month: true }); expect(await sql("select try_at, last_error from frondsight.sent")).toEqual([{ try_at: null, last_error: "The summary was switched off." }]);
  });
  it("sends to people who can open the site, and leaves channels to somebody in the app", async () => {
    await sql("update frondsight.sites set slack_webhook_enc = $1 where id = 's1'", [encrypt(CHANNEL)]); await fresh(); off = hostedOn(); await makeMember("bob@example.com", "admin", await workspaceIn("active")); const jo = await makeMember("jo@example.com", "viewer", site.workspace_id); await sql("update frondsight.workspace_members set only_sites = '{other}' where member_id = $1", [jo.id]);
    const save = async (where: unknown) => (await send("save_alert", { name: "Signups", kind: "event", conditions: EVERY, where })).body.error as string;
    for (const address of ["bob@example.com", "jo@example.com", "nobody@example.com"]) expect(await save([address])).toBe(`Nobody who can open this site has the address ${address}.`); for (const no of [[], "ann@example.com", {}, 7]) expect(await save(no)).toMatch(/^where must be a list/); for (const no of [null, 7, { toString: 1 }, { place: { toString: 1 } }]) expect(await save([no])).toMatch(/^Only people can be chosen here/);
    const refused = await save(["slack"]); expect(refused).toMatch(/^Only people can be chosen here\. .+ The form with everything else filled in: https:\/\/stats\.example\.com\/s1\/alerts\/new\?draft=/); expect(readDraft({ draft: draftIn(refused.split(": ").at(-1)!) }, await formOf(await fresh(), "admin")).draft).toMatchObject({ name: "Signups", kind: "event", config: EVERY }); expect(await names()).toEqual([]);
    // One that somebody gave a channel in the app keeps it, also when a script writes back what it has read.
    const id = await saveRule(await fresh(), { name: "Signups", kind: "event", config: EVERY, where: ["slack"] }), [{ where }] = (await read("get_alerts")).body; expect((await send("save_alert", { name: "Signups", subject: "Hi", where })).status).toBe(200); expect(await getRule("s1", id)).toMatchObject({ subject: "Hi", to_whom: { slack: true } });
  });
  it("says what is wrong, and changes nothing then", async () => {
    expect((await send("save_alert", { name: "x", kind: "payment", hooks: ["https://example.com"] })).body.error).toBe('There is no field called "hooks". The fields are id, name, kind, conditions, subject, text, where, enabled and dry.'); expect((await send("save_alert", { name: "x", kind: "payment", dry: "yes" })).body.error).toBe("dry must be true or false.");
    for (const [body, status] of [["{", 400], ["[]", 400], ["7", 400], ["null", 400], [JSON.stringify({ name: "x".repeat(70_000) }), 413]] as const) expect((await send("save_alert", body)).status).toBe(status);
    expect(await send("explode", {})).toEqual({ status: 404, body: { error: "There is no such change.", code: "unknown_name", known: everyChange().map(({ name }) => name), changes: everyChange().map(change => expect.objectContaining({ name: change.name })) } }); expect((await send("constructor", {})).status).toBe(404); expect(await names()).toEqual([]);
  });
  it("refuses a slip in the conditions, because the alert would say more than somebody asked for", async () => {
    const save = async (kind: string, conditions: unknown) => (await send("save_alert", { name: "x", kind, conditions })).body.error as string, event = { event: "signup" };
    for (const [kind, conditions, why] of [
      ["payment", { which: "all", form: 100 }, 'There is no field called "form" in the conditions of payment. The fields are which, from, and only.'], ["broken", { which: "all" }, 'There is no field called "which" in the conditions of broken. It takes none.'], ["event", { event, ony: [] }, 'There is no field called "ony" in the conditions of event. The fields are event, once, and only.'],
      ["event", { event, only: { field: "country", op: "is", value: "SE" } }, 'only must be a list, for example [{"field":"country","op":"is","value":"SE"}].'], ["event", { event, only: "yes" }, 'only must be a list, for example [{"field":"country","op":"is","value":"SE"}].'], ["event", { event, only: [{ field: "country", op: "is", value: "SE", or: "NO" }] }, 'There is no field called "or" in only. The fields are field, op, and value.'],
      ["event", { event: { ...event, filters: [{ key: "plan", op: "is", value: "pro" }] } }, 'There is no field called "filters" in event. The fields are event and page.'], ["event", { event: { ...event, page: "/pricing" } }, "event is an event or a page, and never both."], ["event", { event, once: "true" }, "once must be true or false."], ["traffic", { jump: true, stop: "false" }, "stop must be true or false."],
      ["stuck", { until: { ...event, filter: [] }, hours: 48 }, 'There is no field called "filter" in until. The fields are event, page, and filters.'], ["stuck", { until: { ...event, filters: { plan: "pro" } }, hours: 48 }, 'filters must be a list, for example [{"key":"plan","op":"is","value":"pro"}].'], ["quiet", { event: { ...event, filters: Array(6).fill({ key: "plan", op: "is", value: "pro" }) }, days: 7 }, "5 filters are the most."],
      ["event", { event, only: [{ field: "country", op: "is", value: { toString: 1 } }] }, "Choose a country, or take the condition away."], ["payment", { from: { toString: 1 } }, '{"toString":1} is not an amount. Write a number such as 100.'],
    ] as const) expect(await save(kind, conditions), JSON.stringify(conditions)).toBe(why);
    expect(await names()).toEqual([]);
    // What was read can be sent back as it is, and an assistant hears the same.
    for (const [kind, conditions] of [["event", { event, once: true, only: [{ field: "amount", op: "at_least", value: 1000 }] }], ["payment", { which: "first", from: null, only: [] }], ["trial", { what: "ends" }], ["traffic", { jump: true, stop: false }], ["stuck", { after: { ...event, filters: [{ key: "plan", op: "exists" }] }, until: { page: "/done" }, hours: 24 }], ["quiet", { event: "any", days: 14 }]] as const) expect((await send("save_alert", { name: kind, kind, conditions })).status, kind).toBe(200);
    for (const { name, kind, conditions } of (await read("get_alerts")).body) expect((await send("save_alert", { name, kind, conditions })).body, name).toMatchObject({ added: false });
    expect((await read("draft_alert", { kind: "payment", conditions: JSON.stringify({ least: 5 }) })).body.error).toMatch(/^There is no field called "least"/);
  });
  it("needs a key that may do everything a server may, for that site", async () => {
    const other = await makeSite("s2", { workspace_id: site.workspace_id }), id = await saveRule(site, { name: "Mine", kind: "payment", config: { which: "all" } }), theirs = await createKey(other.id, "Server", "write"), save = { id, name: "Taken" };
    for (const key of [null, "fs_write_nothing", await createKey("s1", "Reader", "read"), await createKey("s1", "Bots", "write", undefined, undefined, "bots")]) expect((await send("save_alert", save, key)).status, String(key)).toBe(key && key !== "fs_write_nothing" ? 403 : 401);
    for (const name of ["save_alert", "switch_alert", "delete_alert"]) expect((await send(name, { ...save, ...(name === "switch_alert" ? { on: false } : {}) }, theirs)).body.error, name).toBe("No alert has that id. get_alerts gives those there are."); expect((await send("delete_alert", { name: "Mine" }, theirs)).body.error).toBe('No alert is called "Mine".'); expect(await listRules("s1")).toMatchObject([{ name: "Mine", enabled: true }]);
  });
  it("is turned away while a plan has ended, and when it asks without end", async () => {
    off = hostedOn(); await sql("update frondsight.workspaces set suspended_at = now() where id = $1", [site.workspace_id]); forgetStanding(site.workspace_id); expect((await send("save_alert", { name: "x", kind: "payment" })).status).toBe(402); expect(await names()).toEqual([]);
    await sql("update frondsight.workspaces set suspended_at = null"); forgetStanding(site.workspace_id); limits.reports.charge(site.workspace_id, 1_000); expect((await send("save_alert", { name: "x", kind: "payment" })).status).toBe(429); limits.reports.charge(site.workspace_id, 0); (limits.reports as any).buckets.clear();
  });
  it("has room for so many on a service, like the form", async () => {
    off = hostedOn(); const workspace = await workspaceIn("trial"); await sql("update frondsight.sites set workspace_id = $1", [workspace]); await fresh(); await sql("insert into frondsight.alert_rules (site_id, name, kind, config) select 's1', 'Alert ' || n, 'payment', '{\"which\":\"all\"}' from generate_series(1, 20) n");
    const { status, body } = await send("save_alert", { name: "One more", kind: "payment" }); expect(status).toBe(403); expect(body).toMatchObject({ error: expect.stringMatching(/20 alerts/), code: "full" }); expect((await send("save_alert", { name: "Alert 3", subject: "Paid" })).status).toBe(200);
  });
});

describe("what programs are told about alerts", () => {
  it("has a sentence for every field", () => {
    for (const one of [...changes, ...reports.filter(report => /alert|sent/.test(report.name))]) { expect(one.description, one.name).toMatch(/\.$/); for (const [name, field] of Object.entries(one.input.properties)) expect((field as { description?: string }).description, `${one.name} ${name}`).toMatch(/[.)]$/); }
    expect(changes.filter(change => change.destroys).map(change => change.name)).toEqual(["delete_alert", "delete_segment", "delete_funnel", "delete_note", "delete_site", "remove_name", "remove_visits", "delete_events", "delete_payments", "disconnect_payments", "end_share"]); expect(changes.filter(change => reports.some(report => report.name === change.name))).toEqual([]);
  });
});
