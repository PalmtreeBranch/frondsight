import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sendDue } from "../lib/alerts/due.ts";
import { testRule } from "../lib/alerts/preview.ts";
import { raise, raiseOff } from "../lib/alerts/raise.ts";
import { evaluateAlerts } from "../lib/alerts/rules.ts";
import { sendAgain } from "../lib/alerts/sent.ts";
import { setStop, stopOf } from "../lib/alerts/stops.ts";
import { tellSite } from "../lib/alerts/tell.ts";
import { summaryNow } from "../lib/alerts/weekly.ts";
import { placesFor, waysOf } from "../lib/alerts/where.ts";
import { runChores } from "../lib/chores/run.ts";
import { pool } from "../lib/core/db.ts";
import type { Outside } from "../lib/core/outside.ts";
import { siteById, type Site } from "../lib/core/sites.ts";
import { addHook, listHooks, testHook } from "../lib/hooks/hooks.ts";
import { eraseAccount } from "../lib/ingest/erase.ts";
import { addDevice } from "../lib/push/devices.ts";
import { pushKey } from "../lib/push/send.ts";
import { openChats } from "./chat-services.ts";
import { hostedOn, insert, keepInside, makeMember, makeSite, reset, sql, stop, UA } from "./helpers.ts";
import { openMailbox } from "./mailbox.ts";
import { openPushService } from "./push-service.ts";
import { signedIn } from "./signed-in.ts";

const holder = globalThis as unknown as { __frondsightOutside?: Outside };
let chats: Awaited<ReturnType<typeof openChats>>, push: Awaited<ReturnType<typeof openPushService>>, box: Awaited<ReturnType<typeof openMailbox>>, undo: () => void;
beforeAll(async () => { chats = await openChats(); push = await openPushService((undo = hostedOn(), pushKey())); box = await openMailbox(); undo(); undo = hostedOn({ SMTP_URL: box.url, MAIL_FROM: "stats@example.com" }); });
beforeEach(async () => { await reset(); await keepInside(); box.letters.length = 0; holder.__frondsightOutside = { instead: to => push.instead(to) ?? chats.instead(to) }; });
afterAll(async () => { delete holder.__frondsightOutside; await chats.close(); await push.close(); await box.close(); undo(); await stop(); });

const ADDRESS = "https://hooks.example.com/in", waiting = () => sql("select place, attempts, delivered_at is not null as sent, try_at is not null as again, about from frondsight.sent order by id");
/** A shop, somebody who gets its mails, a chat and a program that took their test, and two accounts that went quiet. */
async function shop(emails = ["jo@example.com"]) {
  const site = await makeSite("s1", { name: "Shop", alert_emails: emails }), jo = await makeMember("jo@example.com", "admin", site.workspace_id), by = { id: jo.id, admin: true }, discord = chats.discord();
  const chat = await addHook("s1", by, { name: "Team", address: discord.url }), own = await addHook("s1", by, { name: "Robot", address: ADDRESS }), program = chats.channel(ADDRESS, own.secret);
  for (const { hook } of [chat, own]) expect(await testHook(site, hook.id)).toMatchObject({ ok: true });
  for (const channel of [discord, program]) { channel.seen.length = 0; channel.came.length = 0; }
  return { site, jo, by, discord, program, chat: chat.hook, own: own.hook };
}
async function wentQuiet(...accounts: string[]) {
  await insert("alert_rules", { site_id: "s1", name: "Went quiet", kind: "quiet", config: JSON.stringify({ event: { event: "call" }, days: 7 }), created_at: new Date(Date.now() - 30 * 86_400_000) });
  for (const id of accounts) { await insert("accounts", { site_id: "s1", id, first_seen_at: new Date(Date.now() - 40 * 86_400_000), last_seen_at: new Date(Date.now() - 8 * 86_400_000) }); await insert("events", { site_id: "s1", account_id: id, name: "call", source: "server", ts: new Date(Date.now() - 8 * 86_400_000) }); }
}
const later = () => sql("update frondsight.sent set try_at = now() where try_at is not null");

