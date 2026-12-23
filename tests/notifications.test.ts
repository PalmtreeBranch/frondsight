import { randomUUID } from "node:crypto";
import { createServer, type AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { form, signedIn } from "./signed-in.ts";
import { saveDelivery, sendTest } from "../app/actions/delivery.ts";
import { removeAddress, testAddress } from "../app/actions/hooks.ts";
import { tellBroken, tellOnce } from "../lib/ads/broken.ts";
import { sendDue, sendOnce } from "../lib/alerts/due.ts";
import { setStop, stopLink, stopOf } from "../lib/alerts/stops.ts";
import { tellSite } from "../lib/alerts/tell.ts";
import { placesFor, waysOf } from "../lib/alerts/where.ts";
import { pool } from "../lib/core/db.ts";
import type { Outside } from "../lib/core/outside.ts";
import { encrypt } from "../lib/core/secret.ts";
import { siteById, type Site } from "../lib/core/sites.ts";
import { addHook, changeHook, listHooks, testHook } from "../lib/hooks/hooks.ts";
import { eraseAccount } from "../lib/ingest/erase.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { homeWorkspace } from "../lib/workspace/workspaces.ts";
import { openChats, plain } from "./chat-services.ts";
import { hostedOn, insert, keepInside, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { openMailbox } from "./mailbox.ts";

const holder = globalThis as unknown as { __frondsightOutside?: Outside };
let chats: Awaited<ReturnType<typeof openChats>>, box: Awaited<ReturnType<typeof openMailbox>>, undo = () => {};
const service = (over: Record<string, string | undefined> = {}) => { undo(); undo = hostedOn({ SMTP_URL: box.url, MAIL_FROM: "stats@example.com", ...over }); }, own = (over: Record<string, string | undefined> = {}) => service({ HOSTED: undefined, ...over });
beforeAll(async () => { chats = await openChats(); box = await openMailbox(); });
beforeEach(async () => { service(); await reset(); await keepInside(); box.letters.length = 0; box.refuse = () => false; holder.__frondsightOutside = { instead: to => chats.instead(to) }; });
afterEach(() => vi.restoreAllMocks());
afterAll(async () => { delete holder.__frondsightOutside; await chats.close(); await box.close(); undo(); await stop(); });

const message = { subject: "Fewer visits than usual", intro: "What happened on the site.", lines: [{ text: "42 visits" }] };
/** A workspace with these people, the first one its admin, and a site that writes to all of them. */
async function shop(names: string[], extra: Record<string, unknown> = {}, at?: string) {
  const workspace = at ?? await workspaceIn("active"), people = [];
  for (const [i, name] of names.entries()) people.push(await makeMember(`${name}@example.com`, i ? "viewer" : "admin", workspace));
  return { workspace, people, site: await makeSite("s1", { workspace_id: workspace, name: "Shop", alert_emails: names.map(name => `${name}@example.com`), ...extra }) };
}
/** What comes of a message that goes to every place of a site at once. */
const send = async (site: Site, kind = "message") => sendOnce(site, placesFor(await waysOf(site)).places, { rule: null, kind, about: { type: "message", path: `/${site.id}`, message }, subject: null, body: null }, { real: true });
const missing = async (site: Site, extra: Partial<Site>) => placesFor(await waysOf({ ...site, ...extra })).none, sent = () => sql("select place, kind, last_error, delivered_at is not null as arrived, try_at is not null as waits from frondsight.sent where place <> 'raised' order by id");

describe("a mail about a site", () => {
  it("goes to each alone, says why, and makes no link of a name that somebody typed", async () => {
    const { site } = await shop(["jo", "lena"], { name: "evil.example" });
    expect(await send(site)).toEqual([{ name: "jo@example.com", ok: true }, { name: "lena@example.com", ok: true }]);
    expect(box.letters.map(letter => [letter.to, letter.headers.to]).sort()).toEqual(["jo@example.com", "lena@example.com"].map(address => [[address], address]));
    for (const { to, headers, text, html } of box.letters) {
      expect(JSON.stringify([headers, text, html])).not.toContain(to[0] === "jo@example.com" ? "lena@example.com" : "jo@example.com");
      expect(text).toContain("42 visits"); expect(text).toContain("You can stop these mails in your account (https://stats.example.com/account).");
      expect(plain(text)).toContain("You get this because your address is on the list for messages about evil.example."); expect(text + html).not.toContain("evil.example");
    }
  });
  it("reaches the others when one address is turned away, and the operator hears of it without the address", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { site } = await shop(["jo", "gone"]); box.refuse = address => address.startsWith("gone");
    expect(await send(site)).toEqual([{ name: "jo@example.com", ok: true }, { name: "gone@example.com", ok: false, why: "The mail server takes nothing for gone@example.com." }]);
    expect(box.letters.map(letter => letter.to[0])).toEqual(["jo@example.com"]);
    // Whoever was only asked to come back later gets it then.
    await tellSite(pool(), site, await waysOf(site), { kind: "import", key: "import:1", about: { type: "message", path: "/s1", message } }); box.refuse = address => (address.startsWith("gone") ? true : "later"); await sendDue(async () => {});
    expect((await sent()).map(row => [row.last_error, row.waits])).toEqual([["The mail could not be sent.", true], ["The mail server takes nothing for gone@example.com.", false]]);
    box.refuse = () => false; await sql("update frondsight.sent set try_at = now() where try_at is not null"); await sendDue(async () => {}); expect(box.letters.map(letter => letter.to[0])).toEqual(["jo@example.com", "jo@example.com"]);
    const notes = await sql("select * from frondsight.operator_notes"); expect(notes).toMatchObject([{ key: "mail refused" }]); expect(JSON.stringify(notes)).not.toContain("gone@");
  });
  it("holds up no chat while the mail server is away", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const dead = createServer(socket => { socket.destroy(); }), slack = chats.slack(), { site } = await shop(["jo"], { slack_webhook_enc: encrypt(slack.url) });
    await new Promise<void>(resolve => dead.listen(0, "127.0.0.1", resolve));
    try { service({ SMTP_URL: `smtp://127.0.0.1:${(dead.address() as AddressInfo).port}` }); expect(await send(site)).toEqual([{ name: "Slack", ok: true }, { name: "jo@example.com", ok: false, why: "The mail could not be sent." }]); expect(slack.seen).toHaveLength(1); }
    finally { dead.close(); }
  });
  it("goes to nobody who stopped it, or lost the site, while it waited", async () => {
    const { people: [jo, kim, lea], site } = await shop(["jo", "kim", "lea"]); await tellSite(pool(), site, await waysOf(site), { kind: "import", key: "import:1", about: { type: "message", path: "/s1", message } });
    await setStop(stopOf("s1", "alerts", "jo@example.com"), true); await sql("update frondsight.workspace_members set only_sites = '{s9}' where member_id = $1", [kim.id]); await sendDue(async () => {});
    expect(box.letters.map(letter => letter.to)).toEqual([["lea@example.com"]]); expect((await sent()).map(row => [row.place, row.last_error, row.waits]).sort()).toEqual([[`mail:${jo.id}`, "jo@example.com stopped alerts.", false], [`mail:${kim.id}`, "This person may not see the site any more.", false], [`mail:${lea.id}`, null, false]].sort());
  });
  it("waits for a mail server that says nothing once, and not again for every site", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let asked = 0; const dumb = createServer(socket => { asked++; socket.on("error", () => {}); }), slack = chats.slack(); await new Promise<void>(resolve => dumb.listen(0, "127.0.0.1", resolve));
    try {
      service({ SMTP_URL: `smtp://127.0.0.1:${(dumb.address() as AddressInfo).port}/?greetingTimeout=400` }); const { workspace, site, people: [jo] } = await shop(["jo"]), SITES = 13;
      for (let n = 0; n < SITES; n++) { await makeSite(`t${n}`, { workspace_id: workspace, slack_webhook_enc: encrypt(slack.url) }); for (const place of [`mail:${jo.id}`, "slack"]) await insert("sent", { site_id: `t${n}`, kind: "message", key: "k", place, about: JSON.stringify({ type: "message", path: `/t${n}`, message }) }); }
      // Six sites have their turn at the same time, and none of those after them waits.
      await sendDue(async () => {}); expect(slack.seen).toHaveLength(SITES); expect(asked).toBeGreaterThan(0); expect(asked).toBeLessThanOrEqual(6);
      const waiting = async () => (await sent()).filter(row => row.waits).map(row => row.last_error), again = async () => { await sql("update frondsight.sent set try_at = now() where try_at is not null"); await sendDue(async () => {}); }; expect(await waiting()).toEqual(Array(SITES).fill("The mail could not be sent."));
      // Whoever presses a button gets a real try. The others ask again a minute later, and another server at once.
      const before = asked; await again(); expect(asked).toBe(before); expect(await send(site)).toEqual([{ name: "jo@example.com", ok: false, why: "The mail could not be sent." }]); expect(asked).toBe(before + 1); vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 }); await again(); expect(asked).toBeGreaterThan(before); service(); await again(); expect(await waiting()).toEqual([]); expect(box.letters).toHaveLength(SITES);
    } finally { vi.useRealTimers(); dumb.close(); }
  });
  it("counts for all sites of a workspace together", async () => {
    const { workspace, site } = await shop(["jo"]), second = await makeSite("s2", { workspace_id: workspace, alert_emails: ["jo@example.com"] }), full = [{ name: "jo@example.com", ok: false, why: "This workspace has sent as many messages by mail as it can in a day." }];
    limits.alertMail.allow(workspace, 499);
    expect(await send(site)).toEqual([{ name: "jo@example.com", ok: true }]); expect([await send(second), await send(site)]).toEqual([full, full]);
    // The summaries of a Monday have room of their own, for fifty people at fifty sites, and take none away from the alerts.
    expect(await send(site, "weekly")).toEqual([{ name: "jo@example.com", ok: true }]); limits.summaryMail.allow(workspace, 2_499); expect(await send(second, "monthly")).toEqual(full);
  });
  it("needs a place, and says what is missing in words for a customer", async () => {
    const { site } = await shop(["jo"]);
    expect(await missing(site, { alert_emails: [] })).toBe("No place is set up under Settings, Notifications.");
    // Somebody who left the workspace is nobody that can be written to.
    expect(await missing(site, { alert_emails: ["left@example.com"] })).toBe("No place is set up under Settings, Notifications.");
    expect(await missing(site, { alert_emails: [], slack_webhook_enc: "not ours" })).toBe("The saved Slack webhook cannot be read any more. Remove it, and add it again.");
    await setStop(stopOf("s1", "alerts", "jo@example.com"), true); expect(await missing(site, {})).toBe("jo@example.com stopped alerts.");
    await setStop(stopOf("s1", "alerts", "jo@example.com"), false); service({ SMTP_URL: undefined }); expect(await missing(site, {})).toBe("Mail cannot be sent right now.");
  });
  it("goes to every address on the list of an install of one's own, but to nobody who stopped it", async () => {
    own(); const { workspace, site } = await shop(["jo", "team"], {}, await homeWorkspace()); await sql("delete from frondsight.members where email = 'team@example.com'"); limits.alertMail.allow(workspace, 500);
    expect((await send(site)).map(one => [one.name, one.ok])).toEqual([["jo@example.com", true], ["team@example.com", true]]);
    expect(box.letters.map(letter => [letter.to, letter.text.trimEnd()]).sort()).toEqual(["jo@example.com", "team@example.com"].map(address => [[address], `What happened on the site.\n\n- 42 visits\n\n--\nStop these mails: ${stopLink("s1", "alerts", address)}`]));
    await setStop(stopOf("s1", "alerts", "team@example.com"), true); expect((await send(site)).map(one => one.name)).toEqual(["jo@example.com"]);
    box.refuse = () => true; expect((await send(site))[0].why).toMatch(/^Email: .+/);
    own({ SMTP_URL: undefined }); expect(await missing(site, {})).toBe("Email needs SMTP_URL and MAIL_FROM on the server.");
  });
});

