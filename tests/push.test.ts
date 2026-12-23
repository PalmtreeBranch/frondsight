import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { encrypt, hmac } from "../lib/core/secret.ts";
import type { Outside } from "../lib/core/outside.ts";
import { nextTry, TRIES, type Outcome } from "../lib/hooks/outcome.ts";
import { decryptPush, encryptPush, goodKeys, headerFor, pairOf, pushKeys, readVapid, vapid } from "../lib/push/crypto.ts";
import { addDevice, changeDevice, deviceHere, deviceName, forgetDevice, forgetDevices, listDevices, removeDevice, renewDevice, tellPhones, testDevice } from "../lib/push/devices.ts";
import { pushKey, pushProblem, pushText, readPushAddress, sendPush } from "../lib/push/send.ts";
import { hostedOn, inDays, makeMember, makeSite, reset, sql, stop, UA, workspaceIn } from "./helpers.ts";
import { openPushService, type Browser } from "./push-service.ts";

const holder = globalThis as unknown as { __frondsightOutside?: Outside };
let service: Awaited<ReturnType<typeof openPushService>>, before: () => void;
beforeAll(async () => { before = hostedOn(); service = await openPushService(pushKey()); });
beforeEach(async () => { await reset(); holder.__frondsightOutside = { instead: service.instead }; });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
afterAll(async () => { delete holder.__frondsightOutside; await service.close(); before(); await stop(); });

const now = Date.parse("2026-12-23T12:00:00Z"), words = { title: "A payment came in", body: "Growth, EUR 49.00", path: "/s1/payments" };
const error = (work: () => unknown) => { try { work(); } catch (thrown) { return (thrown as Error).message; } return "it worked"; };
const failed = (work: Promise<unknown>) => work.then(() => "it worked", thrown => (thrown as Error).message);
/** Somebody who may see the site, with a phone that was added a while ago. */
async function withPhone(email = "jo@example.com", workspace?: string) {
  const member = await makeMember(email, "admin", workspace), browser = service.browser(), device = await addDevice(member.id, { address: browser.address, userAgent: UA });
  await sql("update frondsight.push_devices set created_at = now() - interval '1 day' where id = $1", [device.id]);
  return { member, browser, device };
}
const row = async (id: string) => (await sql("select * from frondsight.push_devices where id = $1", [id]))[0];

describe("a message for one browser", () => {
  // https://www.rfc-editor.org/rfc/rfc8291.txt, section 5 and appendix A.
  const rfc = {
    text: "When I grow up, I want to be a watermelon", auth: "BTBZMqHH6r4Tts7J_aSIgg", browser: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
    p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", once: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", salt: "DGv6ra1nlYgDCS1FRnbzlw",
    body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
  };
  it("is closed the way the standard's example is, byte for byte", () => {
    const body = encryptPush(rfc.text, rfc.p256dh, rfc.auth, { salt: Buffer.from(rfc.salt, "base64url"), privateKey: Buffer.from(rfc.once, "base64url") });
    expect(Buffer.from(body).toString("base64url")).toBe(rfc.body);
    expect(decryptPush(body, rfc.browser, rfc.auth)).toBe(rfc.text);
  });
  it("comes out as it went in, and is another one each time", () => {
    for (const text of ["", "å", "€ 1,000 \u{1f600}", "x".repeat(3_993)]) expect(decryptPush(encryptPush(text, rfc.p256dh, rfc.auth), rfc.browser, rfc.auth)).toBe(text);
    expect(Buffer.from(encryptPush("a", rfc.p256dh, rfc.auth))).not.toEqual(Buffer.from(encryptPush("a", rfc.p256dh, rfc.auth)));
    expect(encryptPush("x".repeat(3_993), rfc.p256dh, rfc.auth)).toHaveLength(4_096);
    expect(error(() => encryptPush("x".repeat(3_994), rfc.p256dh, rfc.auth))).toContain("3,993 bytes");
  });
  it("needs the two keys of a browser", () => {
    expect(goodKeys(rfc.p256dh, rfc.auth)).toBe(true);
    const point = Buffer.from(rfc.p256dh, "base64url"), off = Buffer.from(point);
    off[40] ^= 1;
    for (const [p256dh, auth] of [["", ""], [rfc.p256dh, ""], [rfc.p256dh, "AAAA"], [off.toString("base64url"), rfc.auth], [point.subarray(0, 64).toString("base64url"), rfc.auth], ["AA".repeat(43), rfc.auth]]) expect(goodKeys(p256dh, auth), p256dh).toBe(false);
  });
});

