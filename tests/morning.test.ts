import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "../app/api/unsubscribe/route.ts";
import { endMorning, hoursAround, morningNow, morningOf, nextMorning, saveMorning, sendMornings } from "../lib/alerts/morning.ts";
import { runChores } from "../lib/chores/run.ts";
import { mornings } from "../lib/chores/mornings.ts";
import type { Outside } from "../lib/core/outside.ts";
import { forgetSite, type Site } from "../lib/core/sites.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { addDevice } from "../lib/push/devices.ts";
import { pushKey } from "../lib/push/send.ts";
import { resolveRange } from "../lib/query/range.ts";
import { closeSite, removeClosed } from "../lib/workspace/close.ts";
import { plain } from "./chat-services.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop, UA, workspaceIn } from "./helpers.ts";
import { openMailbox } from "./mailbox.ts";
import { openPushService } from "./push-service.ts";

const holder = globalThis as unknown as { __frondsightOutside?: Outside };
let box: Awaited<ReturnType<typeof openMailbox>>, phones: Awaited<ReturnType<typeof openPushService>>, off = () => {};
beforeAll(async () => { off = hostedOn(); phones = await openPushService(pushKey()); off(); });
beforeEach(async () => { off(); await box?.close(); box = await openMailbox(); off = hostedOn({ SMTP_URL: box.url, MAIL_FROM: "stats@example.com" }); await reset(); holder.__frondsightOutside = { instead: phones.instead }; });
afterAll(async () => { off(); delete holder.__frondsightOutside; await box.close(); await phones.close(); vi.restoreAllMocks(); await stop(); });

/** Wednesday, 16 December, at eight in the morning in Stockholm. The day it is about is Tuesday the 15th. */
const NOW = new Date("2026-12-16T07:00:00Z"), noon = (day: number) => new Date(Date.UTC(2026, 11, day, 11)), later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
let n = 0;
const come = (when: Date, count: number, over: Record<string, unknown> = {}, site = "s1") => sql(`insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, pageviews, entry_path, exit_path, channel, referrer_host, country, device, browser, os)
  select gen_random_uuid(), $1, $2 || i, $3, $3::timestamptz + interval '1 minute', 1, '/', '/', $4, $5, 'SE', 'Desktop', 'Chrome', 'Windows' from generate_series(1, $6::int) i`, [site, `v${++n}_`, when, over.channel ?? "Direct", over.referrer ?? null, count]);
async function pay(site: Site, account: string, when: Date, amount?: number) {
  await recordServerEvents(site, [{ event: "signup", accountId: account, timestamp: when.toISOString() }, ...(amount ? [{ event: "order", accountId: account, timestamp: when.toISOString(), revenue: amount, currency: site.currency }] : [])], NOW);
  await sql("update frondsight.accounts set created_at = first_seen_at where site_id = $1 and id = $2", [site.id, account]);
}
/** Somebody with a site, and what they chose. It is due at `NOW`. */
async function wants(email: string, sites: string[], over: Record<string, unknown> = {}, workspace?: string) {
  const place = workspace ?? (await sql("select workspace_id from frondsight.sites where id = $1", [sites[0]]))[0].workspace_id, [there] = await sql<{ id: string }>("select m.id from frondsight.members m join frondsight.workspace_members p on p.member_id = m.id where m.email = $1 and p.workspace_id = $2", [email, place]), member = there ?? (await makeMember(email, "admin", place));
  await saveMorning(member.id, { hour: 8, timezone: "Europe/Stockholm", sites, way: "mail", ...over }, later(-60));
  return member;
}
const letters = () => box.letters.map(letter => ({ to: letter.headers.to, subject: plain(letter.headers.subject), text: plain(letter.text).split("\n-- \n")[0].split("\n--\n")[0].trim().replace(/\u00a0/g, " ") }));
const spaces = (text: string) => text.replace(/\u00a0/g, " ");

