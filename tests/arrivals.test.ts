import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { at, from, hostedOn, insert, makeSite, reset, sql, stop } from "./helpers.ts";
import { brought } from "../lib/chores/arrivals.ts";
import type { Site } from "../lib/core/sites.ts";
import { attributeAccounts } from "../lib/ingest/identity.ts";
import { recordLeads, removeLead, tieLead } from "../lib/ingest/leads.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";

let back: (() => void) | undefined;
beforeEach(reset);
afterEach(() => { back?.(); back = undefined; });
afterAll(stop);

const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
/** A browser at an address in a country, on the first of December unless it says another day. */
const browser = (site: Site, { ip = "1.2.3.4", country = "SE", ua }: { ip?: string; country?: string; ua?: string } = {}) => (time: string, name = "$pageview", more: Record<string, unknown> = {}) => {
  const headers = from(ip, ua); headers.set("cf-ipcountry", country);
  return recordBrowserHit(site, { n: name, u: "https://shop.example/", ...more }, headers, at(time.includes("T") ? `${time}Z` : `2026-12-01T${time}:00Z`));
};
const LATER = at("2026-12-20T12:00:00Z");
const account = async (id = "a1") => (await sql("select * from frondsight.accounts where id = $1", [id]))[0];
const CAME = { country: "SE", region: null, device: "Mobile", browser: "Safari", os: "iOS", hostname: "shop.example" }, NOTHING = { country: null, region: null, device: null, browser: null, os: null, hostname: null };