describe("who sends it", () => {
  it("is said the way the standard's example says it", () => {
    // https://www.rfc-editor.org/rfc/rfc8292.txt, section 2.4.
    const header = "vapid t=eyJ0eXAiOiJKV1QiLCJhbGciOiJFUzI1NiJ9.eyJhdWQiOiJodHRwczovL3B1c2guZXhhbXBsZS5uZXQiLCJleHAiOjE0NTM1MjM3NjgsInN1YiI6Im1haWx0bzpwdXNoQGV4YW1wbGUuY29tIn0.i3CYb7t4xfxCDquptFOepC9GAu_HLGkMlMuCGSK2rpiUfnK9ojFwDXb1JrErtmysazNjjvW2L9OkSSHzvoD1oA, k=BA1Hxzyi1RUM1b5wjxsn7nGxAszw2u61m164i3MrAIxHF6YK5h4SDYic-dRuU_RCPCfA5aq9ojSwk5Y2EmClBPs";
    expect(readVapid(header)).toMatchObject({ aud: "https://push.example.net", exp: 1453523768, sub: "mailto:push@example.com" });
    expect(readVapid(header.replace("i3CY", "i3CZ"))).toBeNull();
    const pair = pairOf(hmac("another", "test")), ours = vapid("https://web.push.apple.com/abc?d", pair, "mailto:support@example.com", now);
    expect(readVapid(ours)).toEqual({ aud: "https://web.push.apple.com", exp: now / 1000 + 12 * 3_600, sub: "mailto:support@example.com", key: pair.publicKey });
  });
  it("is said once in eleven hours to each service, because Apple does not like it oftener", () => {
    const keys = pushKeys(), at = (hours: number, host = "web.push.apple.com") => headerFor(`https://${host}/x`, keys, "https://stats.example.com", now + hours * 3_600_000);
    const first = at(0);
    expect(at(10.9)).toBe(first);
    expect(at(1, "fcm.googleapis.com")).not.toBe(first);
    expect(readVapid(at(11.1))!.exp).toBe(now / 1000 + 23.1 * 3_600);
    expect(headerFor("https://web.push.apple.com/x", pairOf(hmac("another", "test")), "https://stats.example.com", now)).not.toBe(first);
  });
  it("comes out of APP_SECRET, and is stored nowhere", async () => {
    expect(pushKeys()).toEqual(pushKeys());
    expect(pushKeys()).toEqual(pairOf(hmac("web-push", "vapid")));
    expect(Buffer.from(pushKey(), "base64url")).toHaveLength(65);
    // The one text in four billion that is no number of the curve.
    expect(error(() => pairOf("A".repeat(43)))).not.toBe("it worked");
  });
});