describe("the hour", () => {
  const next = (hour: number, zone: string, now: string) => { const { last, next: at } = hoursAround(hour, zone, new Date(now)); return [last.toISOString().slice(0, 16), at.toISOString().slice(0, 16)]; };
  it("is that of a clock where the person is, also on the days when the clocks change", () => {
    expect(next(8, "Europe/Stockholm", "2026-12-16T06:59:59Z")).toEqual(["2026-12-15T07:00", "2026-12-16T07:00"]);
    expect(next(8, "Europe/Stockholm", "2026-12-16T07:00:00Z")).toEqual(["2026-12-16T07:00", "2026-12-17T07:00"]);
    // The clocks go forward in the night to 29 March and back in the night to 25 October.
    expect(next(8, "Europe/Stockholm", "2026-03-28T12:00:00Z")).toEqual(["2026-03-28T07:00", "2026-03-29T06:00"]);
    expect(next(8, "Europe/Stockholm", "2026-10-24T12:00:00Z")).toEqual(["2026-10-24T06:00", "2026-10-25T07:00"]);
    expect(next(23, "Europe/Stockholm", "2026-03-29T12:00:00Z")).toEqual(["2026-03-28T22:00", "2026-03-29T21:00"]);
    expect(next(0, "Europe/Stockholm", "2026-10-25T12:00:00Z")).toEqual(["2026-10-24T22:00", "2026-10-25T23:00"]);
    // Two in the morning is skipped on the one night and comes twice in the other. It is one message each time.
    expect(next(2, "Europe/Stockholm", "2026-03-28T12:00:00Z")[1]).toBe("2026-03-29T01:00");
    expect(next(2, "Europe/Stockholm", "2026-03-29T01:00:00Z")[1]).toBe("2026-03-30T00:00");
    const first = next(2, "Europe/Stockholm", "2026-10-24T12:00:00Z")[1]; expect(next(2, "Europe/Stockholm", `${first}:00Z`)[1]).toBe("2026-10-26T01:00");
    expect(next(8, "Pacific/Auckland", "2026-12-16T07:00:00Z")).toEqual(["2026-12-15T19:00", "2026-12-16T19:00"]); expect(next(7, "Asia/Kathmandu", "2026-12-16T07:00:00Z")).toEqual(["2026-12-16T01:15", "2026-12-17T01:15"]);
  });
  it("is one o'clock where a day has no midnight, so that no day goes untold", () => {
    // At 23:00 the evening before, the last whole day would be the one that was told the day before.
    expect(next(0, "America/Santiago", "2026-09-05T12:00:00Z")).toEqual(["2026-09-05T04:00", "2026-09-06T04:00"]); expect(next(0, "America/Santiago", "2026-09-06T12:00:00Z")).toEqual(["2026-09-06T04:00", "2026-09-07T03:00"]);
    expect(next(0, "America/Havana", "2026-03-07T12:00:00Z")).toEqual(["2026-03-07T05:00", "2026-03-08T05:00"]);
  });
  it("is found for every hour of a year in places where the clocks do odd things", () => {
    for (const [zone, hour] of [["America/Santiago", 0], ["Africa/Cairo", 0], ["Australia/Lord_Howe", 2], ["Asia/Beirut", 23], ["America/St_Johns", 1]] as const) {
      let now = new Date("2026-01-01T00:00:00Z"), times = 0;
      for (; now < new Date("2027-01-01T00:00:00Z"); times++) { const at = hoursAround(hour, zone, now).next, gap = at.getTime() - now.getTime(); if (times && !(gap >= 22.5 * 3_600_000 && gap <= 25.5 * 3_600_000)) throw new Error(`${zone} ${hour}: ${now.toISOString()} to ${at.toISOString()}`); now = at; }
      expect(times, `${zone} ${hour}`).toBeGreaterThanOrEqual(365); expect(times).toBeLessThanOrEqual(366);
    }
  });
});