describe("the settings", () => {
  const ticks = (people: { id: string }[], on: Record<string, string> = {}) => { const given = form(on); for (const { id } of people) given.append("reader", id); return given; };
  it("save who gets mails and which summaries go out, and what still waited for anybody else goes nowhere", async () => {
    const { workspace, people: [jo, lena], site } = await shop(["jo", "lena"], { weekly_summary: true }), other = await makeMember("sam@example.com", "viewer", workspace), browser = await signedIn(jo);
    // Sam may open another site and not this one, so nobody can send him the numbers of this one.
    await sql("update frondsight.workspace_members set only_sites = '{s9}' where member_id = $1", [other.id]);
    const ways = await waysOf(site), put = (kind: string, key: string) => tellSite(pool(), site, ways, { kind, key, about: { type: "message", path: "/s1", message } }); await put("weekly", "weekly:1"); await put("import", "import:1");
    expect(await browser.run(() => saveDelivery("s1", ticks([jo, other], { monthly_summary: "on" })))).toEqual({ ok: true });
    expect(await sql("select alert_emails, weekly_summary, monthly_summary from frondsight.sites")).toEqual([{ alert_emails: ["jo@example.com"], weekly_summary: false, monthly_summary: true }]);
    const off = "The summary was switched off.", gone = "This address was taken off the list.";
    expect((await sent()).map(row => [row.kind, row.place, row.last_error, row.waits]).sort()).toEqual([["import", `mail:${jo.id}`, null, true], ["import", `mail:${lena.id}`, gone, false], ["weekly", `mail:${jo.id}`, off, false], ["weekly", `mail:${lena.id}`, off, false]].sort());
    // Even one who got on the list some other way gets nothing.
    const listed = { ...(await siteById("s1", true))!, alert_emails: ["jo@example.com", "sam@example.com", "stranger@example.com"] }; expect((await send(listed)).map(one => one.name)).toEqual(["jo@example.com"]);
  });
  it("take any address on an install of one's own", async () => {
    own(); const { people: [jo] } = await shop(["jo"], {}, await homeWorkspace()), browser = await signedIn(jo);
    expect(await browser.run(() => saveDelivery("s1", form({ emails: "Jo@example.com, team@example.com", weekly_summary: "on" })))).toEqual({ ok: true });
    expect(await sql("select alert_emails, weekly_summary from frondsight.sites")).toEqual([{ alert_emails: ["jo@example.com", "team@example.com"], weekly_summary: true }]);
    expect((await browser.run(() => saveDelivery("s1", form({ emails: "nobody" })))).ok).toBe(false);
  });
  it("send the summary of last week at once, or a word that there is none yet, and write nothing down", async () => {
    const { people: [jo] } = await shop(["jo"]), browser = await signedIn(jo);
    expect(await browser.run(() => sendTest("s1"))).toEqual({ ok: true, sent: [{ name: "jo@example.com", ok: true }] });
    expect([box.letters[0].headers.subject, box.letters[0].text]).toEqual(["Messages from FrondSight about Shop", expect.stringContaining("This is a test. Nothing was counted last week, so there is no summary to show yet.")]);
    for (const days of [5, 6, 12]) await insert("sessions", { id: randomUUID(), site_id: "s1", visitor_id: `v${days}`, started_at: new Date(Date.now() - days * 86_400_000), last_at: new Date(Date.now() - days * 86_400_000), pageviews: 2 });
    expect(await browser.run(() => sendTest("s1"))).toMatchObject({ ok: true }); expect(box.letters[1].headers.subject).toMatch(/^Shop, week of \d+ \w+$/); expect(box.letters[1].text).not.toContain("Test:"); expect(await sent()).toEqual([]);
    await sql("update frondsight.sites set alert_emails = '{}'"); await siteById("s1", true); expect(await browser.run(() => sendTest("s1"))).toEqual({ ok: false, error: "No place is set up under Settings, Notifications." });
  });
  it("test and remove a webhook of Slack from before there was a list of addresses", async () => {
    const slack = chats.slack(), { people: [jo] } = await shop(["jo"], { slack_webhook_enc: encrypt(slack.url) }), browser = await signedIn(jo);
    expect(await browser.run(() => testAddress("s1", "slack"))).toMatchObject({ ok: true, test: { ok: true, text: "Slack took the test. Look into the channel." } }); expect(slack.seen).toHaveLength(1);
    const page = String(await browser.show((await import("../app/[site]/settings/page.tsx")).default, { site: "s1" }, { tab: "notifications" })); expect(page).toContain("Remove Slack"); expect(page).not.toContain(new URL(slack.url).pathname);
    expect(await browser.run(() => removeAddress("s1", "slack"))).toEqual({ ok: true }); expect((await siteById("s1"))!.slack_webhook_enc).toBeNull(); expect(await browser.run(() => testAddress("s1", "slack"))).toMatchObject({ ok: false });
  });
});