describe("where messages go besides Slack and mail", () => {
  it("brings an alert to a chat, a program and a phone, and names no account on the phone", async () => {
    const { site, jo, discord, program } = await shop(), browser = push.browser(); await addDevice(jo.id, { address: browser.address, userAgent: UA }); await wentQuiet("acme", "globex");
    expect(await evaluateAlerts((await siteById("s1", true))!)).toMatchObject({ fired: 2, delivered: 2 });
    // Nobody waits for them: they stand in a list, and the small work in the background takes them from there.
    expect((await waiting()).map(row => [row.place.split(":")[0], row.sent, row.about.accounts.sort()])).toEqual(["mail", "hook", "hook", "phone"].map(place => [place, false, ["acme", "globex"]])); expect(box.letters).toEqual([]);
    await runChores("outside", { fresh: true });
    expect(discord.seen).toHaveLength(1); expect(discord.seen[0].text).toContain("Went quiet: 2 accounts"); expect(discord.seen[0].text).toContain("acme");
    const told = JSON.parse(program.came[0].body); expect(told).toMatchObject({ type: "alert.accounts", data: { site: { id: "s1", name: "Shop" }, alerts: [{ name: "Went quiet", kind: "quiet" }] } }); expect(told.data.alerts[0].accounts.map((account: { id: string }) => account.id).sort()).toEqual(["acme", "globex"]);
    expect(browser.shown).toMatchObject([{ title: "Went quiet: 2 accounts" }]); expect(JSON.stringify(browser.shown)).not.toMatch(/acme|globex/); expect(browser.shown[0].navigate).toMatch(/\/s1\/alerts\/[0-9a-f-]{36}$/);
    // The words stay for whoever wants to read them later, and nothing comes twice.
    expect((await waiting()).map(row => [row.sent, row.again, row.about.went.subject])).toEqual(Array(4).fill([true, false, "Went quiet: 2 accounts"]));
    await evaluateAlerts(site); await runChores("outside", { fresh: true }); expect([discord.seen.length, program.came.length, browser.shown.length, box.letters.length]).toEqual([1, 1, 1, 1]);
  });
  it("tries again where nothing arrived, and holds up nobody else", async () => {
    const { discord, program, own } = await shop(); await wentQuiet("acme"); program.answer = (response, nth) => { if (nth <= 1) response.writeHead(503).end(); };
    await evaluateAlerts((await siteById("s1", true))!); await sendDue(async () => {}); expect(discord.seen).toHaveLength(1);
    expect((await waiting()).map(row => [row.place.split(":")[0], row.sent, row.again])).toEqual([["mail", true, false], ["hook", true, false], ["hook", false, true]]); expect((await listHooks("s1")).find(hook => hook.id === own.id)).toMatchObject({ error: "hooks.example.com answered 503. Something broke over there." });
    await later(); await sendDue(async () => {}); expect(program.seen).toHaveLength(1); expect((await waiting()).map(row => row.sent)).toEqual([true, true, true]); expect([discord.seen.length, box.letters.length]).toEqual([1, 1]);
    // Both tries carry the same id, so the program can tell that it is one message.
    expect(new Set(program.came.map(({ headers }) => headers["webhook-id"])).size).toBe(1);
  });
  it("is enough when nothing else is set up", async () => {
    const { discord } = await shop([]); await wentQuiet("acme"); const site = (await siteById("s1", true))!, places = async () => { const { places, none } = placesFor(await waysOf(site)); return none ?? places.map(way => way.name); }; expect(await places()).toEqual(["Team", "Robot"]);
    expect(await evaluateAlerts(site)).toMatchObject({ delivered: 1 }); await sendDue(async () => {}); expect(discord.seen).toHaveLength(1); expect(box.letters).toEqual([]);
    await sql("update frondsight.hooks set enabled = false"); expect(await places()).toBe('"Team" is switched off under Settings, Notifications.'); await sql("update frondsight.hooks set enabled = true, last_at = null"); expect(await places()).toBe('"Team" has not taken a test yet. Send one under Settings, Notifications.');
  });
  it("leads from a test to a page that is there, also when nothing has happened yet that it could be about", async () => {
    const { site, jo, discord, program } = await shop(), browser = push.browser(), done = { event: "call" }; await addDevice(jo.id, { address: browser.address, userAgent: UA });
    for (const [kind, config] of [["event", { event: done }], ["payment", { which: "all" }], ["trial", { what: "ends" }], ["stuck", { after: "created", until: done, hours: 24 }], ["quiet", { event: "any", days: 7 }]] as const) {
      for (const list of [discord.seen, program.came, browser.shown, box.letters]) list.length = 0;
      expect((await testRule(site, { kind, config, body: "{{account}}: {{link}}" })).map(({ ok }) => ok), kind).toEqual([true, true, true, true]);
      const all = JSON.stringify([discord.seen, program.came, browser.shown, box.letters]); expect(all, kind).toContain("acct_1024"); expect(all, kind).toContain("https://stats.example.com/s1"); expect(all, kind).not.toContain("/accounts/");
    }
  });
  it("sends the summary of a week to chats and programs, and wakes no phone for it", async () => {
    const { site, jo, discord, program } = await shop(), browser = push.browser(); await addDevice(jo.id, { address: browser.address, userAgent: UA });
    expect(await tellSite(pool(), site, await waysOf(site, "weekly"), { kind: "weekly", key: "weekly:1", about: { type: "summary.week", path: "/s1", message: { subject: "Shop: last week", intro: "12 visitors.", lines: [] } } })).toBe(3); await sendDue(async () => {}); expect(box.letters).toHaveLength(1);
    expect(discord.seen).toHaveLength(1); expect(JSON.parse(program.came[0].body).type).toBe("summary.week"); expect(browser.shown).toEqual([]);
  });
  it("takes a message along that waits when an account in it is erased", async () => {
    const { site } = await shop(); await wentQuiet("acme", "globex"); await evaluateAlerts((await siteById("s1", true))!); expect(await waiting()).toHaveLength(3);
    await eraseAccount(site.id, "acme"); expect(JSON.stringify(await sql("select * from frondsight.sent"))).not.toContain("acme"); expect(await waiting()).toEqual([]);
  });
  it("is silenced by no name that a stranger chose, however it is cut", async () => {
    // The name of an account is the start of its id, and here that ends in the middle of a sign.
    const { site, discord } = await shop(), odd = `${"a".repeat(7)}\u{1f600}${"b".repeat(9)}`; await wentQuiet("acme", odd);
    expect(await evaluateAlerts((await siteById("s1", true))!)).toMatchObject({ fired: 2, delivered: 2 }); await sendDue(async () => {}); expect(discord.seen).toHaveLength(1); expect(discord.seen[0].text).toContain("aaaaaaa"); expect(discord.seen[0].text).toContain("acme");
    // Whatever else gets into a message, from another company or from a program, is written down as well as it can be.
    expect(await tellSite(pool(), site, await waysOf(site), { kind: "import", key: "odd", about: { type: "message", path: "/s1", message: { subject: "Half \ud83d and\0 none", intro: "", lines: [] } } })).toBe(3);
    expect((await sql("select distinct about->'message'->>'subject' as subject from frondsight.sent where key = 'odd'")).map(row => row.subject)).toEqual(["Half \ufffd and none"]);
    // Postgres reads "acme" where a program wrote a zero byte behind it, so that account is erased, and those who want to hear it do.
    await sql("update frondsight.hooks set erased = true where name = 'Robot'"); expect(await eraseAccount("s1", "acme\0")).toMatchObject({ found: true }); expect((await sql("select about->'facts'->>'account' as account from frondsight.sent where kind = 'erased'"))).toEqual([{ account: "acme" }]);
  });
  it("tells the others when an address is switched off because it is gone for good", async () => {
    const { program } = await shop(); await wentQuiet("acme"); program.answer = response => response.writeHead(410).end();
    await evaluateAlerts((await siteById("s1", true))!); box.letters.length = 0; vi.spyOn(console, "warn").mockImplementation(() => {}); await runChores("outside", { fresh: true });
    expect((await listHooks("s1")).map(hook => [hook.name, hook.enabled])).toEqual([["Team", true], ["Robot", false]]); expect(box.letters.map(letter => letter.headers.subject)).toEqual(["Went quiet: 1 account", 'Messages to "Robot" are switched off']); expect(box.letters[1].text).toContain("https://stats.example.com/s1/settings?tab=notifications"); vi.restoreAllMocks();
  });
  it("tells the admins when there is no other place, or nobody would hear that nothing comes any more", async () => {
    const { site, discord, program } = await shop([]); await makeMember("vic@example.com", "viewer", site.workspace_id); await makeMember("sam@example.com", "admin", site.workspace_id); await setStop(stopOf("s1", "alerts", "sam@example.com"), true);
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => {}); await sql("update frondsight.hooks set enabled = false where name = 'Robot'"); await insert("alert_rules", { site_id: "s1", name: "Broken", kind: "broken", config: "{}", to_whom: JSON.stringify({ hooks: [(await listHooks("s1")).find(hook => hook.name === "Team")!.id] }), enabled: false });
    for (const enabled of [false, true]) {
      // Also when an alert says where that goes, and it is this very place.
      await sql("delete from frondsight.sent"); await sql("update frondsight.alert_rules set enabled = $1", [enabled]); await sql("update frondsight.hooks set enabled = true where name = 'Team'"); box.letters.length = 0; discord.answer = response => response.writeHead(410).end();
      await tellSite(pool(), site, await waysOf(site), { kind: "weekly", key: `w${enabled}`, about: { type: "summary.week", path: "/s1", message: { subject: "Shop: last week", intro: "", lines: [] } } }); await sendDue(raiseOff); await sendDue(raiseOff);
      expect(box.letters.map(letter => [letter.to, letter.headers.subject])).toEqual([[["jo@example.com"], 'Messages to "Team" are switched off']]); expect(box.letters[0].text).toContain("Shop has no other place for its messages, so this went to the admins.");
    }
    expect(program.seen).toEqual([]); quiet.mockRestore();
  });
  it("tells them also when somebody found it out with a test, a summary or another try", async () => {
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => {}), off = 'Messages to "Robot" are switched off', heads = async () => { box.letters.length = 0; await sql("update frondsight.sent set try_at = now() where try_at is not null"); await sendDue(async () => {}); return box.letters.map(letter => letter.headers.subject); };
    for (const send of [
      async (site: Site, place: string) => testRule(site, { kind: "event", config: { event: { event: "signup" } }, where: [place] }), async (site: Site) => summaryNow(site),
      async (site: Site, place: string) => { const { id } = await insert("sent", { site_id: "s1", kind: "event", rule: "Signups", key: "x", place, about: JSON.stringify({ type: "alert.event", path: "/s1", event: "Signup" }), last_error: "No", try_at: null }); return sendAgain(site, id); },
    ]) {
      await reset(); await keepInside(); const { program, own } = await shop(); program.answer = response => response.writeHead(410).end();
      await send((await siteById("s1", true))!, `hook:${own.id}`); expect((await listHooks("s1")).find(hook => hook.id === own.id)!.enabled).toBe(false); expect(await heads()).toEqual([off]); expect(await heads()).toEqual([]);
    }
    quiet.mockRestore();
  });
  it("says once that something stopped working, and nothing about what nobody asked for", async () => {
    const { site, discord } = await shop(), told = { key: "name:stats.example.com:1", subject: "stats.example.com does not lead here any more", lines: ["Visits are missing.", "Put the record back."], path: "/s1/settings?tab=install" };
    await Promise.all([raise(site, "broken", told), raise(site, "broken", told)]); await raise(site, "shield", { ...told, key: "rush" }); await sendDue(async () => {});
    expect(box.letters.map(letter => letter.headers.subject)).toEqual([told.subject]); expect(box.letters[0].text).toContain("Visits are missing.\nPut the record back."); expect(discord.seen).toHaveLength(1);
    await raise(site, "broken", { ...told, key: "name:stats.example.com:2" }); await sendDue(async () => {}); expect(box.letters).toHaveLength(2);
    // Nowhere to send it to is nothing that the part that noticed it can do something about. The list of messages says it.
    const other = await makeSite("s2", { alert_emails: [] }); await raise(other, "broken", told); expect(await sql("select place, last_error, try_at from frondsight.sent where site_id = 's2' and place <> 'raised'")).toEqual([{ place: "none", last_error: "No place is set up under Settings, Notifications.", try_at: null }]);
  });
});

describe("the pages", () => {
  it("lists the addresses of a site without showing one, and the devices of whoever looks", async () => {
    const { jo, discord } = await shop(), browser = push.browser(); await addDevice(jo.id, { address: browser.address, userAgent: UA }); const ann = await signedIn(jo);
    const settings = String(await ann.show((await import("../app/[site]/settings/page.tsx")).default, { site: "s1" }, { tab: "notifications" })); for (const text of ["Team", "Discord", "Robot", "hooks.example.com", "Send a test", "Added by you"]) expect(settings).toContain(text);
    const sam = await signedIn(await makeMember("sam@example.com", "admin", jo.workspace)); expect(String(await sam.show((await import("../app/[site]/settings/page.tsx")).default, { site: "s1" }, { tab: "notifications" }))).toContain("Added by jo@example.com");
    for (const secret of [discord.url, new URL(discord.url).pathname, ADDRESS, "whsec_"]) expect(settings).not.toContain(secret);
    const account = String(await ann.show((await import("../app/account/page.tsx")).default)); expect(account).toContain("Messages on your devices"); expect(account).toContain("No message yet"); expect(account).not.toContain(browser.address.endpoint);
  });
});
