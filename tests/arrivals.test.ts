import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { event, session } from "./fake-stripe.ts";
import { at, from, hostedOn, insert, makeSite, reset, sql, stop } from "./helpers.ts";
import { brought } from "../lib/chores/arrivals.ts";
import { tx } from "../lib/core/db.ts";
import type { Site } from "../lib/core/sites.ts";
import { attributeAccounts } from "../lib/ingest/identity.ts";
import { recordLeads, removeLead, tieLead } from "../lib/ingest/leads.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";
import { accountPath, moneyReport, sourceReport } from "../lib/query/attribution.ts";
import { outcomes } from "../lib/query/outcomes.ts";
import { resolveRange } from "../lib/query/range.ts";
import { moveAccount } from "../lib/stripe/owner.ts";
import { recordStripe } from "../lib/stripe/record.ts";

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

describe("the credit of the whole day, without consent", () => {
  const AD = { u: "https://shop.example/pricing", us: "google", um: "cpc", uc: "spring" }, sessions = () => sql("select account_id, channel, entry_path from frondsight.sessions order by started_at");
  const signedUp = (site: Site, accountId: string, time: string) => recordIdentify(site, { accountId, accountCreatedAt: `2026-12-01T${time}:00Z` }, LATER);
  const range = resolveRange({ from: "2026-11-25", to: "2026-12-20" }, "UTC", LATER);

  it("gives the signup of the afternoon to the ad of the morning, and leaves that visit to nobody", async () => {
    const site = await makeSite(), laptop = browser(site);
    await laptop("08:00", "$pageview", AD); await laptop("08:01", "$pageview", { u: "https://shop.example/tour" });
    await laptop("14:00"); await laptop("14:05", "$identify", { uid: "u1", aid: "a1" });
    await signedUp(site, "a1", "14:05");
    expect(await account()).toMatchObject({ channel: "Paid search", utm_source: "google", utm_medium: "cpc", utm_campaign: "spring", landing_path: "/pricing", attributed_by: "day", country: "SE", device: "Desktop" });
    expect(await sessions()).toEqual([{ account_id: null, channel: "Paid search", entry_path: "/pricing" }, { account_id: "a1", channel: "Direct", entry_path: "/" }]);
    // It is a step in front of the visit in which they signed up, and takes the place of none.
    const { steps } = await accountPath(site, "a1");
    expect(steps.map(({ channel, page, day, recorded, at: when }) => [channel, page, day, recorded, when.toISOString()])).toEqual([["Paid search", "/pricing", true, false, "2026-12-01T13:59:00.000Z"], ["Direct", "/", false, false, "2026-12-01T14:00:00.000Z"]]);
    await recordServerEvents(site, [{ event: "paid", accountId: "a1", revenue: 100, timestamp: "2026-12-05T10:00:00Z" }], LATER);
    const money = await moneyReport(site, range, { model: "first" });
    expect(Object.fromEntries(money.rows.map(row => [row.value, [row.models.first, row.models.last, row.models.linear]]))).toEqual({ "Paid search": [100, 0, 50], Direct: [0, 100, 50] });
    expect((await sourceReport(site, range, { by: "utm_campaign", model: "first" })).rows).toContainEqual(expect.objectContaining({ value: "spring", visitors: 1, signups: 1, customers: 1, revenue: 100 }));
    // The pages of that visit get what it brought, and so does the page it began on.
    const { by } = await outcomes(site, range, { by: ["page", "entry"] });
    expect(["/pricing", "/tour", "/"].map(page => by.get("page")!.get(page)?.revenue ?? 0)).toEqual([100, 100, 0]);
    expect(by.get("entry")!.get("/pricing")).toMatchObject({ signups: 1, customers: 1, revenue: 100 });
  });

  it("holds for a signup, a payment and a lead that your server sends with the visit", async () => {
    const site = await makeSite(), ips = ["1.1.1.1", "2.2.2.2", "3.3.3.3"], [signup, payment, lead] = ips.map(ip => browser(site, { ip }));
    for (const [n, visitor] of [signup, payment, lead].entries()) { await visitor("08:00", "$pageview", AD); await visitor("14:00", "$pageview", { k: `visit-0${n + 1}` }); }
    await recordServerEvents(site, [{ event: "signup_completed", accountId: "a1", visit: "fs_visit_visit-01", timestamp: "2026-12-01T14:01:00Z" }, { event: "paid", accountId: "a2", revenue: 50, visit: "fs_visit_visit-02", timestamp: "2026-12-01T14:01:00Z" }], LATER);
    await recordLeads(site, [{ kind: "Demo request", accountId: "a3", visit: "fs_visit_visit-03", timestamp: "2026-12-01T14:01:00Z" }], LATER);
    for (const id of ["a1", "a2", "a3"]) expect(await account(id), id).toMatchObject({ channel: "Paid search", attributed_by: "day", device: "Desktop" });
    // Nobody has said when these two began. The payment and the lead say which visit was theirs, and that is enough.
    expect([(await account("a2")).created_at, (await account("a3")).created_at]).toEqual([null, null]);
    expect((await moneyReport(site, range, { model: "first" })).rows[0]).toMatchObject({ value: "Paid search", customers: 1, revenue: 50 });
  });

  it("asks for more than a sign-in when nobody says how old the account is, and for an account that is new", async () => {
    const site = await makeSite(), laptop = browser(site);
    await laptop("08:00", "$pageview", AD); await laptop("14:05", "$identify", { uid: "u1", aid: "a1" });
    expect(await account()).toMatchObject({ channel: null, attributed_by: null });
    await recordIdentify(site, { accountId: "a1", accountCreatedAt: "2026-11-29T10:00:00Z" }, LATER);
    expect(await account()).toMatchObject({ channel: null, attributed_by: null });
    // What it does with a visit is no payment, so that says nothing either.
    await laptop("16:00", "$pageview", { k: "visit-01" });
    await recordServerEvents(site, [{ event: "project_created", accountId: "a2", visit: "fs_visit_visit-01", timestamp: "2026-12-01T16:01:00Z" }], LATER);
    expect(await account("a2")).toMatchObject({ channel: null });
  });

  it("is given to nobody as soon as two people signed in from the same browser and network, whoever was first", async () => {
    const site = await makeSite(), office = browser(site), own = { channel: "Direct", landing_path: "/", attributed_by: "visit", device: "Desktop" };
    await office("08:00", "$pageview", AD);
    await office("10:00", "$identify", { uid: "u1", aid: "a1" }); await signedUp(site, "a1", "10:00");
    // One signs in and the other only looks around. Then it can be the wrong one, and the page of the account says so.
    expect(await account("a1")).toMatchObject({ channel: "Paid search", attributed_by: "day" });
    await office("11:00", "$identify", { uid: "u2", aid: "a2" }); await signedUp(site, "a2", "11:00");
    expect(await account("a1")).toMatchObject(own); expect(await account("a2")).toMatchObject(own);
    // The next day is another day.
    await office("2026-12-02T08:00:00", "$pageview", AD); await office("2026-12-02T10:00:00", "$identify", { uid: "u3", aid: "a3" });
    await recordIdentify(site, { accountId: "a3", accountCreatedAt: "2026-12-02T10:00:00Z" }, LATER);
    expect(await account("a3")).toMatchObject({ channel: "Paid search", attributed_by: "day" });
    expect(await account("a1")).toMatchObject(own);
  });

  it("goes back to the visit of the account itself also where only a payment had named it", async () => {
    const site = await makeSite(), office = browser(site);
    await office("08:00", "$pageview", AD); await office("10:00", "$pageview", { k: "visit-01" });
    await recordServerEvents(site, [{ event: "paid", accountId: "a1", revenue: 50, visit: "fs_visit_visit-01", timestamp: "2026-12-01T10:01:00Z" }], LATER);
    expect(await account("a1")).toMatchObject({ channel: "Paid search", attributed_by: "day" });
    await office("11:00", "$pageview", { uid: "u2" });
    expect(await account("a1")).toMatchObject({ channel: "Direct", attributed_by: "visit" });
  });

  it("is shared by the people of one account, and by the accounts of one person", async () => {
    const site = await makeSite(), office = browser(site), home = browser(site, { ip: "5.6.7.8" });
    for (const visitor of [office, home]) await visitor("08:00", "$pageview", AD);
    await office("10:00", "$identify", { uid: "u1", aid: "a1" }); await office("11:00", "$identify", { uid: "u2", aid: "a1" }); await signedUp(site, "a1", "10:00");
    await home("10:00", "$identify", { uid: "u3", aid: "a3" }); await home("11:00", "$identify", { uid: "u3", aid: "a4" }); await signedUp(site, "a3", "10:00"); await signedUp(site, "a4", "11:00");
    for (const id of ["a1", "a3", "a4"]) expect(await account(id), id).toMatchObject({ channel: "Paid search", attributed_by: "day" });
  });

  it("ends with the day in UTC, and follows a visit that runs across midnight", async () => {
    const site = await makeSite(), evening = browser(site), night = browser(site, { ip: "5.6.7.8" });
    await evening("2026-11-30T20:00:00", "$pageview", AD); await evening("00:20", "$identify", { uid: "u1", aid: "a1" }); await signedUp(site, "a1", "00:20");
    expect(await account("a1")).toMatchObject({ channel: "Direct", attributed_by: "visit" });
    // This one is still there after midnight, goes away for an hour, and signs up.
    await night("2026-11-30T23:50:00", "$pageview", AD); await night("00:05"); await night("01:30", "$identify", { uid: "u2", aid: "a2" }); await signedUp(site, "a2", "01:30");
    expect(await account("a2")).toMatchObject({ channel: "Paid search", attributed_by: "day" });
  });

  it("is not needed with consent, where every visit is known", async () => {
    const site = await makeSite(), laptop = browser(site), vid = "abcdefabcdefabcdef";
    await laptop("08:00", "$pageview", { ...AD, vid }); await laptop("14:05", "$identify", { uid: "u1", aid: "a1", vid }); await signedUp(site, "a1", "14:05");
    expect(await account()).toMatchObject({ channel: "Paid search", attributed_by: "visit" });
    expect((await accountPath(site, "a1")).steps.map(step => [step.channel, step.day])).toEqual([["Paid search", false], ["Direct", false]]);
  });

  it("does not count a visit twice that turns out to be of the account itself", async () => {
    const site = await makeSite(), laptop = browser(site);
    await laptop("08:00", "$pageview", { ...AD, k: "visit-01" }); await laptop("08:02", "lead", { p: { kind: "Demo request" } });
    await laptop("14:05", "$identify", { uid: "u1", aid: "a1" }); await signedUp(site, "a1", "14:05");
    expect(await account()).toMatchObject({ channel: "Paid search", attributed_by: "day" });
    // Weeks later the server says which account the request became.
    await recordLeads(site, [{ kind: "Demo request", visit: "fs_visit_visit-01", accountId: "a1" }], LATER);
    expect(await account()).toMatchObject({ channel: "Paid search", landing_path: "/pricing", attributed_by: "visit" });
    expect((await accountPath(site, "a1")).steps.map(step => [step.channel, step.day])).toEqual([["Paid search", false], ["Direct", false]]);
  });

  it("follows a lead that somebody ties to an account by hand, and goes with it", async () => {
    const site = await makeSite(), phone = browser(site, { ua: PHONE });
    await phone("08:00", "$pageview", AD); await phone("10:00"); await phone("10:02", "lead", { p: { kind: "Demo request" } });
    await recordIdentify(site, { accountId: "a1" }, LATER); await recordIdentify(site, { accountId: "a2" }, LATER);
    const [{ id }] = await sql("select id from frondsight.leads");
    await tieLead(site, id, "a1");
    expect(await account("a1")).toMatchObject({ channel: "Paid search", attributed_by: "day", device: "Mobile" });
    await tieLead(site, id, "a2");
    expect(await account("a1")).toMatchObject({ channel: null, attributed_by: null, ...NOTHING }); expect(await account("a2")).toMatchObject({ channel: "Paid search", attributed_by: "day" });
  });
});