describe("what it says", () => {
  it("names the day, and puts what the overview shows beside the same day a week before", async () => {
    const site = await makeSite("s1", { name: "Acme" }); await come(noon(1), 1); await come(noon(8), 20); await pay(site, "old", noon(8), 49);
    await come(noon(15), 30, { channel: "Organic search", referrer: "google.com" }); await come(noon(15), 12); await come(noon(14), 99); await come(noon(16), 5); await pay(site, "ann", noon(15), 98); await pay(site, "bo", noon(15));
    await wants("jo@example.com", ["s1"]); await sendMornings(undefined, NOW);
    expect(letters()).toEqual([{ to: "jo@example.com", subject: expect.stringMatching(/^Yesterday on Acme: 42 visitors, 2 new accounts, 1 new paying account, SEK\s98 in revenue$/), text: [
      "Tuesday 15 December, beside the same day a week before.", "", "Acme", "- 42 visitors, 20 a week before", "- 2 new accounts, 1 a week before", "- 1 new paying account, 1 a week before", "- SEK 98 in revenue, SEK 49 a week before", "- Top referring site: google.com (30)",
      "", "Open the overview: https://stats.example.com/s1?range=custom&from=2026-12-15&to=2026-12-15",
    ].join("\n") }]);
    const { headers, text } = box.letters[0]; expect(headers["list-unsubscribe-post"]).toBe("List-Unsubscribe=One-Click"); expect(plain(text)).toContain("You get this because you asked for the numbers of every morning. You can change that or end it in your account (https://stats.example.com/account).");
  });
  it("is one message for several sites, each with its own last day", async () => {
    const workspace = await workspaceIn("open"); await makeSite("s1", { name: "Acme", workspace_id: workspace }); await makeSite("s2", { name: "Shop", workspace_id: workspace, timezone: "America/Los_Angeles" }); await makeSite("s3", { name: "Empty", workspace_id: workspace });
    await come(noon(1), 1); await come(noon(15), 3); await come(new Date("2026-12-14T20:00:00Z"), 7, {}, "s2"); await come(new Date("2026-12-15T20:00:00Z"), 1, {}, "s2");
    await wants("jo@example.com", ["s2", "s1", "s3"], {}, workspace); await sendMornings(undefined, NOW);
    // At eight in Stockholm it is still Tuesday in Los Angeles, so the last whole day there is Monday. What never counted anything is left out.
    expect(letters()).toEqual([{ to: "jo@example.com", subject: "The last day: 7 visitors on Shop, 3 visitors on Acme", text: [
      "The last whole day of each site, beside the same day a week before.", "", "Shop", "- 7 visitors on Monday", "- Counting began on this day, so it is not a whole one.", "- Open Shop (https://stats.example.com/s2?range=custom&from=2026-12-14&to=2026-12-14)", "", "Acme", "- 3 visitors yesterday, 0 a week before", "- Open Acme (https://stats.example.com/s1?range=custom&from=2026-12-15&to=2026-12-15)",
      "", "Open all sites: https://stats.example.com/sites",
    ].join("\n") }]);
    // Whoever reads it an hour later, when that Tuesday is over there as well, still comes to the Monday that it tells of.
    const { searchParams } = new URL(/https:\S+\/s2\?[^)\s]+/.exec(plain(box.letters[0].text))![0]), { from, to } = resolveRange(Object.fromEntries(searchParams), "America/Los_Angeles", later(90)); expect([from, to]).toEqual([new Date("2026-12-14T08:00:00Z"), new Date("2026-12-15T08:00:00Z")]);
    expect(box.letters[0].html).toMatch(/>Shop<\/th><th[^>]*>Monday<\/th><\/tr>/); expect(box.letters[0].html).toMatch(/>Acme<\/th><th[^>]*>Yesterday<\/th><th[^>]*>Week before<\/th>/);
  });
  it("says when a day is not whole, and shows no visitors where only servers report", async () => {
    const workspace = await workspaceIn("open"), site = await makeSite("s1", { name: "Servers", workspace_id: workspace }); await pay(site, "old", noon(1)); await pay(site, "ann", noon(15));
    await insert("usage", { workspace_id: workspace, day: "2026-12-15", refused: 1_204 });
    await wants("jo@example.com", ["s1"], {}, workspace); await sendMornings(undefined, NOW);
    expect(letters()[0]).toMatchObject({ subject: "Yesterday on Servers: 1 new account", text: expect.stringContaining("- 1 new account, 0 a week before\n- 1,204 events from 15 December (UTC) were not taken in, so that day shows too little.") });
  });
});