describe("what a browser hands out", () => {
  const good = () => service.browser().address, no = "This browser did not give a complete address for messages. Reload the page and switch them on again.";
  it("may lead to the makers of browsers and to nobody else", () => {
    const said = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const host of ["fcm.googleapis.com", "jmt17.google.com", "updates.push.services.mozilla.com", "web.push.apple.com", "wns2-db5p.notify.windows.com"]) {
      const address = service.browser(host).address;
      expect(readPushAddress({ ...address, expirationTime: null })).toEqual({ endpoint: address.endpoint, ...address.keys });
    }
    expect(said).not.toHaveBeenCalled();
    for (const endpoint of ["https://example.com/x", "https://push.apple.com/x", "https://fcm.googleapis.com.example.com/x", "https://notify.windows.com/x", "https://169.254.169.254/"]) {
      expect(error(() => readPushAddress({ ...good(), endpoint })), endpoint).toContain("a service that FrondSight does not know");
      expect(said.mock.lastCall![0]).toContain(new URL(endpoint).hostname);
    }
    // The way to one device never stands in a log.
    expect(JSON.stringify(said.mock.calls)).not.toContain("/x");
    for (const endpoint of ["http://fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "https://me:you@fcm.googleapis.com/x", `https://fcm.googleapis.com/${"x".repeat(2_000)}`, "fcm.googleapis.com/x", "", 7, null]) expect(error(() => readPushAddress({ ...good(), endpoint })), String(endpoint)).not.toBe("it worked");
  });
  it("has to be whole", () => {
    for (const given of [null, undefined, "x", 7, [], {}, { endpoint: good().endpoint }, { ...good(), keys: null }, { ...good(), keys: { p256dh: good().keys.p256dh } }, { ...good(), keys: { p256dh: 1, auth: 2 } }, { ...good(), keys: { p256dh: "x".repeat(1e6), auth: "y" } }]) expect(error(() => readPushAddress(given))).toBe(no);
  });
});

describe("the devices of a person", () => {
  it("are kept so that the table alone is worth nothing, and never given out", async () => {
    const { member, browser, device } = await withPhone(), stored = JSON.stringify(await row(device.id));
    expect(device).toMatchObject({ name: "Chrome on macOS", short: false, okAt: null, failedSince: null });
    expect(await listDevices(member.id)).toHaveLength(1);
    for (const secret of [browser.address.endpoint, new URL(browser.address.endpoint).pathname.slice(4), browser.address.keys.p256dh, browser.address.keys.auth]) {
      expect(stored).not.toContain(secret);
      expect(JSON.stringify([device, await listDevices(member.id), await changeDevice(member.id, device.id, { short: true })])).not.toContain(secret);
    }
    expect(Object.keys(device).sort()).toEqual(["createdAt", "failedSince", "id", "name", "okAt", "short"]);
  });
  it("have a name", async () => {
    const { member, device } = await withPhone();
    expect((await changeDevice(member.id, device.id, { name: "  My\n phone\u202e " })).name).toBe("My phone");
    expect((await changeDevice(member.id, device.id, { short: true }))).toMatchObject({ name: "My phone", short: true });
    expect(await failed(changeDevice(member.id, device.id, { name: " \n" }))).toBe("Give the device a name.");
    expect((await changeDevice(member.id, device.id, { name: "\u{1f600}".repeat(80) })).name).toBe("\u{1f600}".repeat(30));
    expect(deviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1")).toBe("iPhone");
    expect(deviceName("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36")).toBe("Samsung Internet on Android");
    expect([deviceName(null), deviceName("x")]).toEqual(["Browser", "Browser"]);
  });
  it("belong to one person, and nobody else reaches them", async () => {
    const { device } = await withPhone(), other = await makeMember("eve@example.com");
    expect(await failed(changeDevice(other.id, device.id, { name: "Mine" }))).toContain("not on the list");
    expect(await failed(testDevice(other.id, device.id))).toContain("not on the list");
    await removeDevice(other.id, device.id);
    await removeDevice(other.id, "x' or true");
    expect((await row(device.id)).name).toBe("Chrome on macOS");
  });
  it("are ten at most, also for two that come at the same moment", async () => {
    const member = await makeMember();
    for (let n = 0; n < 9; n++) await addDevice(member.id, { address: service.browser().address });
    const both = await Promise.allSettled([1, 2].map(() => addDevice(member.id, { address: service.browser().address })));
    expect(both.map(one => one.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await failed(addDevice(member.id, { address: service.browser().address }))).toBe("10 devices are the most there can be. Take one away that you no longer use.");
    expect(await listDevices(member.id)).toHaveLength(10);
  });
  it("stay one when somebody switches messages on twice, and change hands when somebody else does", async () => {
    const { member, browser, device } = await withPhone(), other = await makeMember("bo@example.com"), born = (await row(device.id)).created_at;
    await changeDevice(member.id, device.id, { name: "Red phone", short: true });
    expect(await addDevice(member.id, { address: browser.address })).toMatchObject({ id: device.id, name: "Red phone", short: true });
    await sql("update frondsight.push_devices set failed_since = now()");
    expect(await addDevice(other.id, { address: browser.address, userAgent: UA })).toMatchObject({ name: "Chrome on macOS", short: false, failedSince: null });
    expect(await listDevices(member.id)).toEqual([]);
    expect((await row(device.id)).created_at).toEqual(born);
    expect(await deviceHere(other.id, browser.address.endpoint)).toBe(device.id);
    expect(await deviceHere(member.id, browser.address.endpoint)).toBeUndefined();
    expect(await deviceHere(member.id, { toString: () => "x" })).toBeUndefined();
  });
  it("go when somebody signs out, sets a new password or leaves", async () => {
    const { member, browser } = await withPhone();
    await addDevice(member.id, { address: service.browser().address });
    await forgetDevice(browser.address.endpoint); await forgetDevice(undefined);
    expect(await listDevices(member.id)).toHaveLength(1);
    await forgetDevices(member.id);
    expect(await listDevices(member.id)).toEqual([]);
    await addDevice(member.id, { address: browser.address });
    await sql("delete from frondsight.members where id = $1", [member.id]);
    expect((await sql("select count(*)::int as n from frondsight.push_devices"))[0].n).toBe(0);
  });
});

describe("at the start of the app", () => {
  it("a new address takes the place of the old one", async () => {
    const { member, browser, device } = await withPhone(), next = service.browser();
    await changeDevice(member.id, device.id, { name: "Red phone" });
    expect(await renewDevice(member.id, { address: browser.address, was: browser.address.endpoint })).toMatchObject({ id: device.id, name: "Red phone" });
    expect(Date.now() - (await row(device.id)).created_at.getTime()).toBeGreaterThan(80_000_000);
    expect(await renewDevice(member.id, { address: next.address, was: browser.address.endpoint })).toMatchObject({ id: device.id, name: "Red phone" });
    expect(await deviceHere(member.id, next.address.endpoint)).toBe(device.id);
    expect(await deviceHere(member.id, browser.address.endpoint)).toBeUndefined();
    // How old an address is decides what its "gone" means.
    expect(Date.now() - (await row(device.id)).created_at.getTime()).toBeLessThan(60_000);
  });
  it("a device that was taken away stays away", async () => {
    const { member, browser, device } = await withPhone();
    await removeDevice(member.id, device.id);
    expect(await renewDevice(member.id, { address: browser.address, was: browser.address.endpoint })).toBeNull();
    expect(await renewDevice(member.id, { address: service.browser().address })).toBeNull();
    expect(await listDevices(member.id)).toEqual([]);
  });
  it("somebody else at the browser ends the messages of the one before", async () => {
    const { member, browser } = await withPhone(), other = await makeMember("bo@example.com"), theirs = service.browser();
    await addDevice(other.id, { address: theirs.address });
    expect(await renewDevice(other.id, { address: browser.address, was: browser.address.endpoint })).toBeNull();
    expect([await listDevices(member.id), (await listDevices(other.id)).length]).toEqual([[], 1]);
  });
  it("two pages that start at once leave one device", async () => {
    const { member, browser } = await withPhone(), next = service.browser();
    const both = await Promise.all([1, 2, 3].map(() => renewDevice(member.id, { address: next.address, was: browser.address.endpoint })));
    expect(new Set(both.map(one => one?.id)).size).toBe(1);
    expect(await listDevices(member.id)).toHaveLength(1);
  });
});

describe("a message about a site", () => {
  const site = { id: "s1", name: "Shop", hostnames: ["shop.example.com"] };
  it("arrives on every device of the person, closed and signed, with where it leads", async () => {
    await makeSite("s1");
    const { member, browser, device } = await withPhone(undefined, (await sql("select workspace_id from frondsight.sites"))[0].workspace_id), tablet = service.browser("web.push.apple.com");
    await addDevice(member.id, { address: tablet.address, short: true });
    expect(await tellPhones(site, member.id, { ...words, tag: "alert 7 of s1" }, { ttl: 3_600, urgency: "high" })).toEqual({ state: "sent" });
    expect(browser.shown).toEqual([{ title: "A payment came in", body: "Growth, EUR 49.00", navigate: "https://stats.example.com/s1/payments", tag: "alert 7 of s1", icon: "https://stats.example.com/icon-192.png" }]);
    // Who picks up a locked phone reads nothing else there.
    expect(tablet.shown).toEqual([{ title: "Something new for shop.example.com", body: "", navigate: "https://stats.example.com/s1/payments", tag: "alert 7 of s1", icon: "https://stats.example.com/icon-192.png" }]);
    const { headers } = browser.came[0];
    expect(headers).toMatchObject({ ttl: "3600", urgency: "high", "content-encoding": "aes128gcm", "content-type": "application/octet-stream" });
    // The services on the way can read this one, so it says nothing, and is the same for the same message.
    expect(headers.topic).toMatch(/^[\w-]{32}$/);
    expect(headers.topic).toBe(tablet.came[0].headers.topic);
    expect(readVapid(headers.authorization!)).toMatchObject({ aud: "https://fcm.googleapis.com", sub: "mailto:support@example.com" });
    expect((await row(device.id)).ok_at).toBeInstanceOf(Date);
  });
  it("goes only to people who may see the site at that moment", async () => {
    const workspace = await workspaceIn("open"), elsewhere = await workspaceIn("open");
    await makeSite("s1", { workspace_id: workspace }); await makeSite("s2", { workspace_id: workspace }); await makeSite("s3", { workspace_id: elsewhere });
    const { member, browser } = await withPhone(undefined, workspace), no = { state: "refused", why: "This person has no device for messages, or may not see the site any more." };
    const tell = (id: string) => tellPhones({ ...site, id }, member.id, words);
    expect(await tell("s1")).toEqual({ state: "sent" });
    expect(await tell("s3")).toEqual(no);
    await sql("update frondsight.workspace_members set role = 'viewer', only_sites = '{s2}'");
    expect([await tell("s1"), await tell("s2")]).toEqual([no, { state: "sent" }]);
    await sql("update frondsight.sites set closed_at = now() where id = 's2'");
    expect(await tell("s2")).toEqual(no);
    await sql("update frondsight.workspace_members set role = 'admin', only_sites = null");
    await sql("update frondsight.workspaces set closed_at = now() where id = $1", [workspace]);
    expect(await tell("s1")).toEqual(no);
    await sql("update frondsight.workspaces set closed_at = null"); await sql("delete from frondsight.workspace_members");
    expect(await tell("s1")).toEqual(no);
    expect(await tellPhones(site, "nobody", words)).toEqual(no);
    expect(browser.shown).toHaveLength(2);
  });
  it("leads to a page of this install and nowhere else, and is never too long", () => {
    const text = (over: object) => JSON.parse(pushText({ ...words, ...over })).notification;
    for (const path of ["https://evil.example/x", "//evil.example", "/\\evil.example", "javascript:alert(1)", `/${"x".repeat(1_100)}`]) expect(text({ path }).navigate, path).toBe("https://stats.example.com/");
    expect(text({ path: "/s1/accounts?q=ä b" }).navigate).toBe("https://stats.example.com/s1/accounts?q=%C3%A4%20b");
    expect(text({ title: "x".repeat(200), body: "One\nmore\u202e " })).toMatchObject({ title: `${"x".repeat(99)}…`, body: "One more" });
    expect(text({ title: " \n" }).title).toBe("FrondSight");
    expect(text({}).renotify).toBeUndefined();
    expect(text({ tag: "a", again: true })).toMatchObject({ tag: "a", renotify: true });
    for (const letter of ["\u{1f600}", "\"", "ä"]) {
      const whole = pushText({ title: letter.repeat(100), body: letter.repeat(900), path: `/${"x".repeat(900)}`, tag: "t".repeat(60) });
      expect(Buffer.byteLength(whole), letter).toBeLessThanOrEqual(2_600);
      expect(JSON.parse(whole).notification.body.length).toBeGreaterThan(20);
    }
    const [one, other] = ["a", "b"].map(end => pushText({ ...words, tag: `${"t".repeat(5_000)}${end}` }));
    expect([Buffer.byteLength(one) <= 2_600, JSON.parse(one).notification.tag === JSON.parse(other).notification.tag]).toEqual([true, false]);
    const started = performance.now(); expect(text({ title: "x.".repeat(2_000_000), body: "y ".repeat(2_000_000) })).toMatchObject({ title: `${"x.".repeat(49)}x…` }); expect(performance.now() - started).toBeLessThan(200);
    // Half of a letter that takes two places would make the whole message unreadable.
    expect(text({ title: "\u{1f600}\ud83d" }).title).toBe("\u{1f600}\ufffd");
  });
});

describe("what the service answers", () => {
  const site = { id: "s1", name: "Shop", hostnames: [] };
  const say = (status: number, body = "", headers: Record<string, string> = {}) => (response: import("node:http").ServerResponse) => { response.writeHead(status, headers).end(body); };
  async function sent(browser: Browser, member: string, answer?: Browser["answer"]): Promise<Outcome> { browser.answer = answer; return tellPhones(site, member, words); }
  async function set() { await makeSite("s1"); return withPhone(undefined, (await sql("select workspace_id from frondsight.sites"))[0].workspace_id); }
  it("ends a device that is gone, and no other", async () => {
    for (const answer of [say(410, "push subscription has unsubscribed or expired.\n"), say(404), say(400, '{"reason":"BadWebPushToken"}')]) {
      await reset();
      const { member, browser, device } = await set();
      expect(await sent(browser, member.id, answer)).toEqual({ state: "gone", why: "This device takes no messages any more." });
      expect(await row(device.id)).toBeUndefined();
    }
  });
  it("means nothing of the kind while the device is younger than ten minutes", async () => {
    const { member, browser, device } = await set(), young = (minutes: number) => sql("update frondsight.push_devices set created_at = now() - $1 * interval '1 minute'", [minutes]);
    await young(9.8);
    expect(await sent(browser, member.id, say(410))).toEqual({ state: "later", why: "The device is new, and Google does not know it yet.", wait: 60_000 });
    expect((await row(device.id)).failed_since).toBeInstanceOf(Date);
    // A moment later it works, and nothing is held against it.
    expect(await sent(browser, member.id)).toEqual({ state: "sent" });
    expect((await row(device.id)).failed_since).toBeNull();
    await young(10.2);
    expect((await sent(browser, member.id, say(410))).state).toBe("gone");
  });
  it("can be that there is too much to do, or that something broke", async () => {
    const { member, browser, device } = await set();
    expect(await sent(browser, member.id, say(429, "", { "retry-after": "120" }))).toEqual({ state: "later", why: "Google is busy (429).", wait: 120_000 });
    expect(await sent(browser, member.id, say(406))).toMatchObject({ state: "later", wait: 60_000 });
    expect(await sent(browser, member.id, say(503, "<html><h1>Service unavailable</h1></html>", { "content-type": "text/html" }))).toEqual({ state: "later", why: "Google is busy (503).", wait: 60_000 });
    expect(await sent(browser, member.id, response => response.destroy())).toMatchObject({ state: "later", why: "Google could not be reached: The answer broke off, or could not be read." });
    const since = (await row(device.id)).failed_since;
    expect(await sent(browser, member.id, say(500))).toMatchObject({ state: "later" });
    expect((await row(device.id)).failed_since).toEqual(since);
  });
  it("can be a no that is about us, which the log shows and the page does not", async () => {
    const { member, browser, device } = await set(), log = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await sent(browser, member.id, say(403, "permission denied:\u001b[2J invalid JWT\nprovided"))).toEqual({ state: "refused", why: "Google turned the message down (403)." });
    expect(log.mock.lastCall![0]).toBe("[frondsight] Google turned a message to a device down: 403 permission denied: [2J invalid JWT provided");
    expect(await row(device.id)).toBeDefined();
    // After a week with nothing else the device goes. When only the service was away, it stays.
    await sql("update frondsight.push_devices set failed_since = now() - interval '8 days'");
    expect((await sent(browser, member.id, say(500))).state).toBe("later");
    expect(await row(device.id)).toBeDefined();
    expect((await sent(browser, member.id, say(403))).state).toBe("refused");
    expect(await row(device.id)).toBeUndefined();
  });
  it("can be nothing at all, for ten seconds", async () => {
    const { member, browser } = await set();
    vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => { expect(ms).toBe(10_000); const early = new AbortController(); setTimeout(() => early.abort(new DOMException("late", "TimeoutError")), 50); return early.signal; });
    expect(await sent(browser, member.id, () => {})).toEqual({ state: "later", why: "Google did not answer in time.", wait: 60_000 });
  });
  it("counts as arrived when one of the devices took it", async () => {
    const { member, browser } = await set(), second = service.browser("updates.push.services.mozilla.com");
    await addDevice(member.id, { address: second.address });
    browser.answer = say(500);
    expect(await tellPhones(site, member.id, words)).toEqual({ state: "sent" });
    second.answer = say(410); await sql("update frondsight.push_devices set created_at = now() - interval '1 day'");
    expect((await tellPhones(site, member.id, words)).state).toBe("later");
    expect(await listDevices(member.id)).toHaveLength(1);
    expect(second.shown).toHaveLength(1);
  });
  it("is about the address it was asked for, and not about one that came in the meantime", async () => {
    const { member, browser, device } = await set(), next = service.browser();
    const outcome = await sent(browser, member.id, response => { void renewDevice(member.id, { address: next.address, was: browser.address.endpoint }).then(() => say(410)(response)); });
    expect(outcome.state).toBe("gone");
    expect(await deviceHere(member.id, next.address.endpoint)).toBe(device.id);
    expect((await row(device.id)).failed_since).toBeNull();
  });
  it("is never asked for at an address of somebody else, also when one lies in the table", async () => {
    const called: string[] = [], { member, browser, device } = await set();
    // Everything outside would arrive here, so nothing but the list can stop it.
    holder.__frondsightOutside = { instead: to => { called.push(to.hostname); return service.url; } };
    for (const host of ["evil.example.com", "fcm.googleapis.com.example.com", "push.apple.com"]) {
      const { keys } = browser.address;
      await sql("update frondsight.push_devices set address_enc = $2, failed_since = null where id = $1", [device.id, encrypt(JSON.stringify({ endpoint: browser.address.endpoint.replace("fcm.googleapis.com", host), ...keys }))]);
      expect(await tellPhones(site, member.id, words), host).toMatchObject({ state: "refused", why: expect.stringContaining("could not be reached") });
    }
    expect([called, browser.came]).toEqual([[], []]);
  });
  it("never comes when the name of a maker leads into a network of its own", async () => {
    const { member } = await set();
    holder.__frondsightOutside = { find: async () => ["10.0.0.7"], open: () => { throw new Error("It was called"); } };
    expect(await tellPhones(site, member.id, words)).toMatchObject({ state: "refused", why: "Google could not be reached: This address leads into a network of its own. Only addresses on the internet can be called." });
  });
  it("does not matter for a device from the time of another APP_SECRET", async () => {
    const { member, browser, device } = await set();
    await sql("update frondsight.push_devices set address_enc = 'bm90IG91cnMgYXQgYWxsLCBub3Qgb3VycyBhdCBhbGw='");
    expect(await tellPhones(site, member.id, words)).toEqual({ state: "refused", why: "The device was saved with another APP_SECRET. Switch messages on again there." });
    expect([browser.came.length, (await row(device.id)).failed_since instanceof Date]).toEqual([0, true]);
  });
});

describe("a test", () => {
  it("goes to one device, and only so often", async () => {
    const { member, browser, device } = await withPhone();
    expect(await testDevice(member.id, device.id)).toEqual({ state: "sent" });
    expect(browser.shown[0]).toMatchObject({ title: "FrondSight", body: "Messages arrive on this device.", renotify: true });
    for (let n = 1; n < 20; n++) await testDevice(member.id, device.id);
    expect(await failed(testDevice(member.id, device.id))).toBe("That was a lot of tests. Wait a minute, then try again.");
  });
});

describe("an install", () => {
  it("needs an address over https, or is this very computer", async () => {
    const over = (PUBLIC_URL: string | undefined, hosted?: string) => hostedOn({ PUBLIC_URL, HOSTED: hosted });
    let back = over("http://stats.example.com");
    expect(pushProblem()).toContain("over https");
    expect(await failed(addDevice("x", { address: service.browser().address }))).toContain("PUBLIC_URL begin with https://");
    expect(await tellPhones({ id: "s1", name: "x", hostnames: [] }, "x", words)).toMatchObject({ state: "refused" });
    back(); back = over(undefined);
    expect(pushProblem()).toContain("need PUBLIC_URL");
    back();
    for (const url of ["https://stats.example.com", "http://localhost:3000", "http://127.0.0.1:3000"]) { back = over(url); expect(pushProblem(), url).toBeUndefined(); back(); }
  });
  it("says where it is reached, by mail or by its page", async () => {
    const browser = service.browser(), to = { endpoint: browser.address.endpoint, ...browser.address.keys }, back = hostedOn({ HOSTED: undefined, SUPPORT_EMAIL: undefined, PUBLIC_URL: "https://mine.example.com" });
    expect(await sendPush(to, words, inDays(-1))).toEqual({ state: "sent" });
    expect(readVapid(browser.came[0].headers.authorization!)!.sub).toBe("https://mine.example.com");
    expect(await sendPush(to, words, inDays(-1), { ttl: 0 })).toEqual({ state: "sent" });
    expect(await sendPush(to, words, inDays(-1), { ttl: 1e9 })).toEqual({ state: "sent" });
    // Microsoft takes nothing with a time of zero, and nobody keeps a message for longer than four weeks.
    expect(browser.came.map(one => one.headers.ttl)).toEqual(["86400", "60", "2419200"]);
    expect(browser.came[0].headers.topic).toBeUndefined();
    back();
  });
});

describe("trying again", () => {
  it("happens five times within a day, and never sooner than the other side wants", () => {
    const later: Outcome = { state: "later", why: "busy", wait: 0 }, after = (attempts: number, outcome = later) => { const at = nextTry(outcome, attempts, now); return at && (at.getTime() - now) / 60_000; };
    const pauses = [1, 2, 3, 4].map(attempts => after(attempts)!);
    [5, 55, 300, 1_080].forEach((minutes, n) => { expect(pauses[n]).toBeGreaterThanOrEqual(minutes * .95); expect(pauses[n]).toBeLessThanOrEqual(minutes * 1.05); });
    expect([after(TRIES), after(9)]).toEqual([null, null]);
    expect(after(1, { ...later, wait: 3_600_000 })).toBe(60);
    // Nobody makes us wait for a year.
    expect(after(1, { ...later, wait: 1e12 })).toBe(720);
    for (const outcome of [{ state: "sent" }, { state: "refused", why: "" }, { state: "gone", why: "" }] as Outcome[]) expect(nextTry(outcome, 1, now)).toBeNull();
  });
});