describe("who buys without an account of yours", () => {
  const AD = { u: "https://shop.example/pricing", us: "google", um: "cpc", uc: "spring" };
  const bought = (site: Site, visit: string, customer: string | null, time: string) => { const when = `2026-12-01T${time}:00Z`; return recordStripe(site, event("checkout.session.completed", session(when, { amount_total: 4_900, customer, client_reference_id: `fs_visit_${visit}` }), when)); };

  it("stands under the ad of the day, and the account that is named later takes that over", async () => {
    const site = await makeSite(), laptop = browser(site);
    await laptop("08:00", "$pageview", AD); await laptop("14:00", "$pageview", { k: "visit-01" });
    await bought(site, "visit-01", "cus_1", "14:05");
    expect(await account("cus_1")).toMatchObject({ channel: "Paid search", attributed_by: "day", device: "Desktop" });
    // The visits are deleted one day, and then the customer turns out to have an account.
    await sql("delete from frondsight.sessions"); await tx(db => moveAccount(db, "s1", "cus_1", "a1"));
    expect(await account("cus_1")).toBeUndefined();
    expect(await account("a1")).toMatchObject({ channel: "Paid search", utm_campaign: "spring", landing_path: "/pricing", attributed_by: "day", country: "SE", device: "Desktop" });
  });

  it("does not make an old customer look like a new one", async () => {
    const site = await makeSite(), laptop = browser(site);
    await recordIdentify(site, { accountId: "a1", accountCreatedAt: "2026-06-01T10:00:00Z" }, LATER);
    // Somebody who has been a customer since June buys more, signed in, over a link for paying.
    await laptop("14:00", "$pageview", { k: "visit-01", aid: "a1" }); await bought(site, "visit-01", "cus_1", "14:05");
    expect(await account("a1")).toMatchObject({ created_at: at("2026-06-01T10:00:00Z"), channel: null });
    // And another one without being signed in, who is recognised a week later.
    await recordIdentify(site, { accountId: "a2", accountCreatedAt: "2026-06-01T10:00:00Z" }, LATER);
    const phone = browser(site, { ip: "5.6.7.8", ua: PHONE });
    await phone("08:00", "$pageview", AD); await phone("14:00", "$pageview", { k: "visit-02" }); await bought(site, "visit-02", "cus_2", "14:05");
    await tx(db => moveAccount(db, "s1", "cus_2", "a2"));
    expect(await account("a2")).toMatchObject({ created_at: at("2026-06-01T10:00:00Z"), channel: null, ...NOTHING });
  });
});