describe("when it goes", () => {
  it("goes once to each, however many processes there are, and then the next morning", async () => {
    const workspace = await workspaceIn("open"); await makeSite("s1", { name: "Acme", workspace_id: workspace }); await come(noon(1), 1); await come(noon(15), 3);
    const people: { id: string }[] = []; for (let i = 0; i < 8; i++) people.push(await wants(`p${i}@example.com`, ["s1"], {}, workspace)); await wants("evening@example.com", ["s1"], { hour: 20 }, workspace);
    expect(await sendMornings(undefined, later(-1))).toBe(false); expect(box.letters).toHaveLength(0);
    await Promise.all([sendMornings(undefined, NOW), sendMornings(undefined, NOW), sendMornings(undefined, NOW)]);
    expect(letters().map(letter => letter.to).sort()).toEqual(people.map((_, i) => `p${i}@example.com`));
    await sendMornings(undefined, later(5)); expect(box.letters).toHaveLength(8);
    expect(await morningOf(people[0].id)).toMatchObject({ nextAt: new Date("2026-12-17T07:00:00Z"), sentAt: expect.any(Date), lastError: null });
    await sendMornings(undefined, new Date("2026-12-16T19:00:00Z")); expect(letters().slice(8).map(letter => letter.to)).toEqual(["evening@example.com"]);
    await sendMornings(undefined, new Date("2026-12-17T07:00:30Z")); expect(box.letters).toHaveLength(17);
  });
  it("is tried again while the mail server is away, but not into the afternoon", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await makeSite("s1", { name: "Acme" }); await come(noon(1), 1); const { id } = await wants("jo@example.com", ["s1"]); box.refuse = () => "later";
    await sendMornings(undefined, NOW); expect(await morningOf(id)).toMatchObject({ nextAt: later(15), sentAt: null, lastError: "The mail could not be sent." });
    await sendMornings(undefined, later(10)); expect((await morningOf(id))!.nextAt).toEqual(later(15)); box.refuse = () => false;
    await sendMornings(undefined, later(15)); expect(letters()).toHaveLength(1); expect(await morningOf(id)).toMatchObject({ nextAt: later(24 * 60), lastError: null });
    // The fourth hour is the last.
    box.refuse = () => "later"; await sql("update frondsight.mornings set next_at = $1", [later(239)]); await sendMornings(undefined, later(239)); expect((await morningOf(id))!.nextAt).toEqual(later(24 * 60));
    box.refuse = () => false; await sql("update frondsight.mornings set next_at = $1", [NOW]); await sendMornings(undefined, later(300)); expect(letters()).toHaveLength(1);
    expect(await morningOf(id)).toMatchObject({ nextAt: later(24 * 60), lastError: "It was too late in the day, so it was left out." });
    // An address that is turned away for good waits for the next morning.
    box.refuse = () => true; await sql("update frondsight.mornings set next_at = $1", [NOW]); await sendMornings(undefined, NOW); expect(await morningOf(id)).toMatchObject({ nextAt: later(24 * 60), lastError: "The mail server takes nothing for jo@example.com." });
  });
  it("is work of the background that asks for its turn when somebody saves it", async () => {
    await makeSite(); await come(new Date(Date.now() - 26 * 3_600_000), 2); const { id } = await makeMember("jo@example.com", "admin", (await sql("select workspace_id from frondsight.sites"))[0].workspace_id);
    const { hour } = { hour: new Date().getUTCHours() }; await saveMorning(id, { hour, timezone: "UTC", sites: ["s1"], way: "mail" });
    expect((await sql("select next_at <= now() as due from frondsight.chores where id = 'mornings'"))[0].due).toBe(true); await sql("update frondsight.mornings set next_at = now()");
    await runChores("outside", { chores: [mornings], fresh: true }); expect(box.letters).toHaveLength(1);
    expect(await nextMorning()).toBe(15); await sql("update frondsight.mornings set next_at = now() + interval '3 minutes'"); expect(await nextMorning()).toBeCloseTo(3, 1);
    await endMorning(id); expect(await nextMorning()).toBe(15); expect(await morningOf(id)).toBeUndefined();
  });
});