describe("what an account keeps of the visit that brought it", () => {
  it("is written beside its source, and stays when the visit is deleted", async () => {
    const site = await makeSite(), phone = browser(site, { ua: PHONE });
    await phone("10:00", "$pageview", { r: "https://www.google.com/" }); await phone("10:05", "$identify", { uid: "u1", aid: "a1" });
    // Nobody has said yet when the account began, so it can be an old customer.
    expect(await account()).toMatchObject({ channel: null, ...NOTHING });
    await recordServerEvents(site, [{ event: "signup_completed", accountId: "a1", timestamp: "2026-12-01T10:05:00Z" }], LATER);
    expect(await account()).toMatchObject({ channel: "Organic search", attributed_by: "visit", ...CAME });
    await sql("delete from frondsight.sessions"); await attributeAccounts({ query: async (text, values) => { const rows = await sql(text, values); return { rows, rowCount: rows.length }; } }, site.id, "a1");
    expect(await account()).toMatchObject({ channel: "Organic search", ...CAME });
  });

  it("comes from the first visit too when your server says where the account came from", async () => {
    const site = await makeSite(), phone = browser(site, { ua: PHONE });
    await recordIdentify(site, { accountId: "a1", accountCreatedAt: "2026-12-01T10:05:00Z", attribution: { utm_source: "acme", utm_medium: "affiliate" } }, LATER);
    expect(await account()).toMatchObject({ channel: "Partner", attributed_by: "api", ...NOTHING });
    await phone("10:00", "$identify", { uid: "u1", aid: "a1" });
    expect(await account()).toMatchObject({ channel: "Partner", utm_source: "acme", attributed_by: "api", ...CAME });
    // A later visit from another computer changes nothing.
    await browser(site, { ip: "5.6.7.8", country: "NO" })("18:00", "$identify", { uid: "u1", aid: "a1" });
    expect(await account()).toMatchObject(CAME);
  });

  it("leaves an old customer without, who signs in long after the account was made", async () => {
    const site = await makeSite();
    await recordIdentify(site, { accountId: "a1", accountCreatedAt: "2026-06-01T10:00:00Z", attribution: { channel: "Referral" } }, LATER);
    await browser(site)("10:00", "$identify", { uid: "u1", aid: "a1" });
    expect(await account()).toMatchObject({ channel: "Referral", ...NOTHING });
  });

  it("follows the lead that brought the account, and goes with it", async () => {
    const site = await makeSite(), phone = browser(site, { ua: PHONE });
    // Somebody asks for a demo on the phone, and signs up two days later at a computer. Only you know that they are one.
    await phone("10:00", "$pageview", { r: "https://www.google.com/" }); await phone("10:02", "lead", { p: { kind: "Demo request" } });
    const [{ id }] = await sql("select id from frondsight.leads");
    await browser(site, { ip: "5.6.7.8", country: "NO" })("2026-12-03T09:00:00", "$identify", { uid: "u1", aid: "a1" });
    await recordIdentify(site, { accountId: "a1", accountCreatedAt: "2026-12-03T09:00:00Z" }, LATER);
    expect(await account()).toMatchObject({ channel: "Direct", attributed_by: "visit", country: "NO", device: "Desktop" });
    // The other way around the account has no source yet.
    await sql("update frondsight.accounts set channel = null, attributed_by = null, device = null, country = null");
    await tieLead(site, id, "a1");
    expect(await account()).toMatchObject({ channel: "Organic search", attributed_by: "lead", ...CAME });
    await removeLead(site.id, id);
    expect(await account()).toMatchObject({ channel: "Direct", attributed_by: "visit", country: "NO", device: "Desktop", os: "macOS" });
  });

  it("comes from the first visit when somebody called before it", async () => {
    const site = await makeSite();
    await recordLeads(site, [{ id: "call-1", kind: "Phone call", accountId: "a1", timestamp: "2026-11-30T10:00:00Z", attribution: { utm_source: "instagram", utm_medium: "cpc" } }], LATER);
    await browser(site)("10:00", "$identify", { uid: "u1", aid: "a1" });
    await recordIdentify(site, { accountId: "a1", accountCreatedAt: "2026-12-01T10:00:00Z" }, LATER);
    expect(await account()).toMatchObject({ channel: "Paid social", attributed_by: "lead", country: "SE", device: "Desktop" });
  });

  it("is made up for by the background work, in pieces, for accounts that have none", async () => {
    const one = await makeSite("s1"), two = await makeSite("s2"), old = { channel: "Referral", attributed_by: "sync", created_at: "2026-03-01T10:00:00Z" };
    for (const site of [one, two]) for (let n = 0; n < 700; n++) await insert("accounts", { site_id: site.id, id: `a${String(n).padStart(3, "0")}`, ...old });
    const visit = (site: string, account_id: string, started_at: string, more = {}) => insert("sessions", { id: crypto.randomUUID(), site_id: site, visitor_id: "d1", account_id, started_at, last_at: started_at, entry_path: "/", channel: "Direct", device: "Tablet", country: "DK", ...more });
    await visit("s1", "a000", "2026-02-28T10:00:00Z"); await visit("s1", "a000", "2026-03-01T09:00:00Z", { device: "Mobile" }); await visit("s1", "a699", "2026-03-02T09:00:00Z"); await visit("s2", "a650", "2026-03-01T09:00:00Z"); await visit("s2", "a651", "2026-03-04T09:00:00Z");
    // One who never said when they began, and one with a source from a visit that is long gone.
    await insert("accounts", { site_id: "s1", id: "nobody" }); await visit("s1", "nobody", "2026-03-01T09:00:00Z");
    const with_ = () => sql("select site_id, id, device, country, channel, attributed_by from frondsight.accounts where device is not null order by 1, 2");
    // The time is up before it began: it says where it stands, and goes on there.
    const end = new AbortController(); end.abort(); expect(await brought.run(null, { state: { site: "s1", id: "a500" }, now: new Date(), signal: end.signal })).toEqual({ state: { site: "s1", id: "a500" }, again: 0 });
    expect(await brought.run(null, { state: { site: "s1", id: "a500" }, now: new Date(), signal: new AbortController().signal })).toEqual({ state: { site: "", id: "" } });
    const said = { country: "DK", channel: "Referral", attributed_by: "sync" };
    expect(await with_()).toEqual([{ site_id: "s1", id: "a699", device: "Tablet", ...said }, { site_id: "s2", id: "a650", device: "Tablet", ...said }]);
    await brought.run(null, { state: {}, now: new Date(), signal: new AbortController().signal });
    expect(await with_()).toEqual([{ site_id: "s1", id: "a000", device: "Tablet", ...said }, { site_id: "s1", id: "a699", device: "Tablet", ...said }, { site_id: "s2", id: "a650", device: "Tablet", ...said }]);
  });

  it("is found by the round of the whole site for those who are new, when a database names their source", async () => {
    back = hostedOn();
    const site = await makeSite(), hours = (n: number) => new Date(Date.now() - n * 3_600_000), db = { query: async (text: string, values?: unknown[]) => { const rows = await sql(text, values); return { rows, rowCount: rows.length }; } };
    for (const [id, age] of [["new", 3], ["old", 24 * 30]] as const) {
      await insert("accounts", { site_id: "s1", id, channel: "Referral", attributed_by: "sync", created_at: hours(age) });
      await insert("sessions", { id: crypto.randomUUID(), site_id: "s1", visitor_id: "d1", account_id: id, started_at: hours(age + 1), last_at: hours(age), entry_path: "/", channel: "Direct", device: "Tablet" });
    }
    await attributeAccounts(db, site.id);
    expect([(await account("new")).device, (await account("old")).device]).toEqual(["Tablet", null]);
    await attributeAccounts(db, site.id, ["new", "old"]);
    expect((await account("old")).device).toBe("Tablet");
  });
});
