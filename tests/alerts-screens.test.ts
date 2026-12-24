/** What people do with alerts on the screen: the actions behind its buttons, the pages, the preview and the file of what was sent. */
import { signedIn, type Browser } from "./signed-in.ts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { deleteRule, saveRule, sendAgain, testRule, toggleRule } from "../app/actions/alerts.ts";
import { GET as choices, POST as preview } from "../app/api/app/[site]/alert/route.ts";
import { GET as file } from "../app/api/app/[site]/export/route.ts";
import AccountPage from "../app/[site]/accounts/[id]/page.tsx";
import EditAlert from "../app/[site]/alerts/[id]/edit/page.tsx";
import AlertPage from "../app/[site]/alerts/[id]/page.tsx";
import NewAlert from "../app/[site]/alerts/new/page.tsx";
import Alerts from "../app/[site]/alerts/page.tsx";
import EventPage from "../app/[site]/events/[name]/page.tsx";
import { sendDue } from "../lib/alerts/due.ts";
import { tellWhatHappened } from "../lib/alerts/happen.ts";
import { tx } from "../lib/core/db.ts";
import type { Outside } from "../lib/core/outside.ts";
import { encrypt } from "../lib/core/secret.ts";
import { forgetSite, siteById } from "../lib/core/sites.ts";
import { eraseAccount } from "../lib/ingest/erase.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { linkCustomer, moveAccount } from "../lib/stripe/owner.ts";
import { openChats } from "./chat-services.ts";
import { hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { openMailbox } from "./mailbox.ts";

const holder = globalThis as unknown as { __frondsightOutside?: Outside };
let chats: Awaited<ReturnType<typeof openChats>>, box: Awaited<ReturnType<typeof openMailbox>>, undo = () => {};
beforeAll(async () => { chats = await openChats(); box = await openMailbox(); undo = hostedOn({ SMTP_URL: box.url, MAIL_FROM: "stats@example.com" }); });
beforeEach(async () => { await reset(); box.letters.length = 0; box.refuse = () => false; holder.__frondsightOutside = { instead: to => chats.instead(to) }; });
afterAll(async () => { undo(); delete holder.__frondsightOutside; await chats.close(); await box.close(); await stop(); });

const quiet = async () => {}, fresh = async () => { forgetSite("s1"); return (await siteById("s1", true))!; };
const EVERY = { event: { event: "signup" }, once: false, only: [] }, GONE = "This alert no longer exists.", NOBODY = { ok: false, error: "This site no longer exists." };
/** The words of a page, without what holds them. */
const words = (html: unknown) => String(html).replace(/<(script|style)[^>]*>.*?<\/\1>/gs, "").replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replaceAll("&amp;", "&").replace(/\s+/g, " ").replace(/ ([.,])/g, "$1").trim();
/** A site with a channel in Slack that somebody may look at, somebody may change, and somebody else has nothing to do with. */
async function shop() {
  const slack = chats.slack(), workspace_id = await workspaceIn("active"), other = await workspaceIn("active"); await makeSite("s1", { name: "Shop", currency: "EUR", timezone: "UTC", workspace_id, slack_webhook_enc: encrypt(slack.url) }); await makeSite("s2", { name: "Theirs", workspace_id: other });
  const [ann, ed, vic, bob] = await Promise.all([makeMember("ann@example.com", "admin", workspace_id), makeMember("ed@example.com", "editor" as "admin", workspace_id), makeMember("vic@example.com", "viewer", workspace_id), makeMember("bob@example.com", "admin", other)]);
  return { slack, ids: { ann, ed, vic, bob }, ann: await signedIn(ann), ed: await signedIn(ed), vic: await signedIn(vic), bob: await signedIn(bob) };
}
const happen = async (...accounts: string[]) => { await sql("update frondsight.alert_rules set created_at = now() - interval '1 hour'"); await recordServerEvents(await fresh(), accounts.map(accountId => ({ event: "signup", accountId, timestamp: new Date().toISOString() })) as never); await tellWhatHappened(); await sendDue(quiet); };
const read = async (who: Browser, page: (props: any) => unknown, params: Record<string, string> = {}, query: Record<string, string> = {}) => words(await who.show(page, { site: "s1", ...params }, query));
const names = async () => (await sql("select name, enabled from frondsight.alert_rules order by created_at, id")).map(row => `${row.name}${row.enabled ? "" : " (off)"}`);

describe("the buttons", () => {
  it("write an alert, switch it, test it and take it away for whoever may change the site", async () => {
    const { ed, slack } = await shop(), made = await ed.run(() => saveRule("s1", { kind: "event", config: EVERY, subject: "{{account}} signed up" })); expect(made).toEqual({ ok: true, id: expect.stringMatching(/^[0-9a-f-]{36}$/) }); const { id } = made;
    expect(await ed.run(() => testRule("s1", { kind: "event", config: EVERY, subject: "{{account}} signed up" }))).toEqual({ ok: true, sent: [{ name: "Slack", ok: true }] }); expect(slack.seen).toHaveLength(1); expect(await sql("select 1 from frondsight.sent")).toEqual([]);
    expect(await ed.run(() => saveRule("s1", { name: "Every sign-up", kind: "event", config: EVERY }, id))).toEqual({ ok: true, id }); expect(await names()).toEqual(["Every sign-up"]);
    expect(await ed.run(() => toggleRule("s1", id, false))).toEqual({ ok: true }); expect(await names()).toEqual(["Every sign-up (off)"]); await ed.run(() => toggleRule("s1", id, true)); expect(await names()).toEqual(["Every sign-up"]);
    await happen("org_1"); expect(slack.seen).toHaveLength(2); const [{ id: message }] = await sql("select id from frondsight.sent"); expect(await ed.run(() => sendAgain("s1", message))).toEqual({ ok: true, sent: { ok: true } }); expect(slack.seen).toHaveLength(3);
    // What went out stays in the list.
    await ed.run(() => deleteRule("s1", id)); expect(await names()).toEqual([]); expect(await sql("select rule, rule_id from frondsight.sent")).toEqual([{ rule: "Every sign-up", rule_id: null }]);
  });
  it("do nothing for somebody who may only look, and are not there for a stranger", async () => {
    const { ed, vic, bob, slack } = await shop(), { id } = await ed.run(() => saveRule("s1", { kind: "event", config: EVERY })); await happen("org_1"); const [{ id: message }] = await sql("select id from frondsight.sent"), before = await sql("select * from frondsight.alert_rules"); slack.seen.length = 0;
    const all = [() => saveRule("s1", { kind: "event", config: EVERY }), () => saveRule("s1", { kind: "event", config: EVERY }, id), () => testRule("s1", { kind: "event", config: EVERY }), () => toggleRule("s1", id, false), () => deleteRule("s1", id), () => sendAgain("s1", message)];
    for (const work of all) { expect(await vic.run(work)).toEqual({ ok: false, error: "Only an editor or an admin can do this. Ask ann@example.com." }); expect(await bob.run(work)).toEqual(NOBODY); expect(await (await signedIn()).run(work)).toMatch(/^\/login/); }
    expect([await sql("select * from frondsight.alert_rules"), slack.seen]).toEqual([before, []]);
    // Through a site of their own they reach nothing here either, and are told what somebody hears whose alert is gone.
    expect(await bob.run(() => saveRule("s2", { name: "Mine", kind: "event", config: EVERY }, id))).toEqual({ ok: false, error: GONE }); await bob.run(() => toggleRule("s2", id, false)); await bob.run(() => deleteRule("s2", id)); expect(await bob.run(() => sendAgain("s2", message))).toEqual({ ok: false, error: "This message cannot be sent again. Its words are kept for 30 days." }); expect([await sql("select * from frondsight.alert_rules"), slack.seen]).toEqual([before, []]);
  });
  it("take what a browser can send, and say in a sentence what is wrong with it", async () => {
    const { ed } = await shop(); for (const wrong of [null, "x", 7, [], {}, { kind: "nothing" }, { kind: "event" }, { kind: "event", config: { event: { event: "" } } }, { kind: "event", config: EVERY, subject: "{{nobody}}" }]) expect(await ed.run(() => saveRule("s1", wrong as never)), JSON.stringify(wrong)).toEqual({ ok: false, error: expect.stringMatching(/^[A-Z].*\.$/) });
    for (const id of ["x", null, {}, 1]) expect(await ed.run(() => saveRule("s1", { kind: "event", config: EVERY }, id as never)), JSON.stringify(id)).toEqual({ ok: false, error: GONE }); expect(await names()).toEqual([]);
    for (const id of ["x", null, {}, -1, 1e99]) expect(await ed.run(() => sendAgain("s1", id as never)), JSON.stringify(id)).toEqual({ ok: false, error: expect.stringMatching(/^[A-Z].*\.$/) });
  });
});

describe("the pages", () => {
  it("list the alerts with what they sent, and open the form with what a link carries", async () => {
    const { ed, vic } = await shop(); expect(await read(ed, Alerts)).toMatch(/No alerts yet.*New alert/); expect(await read(vic, Alerts)).not.toContain("New alert"); const { id } = await ed.run(() => saveRule("s1", { kind: "event", config: EVERY })); await happen("org_1");
    expect(await read(ed, Alerts)).toMatch(/New alert.*Signup.*Sent 1 message in the last 30 days/); expect(await read(vic, Alerts)).toMatch(/Signup.*Sent 1 message in the last 30 days/);
    const own = await read(ed, AlertPage, { id }); expect(own).toMatch(/Signup.*Edit alert.*Sent.*It goes to Slack\..*Signup: org_1 Slack Sent/); expect(await read(vic, AlertPage, { id })).not.toMatch(/Edit alert|It goes to/); expect(await read(ed, EditAlert, { id })).toMatch(/Edit "Signup".*Save/); for (const page of [EditAlert, NewAlert]) expect(await read(vic, page, { id })).toContain("Only an editor or an admin can do this. Ask ann@example.com.");
    const draft = JSON.stringify({ kind: "event", name: "Big ones", config: { ...EVERY, only: [{ field: "country", op: "is", value: "SE" }] }, subject: "Hello {{account}}" }), html = String(await ed.show(NewAlert, { site: "s1" }, { draft })); expect(html).toContain('value="Big ones"'); expect(html).toContain("Hello {{account}}"); expect(await read(ed, NewAlert, {}, { draft: "{" })).toContain("This alert could not be opened");
    for (const page of [AlertPage, EditAlert]) for (const wrong of ["x", "10000000-0000-4000-8000-000000000001"]) expect(await ed.show(page, { site: "s1", id: wrong })).toBe(404);
  });
  it("keep the period and the filters of whoever comes from a report, and take none of them for a part of an alert", async () => {
    const { ed } = await shop(), query = { range: "90d", country: "SE", page: "/pricing", event: "other" }, kept = "range=90d&country=SE&page=%2Fpricing&event=other"; await ed.run(() => saveRule("s1", { kind: "payment", config: { which: "all" } })); await happen("org_1");
    const links = async (page: (props: any) => unknown, params: object, query: object) => [...String(await ed.show(page, { site: "s1", ...params }, query as never)).matchAll(/href="(\/s1\/(?:alerts|accounts)[^"]*)"/g)].map(match => match[1].replaceAll("&amp;", "&"));
    const [address] = await links(EventPage, { name: "signup" }, query), given = Object.fromEntries(new URL(address, "http://localhost").searchParams); expect(address).toMatch(/^\/s1\/alerts\/new\?/); expect(given).toEqual({ ...query, draft: expect.any(String) });
    // The alert is about the event of that page, and a new one from the list is about nothing yet.
    const chosen = async (query: object) => String(await ed.show(NewAlert, { site: "s1" }, query as never)).match(/value="(Signup|Other|Viewed \/pricing)"/g); expect(await chosen(given)).toEqual(['value="Signup"']); expect(await chosen(query)).toBeNull();
    const { id } = await ed.run(() => saveRule("s1", { kind: "event", config: EVERY })); expect(await links(EventPage, { name: "signup" }, query)).toEqual([`/s1/alerts/${id}?${kept}`]);
    for (const [page, params] of [[Alerts, {}], [AlertPage, { id }], [EditAlert, { id }], [NewAlert, {}]] as const) { const found = await links(page, params, query); expect(found.length, page.name).toBeGreaterThan(0); for (const link of found) expect(link, page.name).toContain(`?${kept}`); }
  });
  it("say from when on accounts are told about, where some were there before", async () => {
    const { ed } = await shop(), account = (id: string, days: number) => insert("accounts", { site_id: "s1", id, created_at: inDays(-days), first_seen_at: inDays(-days) }); await account("old", 9); const { id } = await ed.run(() => saveRule("s1", { kind: "stuck", config: { after: "created", until: { event: "done" }, hours: 24 } }));
    const FROM = /1 account matches now\. The latest first\. Messages go out about those that went over the limit after \d+ \w+, \d\d:\d\d\./; expect(await read(ed, AlertPage, { id })).toMatch(FROM); await ed.run(() => toggleRule("s1", id, false)); expect(await read(ed, AlertPage, { id })).not.toContain("Messages go out");
    await ed.run(() => toggleRule("s1", id, true)); await sql("update frondsight.alert_rules set created_at = now() - interval '30 days'"); expect(await read(ed, AlertPage, { id })).toMatch(/1 account matches now\. The latest first\. Download/);
  });
  it("lead from a message to the account that somebody has by now, and forget it with that one", async () => {
    const { ed, vic, bob, slack } = await shop(); await ed.run(() => saveRule("s1", { kind: "event", config: EVERY })); await tx(db => linkCustomer(db, "s1", "cus_1", "cus_1"));
    for (const id of ["cus_1", "buyer_7", "org_9"]) { await happen(id); await sql("update frondsight.sent set at = at - interval '5 minutes', delivered_at = delivered_at - interval '5 minutes'"); }
    const links = slack.seen.map(message => JSON.stringify(message).match(/accounts\/(\w+)/)![1]), open = (who: Browser, id: string) => who.show(AccountPage, { site: "s1", id }); expect(links).toEqual(["cus_1", "buyer_7", "org_9"]);
    // They bought straight from a page, and signed up afterwards.
    await tx(async db => { await linkCustomer(db, "s1", "cus_1", "org 1"); await moveAccount(db, "s1", "buyer_7", "org 1"); });
    for (const id of ["cus_1", "buyer_7"]) { expect(await open(ed, id)).toBe("/s1/accounts/org%201"); expect(await open(vic, id)).toBe("/s1/accounts/org%201"); expect(await open(bob, id)).toBe(404); } expect(words(await open(ed, "org 1"))).toContain("org 1"); expect(await open(ed, "cus_2")).toBe(404);
    await insert("sent", { site_id: "s1", kind: "quiet", key: "several", place: "slack", try_at: null, about: { path: "/s1/accounts", accounts: ["org_9", "cus_1"] } });
    await eraseAccount("s1", "org 1"); expect((await sql("select account_id from frondsight.sent")).map(row => row.account_id)).toEqual(["org_9"]); for (const id of ["org 1", "cus_1", "buyer_7"]) expect(await open(ed, id)).toBe(404);
  });
  it("show a viewer neither the address of a colleague nor what went wrong there", async () => {
    const { ann, ed, vic, ids } = await shop(); await ed.run(() => saveRule("s1", { kind: "event", config: EVERY, where: ["slack", `mail:${ids.ann.id}`, `mail:${ids.vic.id}`] })); box.refuse = address => address.startsWith("ann@"); await happen("org_1");
    const list = String(await ann.show(Alerts, { site: "s1" }, { tab: "sent" })), seen = String(await vic.show(Alerts, { site: "s1" }, { tab: "sent" })); expect(list).toContain("ann@example.com"); expect(seen).not.toMatch(/ann@example\.com|refused|does not exist/i); expect(words(list)).toContain("Sent to 2 of 3"); expect(words(seen)).toContain("Sent to 2 of 3");
    const get = async (who: Browser, query = "report=sent", site = "s1") => { const response = await who.ask(file, `/api/app/${site}/export?${query}`, { site }); return { status: response.status, name: response.headers.get("content-disposition"), lines: (await response.text()).replace(/^\uFEFF/, "").trim().split(/\r?\n(?=\d{4}-)/) }; };
    const all = await get(ann), some = await get(vic); expect(all.name).toMatch(/^attachment; filename="sent-\d{4}-\d\d-\d\d\.csv"$/); expect(all.lines[0]).toBe("When,Alert or summary,Subject,Text,Id,Where to,Result,Arrived,Why not"); expect([all.lines.length, some.lines.length]).toEqual([4, 4]);
    const line = (place: string) => all.lines.find(text => text.includes(`,org_1,${place},`)); expect(line("Slack")).toMatch(/,Signup,Signup: org_1,.*,Sent,\d{4}-[^,]*,$/); expect(line("vic@example.com")).toMatch(/,Sent,\d{4}-[^,]*,$/); expect(line("ann@example.com")).toMatch(/,Not sent,,\S/);
    const text = some.lines.join("\n"); expect(text).not.toMatch(/ann@example\.com|vic@example\.com/); expect(text).toMatch(/,Slack,Sent,/); expect(text).toMatch(/,Mail,Not sent,,(\n|$)/);
    // Filtered as on the screen, and nothing of another site.
    expect((await get(ann, "report=sent&result=failed")).lines).toHaveLength(2); expect((await get(ann, "report=sent&rule=summaries")).lines).toHaveLength(1); const { bob } = { bob: await signedIn(ids.bob) }; expect((await get(bob)).status).toBe(404); expect((await get(bob, "report=sent", "s2")).lines).toHaveLength(1);
  });
});

describe("the preview", () => {
  const ask = (who: Browser, body: unknown, site = "s1") => who.ask(preview, `/api/app/${site}/alert`, { site }, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
  it("says how often and with which words, or what is missing", async () => {
    const { ed, bob } = await shop(); await sql("insert into frondsight.events (site_id, ts, name, source, account_id) values ('s1', now() - interval '1 day', 'signup', 'server', 'org_7')");
    const answer = await ask(ed, { kind: "event", config: EVERY, subject: "{{account}} is here" }); expect(answer.status).toBe(200); expect(JSON.stringify(await answer.json())).toContain("org_7");
    expect(await (await ask(ed, { kind: "event", config: {} })).json()).toEqual({ error: "Choose an event or a page." }); for (const body of ["", "{", "[]", "x".repeat(30_000)]) expect((await ask(ed, body)).status, body.slice(0, 5)).toBe(400);
    expect((await ask(bob, { kind: "event", config: EVERY })).status).toBe(404); expect((await bob.ask(choices, "/api/app/s1/alert", { site: "s1" })).status).toBe(404); expect(await (await ed.ask(choices, "/api/app/s1/alert", { site: "s1" })).json()).toEqual({ country: [], source: [], plan: [] });
  });
});