describe("who gets it", () => {
  it("is asked again each time: what somebody may not see any more is left out, and without any site it ends", async () => {
    const [mine, theirs] = [await workspaceIn("open"), await workspaceIn("open")]; await makeSite("s1", { name: "Acme", workspace_id: mine }); await makeSite("s2", { name: "Secret", workspace_id: theirs }); await come(noon(1), 1); await come(noon(15), 3); await come(noon(1), 1, {}, "s2"); await come(noon(15), 9, {}, "s2");
    const jo = await makeMember("jo@example.com", "viewer", mine); await makeMember("jo@example.com", "viewer", theirs); await wants("jo@example.com", ["s1", "s2"], {}, mine);
    const again = async () => { box.letters.length = 0; await sql("update frondsight.mornings set next_at = $1", [NOW]); await sendMornings(undefined, NOW); return letters().map(letter => letter.subject); };
    expect(await again()).toEqual(["Yesterday: 3 visitors on Acme, 9 visitors on Secret"]);
    await sql("update frondsight.workspace_members set only_sites = '{s1}' where workspace_id = $1 and member_id = $2", [theirs, jo.id]); expect(await again()).toEqual(["Yesterday on Acme: 3 visitors"]);
    await sql("update frondsight.workspace_members set only_sites = null"); await sql("delete from frondsight.workspace_members where workspace_id = $1", [theirs]); expect(await again()).toEqual(["Yesterday on Acme: 3 visitors"]);
    // A workspace whose reports are closed says nothing for the time being.
    await sql("update frondsight.workspaces set suspended_at = now() where id = $1", [mine]); (globalThis as any).__frondsightStandings?.clear(); expect(await again()).toEqual([]); expect(await morningOf(jo.id)).toBeDefined();
    await sql("update frondsight.workspaces set suspended_at = null where id = $1", [mine]); (globalThis as any).__frondsightStandings?.clear(); await sql("delete from frondsight.workspace_members"); expect(await again()).toEqual([]); expect(await morningOf(jo.id)).toBeUndefined();
  });
  it("loses a site that is deleted for good, and ends with the last one", async () => {
    const { workspace_id } = await makeSite("s1"); await makeSite("s2", { workspace_id }); const { id } = await wants("jo@example.com", ["s1", "s2"]), kept = async () => (await sql("select sites from frondsight.mornings where member_id = $1", [id])).map(row => row.sites), month = new Date(Date.now() + 31 * 86_400_000);
    await closeSite("s1"); expect(await kept()).toEqual([["s1", "s2"]]); await removeClosed(month); expect(await kept()).toEqual([["s2"]]); await closeSite("s2"); await removeClosed(month); expect(await kept()).toEqual([]);
  });
  it("can choose only what they may see, and an hour that a clock has", async () => {
    await makeSite("s1"); await makeSite("s2"); const { id } = await wants("jo@example.com", ["s1"]), first = await morningOf(id), save = (over: Record<string, unknown>) => saveMorning(id, { hour: "7", timezone: "Europe/Stockholm", sites: ["s1"], way: "mail", ...over }).then(() => "saved", (error: Error) => error.message);
    for (const hour of ["", null, undefined, "24", "-1", "7.5", "seven", "1e1", ["7", "8"]]) expect(await save({ hour }), String(hour)).toBe("Choose an hour.");
    for (const timezone of ["", null, "Mars/Phobos", "'; drop table x"]) expect(await save({ timezone }), String(timezone)).toBe("The time zone of this browser is not known here. Set another one on this device, then try again.");
    for (const sites of [[], ["s2"], ["nowhere"], "s1", null, [null, { a: 1 }]]) expect(await save({ sites }), JSON.stringify(sites)).toBe("Choose at least one site.");
    expect(await save({ way: "phone" })).toBe("None of your devices gets messages. Switch them on there first."); expect(await morningOf(id)).toEqual(first);
    expect(await save({ sites: ["s2", "s1", "s1"] })).toBe("saved"); expect(await morningOf(id)).toMatchObject({ hour: 7, sites: ["s1"], way: "mail" });
    const workspace = (await sql("select workspace_id from frondsight.sites where id = 's1'"))[0].workspace_id; for (let i = 0; i < 20; i++) await makeSite(`m${i}`, { workspace_id: workspace });
    expect(await save({ sites: ["s1", ...Array.from({ length: 20 }, (_, i) => `m${i}`)] })).toBe("Choose 20 sites at most. All of them stand in one message."); vi.stubEnv("SMTP_URL", ""); expect(await save({})).toBe("Mail cannot be sent right now."); vi.unstubAllEnvs();
  });
  it("can see one at once, and hears why there is none", async () => {
    await makeSite("s1", { name: "Acme" }); const { id } = await makeMember("jo@example.com", "admin", (await sql("select workspace_id from frondsight.sites"))[0].workspace_id), now = () => morningNow(id, NOW).then(() => "sent", (error: Error) => error.message);
    expect(await now()).toBe("Switch the message on first."); await wants("jo@example.com", ["s1"]); const chosen = await morningOf(id);
    expect(await now()).toBe("Nothing was counted at these sites on their last day, so there is nothing to send yet."); await come(noon(1), 1); expect(await now()).toBe("sent"); expect(letters()[0].subject).toBe("Yesterday on Acme: 0 visitors"); expect(await morningOf(id)).toEqual(chosen);
    box.refuse = () => true; expect(await now()).toBe("The mail server takes nothing for jo@example.com."); await sql("delete from frondsight.workspace_members"); expect(await now()).toBe("You cannot open any of these sites any more. Choose others.");
    for (let i = 0; i < 25; i++) await now(); expect(await now()).toBe("That was a lot at once. Wait a minute, then try again.");
  });
});