describe("what was noticed by itself", () => {
  it("waits in the same list as an alert, is tried again, and leads to its page", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { site } = await shop(["jo"]), broken = { key: "ads google", subject: "Costs of Google Ads have stopped", text: "The last costs came on 21 Dec 2026.", lines: ["Look at the script."], go: "sources?view=spend", label: "Open the costs" };
    box.refuse = () => false; service({ SMTP_URL: "smtp://127.0.0.1:1" }); expect(await tellBroken(site, broken)).toBe(true); await sendDue(async () => {}); expect(await sent()).toEqual([{ place: expect.stringMatching(/^mail:/), kind: "broken", last_error: "The mail could not be sent.", arrived: false, waits: true }]);
    service(); await sql("update frondsight.sent set try_at = now() where try_at is not null"); await sendDue(async () => {});
    expect([box.letters.length, box.letters[0].headers.subject]).toEqual([1, "Shop: Costs of Google Ads have stopped"]); expect(plain(box.letters[0].text)).toContain("The last costs came on 21 Dec 2026.\nLook at the script."); expect(box.letters[0].text).toContain("Open the costs: https://stats.example.com/s1/sources?view=spend");
    // Whoever put it right and has it break again on the same day hears of it again. Whoever calls remembers what was told.
    const first = await tellOnce(site, "ads google", broken); await sendDue(async () => {}); expect([first, box.letters.length]).toEqual([{ told: "ads google" }, 1]);
    expect(await tellOnce(site, undefined, broken)).toEqual({ told: "ads google" }); await sendDue(async () => {}); expect(box.letters).toHaveLength(2);
    // Where nobody would hear of it nothing is written down, and it is tried again the next time.
    expect(await tellBroken(await makeSite("s2", { alert_emails: [] }), broken)).toBe(false); expect(await sql("select 1 from frondsight.sent where site_id = 's2'")).toEqual([]);
  });
  it("tells a program that wants to know which account was erased, and forgets the id with the message", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const address = "https://hooks.example.com/in", discord = chats.discord(), { people: [jo], site } = await shop(["jo"]), by = { id: jo.id, admin: true }, robot = await addHook("s1", by, { name: "Robot", address }), chat = await addHook("s1", by, { address: discord.url }), program = chats.channel(address, robot.secret);
    for (const { hook } of [robot, chat]) { await changeHook("s1", hook.id, by, { erased: true }); await testHook(site, hook.id); }
    // A chat keeps what it was told, so it hears of nobody who was erased, whatever a form sends.
    expect((await listHooks("s1")).map(hook => [hook.kind, hook.erased])).toEqual([["own", true], ["discord", false]]);
    for (const id of ["acme", "globex", "initech"]) await insert("accounts", { site_id: "s1", id });
    const about = () => sql("select place, about from frondsight.sent order by id"); discord.seen.length = 0;
    expect(await eraseAccount("s1", "acme")).toMatchObject({ found: true }); expect(await about()).toMatchObject([{ place: `hook:${robot.hook.id}`, about: { facts: { account: "acme" } } }]);
    await sendDue(async () => {}); expect(JSON.parse(program.came.at(-1)!.body)).toMatchObject({ type: "account.erased", data: { account: "acme", site: { id: "s1", name: "Shop" } } });
    expect(JSON.stringify(await sql("select * from frondsight.sent"))).not.toContain("acme"); expect([discord.seen, box.letters]).toEqual([[], []]);
    // Nor does it stay when the program never answers, and nothing goes out for an id that was not there.
    program.answer = response => { response.writeHead(500).end(); }; await eraseAccount("s1", "globex"); await sendDue(async () => {}); expect(JSON.stringify(await about())).toContain("globex");
    await sql("update frondsight.sent set at = now() - interval '3 days', try_at = now() where try_at is not null"); await sendDue(async () => {}); expect((await about()).map(row => row.about)).toEqual([null, null]);
    expect(await eraseAccount("s1", "nobody")).toMatchObject({ found: false }); await changeHook("s1", robot.hook.id, by, { erased: false }); await eraseAccount("s1", "initech"); expect(await about()).toHaveLength(2);
  });
});