describe("on a phone", () => {
  it("says it in short, and only that it is there where others can read along", async () => {
    const site = await makeSite("s1", { name: "Acme" }); await come(noon(1), 1); await come(noon(8), 20); await come(noon(15), 30, { referrer: "google.com" }); await pay(site, "ann", noon(15), 98); await sql("update frondsight.sites set currency = 'SEK'"); forgetSite("s1");
    const member = await makeMember("jo@example.com", "admin", site.workspace_id), [open, shy] = [phones.browser(), phones.browser()];
    await addDevice(member.id, { address: open.address, userAgent: UA }); await addDevice(member.id, { address: shy.address, userAgent: UA, short: true }); await sql("update frondsight.push_devices set created_at = now() - interval '1 day'");
    await wants("jo@example.com", ["s1"], { way: "phone" }); await sendMornings(undefined, NOW);
    expect(box.letters).toHaveLength(0); expect(open.shown.map(({ title, body, navigate }) => [title, spaces(body), navigate])).toEqual([["Yesterday on Acme", "30 visitors, 1 new account, 1 new paying account, SEK 98 in revenue. A week before: 20, 0, 0, SEK 0. Top referring site: google.com (30).", "https://stats.example.com/s1?range=custom&from=2026-12-15&to=2026-12-15"]]);
    expect(shy.shown.map(({ title, body }) => [title, body])).toEqual([["The numbers of yesterday are here", ""]]);
    // Nobody gets a mail that they did not ask for when the last device is gone.
    await sql("delete from frondsight.push_devices"); await sql("update frondsight.mornings set next_at = $1", [NOW]); await sendMornings(undefined, NOW); expect(box.letters).toHaveLength(0); expect((await morningOf(member.id))!.lastError).toBe("None of your devices gets messages. Switch them on there first.");
  });
  it("names each of several sites with a tap to all of them", async () => {
    const workspace = await workspaceIn("open"); for (const [id, name, count] of [["s1", "Acme", 3], ["s2", "Shop", 9]] as const) { await makeSite(id, { name, workspace_id: workspace }); await come(noon(1), 1, {}, id); await come(noon(15), count, {}, id); }
    const member = await makeMember("jo@example.com", "admin", workspace), phone = phones.browser(); await addDevice(member.id, { address: phone.address, userAgent: UA }); await sql("update frondsight.push_devices set created_at = now() - interval '1 day'");
    await wants("jo@example.com", ["s1", "s2"], { way: "phone" }, workspace); await sendMornings(undefined, NOW);
    expect(phone.shown).toMatchObject([{ title: "Yesterday on 2 sites", body: "Acme: 3 visitors. Shop: 9 visitors.", navigate: "https://stats.example.com/sites" }]);
  });
});

describe("how it ends", () => {
  it("stops by the link in the mail, for whoever still has that address, and only by its button", async () => {
    await makeSite("s1", { name: "Acme" }); await come(noon(1), 1); const { id } = await wants("jo@example.com", ["s1"]); await sendMornings(undefined, NOW);
    const link = /<(https:[^>]+)>/.exec(box.letters[0].headers["list-unsubscribe"])![1], get = async () => (await GET(new Request(link))).text(), post = async () => (await POST(new Request(link, { method: "POST", body: "List-Unsubscribe=One-Click" }))).text();
    expect(link).toContain(`t=${id}.morning.`); expect(await get()).toContain("Press the button, and this address no longer gets the numbers of every morning."); expect(await morningOf(id)).toBeDefined();
    // Somebody else may read the old address by now.
    await sql("update frondsight.members set email = 'new@example.com' where id = $1", [id]); await post(); expect(await morningOf(id)).toBeDefined(); await sql("update frondsight.members set email = 'jo@example.com' where id = $1", [id]);
    const stopped = await post(); expect(stopped).toContain("This address no longer gets the numbers of every morning."); expect(stopped).toContain("You can switch them on again in your account."); expect(stopped).not.toContain("<button"); expect(await morningOf(id)).toBeUndefined();
    expect(await get()).toContain("<h1>Stopped</h1>"); await sendMornings(undefined, later(24 * 60)); expect(box.letters).toHaveLength(1);
    expect((await GET(new Request(link.replace(id, id.replace(/^./, id[0] === "a" ? "b" : "a"))))).status).toBe(400);
  });
  it("says goodbye once when nothing has come in for four weeks, and comes back by itself", async () => {
    await makeSite("s1", { name: "Acme" }); await come(new Date("2026-11-18T03:00:00Z"), 1); const { id } = await wants("jo@example.com", ["s1"]), at = async (now: Date) => { box.letters.length = 0; await sql("update frondsight.mornings set next_at = $1", [now]); await sendMornings(undefined, now); return letters().map(letter => letter.subject); };
    expect(await at(later(-24 * 60))).toEqual(["Yesterday on Acme: 0 visitors"]); expect(await at(NOW)).toEqual(["Acme: the last message for now"]); expect(letters()[0].text).toContain("Nothing has come in for Acme for four weeks, so the message of every morning stops here. It starts again by itself with the next visit or event.");
    expect(await at(later(24 * 60))).toEqual([]); expect(await morningOf(id)).toMatchObject({ lastError: null }); await come(noon(17), 2); expect(await at(new Date("2026-12-18T07:00:00Z"))).toEqual(["Yesterday on Acme: 2 visitors"]);
  });
});
