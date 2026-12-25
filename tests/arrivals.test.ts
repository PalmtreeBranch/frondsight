import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { form, signedIn } from "./signed-in.ts";
import { event, session } from "./fake-stripe.ts";
import { everything, whileItWaits } from "./races.ts";
import { at, from, hostedOn, insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { joinHosts, saveSite } from "../app/actions/site.ts";
import { POST as openErase } from "../app/api/v1/erase/route.ts";
import { createKey } from "../lib/auth/keys.ts";
import { conversionFile } from "../lib/ads/conversions.ts";
import { alone, brought } from "../lib/chores/arrivals.ts";
import { runChores } from "../lib/chores/run.ts";
import { tx } from "../lib/core/db.ts";
import { siteById, type Site } from "../lib/core/sites.ts";
import { takeList } from "../lib/ingest/batch.ts";
import { visitorBehind } from "../lib/ingest/client.ts";
import { eraseAccount, eraseUser, eraseVisitor, mark } from "../lib/ingest/erase.ts";
import { attributeAccounts, dropOldSalts } from "../lib/ingest/identity.ts";
import { apart, hostsSeen, joinDomains } from "../lib/ingest/joined.ts";
import { recordLeads, removeLead, tieLead } from "../lib/ingest/leads.ts";
import { inTurn } from "../lib/ingest/lines.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents, takeHit } from "../lib/ingest/record.ts";
import { skippedWritten } from "../lib/ingest/skipped.ts";
import { assistantPrompt, EXTRAS, GUIDES } from "../lib/install.ts";
import { accountPath, moneyReport, sourceReport } from "../lib/query/attribution.ts";
import { outcomes } from "../lib/query/outcomes.ts";
import { resolveRange } from "../lib/query/range.ts";
import { save } from "../lib/payments/keep.ts";
import type { Payment } from "../lib/payments/types.ts";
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

describe("who somebody is", () => {
  const AD = { u: "https://shop.example/pricing", us: "google", um: "cpc", uc: "spring" }, SIGNUP = "signup_completed";
  const accounts = async () => (await sql("select id, is_user from frondsight.accounts order by id")).map(row => `${row.id}${row.is_user ? " (user)" : ""}`);
  const userOf = async (id: string) => (await sql("select account_id, props from frondsight.users where id = $1", [id]))[0];
  const visits = async () => (await sql("select user_id, account_id from frondsight.sessions order by started_at, user_id, id")).map(row => [row.user_id, row.account_id]);
  const shares = async () => (await sql("select own_accounts from frondsight.sites"))[0].own_accounts;
  const paid = (site: Site, details: Record<string, unknown>, id = "in_1", customer: string | null = "cus_1") => recordStripe(site, event("invoice.paid", { id, object: "invoice", amount_paid: 9_900, currency: "sek", customer, created: at("2026-12-02T10:00:00Z").getTime() / 1000, billing_reason: "subscription_create", ...details }, "2026-12-02T10:00:00Z"));

  it("is an account by themself where a page and a server only ever name users", async () => {
    const site = await makeSite(), laptop = browser(site);
    await laptop("10:00", "$pageview", AD); await laptop("10:05", "$identify", { uid: "12" }); await laptop("10:06", SIGNUP, { uid: "12" });
    expect(await account("12")).toMatchObject({ is_user: true, created_at: at("2026-12-01T10:06:00Z"), channel: "Paid search", utm_campaign: "spring" });
    // The page, the server, a lead, a payment and a description of the user are all about this account.
    await recordServerEvents(site, [{ event: "project_created", user_id: 12, timestamp: "2026-12-01T11:00:00Z" }], LATER);
    await recordLeads(site, [{ kind: "Demo request", userId: "12", timestamp: "2026-12-01T12:00:00Z" }], LATER);
    expect(await recordIdentify(site, { user_id: "12", userProps: { role: "owner" }, accountProps: { plan: "pro" } }, LATER)).toEqual({ droppedProps: [], account: "12", user: "12", visit: null, created: false });
    await paid(site, { metadata: { user_id: "12" } }); await paid(site, { id: "in_2" }, "in_2");
    expect(await accounts()).toEqual(["12 (user)"]); expect(await account("12")).toMatchObject({ props: { role: "owner", plan: "pro" } });
    expect(await sql("select name, user_id, account_id from frondsight.events where source <> 'browser' order by ts, id")).toEqual([
      { name: "project_created", user_id: "12", account_id: "12" }, { name: "lead", user_id: "12", account_id: "12" }, { name: "invoice_paid", user_id: "12", account_id: "12" }, { name: "invoice_paid", user_id: null, account_id: "12" }]);
    expect(await shares()).toBe(false);
    expect((await sourceReport(site, resolveRange({ from: "2026-11-25", to: "2026-12-20" }, site.timezone, LATER), { by: "utm_campaign" })).rows[0]).toMatchObject({ value: "spring", signups: 1, customers: 1 });
  });

  it("is the account of whoever paid first and turned out to be them later, also under a short number", async () => {
    const site = await makeSite(), visitors = ["1.2.3.4", "5.6.7.8"].map(ip => browser(site, { ip })), nobody = { account: null, external: null, hints: [], datafast: null }, bill = { ...nobody, amount: 49, currency: "SEK", reason: null, subscription: null, products: [], checkout: null, test: false };
    const polar = (more: Partial<Payment>) => save(site, "polar", { payments: [{ ...bill, ...more } as Payment], refunds: [], disputes: [], subscriptions: [], bills: [], people: [], unread: [] });
    for (const [index, look] of visitors.entries()) await look("10:00", "$pageview", { ...AD, k: `visit-0${index}` });
    // They buy without an account, so the number of the customer stands in for one. Then the shop says which of its users that is.
    await recordStripe(site, event("checkout.session.completed", session("2026-12-01T10:05:00Z", { amount_total: 4_900, customer: "cus_1", client_reference_id: "fs_visit_visit-00" }), "2026-12-01T10:05:00Z"));
    await polar({ id: "one", at: at("2026-12-01T10:05:00Z"), customer: "c1", user: null, visit: "visit-01" });
    expect((await sql("select id from frondsight.accounts order by id")).map(row => row.id)).toEqual(["cus_1", "polar:c1"]);
    await recordStripe(site, event("customer.updated", { id: "cus_1", object: "customer", metadata: { user_id: "12" } }, "2026-12-01T12:00:00Z"));
    await polar({ id: "two", at: at("2026-12-01T12:00:00Z"), customer: "c1", user: "13", visit: null });
    expect(await accounts()).toEqual(["12 (user)", "13 (user)"]);
    // The next day they sign in, and are known.
    for (const [index, look] of visitors.entries()) await look("2026-12-02T09:00:00", "$identify", { uid: `1${index + 2}` });
    expect((await visits()).sort()).toEqual([[null, "12"], [null, "13"], ["12", "12"], ["13", "13"]]); expect(await sql("select id, account_id from frondsight.users order by id")).toEqual([{ id: "12", account_id: "12" }, { id: "13", account_id: "13" }]);
  });

  it("moves into the account that a server names for them, with all they did and paid", async () => {
    const site = await makeSite(), laptop = browser(site);
    await laptop("10:00", "$pageview", AD); await laptop("10:05", SIGNUP, { uid: "12" }); await paid(site, { metadata: { user_id: "12" } });
    await recordIdentify(site, { userId: "12", userProps: { role: "owner" }, accountProps: { plan: "pro", seats: 1 } }, LATER);
    expect(await recordIdentify(site, { accountId: "acme", userId: "12", accountProps: { seats: 5 } }, LATER)).toMatchObject({ account: "acme", user: "12", created: false });
    expect(await accounts()).toEqual(["acme"]); expect(await shares()).toBe(true);
    // What was said about the person stays with them.
    expect(await account("acme")).toMatchObject({ props: { plan: "pro", seats: 5 }, trusted_keys: ["plan", "seats"], channel: "Paid search", created_at: at("2026-12-01T10:05:00Z") }); expect(await userOf("12")).toEqual({ account_id: "acme", props: { role: "owner" } });
    expect(await visits()).toEqual([["12", "acme"]]); expect(await sql("select distinct account_id from frondsight.events where account_id is not null")).toEqual([{ account_id: "acme" }]);
    await paid(site, { id: "in_2" }, "in_2"); expect(await accounts()).toEqual(["acme"]);
    // From now on a user alone makes no account. They wait until somebody says which one it is, and then their visits go along.
    const phone = browser(site, { ip: "5.6.7.8" }); await phone("10:00", "$pageview", AD); await phone("10:05", "$identify", { uid: "13" });
    expect(await accounts()).toEqual(["acme"]); expect(await visits()).toEqual([["12", "acme"], ["13", null]]);
    await recordServerEvents(site, [{ event: SIGNUP, accountId: "beta", userId: "13", timestamp: "2026-12-01T10:06:00Z" }], LATER);
    expect(await visits()).toEqual([["12", "acme"], ["13", "beta"]]); expect(await account("beta")).toMatchObject({ channel: "Paid search", is_user: false });
  });

  it("is not decided by a browser, which can be anybody's", async () => {
    const site = await makeSite(), laptop = browser(site), stranger = browser(site, { ip: "6.6.6.6" });
    await laptop("10:00", "$identify", { uid: "u1" }); await stranger("10:00", "$identify", { aid: "made-up", uid: "x" }); await stranger("10:01", "$pageview", { aid: "made-up-too" });
    expect(await shares()).toBe(false);
    // Somebody who paid stays where they are, whatever a page says. A server can still move them, also after a stranger wrote their id into a page.
    await paid(site, { metadata: { user_id: "u1" } }); await stranger("11:00", "$identify", { aid: "mine", uid: "u1" }); await stranger("12:00", "$identify", { aid: "u1", uid: "y" });
    expect(await userOf("u1")).toMatchObject({ account_id: "u1" }); expect((await sql("select account_id from frondsight.events where source = 'stripe'"))[0].account_id).toBe("u1");
    await recordServerEvents(site, [{ event: "x", accountId: "acme", userId: "u1" }], LATER);
    expect((await sql("select account_id from frondsight.events where source = 'stripe'"))[0].account_id).toBe("acme"); expect(await accounts()).not.toContain("u1 (user)");
  });

  it("goes along in the same visit when the page names the account a moment later", async () => {
    const site = await makeSite(), laptop = browser(site), phone = browser(site, { ip: "5.6.7.8" });
    await laptop("10:00", "$pageview", AD); await laptop("10:05", "$identify", { uid: "u1" }); await laptop("10:06", "$identify", { uid: "u1", aid: "acme" }); await laptop("10:07", "$pageview", { uid: "u1", aid: "acme" });
    // Another page names first the user and then only the account.
    await phone("10:00", "$pageview", AD); await phone("10:05", "$identify", { uid: "u2" }); await phone("10:06", "$identify", { aid: "beta" });
    expect(await accounts()).toEqual(["acme", "beta"]); expect((await visits()).sort()).toEqual([["u1", "acme"], ["u2", "beta"]]);
    // And the other way around, the user stands for the account that the visit has.
    const tablet = browser(site, { ip: "7.7.7.7" }); await tablet("10:00", "$identify", { aid: "gamma" }); await tablet("10:01", "$identify", { uid: "u3" });
    expect(await userOf("u3")).toMatchObject({ account_id: "gamma" }); expect(await accounts()).toEqual(["acme", "beta", "gamma"]);
  });

  it("stays two people when two sign in one after the other", async () => {
    const site = await makeSite(), shared = browser(site);
    await shared("10:00", "$pageview", AD); await shared("10:05", "$identify", { uid: "u1" }); await shared("10:10", "$identify", { uid: "u2" }); await shared("10:11", "$pageview", { uid: "u2" });
    expect(await visits()).toEqual([["u1", "u1"], ["u2", "u2"]]); expect(await accounts()).toEqual(["u1 (user)", "u2 (user)"]);
  });

  it("takes the account with number 12 for another one than the user with number 12", async () => {
    const site = await makeSite(), laptop = browser(site);
    await laptop("10:00", "$pageview", AD); await laptop("10:05", SIGNUP, { uid: "12" }); await laptop("10:06", "$identify", { uid: "12", p: { theme: "dark" } });
    // The company with number 12 has nothing to do with the user with number 12, who was here before it was named.
    expect(await recordServerEvents(site, [{ event: SIGNUP, accountId: "12", timestamp: "2026-12-05T10:00:00Z" }], LATER)).toMatchObject({ accepted: 1 });
    expect(await account("12")).toMatchObject({ is_user: false, created_at: at("2026-12-05T10:00:00Z"), channel: null, props: {} });
    expect(await visits()).toEqual([["12", null]]); expect(await userOf("12")).toMatchObject({ account_id: null });
    await laptop("2026-12-06T10:00:00", "$pageview", { uid: "12" }); expect((await visits())[1]).toEqual(["12", null]);
    // With the account it belongs to, everything of the user is found.
    await recordIdentify(site, { accountId: "7", userId: "12" }, LATER); expect(await visits()).toEqual([["12", "7"], ["12", "7"]]);
  });

  // Where every signup makes a company of its own, user 12 is in company 12 as a rule, and nobody has to guess when the page names both.
  it.each([["with the user", false], ["a moment after the user", true]])("leaves a company all it has when somebody in there goes by the same number, and the page names it %s", async (_, before) => {
    const site = await makeSite(), laptop = browser(site), both = { uid: "12", aid: "12" };
    await laptop("10:00", "$pageview", AD); if (before) { await laptop("10:04", "$identify", { uid: "12" }); expect(await accounts()).toEqual(["12 (user)"]); }
    await laptop("10:05", "$identify", both); expect(await accounts()).toEqual(["12"]); await laptop("10:06", SIGNUP, both); await laptop("10:07", "$pageview", both); expect(await accounts()).toEqual(["12"]);
    await recordServerEvents(site, [{ event: "seat_added", accountId: "12", timestamp: "2026-12-01T11:00:00Z" }], LATER); await recordIdentify(site, { accountId: 12, accountProps: { plan: "pro" } }, LATER); await recordLeads(site, [{ kind: "Demo request", accountId: "12", timestamp: "2026-12-01T12:00:00Z" }], LATER);
    expect(await account("12")).toMatchObject({ is_user: false, created_at: at("2026-12-01T10:06:00Z"), channel: "Paid search", utm_campaign: "spring", props: { plan: "pro" } }); expect(await visits()).toEqual([["12", "12"]]);
    // It is no news yet that people share accounts. A colleague is.
    expect(await shares()).toBe(false); await recordServerEvents(site, [{ event: "project_created", accountId: "12", userId: "13" }], LATER); expect(await shares()).toBe(true);
    expect(await account("12")).toMatchObject({ created_at: at("2026-12-01T10:06:00Z"), channel: "Paid search" }); expect(await userOf("12")).toMatchObject({ account_id: "12" });
  });

  // A payment and a server leave more than one trace, and old events are tidied away. So each trace has to hold by itself.
  it.each<[string, (site: Site) => Promise<unknown>]>([
    ["an event of a server", site => recordServerEvents(site, [{ event: "report_made", userId: "u1" }], LATER)],
    ["a subscription", () => insert("subscriptions", { site_id: "s1", id: "sub_1", source: "stripe", account_id: "u1", status: "active", currency: "usd", monthly: 49, started_at: at("2026-12-01T10:00:00Z") })],
    ["a customer at Stripe", () => insert("stripe_customers", { site_id: "s1", customer_id: "cus_1", account_id: "u1" })],
    ["somebody else in there", site => browser(site, { ip: "5.6.7.8" })("10:30", "$identify", { aid: "u1", uid: "u2" })],
  ])("is not moved into another account by a page when there is nothing but %s", async (_, trace) => {
    const site = await makeSite(), laptop = browser(site), stranger = browser(site, { ip: "6.6.6.6" });
    await laptop("10:00", "$identify", { uid: "u1" }); await trace(site); await stranger("11:00", "$identify", { aid: "mine", uid: "u1" });
    expect(await userOf("u1")).toMatchObject({ account_id: "u1" }); expect(await accounts()).toContain("u1 (user)");
  });

  it("is not taken out of an account by a page once something in there came from a server", async () => {
    const site = await makeSite(), laptop = browser(site), both = { uid: "12", aid: "12" };
    await laptop("10:05", "$identify", { uid: "12" }); await recordIdentify(site, { userId: "12", accountProps: { plan: "pro" } }, LATER); await laptop("10:06", "$identify", both);
    expect(await accounts()).toEqual(["12 (user)"]);
  });

  it("goes by one id when a server calls its users accounts", async () => {
    const id = "0b5c1f0e-user", other = "7d1e9a22-user", site = await makeSite(), laptop = browser(site), phone = browser(site, { ip: "5.6.7.8" });
    // The page was first, so nothing says yet that people share accounts.
    await laptop("10:00", "$pageview", AD); await laptop("10:05", "$identify", { uid: id });
    await recordServerEvents(site, [{ event: SIGNUP, accountId: id, timestamp: "2026-12-01T10:06:00Z" }], LATER);
    expect(await shares()).toBe(false); expect(await account(id)).toMatchObject({ channel: "Paid search" });
    // The server was first with an id that nobody knows. It could be a company, and the user who signs in under it says that it is not.
    await recordServerEvents(site, [{ event: SIGNUP, accountId: other, timestamp: "2026-12-01T10:06:00Z" }], LATER); expect(await shares()).toBe(true);
    await phone("10:00", "$pageview", AD); await phone("10:07", "$identify", { uid: other });
    expect(await account(other)).toMatchObject({ channel: "Paid search" }); expect(await userOf(other)).toMatchObject({ account_id: other });
    // And the page before the server, where people are known to share accounts.
    const third = "c0ffee11-user", tablet = browser(site, { ip: "7.7.7.7" }); await tablet("10:00", "$pageview", AD); await tablet("10:05", "$identify", { uid: third });
    expect(await account(third)).toBeUndefined();
    await recordServerEvents(site, [{ event: SIGNUP, accountId: third, timestamp: "2026-12-01T10:06:00Z" }], LATER);
    expect(await account(third)).toMatchObject({ channel: "Paid search" }); expect((await visits()).filter(([user, account]) => user !== account)).toEqual([]);
  });

  it("can be settled in the settings, and nothing that arrives changes that", async () => {
    const alone = await makeSite("s1", { accounts_fixed: true }), shared = await makeSite("s2", { accounts_fixed: true, own_accounts: true });
    // Each user is an account, also by a short number that the server calls an account.
    await recordServerEvents(alone, [{ event: SIGNUP, accountId: 12, timestamp: "2026-12-01T10:06:00Z" }], LATER);
    await browser(alone)("10:00", "$pageview", AD); await browser(alone)("10:05", "$identify", { uid: "12" });
    expect(await account("12")).toMatchObject({ channel: "Paid search" }); expect(await shares()).toBe(false);
    // And here nobody becomes one by themself.
    await browser(shared)("10:05", "$identify", { uid: "12" });
    expect(await sql("select 1 from frondsight.accounts where site_id = 's2'")).toEqual([]);
  });

  it("is chosen there by an admin, and found out by itself again when they like", async () => {
    await makeSite(); const jo = await signedIn(await makeMember()), save = async (shares?: string) => { expect(await jo.run(() => saveSite("s1", form({ name: "Test", currency: "SEK", ...(shares ? { shares } : {}) })))).toEqual({ ok: true }); return (await sql("select own_accounts, accounts_fixed from frondsight.sites"))[0]; };
    expect(await save("shared")).toEqual({ own_accounts: true, accounts_fixed: true });
    // A page that was open since before an update does not ask, and what is written by hand counts for nothing.
    for (const other of [undefined, "nonsense"]) expect(await save(other)).toEqual({ own_accounts: true, accounts_fixed: true });
    expect(await save("auto")).toEqual({ own_accounts: false, accounts_fixed: false }); expect(await save("user")).toEqual({ own_accounts: false, accounts_fixed: true });
    await insert("users", { site_id: "s1", id: "12", account_id: "acme", first_seen_at: LATER, last_seen_at: LATER });
    expect(await save("user")).toEqual({ own_accounts: false, accounts_fixed: true }); expect(await save("auto")).toEqual({ own_accounts: true, accounts_fixed: false });
    // What was found out stays when somebody only saves the page once more.
    await sql("delete from frondsight.users"); expect(await save("auto")).toEqual({ own_accounts: true, accounts_fixed: false });
  });

  it("is erased as a whole, and does not come back", async () => {
    const site = await makeSite(), laptop = browser(site);
    await laptop("10:00", "$identify", { uid: "u1" }); await paid(site, { metadata: { user_id: "u1" } }); await recordServerEvents(site, [{ event: "x", userId: "u1" }], LATER);
    expect(await eraseUser("s1", "u1")).toEqual({ found: true, events: 2 });
    for (const table of ["accounts", "users", "events", "sessions", "stripe_customers"]) expect(await sql(`select 1 from frondsight.${table}`), table).toEqual([]);
    expect(await recordServerEvents(site, [{ event: "x", userId: "u1" }, { event: "x", accountId: "u1" }], LATER)).toMatchObject({ accepted: 0, erased: 2 });
    expect(await recordIdentify(site, { userId: "u1", accountProps: { plan: "pro" } }, LATER)).toMatchObject({ account: null, user: null });
    expect(await paid(site, { id: "in_2", metadata: { user_id: "u1" } }, "in_2", null)).toBe("ignored");
    await laptop("12:00", "$pageview", { uid: "u1" }); expect(await visits()).toEqual([[null, null]]); expect(await accounts()).toEqual([]);
    // The account and its user are one, so the other way does the same.
    await laptop("13:00", "$identify", { uid: "u2" }); await eraseAccount("s1", "u2"); await laptop("14:00", "$pageview", { uid: "u2" });
    expect(await accounts()).toEqual([]); expect((await visits()).flat().filter(Boolean)).toEqual([]);
    // Whoever was erased as an account, before users were accounts, is the same person under a user id.
    await insert("erased", { site_id: "s1", kind: "account", hash: mark("s1", "account", "u3") });
    expect(await recordServerEvents(site, [{ event: "x", userId: "u3" }], LATER)).toMatchObject({ accepted: 0, erased: 1 }); expect(await sql("select 1 from frondsight.events where user_id = 'u3'")).toEqual([]);
    await laptop("15:00", "$pageview", { uid: "u3" }); expect(await accounts()).toEqual([]); expect((await visits()).flat().filter(Boolean)).toEqual([]);
  });

  it("takes along what was seen in their visits and names nobody", async () => {
    const site = await makeSite(), left = async () => (await sql("select coalesce(user_id, account_id) as who, path from frondsight.events order by ts")).map(row => [row.who, row.path]);
    for (const [who, erase] of [["u1", eraseUser], ["u2", eraseAccount]] as const) {
      const laptop = browser(site), phone = browser(site, { ip: "5.6.7.8" });
      // A page of theirs without the call of identify, and one of a stranger.
      await laptop("10:00", "$pageview", { uid: who, u: "https://example.com/app" }); await laptop("10:01", "$pageview", { u: "https://example.com/docs" }); await phone("10:02", "$pageview", { u: "https://example.com/other" });
      expect(await left()).toEqual([[who, "/app"], [null, "/docs"], [null, "/other"]]);
      expect(await erase("s1", who)).toEqual({ found: true, events: 2 });
      expect(await left()).toEqual([[null, "/other"]]); expect((await sql("select 1 from frondsight.sessions")).length).toBe(1);
      await sql("delete from frondsight.events"); await sql("delete from frondsight.sessions");
    }
  });

  it("is as old as the user, who was here long before users were accounts", async () => {
    const site = await makeSite(), at = "2026-11-03T09:00:00Z";
    await sql("insert into frondsight.users (site_id, id, first_seen_at, last_seen_at) values ('s1', 'u1', $1, $1), ('s1', 'u2', $1, $1)", [at]);
    const [{ id }] = await sql("insert into frondsight.sessions (id, site_id, visitor_id, user_id, started_at, last_at, pageviews, entry_path, exit_path, channel, device) values (gen_random_uuid(), 's1', 'dold', 'u1', $1, $1, 1, '/ad', '/ad', 'Paid search', 'Desktop') returning id", [at]);
    await sql("insert into frondsight.events (site_id, ts, name, source, visitor_id, session_id, user_id) values ('s1', $1, 'signup_completed', 'browser', 'dold', $2, 'u1')", [at, id]);
    await browser(site)("10:00", "$pageview", { uid: "u1" }); await browser(site, { ip: "5.6.7.8" })("10:00", "$pageview", { uid: "u2" });
    // The second one signed up on the server, and nobody knows when. So no day counts them as new.
    expect(await sql("select id, created_at, first_seen_at, channel, landing_path from frondsight.accounts order by id")).toEqual([
      { id: "u1", created_at: new Date(at), first_seen_at: new Date(at), channel: "Paid search", landing_path: "/ad" }, { id: "u2", created_at: null, first_seen_at: new Date(at), channel: null, landing_path: null }]);
    expect((await visits()).map(([, account]) => account)).toEqual(["u1", "u1", "u2"]);
  });

  describe("with a past from before users were accounts", () => {
    /** As it was before: nothing that only names a user makes an account. */
    const before = (id = "s1") => makeSite(id, { own_accounts: true });
    const now = async (site: Site) => { await sql("update frondsight.sites set own_accounts = false where id = $1", [site.id]); return { ...site, own_accounts: false }; };
    const work = (site: Site, state = {}, signal = new AbortController().signal) => alone.run(site, { state, now: new Date(), signal });

    it("becomes one in the background, with all they did, their source and the day they began", async () => {
      const old = await before(), laptop = browser(old), phone = browser(old, { ip: "5.6.7.8" });
      await laptop("10:00", "$pageview", AD); await laptop("10:05", SIGNUP, { uid: "u1" });
      await recordIdentify(old, { userId: "u1", userProps: { role: "owner" } }, LATER);
      await recordServerEvents(old, [{ event: "project_created", userId: "u1", timestamp: "2026-12-01T11:00:00Z" }], LATER);
      await recordLeads(old, [{ id: "demo", kind: "Demo request", userId: "u1", timestamp: "2026-12-01T12:00:00Z" }], LATER);
      // One who was here and never signed up, one whose signup only the server told, and one whom somebody erased as an account.
      await phone("10:00", "$pageview", { uid: "2" }); await recordServerEvents(old, [{ event: SIGNUP, userId: "u3", timestamp: "2026-12-02T08:00:00Z" }], LATER); await phone("15:00", "$pageview", { uid: "u4" });
      await insert("erased", { site_id: "s1", kind: "account", hash: mark("s1", "account", "u4") });
      expect(await accounts()).toEqual([]);
      const site = await now(old);
      expect(await work(site)).toEqual({ state: { id: "" }, again: 1_440 });
      expect(await sql("select id, is_user, created_at, first_seen_at, last_seen_at, channel, utm_campaign, props, trusted_keys from frondsight.accounts order by id")).toEqual([
        { id: "2", is_user: true, created_at: null, first_seen_at: at("2026-12-01T10:00:00Z"), last_seen_at: at("2026-12-01T10:00:00Z"), channel: null, utm_campaign: null, props: {}, trusted_keys: [] },
        { id: "u1", is_user: true, created_at: at("2026-12-01T10:05:00Z"), first_seen_at: at("2026-12-01T10:05:00Z"), last_seen_at: LATER, channel: "Paid search", utm_campaign: "spring", props: { role: "owner" }, trusted_keys: ["role"] },
        { id: "u3", is_user: true, created_at: at("2026-12-02T08:00:00Z"), first_seen_at: at("2026-12-02T08:00:00Z"), last_seen_at: at("2026-12-02T08:00:00Z"), channel: null, utm_campaign: null, props: {}, trusted_keys: [] }]);
      expect(await visits()).toEqual([["2", "2"], ["u1", "u1"], ["u4", null]]);
      expect(await sql("select name, user_id, account_id from frondsight.events where name <> '$pageview' order by ts")).toEqual([
        { name: SIGNUP, user_id: "u1", account_id: "u1" }, { name: "project_created", user_id: "u1", account_id: "u1" }, { name: "lead", user_id: "u1", account_id: "u1" }, { name: SIGNUP, user_id: "u3", account_id: "u3" }]);
      expect(await sql("select id, account_id from frondsight.leads")).toEqual([{ id: "s:demo", account_id: "u1" }]);
      expect(await sql("select id, account_id from frondsight.users order by id")).toEqual([{ id: "2", account_id: "2" }, { id: "u1", account_id: "u1" }, { id: "u3", account_id: "u3" }, { id: "u4", account_id: null }]);
      const report = await sourceReport(site, resolveRange({ from: "2026-11-25", to: "2026-12-20" }, site.timezone, LATER), { by: "channel" });
      expect(report.rows[0]).toMatchObject({ value: "Paid search", signups: 1 }); expect(report.totals.signups).toBe(2);
      // Once more finds nothing to do, and changes nothing.
      const all = () => sql("select * from frondsight.accounts order by id"), were = await all(); await work(site); expect(await all()).toEqual(were);
    });

    it("comes along at once when they come back first, also what only their server said", async () => {
      const old = await before(); await recordServerEvents(old, [{ event: SIGNUP, userId: "u1", timestamp: "2026-12-01T09:00:00Z" }], LATER); await recordLeads(old, [{ id: "demo", kind: "Demo request", userId: "u1", timestamp: "2026-12-01T08:00:00Z", attribution: { utm_source: "google", utm_medium: "cpc" } }], LATER);
      const site = await now(old); await browser(site)("10:00", "$pageview", { uid: "u1" });
      expect(await account("u1")).toMatchObject({ is_user: true, created_at: at("2026-12-01T09:00:00Z"), channel: "Paid search", attributed_by: "lead" });
      expect(await sql("select count(*)::int as n from frondsight.events where account_id is null")).toEqual([{ n: 0 }]); expect(await sql("select account_id from frondsight.leads")).toEqual([{ account_id: "u1" }]);
    });

    it("goes into the company that is named for them, and nobody becomes one where people share accounts", async () => {
      const old = await before(); await browser(old)("10:00", SIGNUP, { uid: "u1" }); await browser(old, { ip: "5.6.7.8" })("10:00", SIGNUP, { uid: "u2" });
      expect(await work(old)).toEqual({ state: { id: "" }, again: 1_440 }); expect(await accounts()).toEqual([]);
      const site = await now(old); await work(site); await recordIdentify(site, { accountId: "acme", userId: "u1" }, LATER);
      expect(await accounts()).toEqual(["acme", "u2 (user)"]); expect((await account("acme")).created_at).toEqual(at("2026-12-01T10:00:00Z"));
    });

    it("leaves the user with number 12 apart from the account with number 12, and joins the two where an id is no chance", async () => {
      const site = await now(await before()), long = "018f3c1e-77aa"; for (const id of ["12", long]) { await insert("accounts", { site_id: "s1", id }); await insert("users", { site_id: "s1", id, first_seen_at: LATER, last_seen_at: LATER }); }
      await work(site); expect(await sql("select id, account_id from frondsight.users order by id")).toEqual([{ id: long, account_id: long }, { id: "12", account_id: null }].sort((a, b) => (a.id < b.id ? -1 : 1)));
      expect(await accounts()).toEqual([long, "12"].sort());
      // An admin has said that each user is one.
      await sql("update frondsight.sites set accounts_fixed = true"); await work(site); expect((await userOf("12")).account_id).toBe("12");
    });

    it("is done in pieces for whoever did a lot, stops when the time is up, and leaves what others did in the same visit to them", async () => {
      const site = await now(await before()), day = "2026-11-01T09:00:00Z";
      await sql("insert into frondsight.users (site_id, id, first_seen_at, last_seen_at) select 's1', id, $1, $1 from unnest(array['busy', 'other']) id", [day]);
      await sql("insert into frondsight.sessions (id, site_id, visitor_id, user_id, started_at, last_at, entry_path, channel) select gen_random_uuid(), 's1', 'd' || n, 'busy', $1::timestamptz + n * interval '31 minutes', $1::timestamptz + n * interval '31 minutes', '/', 'Direct' from generate_series(1, 2300) n", [day]);
      await sql("insert into frondsight.events (site_id, ts, name, source, visitor_id, session_id, user_id) select 's1', started_at, 'opened', 'browser', visitor_id, id, case n when 1 then 'busy' when 2 then 'other' end from frondsight.sessions, generate_series(1, 3) n");
      await sql("insert into frondsight.events (site_id, ts, name, source, user_id) select 's1', $1::timestamptz + n * interval '1 minute', 'called', 'server', 'busy' from generate_series(1, 9000) n", [day]);
      const end = new AbortController(); end.abort(); expect(await work(site, { id: "a" }, end.signal)).toEqual({ state: { id: "a" }, again: 0 }); expect(await accounts()).toEqual([]);
      expect(await work(site)).toEqual({ state: { id: "" }, again: 1_440 });
      expect(await sql("select account_id, count(*)::int as n from frondsight.sessions group by 1")).toEqual([{ account_id: "busy", n: 2300 }]);
      expect(await sql("select account_id, user_id, count(*)::int as n from frondsight.events group by 1, 2 order by 1, 2")).toEqual([{ account_id: "busy", user_id: "busy", n: 11_300 }, { account_id: "busy", user_id: null, n: 2300 }, { account_id: "other", user_id: "other", n: 2300 }]);
      expect(await sql("select id, account_id from frondsight.users order by id")).toEqual([{ id: "busy", account_id: "busy" }, { id: "other", account_id: "other" }]);
    });

    it("makes none of somebody of whom your server says in the same moment which company they are in", async () => {
      for (const late of [0, 4, 8, 12, 16, 20]) {
        const old = await before(`s${late}`); await browser(old)("10:00", "$pageview", { uid: "user_1234" }); const site = await now(old);
        await Promise.all([recordIdentify(site, { userId: "user_1234", accountId: "acme" }, LATER), new Promise(done => setTimeout(done, late)).then(() => work(site))]);
        expect({ late, accounts: await sql("select id from frondsight.accounts where site_id = $1", [site.id]), users: await sql("select account_id from frondsight.users where site_id = $1", [site.id]), events: await sql("select distinct account_id from frondsight.events where site_id = $1", [site.id]) }).toEqual({ late, accounts: [{ id: "acme" }], users: [{ account_id: "acme" }], events: [{ account_id: "acme" }] });
      }
    });
    it("is only looked for where there is somebody, and adds to the room that a customer fills", async () => {
      back = hostedOn(); const [one, two, three] = [await before("s1"), await before("s2"), await makeSite("s3")];
      for (const site of [one, two, three]) await browser(site)("10:00", SIGNUP, { uid: "u1" });
      await now(one); await runChores("quick", { chores: [alone as never], fresh: true });
      expect(await sql("select site_id from frondsight.chores where id = 'users'")).toEqual([{ site_id: "s1" }]);
      await sql("update frondsight.chores set next_at = now()"); await runChores("quick", { chores: [alone as never], fresh: true });
      expect(await sql("select site_id, id from frondsight.accounts order by 1")).toEqual([{ site_id: "s1", id: "u1" }, { site_id: "s3", id: "u1" }]);
      await runChores("quick", { chores: [alone as never], fresh: true }); expect(await sql("select site_id from frondsight.chores where id = 'users'")).toEqual([]);
    });
  });

  it("is told more about by a page, but nothing that is there is changed", async () => {
    const site = await makeSite(), laptop = browser(site);
    await recordIdentify(site, { accountId: "acme", userId: "u1", userProps: { role: "owner" }, accountProps: { plan: "pro" } }, LATER);
    await laptop("10:00", "$identify", { uid: "u1", aid: "acme", up: { role: "admin", language: "sv", mail: "jo@example.com" }, p: { plan: "free", team: 4 } });
    expect((await userOf("u1")).props).toEqual({ role: "owner", language: "sv" }); expect((await account("acme")).props).toEqual({ plan: "pro", team: 4 });
    // Who is an account by themself is described by both.
    const alone = await makeSite("s2"); await browser(alone)("10:00", "$identify", { uid: "u9", up: { role: "owner", plan: "free" }, p: { plan: "pro" } });
    expect((await account("u9")).props).toEqual({ role: "owner", plan: "pro" });
  });
});

describe("what a server hears back", () => {
  it("is which account, user and visit it was about", async () => {
    const site = await makeSite(), laptop = browser(site), phone = browser(site, { ip: "5.6.7.8" });
    await laptop("10:00", "$pageview", { k: "visit-01", us: "google", um: "cpc" }); await phone("10:00", "$pageview", { k: "visit-02", aid: "other" });
    expect(await recordIdentify(site, { accountId: "a1", userId: "u1", accountCreatedAt: "2026-12-01T10:05:00Z", visit: "fs_visit_visit-01", accountProps: { plan: "pro", mail: "jo@example.com" } }, LATER))
      .toEqual({ droppedProps: ["mail"], account: "a1", user: "u1", visit: "joined", created: true });
    expect(await account("a1")).toMatchObject({ channel: "Paid search" });
    expect(await recordIdentify(site, { accountId: "a1", visit: "fs_visit_visit-01" }, LATER)).toMatchObject({ user: null, visit: "joined", created: false });
    for (const visit of ["fs_visit_visit-99", "visit-01", 7]) expect(await recordIdentify(site, { accountId: "a1", visit }, LATER), String(visit)).toMatchObject({ visit: "unknown" });
    // A visit that belongs to somebody else already stays theirs.
    expect(await recordIdentify(site, { accountId: "a1", visit: "fs_visit_visit-02" }, LATER)).toMatchObject({ visit: "taken" });
    // Nobody knows which account this user is in.
    expect(await recordIdentify(site, { userId: "u7" }, LATER)).toEqual({ droppedProps: [], account: null, user: "u7", visit: null, created: false });
  });

  it("finds the account behind a visit that knew only the user, and the other way around", async () => {
    const site = await makeSite(), laptop = browser(site), phone = browser(site, { ip: "5.6.7.8" });
    await laptop("10:00", "$pageview", { k: "visit-01", us: "google", um: "cpc" }); await laptop("10:05", "$identify", { uid: "u1" });
    expect(await recordIdentify(site, { accountId: "a1", accountCreatedAt: "2026-12-01T10:05:00Z", visit: "fs_visit_visit-01" }, LATER)).toMatchObject({ account: "a1", visit: "joined" });
    expect(await account("a1")).toMatchObject({ channel: "Paid search" }); expect(await account("u1")).toBeUndefined();
    await phone("10:00", "$pageview", { k: "visit-02", aid: "a2" });
    expect(await recordIdentify(site, { userId: "u2", visit: "fs_visit_visit-02" }, LATER)).toMatchObject({ account: "a2", user: "u2", visit: "joined" });
  });

  it("credits the visit also when only the user is named", async () => {
    const site = await makeSite(), laptop = browser(site);
    await laptop("10:00", "$pageview", { k: "visit-01", us: "google", um: "cpc" });
    await recordServerEvents(site, [{ event: "signup_completed", userId: "12", visit: "fs_visit_visit-01", timestamp: "2026-12-01T10:05:00Z" }], LATER);
    expect(await account("12")).toMatchObject({ channel: "Paid search", created_at: at("2026-12-01T10:05:00Z") });
    // Where people share accounts, the user is written to the visit, and the account follows as soon as it is known.
    const team = await makeSite("s2", { own_accounts: true }), phone = browser(team, { ip: "5.6.7.8" });
    await phone("10:00", "$pageview", { k: "visit-02", us: "bing", um: "cpc" });
    await recordServerEvents(team, [{ event: "invited", userId: "13", visit: "fs_visit_visit-02", timestamp: "2026-12-01T10:05:00Z" }], LATER);
    expect(await sql("select user_id, account_id from frondsight.sessions where site_id = 's2'")).toEqual([{ user_id: "13", account_id: null }]);
    await recordServerEvents(team, [{ event: "signup_completed", userId: "13", accountId: "b1", timestamp: "2026-12-01T10:10:00Z" }], LATER);
    expect(await account("b1")).toMatchObject({ channel: "Paid search", utm_source: "bing" });
  });

  it("is that a visit is taken by whoever signed in there, also while nobody knows which account they are in", async () => {
    // Two people in one office with the same browser. One of them is signed in, and what the other looks at is counted in that visit. Then the other one buys.
    const site = await makeSite("s1", { own_accounts: true }), office = browser(site), whose = async () => ({ visits: await sql("select user_id, account_id from frondsight.sessions order by started_at"), users: await sql("select id, account_id from frondsight.users order by id") });
    await office("10:00", "$pageview", { k: "visit-01", us: "google", um: "cpc" }); await office("10:05", "$identify", { uid: "u1" }); await office("10:06", "$pageview", { k: "visit-02" });
    expect(await recordIdentify(site, { accountId: "a2", userId: "u2", accountCreatedAt: "2026-12-01T10:07:00Z", visit: "fs_visit_visit-02" }, LATER)).toMatchObject({ account: "a2", user: "u2", visit: "taken" });
    await recordServerEvents(site, [{ event: "payment", accountId: "a2", userId: "u2", revenue: 10, id: "p1", visit: "fs_visit_visit-02", timestamp: "2026-12-01T10:08:00Z" }], LATER);
    await recordLeads(site, [{ id: "l1", accountId: "a2", userId: "u2", visit: "fs_visit_visit-02", timestamp: "2026-12-01T10:08:00Z" }], LATER); await office("10:10", "$pageview", { uid: "u1" });
    expect(await whose()).toEqual({ visits: [{ user_id: "u1", account_id: null }], users: [{ id: "u1", account_id: null }, { id: "u2", account_id: "a2" }] });
    // The lead says itself where that visit came from, because the visit does not become its own.
    expect(await sql("select user_id, account_id, channel, utm_source from frondsight.leads")).toEqual([{ user_id: "u2", account_id: "a2", channel: "Paid search", utm_source: "google" }]);
    // Whose account it is, a server knows better than a page.
    expect(await recordIdentify(site, { accountId: "a1", visit: "fs_visit_visit-02" }, LATER)).toMatchObject({ visit: "joined" }); expect((await whose()).visits).toEqual([{ user_id: "u1", account_id: "a1" }]);
  });

  it("leaves to each their own on a computer that two people use, who both agreed to be recognised", async () => {
    const site = await makeSite("s1", { own_accounts: true }), home = browser(site), vid = "3975a8b5e4f9458183e58af5e452194c";
    await home("10:00", "$pageview", { vid }); await home("10:01", "$identify", { vid, uid: "u1" }); await home("12:00", "$pageview", { vid }); await home("12:01", "$identify", { vid, uid: "u2", aid: "a2" });
    expect(await sql("select user_id, account_id from frondsight.sessions order by started_at")).toEqual([{ user_id: "u1", account_id: null }, { user_id: "u2", account_id: "a2" }]);
    expect(await sql("select distinct user_id, account_id from frondsight.events order by user_id")).toEqual([{ user_id: "u1", account_id: null }, { user_id: "u2", account_id: "a2" }]);
  });
});

describe("an event for a visit", () => {
  it("belongs to the visit, and makes it neither longer nor richer", async () => {
    const site = await makeSite(), phone = browser(site, { ua: PHONE });
    await phone("10:00", "$pageview", { k: "visit-01", us: "google", um: "cpc" }); await phone("10:05");
    const [before] = await sql("select * from frondsight.sessions");
    // The second one says who it was, and that holds for the whole visit.
    expect(await recordServerEvents(site, [{ event: "order_shipped", visit: "fs_visit_visit-01", timestamp: "2026-12-01T18:00:00Z" }, { event: "tip", accountId: "a1", visit: "fs_visit_visit-01", revenue: 5, timestamp: "2026-12-01T18:00:00Z" }], LATER)).toMatchObject({ accepted: 2, unknownVisits: 0, errors: [] });
    expect(await sql("select name, session_id, visitor_id, account_id, country, device, hostname, channel from frondsight.events where source = 'server' order by name")).toEqual(
      [["order_shipped", "a1"], ["tip", "a1"]].map(([name, account_id]) => ({ name, session_id: before.id, visitor_id: before.visitor_id, account_id, country: "SE", device: "Mobile", hostname: "shop.example", channel: "Paid search" })));
    expect((await sql("select * from frondsight.sessions"))[0]).toEqual({ ...before, account_id: "a1" });
  });

  it("is refused by itself when the visit is not here, and the others are kept", async () => {
    const site = await makeSite(); await browser(site)("10:00", "$pageview", { k: "visit-01" });
    const result = await recordServerEvents(site, [{ event: "a", visit: "fs_visit_visit-01" }, { event: "b", visit: "fs_visit_visit-99" }, { event: "c", visit: "nonsense" }, { event: "d" }, { event: "e", accountId: "a1", visit: "fs_visit_visit-99" }, { event: "lead", props: { kind: "Form" }, visit: "fs_visit_visit-77" }], LATER);
    const strange = "visit is not known here. Send what frondsight.visit says on the page, or an accountId or userId.";
    expect(result).toEqual({ accepted: 3, duplicates: 0, erased: 0, unknownVisits: 4, droppedProps: [], errors: [{ index: 1, message: strange }, { index: 2, message: strange }, { index: 3, message: "Send accountId, userId or visit." }] });
    expect((await sql("select name from frondsight.events where source = 'server' order by name")).map(row => row.name)).toEqual(["a", "e", "lead"]);
  });

  it("does not make true what a page said about people", async () => {
    const site = await makeSite(), stranger = browser(site);
    await recordServerEvents(site, [{ event: "x", accountId: "acme", userId: "u1" }], LATER);
    await stranger("10:00", "$pageview", { k: "visit-01", aid: "mine", uid: "u1" });
    await recordServerEvents(site, [{ event: "opened", visit: "fs_visit_visit-01" }], LATER);
    expect(await sql("select account_id from frondsight.users where id = 'u1'")).toEqual([{ account_id: "acme" }]);
  });
});

describe("a click on a link that leads away", () => {
  const clicks = async () => (await sql("select props from frondsight.events where name = 'outbound_link_clicked' order by ts")).map(row => row.props), click = (to: string, path?: unknown) => ({ p: { to, ...(path === undefined ? {} : { path }) } });
  it("says which page it was, cleaned the way our own pages are", async () => {
    const site = await makeSite(), visitor = browser(site);
    await visitor("10:00"); await visitor("10:01", "outbound_link_clicked", click("partner.example", "/invite/3f2b8c1e-1111-4222-8333-abcdefabcdef?token=secret#me")); await visitor("10:02", "outbound_link_clicked", click("partner.example", "/")); await visitor("10:03", "outbound_link_clicked", click("partner.example"));
    await visitor("10:04", "outbound_link_clicked", click("partner.example", `/users/anna@example.com/${"long-".repeat(100)}/end`)); await visitor("10:05", "outbound_link_clicked", click("partner.example", 7));
    const all = await clicks();
    expect(all.slice(0, 3)).toEqual([{ to: "partner.example", path: "/invite/:id" }, { to: "partner.example", path: "/" }, { to: "partner.example" }]);
    expect(all[3].path).toMatch(/^\/users\/:redacted\/(long-)+\/end$/); expect(all[3].path.length).toBeLessThanOrEqual(110); expect(all[4]).toEqual({ to: "partner.example", path: 7 });
    expect((await sql("select custom_events from frondsight.sessions"))[0].custom_events).toBe(5);
  });
  it("is told without the page as soon as somebody is signed in", async () => {
    const site = await makeSite(), visitor = browser(site), room = click("meet.example", "/acme-board-meeting");
    await visitor("10:00"); await visitor("10:01", "outbound_link_clicked", room); await visitor("10:02", "$identify", { uid: "u1" });
    await visitor("10:03", "outbound_link_clicked", room); await visitor("10:04", "outbound_link_clicked", { ...room, uid: "u1" });
    expect(await clicks()).toEqual([{ to: "meet.example", path: "/acme-board-meeting" }, { to: "meet.example" }, { to: "meet.example" }]);
  });
  it("is no event when it stays on the site, and the page hears nothing of it", async () => {
    const site = await makeSite("s1", { hostnames: ["shop.example"], joined: ["other.example"] }), visitor = browser(site);
    await visitor("10:00"); for (const to of ["shop.example", "www.shop.example", "app.shop.example", "SHOP.example", "other.example", "blog.other.example"]) expect(await visitor("10:01", "outbound_link_clicked", click(to))).toBe("ok");
    expect(await clicks()).toEqual([]); expect((await sql("select custom_events from frondsight.sessions"))[0].custom_events).toBe(0);
    for (const to of ["notshop.example", "shop.example.net", "another.example"]) await visitor("10:02", "outbound_link_clicked", click(to));
    expect((await clicks()).map(props => props.to)).toEqual(["notshop.example", "shop.example.net", "another.example"]);
    // Without a list of hosts every page is let in, and only the host of the page itself is the site.
    const open = browser({ ...site, hostnames: [], joined: [] }); await open("11:00", "outbound_link_clicked", click("shop.example")); await open("11:01", "outbound_link_clicked", click("app.shop.example")); expect(await clicks()).toHaveLength(4);
  });
});

describe("domains whose visitors are one after a yes", () => {
  it("are those that were asked for, and with a stranger among them the site's own as well", () => {
    expect(joinDomains(["example.com"], ["example.org"])).toEqual({ joined: ["example.com", "example.org"], added: ["example.org"] });
    expect(joinDomains(["example.com"], ["example.com", "example.org"])).toEqual({ joined: ["example.com", "example.org"], added: ["example.org"] });
    // What was not named is not in the code, because the banner may not name it either.
    expect(joinDomains(["example.com", "example.org"], ["example.com"])).toEqual({ joined: ["example.com"], added: [] });
    expect(joinDomains(["app.example.com", "shop.example.com"], ["example.com"])).toEqual({ joined: ["example.com"], added: ["example.com"] }); expect(joinDomains(["example.com"], ["shop.example.com"])).toEqual({ joined: ["shop.example.com"], added: [] });
    // A site without a list lets every domain in, and one name more would shut out all the others.
    expect(joinDomains([], ["example.org"])).toEqual({ joined: ["example.org"], added: [] }); expect(joinDomains(["example.com"], [])).toEqual({ joined: [], added: [] });
    const many = Array.from({ length: 20 }, (_, i) => `shop${i}.example`); expect(joinDomains(many, [many[0]]).joined).toEqual([many[0]]); expect(() => joinDomains(many, ["example.org"])).toThrow("20 domains at most");
  });
  it("are never a name under which anybody can have a site", () => {
    for (const host of ["com", "localhost", "co.uk", "com.au", "co.jp", "or.jp", "github.io", "myshopify.com", "up.railway.app", "vercel.app", ".com", "example..com", "example.com."]) expect(() => joinDomains(["example.com"], ["example.com", host]), host).toThrow(`"${host}" is not a domain of your own.`);
    for (const host of ["example.co.uk", "acme.github.io", "acme.myshopify.com", "ne.se", "com.example", "t.co"]) expect(joinDomains([], [host]).joined).toEqual([host]);
  });
  it("are the site itself for whoever comes from one to the other, also where it lets every domain in", async () => {
    const site = await makeSite("s1"), came = async (joined: string[], how: object = {}) => { await sql("delete from frondsight.sessions"); await browser({ ...site, joined })("10:00", "$pageview", { u: "https://app.example.org/", r: "https://www.example.com", ...how }); return (await sql("select channel, referrer_host, utm_source from frondsight.sessions"))[0]; }, both = ["example.com", "example.org"];
    expect(site.hostnames).toEqual([]); expect(await came(both)).toEqual({ channel: "Direct", referrer_host: null, utm_source: null }); expect(await came([])).toEqual({ channel: "Referral", referrer_host: "example.com", utm_source: null });
    // Nor does a tag on such a link say anything. A stranger stays one.
    expect(await came(both, { us: "menu" })).toMatchObject({ channel: "Direct", utm_source: null }); expect(await came(both, { r: "https://notexample.com" })).toMatchObject({ channel: "Referral", referrer_host: "notexample.com" });
    // The same goes for what your own form noted down.
    await recordIdentify({ ...site, joined: both }, { accountId: "a1", attribution: { referrer: "https://www.example.com/pricing" } }, LATER); expect(await account()).toMatchObject({ channel: null });
    await recordIdentify({ ...site, joined: both }, { accountId: "a1", attribution: { referrer: "https://partner.example/" } }, LATER); expect(await account()).toMatchObject({ channel: "Referral", referrer_host: "partner.example" });
  });
  it("are named by an admin, let in, and in the code of every guide", async () => {
    await makeSite("s1", { hostnames: ["shop.example"] }); const jo = await signedIn(await makeMember()), save = (text: string) => jo.run(() => joinHosts("s1", text)), now = async () => (await siteById("s1", true))!, visit = async () => browser(await now())("10:00", "$pageview", { u: "https://blog.other.example/" });
    expect(await visit()).toBe("host");
    expect(await save(" https://www.Other.example/about ")).toEqual({ ok: true, joined: ["shop.example", "other.example"], added: ["other.example"] }); expect(await now()).toMatchObject({ hostnames: ["shop.example", "other.example"], joined: ["shop.example", "other.example"] }); expect(await visit()).toBe("ok");
    expect(await save("shop.example, åre.example")).toEqual({ ok: true, joined: ["shop.example", "åre.example"], added: ["åre.example"] }); expect((await now()).joined).toEqual(["shop.example", "xn--re-xia.example"]);
    expect(await save("shop.example, com")).toMatchObject({ ok: false, error: expect.stringContaining('"com" is not a domain of your own') }); expect((await now()).joined).toHaveLength(2);
    const hosts = (await now()).joined, all = { ...Object.fromEntries(EXTRAS.map(({ key }) => [key, true])), hosts }, code = GUIDES.map(guide => [guide.key, guide.code("https://stats.example", "s1", all)] as const);
    for (const [key, text] of [...code, ["prompt", assistantPrompt({ origin: "https://stats.example", siteId: "s1", noun: "account", signup: "signup_completed", extras: all })]]) expect(text, key).toMatch(/"?data-hosts"?(?:=|: |, )"shop\.example xn--re-xia\.example"/);
    // Whoever names them asks for a yes, so an assistant hears where to pass it on. Others need no banner, and hear nothing of one.
    const prompt = (hosts: string[]) => assistantPrompt({ origin: "https://stats.example", siteId: "s1", noun: "account", signup: "signup_completed", extras: { hosts } }); expect(prompt(hosts)).toContain('frondsight("consent", false), on every page. The two tags go on each of these domains: shop.example, xn--re-xia.example.'); expect(prompt([])).not.toMatch(/consent|domains/);
    // Nothing of it stands in the code of a site that did not ask for it, because the script then needs its second file on every page.
    expect(await save("  ")).toEqual({ ok: true, joined: [], added: [] }); expect(await now()).toMatchObject({ joined: [], hostnames: ["shop.example", "other.example", "xn--re-xia.example"] }); for (const guide of GUIDES) expect(guide.code("https://stats.example", "s1", { hosts: [] })).not.toContain("data-hosts");
    // Two tabs at once bring a domain onto the list once.
    expect(await whileItWaits(() => save("shop.example, new.example"), "frondsight.sites where id = 's1'", "update frondsight.sites set hostnames = hostnames || '{new.example}' where id = 's1'")).toBe("done");
    expect((await now()).hostnames).toEqual(["shop.example", "other.example", "xn--re-xia.example", "new.example"]);
  });
});

describe("hosts between which a visitor who agreed counts twice", () => {
  /** What `apart` says about these hosts, each with one visit or with as many as stand behind it. On those with a dash in front nobody agreed. */
  const told = (hosts: string, joined: string[] = [], own: string[] = []) => apart(hosts.split(" ").filter(Boolean).map(one => { const [host, visits] = one.replace("-", "").split("="); return { host: host!, visits: Number(visits ?? 1), agreed: !one.startsWith("-") }; }), joined, own);
  it("are those of the last week, and neither an app nor a place for trying things out", async () => {
    const site = await makeSite("s1"), today = new Date().toISOString().slice(0, 19); let people = 100; const see = (u: string, more: Record<string, unknown> = {}, when = today) => browser(site)(when, "$pageview", { u, vid: `7b9d3c52-1111-4222-8333-abcdefabc${++people}`, ...more });
    await see("https://app.shop.example/"); await see("https://www.shop.example/"); await see("https://shop.example/prices"); await see("app://com.example.shop/basket", { yes: 1 }); await see("http://localhost:3000/"); await see("https://old.example/", {}, "2026-12-01T10:00:00");
    expect(await hostsSeen("s1")).toEqual([{ host: "shop.example", visits: 2, agreed: true }, { host: "app.shop.example", visits: 1, agreed: true }]); expect(await hostsSeen("s2")).toEqual([]);
    // Where nobody agreed it takes more than one or two people, who may have opened it by chance.
    const pass = (n: number) => browser(site, { ip: `203.0.113.${n}` })(today, "$pageview", { u: "https://help.shop.example/" });
    await pass(1); await pass(2); expect(await hostsSeen("s1")).toHaveLength(2); await pass(3); expect((await hostsSeen("s1"))[0]).toEqual({ host: "help.shop.example", visits: 3, agreed: false });
  });
  it("are told also when the banner stands on one of them alone, and not when nobody ever agreed", () => {
    expect(told("shop.example=9 -app.shop.example=5")?.name).toEqual(["shop.example"]); expect(told("-shop.example=9 -app.shop.example=5")).toBeNull();
    // A stranger who agreed on a domain of their own says nothing about this site.
    expect(told("-shop.example=9 -app.shop.example=5 stranger.org=3")).toBeNull();
  });
  it("count a visitor twice while the tag does not name all of them, and the shortest list is what to name", () => {
    expect(told("shop.example")).toBeNull(); expect(told("")).toBeNull(); expect(told("shop.example app.shop.example", ["shop.example"])).toBeNull();
    expect(told("shop.example app.shop.example")).toEqual({ hosts: ["shop.example", "app.shop.example"], name: ["shop.example"], known: false }); expect(told("a.shop.example b.shop.example")?.name).toEqual(["a.shop.example", "b.shop.example"]);
    expect(told("app.shop.example shop.example other.example", ["shop.example"], ["shop.example", "other.example"])).toMatchObject({ name: ["shop.example", "other.example"], known: true });
  });
  it("are never those of a stranger, who can send visits that claim to be on their own domain", () => {
    // Without a list of domains every visit is let in, and whatever is named there gets the ids of visitors.
    expect(told("shop.example stranger.org")).toBeNull(); expect(told("shop.example stranger.org app.shop.example")).toEqual({ hosts: ["shop.example", "app.shop.example"], name: ["shop.example"], known: false });
    expect(told("a.stranger.org=2 shop.example=1 b.stranger.org=1 app.shop.example=1 help.shop.example=2")?.name).toEqual(["shop.example"]);
    expect(told("acme.github.io stranger.github.io")).toBeNull(); expect(told("acme.co.uk stranger.co.uk")).toBeNull(); expect(told("203.0.113.10 198.51.113.10")).toBeNull(); expect(told("acme.co.uk app.acme.co.uk")?.name).toEqual(["acme.co.uk"]);
    expect(told("shop.example stranger.org=9", [], ["shop.example"])).toBeNull();
  });
  it("are named by what they stand below when each customer has one", () => {
    const customers = Array.from({ length: 40 }, (_, n) => `customer${n}.shop.example`); expect(told(customers.join(" "))).toMatchObject({ hosts: customers, name: ["shop.example"] }); expect(told(`${customers.join(" ")} other.example`, [], ["shop.example", "other.example"])?.name).toEqual(["shop.example", "other.example"]);
    // Nobody can name so many, so nothing is said.
    const domains = Array.from({ length: 21 }, (_, n) => `shop${n}.example`); expect(told(domains.join(" "), [], domains)).toBeNull(); expect(told(domains.slice(1).join(" "), [], domains)?.name).toHaveLength(20);
  });
});

describe("ids of clicks on ads", () => {
  const VID = "7b9d3c52-1111-4222-8333-abcdefabcdef", G = "Cj0KCQiA_made-up_of_a_click", M = "0123456789abcdef0123456789abcdef", AD = { u: "https://shop.example/pricing", ci: "gclid", uc: "spring" }, kept = async () => (await sql("select visitor_id, click_ids from frondsight.sessions order by started_at, visitor_id")).map(row => [row.visitor_id[0], row.click_ids]);
  it("are kept for a visitor who agreed, on a site that is set to it, and for nobody else", async () => {
    const on = await makeSite("s1", { keep_click_ids: true }), off = await makeSite("s2");
    await browser(on)("10:00", "$pageview", { ...AD, vid: VID, ids: { gclid: G, msclkid: M, fbclid: "IwAR0_made_up_by_nobody", other: G } }); expect(await kept()).toEqual([["p", { gclid: G, msclkid: M }]]); await sql("delete from frondsight.sessions");
    // Without a yes, against the wish of the browser, and where nobody switched it on.
    await browser(on)("10:00", "$pageview", { ...AD, ids: { gclid: G } }); await browser(off)("10:00", "$pageview", { ...AD, vid: VID, ids: { gclid: G } });
    const wary = from("5.6.7.8"); wary.set("sec-gpc", "1"); await recordBrowserHit(on, { n: "$pageview", ...AD, vid: VID, ids: { gclid: G } }, wary, at("2026-12-01T10:00:00Z")); expect((await kept()).map(([, ids]) => ids)).toEqual([null, null, null]);
    // What is no such id, in whatever form it comes.
    for (const ids of [G, [G], null, 7, { gclid: 7 }, { gclid: "short" }, { gclid: "x".repeat(501) }, { gclid: `=cmd|${G}` }, { gclid: `${G}\n` }, { gclid: { a: G } }]) await browser(on, { ip: "9.9.9.9" })("11:00", "$pageview", { ...AD, vid: `${VID.slice(0, -1)}0`, ids });
    expect((await kept()).filter(([, ids]) => ids)).toEqual([]);
  });
  it("come with the yes, when that is said later on the page where they arrived, and the last click counts", async () => {
    const site = await makeSite("s1", { keep_click_ids: true }), visitor = browser(site); await visitor("10:00", "$pageview", AD); expect(await kept()).toEqual([["d", null]]);
    await visitor("10:01", "$ping", { vid: VID, vn: 1, ids: { gclid: G } }); expect(await kept()).toEqual([["p", { gclid: G }]]); await visitor("10:02", "$pageview", { vid: VID }); expect(await kept()).toEqual([["p", { gclid: G }]]);
    await visitor("10:05", "$pageview", { ...AD, vid: VID, ids: { gclid: `${G}-2`, wbraid: M } }); expect(await kept()).toEqual([["p", { gclid: `${G}-2`, wbraid: M }]]);
    await visitor("10:06", "$identify", { vid: VID, uid: "u1", aid: "a1" }); await recordServerEvents(site, [{ event: "signup_completed", accountId: "a1", timestamp: "2026-12-01T10:06:00Z" }], LATER);
    expect((await conversionFile(site, { platform: "google", from: "2026-12-01", to: "2026-12-02", now: LATER })).text).toContain(`${G}-2`);
  });
});

describe("messages that arrive together", () => {
  const visits = () => sql("select user_id, started_at, last_at, pageviews, utm_source from frondsight.sessions order by started_at");
  const entry = { us: "news", um: "email" };

  it("are taken in the order in which they came, so a page and who is there are one visit", async () => {
    await makeSite("s1");
    for (const [how, on] of [["an install of one's own", () => () => {}], ["the service", hostedOn]] as const) {
      const off = on(); await sql("delete from frondsight.sessions");
      const page = (address: string) => { const say = (more: object) => takeHit(JSON.stringify({ s: "s1", u: "https://shop.example/", ...entry, ...more }), from(address)); return async () => { const first = say({ n: "$pageview" }); await new Promise(go => setTimeout(go, 2)); return Promise.all([first, say({ n: "$identify", uid: `u-${address}` }), say({ n: "opened", uid: `u-${address}` })]); }; };
      const said = await Promise.all(Array.from({ length: 40 }, (_, n) => page(`5.6.7.${n}`)()));
      expect(new Set(said.flat()), how).toEqual(new Set(["ok"])); const rows = await visits();
      expect([rows.length, rows.filter(row => row.user_id).length, rows.filter(row => row.pageviews === 1).length], how).toEqual([40, 40, 40]);
      off();
    }
  });

  it("are one visit too when another process was faster with the second, which then began with the first", async () => {
    const laptop = browser(await makeSite());
    await laptop("2026-12-01T10:00:02", "$identify", { uid: "u1", ...entry }); await laptop("2026-12-01T10:00:00", "$pageview", entry);
    expect(await visits()).toEqual([{ user_id: "u1", started_at: at("2026-12-01T10:00:00Z"), last_at: at("2026-12-01T10:00:02Z"), pageviews: 1, utm_source: "news" }]);
    // Somebody signs out, and the next one is faster than that message. Only what was before it ends.
    await laptop("2026-12-01T10:05:03", "$pageview", { uid: "u2" }); await laptop("2026-12-01T10:05:02", "$reset"); await laptop("2026-12-01T10:06:00", "$pageview", { uid: "u2" });
    expect((await visits()).map(row => [row.user_id, row.pageviews])).toEqual([["u1", 1], ["u2", 2]]);
  });

  it("do not wait for each other when they are of two visitors", async () => {
    let go = () => {}; const slow = inTurn("one", () => new Promise<string>(resolve => { go = () => resolve("one"); })), after = inTurn("one", async () => "after"), other = await inTurn("two", async () => "two");
    expect(other).toBe("two"); go(); expect(await Promise.all([slow, after])).toEqual(["one", "after"]);
    // Whoever fails holds up nobody.
    const bad = inTurn("one", async () => { throw new Error("no"); }), next = inTurn("one", async () => "next"); await expect(bad).rejects.toThrow("no"); expect(await next).toBe("next");
  });
});

describe("signing out", () => {
  const AD = { u: "https://shop.example/pricing", us: "google", um: "cpc", uc: "spring" };
  const visits = async (columns = "user_id, pageviews, ended, channel") => sql(`select ${columns} from frondsight.sessions order by started_at, last_at`);

  it("ends the visit, and what follows is another one with a source of its own", async () => {
    const site = await makeSite(), shared = browser(site);
    await shared("10:00", "$pageview", AD); await shared("10:05", "$identify", { uid: "u1" }); await shared("10:06", "$pageview", { uid: "u1" });
    await shared("10:10", "$reset", { uid: "u1" });
    expect(await visits("user_id, ended, last_at, custom_events")).toEqual([{ user_id: "u1", ended: true, last_at: at("2026-12-01T10:10:00Z"), custom_events: 0 }]);
    // The page for signing in belongs to nobody, and then to the one who comes next. A late sign of life opens nothing again.
    await shared("10:11", "$pageview", { r: "https://shop.example/app" }); await shared("10:11", "$ping", { uid: "u1" }); await shared("10:12", "$identify", { uid: "u2" }); await shared("10:13", "$pageview", { uid: "u2" });
    expect(await visits()).toEqual([{ user_id: "u1", pageviews: 2, ended: true, channel: "Paid search" }, { user_id: "u2", pageviews: 2, ended: false, channel: "Direct" }]);
    expect(await account("u2")).toMatchObject({ channel: null }); expect(await sql("select name from frondsight.events where starts_with(name, '$') and name <> '$pageview'")).toEqual([]);
  });

  it("is told with the next page when that is loaded anew, and holds without knowing who it was", async () => {
    const site = await makeSite(), shared = browser(site);
    await shared("10:00", "$pageview", AD); await shared("10:05", "$identify", { uid: "u1", aid: "a1" });
    await shared("10:10", "$pageview", { end: 1 }); await shared("10:11", "$pageview", { end: 1 }); await shared("10:12");
    expect(await visits()).toEqual([{ user_id: "u1", pageviews: 1, ended: true, channel: "Paid search" }, { user_id: null, pageviews: 3, ended: false, channel: "Direct" }]);
    // Without the page view it ends the visit of whoever was there last.
    await shared("10:20", "$identify", { aid: "a2" }); await shared("10:21", "$reset"); await shared("10:22");
    expect(await visits("account_id, ended")).toEqual([{ account_id: "a1", ended: true }, { account_id: "a2", ended: true }, { account_id: null, ended: false }]);
  });

  it("changes nothing for strangers, at however many pages it is said", async () => {
    const site = await makeSite(), stranger = browser(site);
    await stranger("10:00", "$pageview", { ...AD, end: 1 });
    for (const minute of [1, 2, 3]) { await stranger(`10:0${minute}`, "$pageview", { end: 1 }); await stranger(`10:0${minute}`, "$reset"); }
    expect(await visits()).toEqual([{ user_id: null, pageviews: 4, ended: false, channel: "Paid search" }]);
    // Nobody there at all.
    await browser(site, { ip: "9.9.9.9" })("10:00", "$reset"); await browser(site, { ip: "9.9.9.9" })("10:00", "$reset", { uid: "jo@example.com" }); expect(await visits("id")).toHaveLength(1);
  });

  it("is no end when the page says a moment later that the same person is there", async () => {
    const site = await makeSite(), laptop = browser(site), phone = browser(site, { ip: "5.6.7.8" });
    await laptop("10:00", "$pageview", AD); await laptop("10:05", "$identify", { uid: "u1" });
    // Every page of the app says reset while it loads, and then who is there.
    for (const minute of [6, 7, 8]) { await laptop(`10:0${minute}`, "$pageview", { end: 1, u: `https://shop.example/app/${minute}x` }); await laptop(`10:0${minute}`, "opened", {}); await laptop(`10:0${minute}`, "$identify", { uid: "u1", u: `https://shop.example/app/${minute}x` }); }
    expect(await visits("user_id, account_id, pageviews, custom_events, ended, channel, exit_path")).toEqual([{ user_id: "u1", account_id: "u1", pageviews: 4, custom_events: 3, ended: false, channel: "Paid search", exit_path: "/app/8x" }]);
    expect(await sql("select distinct channel, session_id = (select id from frondsight.sessions) as here from frondsight.events")).toEqual([{ channel: "Paid search", here: true }]);
    // The same when the script was there before, and with only an account.
    await phone("10:00", "$pageview", AD); await phone("10:01", "$identify", { aid: "a1" }); for (const minute of [2, 3]) { await phone(`10:0${minute}`); await phone(`10:0${minute}`, "$reset"); await phone(`10:0${minute}`, "$identify", { aid: "a1" }); }
    expect((await visits("account_id, pageviews, ended")).filter(row => row.account_id === "a1")).toEqual([{ account_id: "a1", pageviews: 3, ended: false }]);
  });

  it("leaves a new ad its visit, also when the same person comes back over it", async () => {
    const site = await makeSite(), laptop = browser(site);
    await laptop("10:00", "$pageview", AD); await laptop("10:05", "$identify", { uid: "u1" });
    await laptop("10:10", "$pageview", { us: "newsletter", um: "email", end: 1 }); await laptop("10:10", "$identify", { uid: "u1" });
    expect(await visits()).toEqual([{ user_id: "u1", pageviews: 1, ended: true, channel: "Paid search" }, { user_id: "u1", pageviews: 1, ended: false, channel: "Email" }]);
  });

  it("does not mix up colleagues who have the same id for the day", async () => {
    const site = await makeSite(), office = browser(site);
    await office("10:00", "$pageview", AD); await office("10:01", "$identify", { uid: "u1", aid: "a1" }); await office("10:02", "$pageview", { uid: "u2", aid: "a1" });
    // They work side by side. Each has one visit, however often they take turns.
    for (const minute of [3, 5, 7]) { await office(`10:0${minute}`, "$pageview", { uid: "u1", aid: "a1" }); await office(`10:0${minute + 1}`, "$pageview", { uid: "u2", aid: "a1" }); }
    expect(await visits("user_id, pageviews")).toEqual([{ user_id: "u1", pageviews: 4 }, { user_id: "u2", pageviews: 4 }]);
    // One of them signs out, and that is not the one who was active last.
    await office("10:10", "$reset", { uid: "u1", aid: "a1" }); expect(await visits("user_id, ended")).toEqual([{ user_id: "u1", ended: true }, { user_id: "u2", ended: false }]);
    await office("10:11", "$pageview", { uid: "u2", aid: "a1" }); expect(await visits("user_id, pageviews")).toEqual([{ user_id: "u1", pageviews: 4 }, { user_id: "u2", pageviews: 5 }]);
  });

  it("keeps them apart across midnight too, when both get another id", async () => {
    const site = await makeSite(), office = browser(site), day = (time: string, who: string) => office(`2026-12-0${time}:00`, "$pageview", { uid: who });
    for (const [time, who] of [["1T23:50", "u1"], ["1T23:55", "u2"], ["2T00:05", "u1"], ["2T00:06", "u2"], ["2T00:07", "u1"], ["2T00:08", "u2"]]) await day(time, who);
    expect(await visits("user_id, pageviews")).toEqual([{ user_id: "u1", pageviews: 3 }, { user_id: "u2", pageviews: 3 }]);
    expect((await sql("select count(distinct visitor_id)::int as ids, count(distinct session_id)::int as visits from frondsight.events"))[0]).toEqual({ ids: 1, visits: 2 });
    // And whoever comes after midnight for the first time is nobody of the two.
    await day("2T00:10", "u3"); expect(await visits("user_id, pageviews")).toEqual([{ user_id: "u1", pageviews: 3 }, { user_id: "u2", pageviews: 3 }, { user_id: "u3", pageviews: 1 }]);
  });
});

describe("the address of a visitor", () => {
  it("is nowhere in the database, whatever a page, an app or a server sends from it", async () => {
    const site = await makeSite("s1", { hostnames: ["shop.example", "com.acme.app"], keep_click_ids: true }), six = "2a02:1234:5678:9abc:def0:1234:5678:9abc";
    for (const ip of ["198.51.100.77", six]) {
      const one = browser(site, { ip }), page = { vid: "11111111-2222-4333-8444-555555555555", vn: 1, k: `key-of-page-${ip.length}` };
      await one("10:00", "$pageview", { us: "google", um: "cpc", tz: "Europe/Stockholm" }); await one("10:01", "opened", { p: { plan: "pro", ip, address: ip } }); await one("10:02", "$identify", { uid: `u${ip.length}`, aid: "a1", p: { ip } });
      await one("10:03", "lead", { p: { type: "form" } }); await one("10:04", "outbound_link_clicked", { p: { to: "https://other.example/" } }); await one("10:05", "$ping"); await one("10:06", "$reset", { uid: `u${ip.length}` });
      await one("11:00", "$pageview", { ...page, ids: { gclid: "Cj0KCQiA-click-id" } }); await one("11:01", "$pageview", { u: "https://elsewhere.example/" }); await one("11:02", "$sneaky");
      expect(await takeList(JSON.stringify([{ s: "s1", n: "app_opened", u: "app://com.acme.app/home", vid: "77777777-2222-4333-8444-555555555555", k: `key-of-app-${ip.length}` }]), from(ip, "okhttp/4.12.0"))).toEqual({ answer: "ok", answers: [{ answer: "ok" }] });
      await recordServerEvents(site, [{ event: "signup", userId: `u${ip.length}`, props: { ip, plan: "pro" }, visit: `fs_visit_${page.k}` }], at("2026-12-01T11:05:00Z"));
      await eraseVisitor("s1", page.vid);
    }
    await skippedWritten(); await dropOldSalts(at("2026-12-04T00:00:00Z").getTime());
    const all = JSON.stringify(await everything()).toLowerCase(), hidden = (text: string) => ["sha1", "sha256", "md5"].flatMap(how => { const hash = createHash(how).update(text).digest(); return [hash.toString("hex"), hash.toString("base64url").slice(0, 21).toLowerCase()]; });
    expect(all).toContain("opened"); expect(all).toContain("elsewhere.example");
    // Neither as it is, nor its network, nor what anybody could find it by who tries all the addresses there are.
    for (const trace of ["198.51.100", "c633644d", "2a02:1234", "2a0212345678", ...["198.51.100.77", six, `s1|198.51.100.77`, `198.51.100.77|${PHONE}`, `s1|198.51.100.77|${PHONE}`].flatMap(hidden)]) expect(all.includes(trace), trace).toBe(false);
  });
});

describe("a visitor who agreed to be recognised", () => {
  const VID = "7b9d3c52-1111-4222-8333-abcdefabcdef", ID = `p${VID}`, agreed = (more: Record<string, unknown> = {}) => ({ vid: VID, ...more });
  const visitors = async () => (await sql("select visitor_id, pageviews from frondsight.sessions order by started_at")).map(row => [row.visitor_id.startsWith("d") ? "day" : row.visitor_id, row.pageviews]);
  const left = async () => (await Promise.all(["sessions", "events", "leads"].map(table => sql(`select count(*)::int as n from frondsight.${table} t where t::text like '%' || $1 || '%'`, [VID])))).map(([row]) => row.n);
  it("is counted by the day as soon as the browser asks not to be, whatever a page sends", async () => {
    const site = await makeSite(), page = { n: "$pageview", u: "https://shop.example/", vid: VID }, asks = from("1.2.3.4"); asks.set("sec-gpc", "1");
    await recordBrowserHit(site, page, from("1.2.3.4"), at("2026-12-01T10:00:00Z")); await recordBrowserHit(site, page, asks, at("2026-12-01T10:01:00Z")); await recordBrowserHit(site, page, asks, at("2026-12-01T10:02:00Z"));
    expect(await visitors()).toEqual([[ID, 1], ["day", 2]]);
    // The server of a customer that passes visits on leaves everything else out, but not this.
    await recordBrowserHit(site, page, visitorBehind(asks, "5.6.7.8").headers, at("2026-12-01T10:03:00Z")); expect(await visitors()).toEqual([[ID, 1], ["day", 2], ["day", 1]]);
  });
  it("can be erased by the id in the browser, with all that names nobody else", async () => {
    const site = await makeSite(), visitor = browser(site), other = browser(site, { ip: "9.9.9.9" });
    await visitor("10:00", "$pageview", agreed({ k: "first-visit", us: "news" })); await visitor("10:01", "lead", agreed({ p: { kind: "Demo" } })); await visitor("10:02", "plan_chosen", agreed()); await visitor("2026-12-10T10:00:00", "$pageview", agreed());
    const asked = { event: "asked", visit: "fs_visit_first-visit", id: 1, timestamp: "2026-12-01T10:03:00Z" }, called = { event: "lead", visit: "fs_visit_first-visit", id: 2, timestamp: "2026-12-01T10:03:00Z", props: { kind: "Call" } };
    await recordServerEvents(site, [asked, called], LATER); await other("10:00", "$pageview", { vid: "another-visitor-1234" }); expect(await left()).toEqual([2, 6, 2]);
    // An alert has said what each of them did.
    for (const visitor of [ID, "panother-visitor-1234"]) await insert("sent", { site_id: "s1", kind: "event", key: visitor, place: "none", about: JSON.stringify({ ids: { visitor } }) });
    expect(await eraseVisitor("s1", VID)).toEqual({ found: true, visits: 2, events: 6 }); expect(await left()).toEqual([0, 0, 0]); expect((await sql("select key from frondsight.sent")).map(row => row.key)).toEqual(["panother-visitor-1234"]); expect(await visitors()).toEqual([["panother-visitor-1234", 1]]);
    // It is not brought back by a server that sends it again, and nothing of the id itself is kept.
    expect(await recordServerEvents(site, [called, asked], LATER)).toMatchObject({ accepted: 0, erased: 1, unknownVisits: 1 }); expect(JSON.stringify(await sql("select * from frondsight.erased"))).not.toContain(VID);
    expect(await eraseVisitor("s1", VID)).toEqual({ found: false, visits: 0, events: 0 });
  });
  it("takes nothing along that your server said about an account, but its tie to the visit", async () => {
    const site = await makeSite(), visitor = browser(site), tied = "select name, source, account_id, revenue::float8 as revenue, visitor_id, session_id from frondsight.events order by name";
    await visitor("10:00", "$pageview", agreed({ k: "first-visit", us: "news" })); await visitor("10:01", "$identify", agreed({ uid: "u1", aid: "a1" })); await visitor("10:02", "lead", agreed({ p: { kind: "Call" } })); await visitor("10:03", "lead", agreed({ p: { kind: "Demo" } }));
    // What a page and a server said of one lead is one lead.
    await recordServerEvents(site, [{ event: "paid", accountId: "a1", revenue: 90, visit: "fs_visit_first-visit", id: 3, timestamp: "2026-12-01T10:03:00Z" }, { event: "lead", accountId: "a1", visit: "fs_visit_first-visit", id: 4, timestamp: "2026-12-01T10:04:00Z", props: { kind: "Call" } }], LATER);
    expect(await left()).toEqual([1, 4, 2]); const before = await account(); expect(before.utm_source).toBe("news");
    expect(await eraseVisitor("s1", ID)).toEqual({ found: true, visits: 1, events: 2 }); expect(await left()).toEqual([0, 0, 0]); expect(await account()).toEqual(before);
    expect(await sql(tied)).toEqual([{ name: "lead", source: "browser", account_id: "a1", revenue: null, visitor_id: null, session_id: null }, { name: "paid", source: "server", account_id: "a1", revenue: 90, visitor_id: null, session_id: null }]);
    expect(await sql("select id, account_id, visitor_id, session_id from frondsight.leads")).toEqual([{ id: "s:4", account_id: "a1", visitor_id: null, session_id: null }]);
  });
  it("is erased by a server with a key, which has to say which of them", async () => {
    const site = await makeSite(), key = await createKey("s1", "server", "write"), read = await createKey("s1", "reader", "read"); await browser(site)("10:00", "$pageview", agreed());
    const send = async (body: unknown, by = key) => { const answer = await openErase(new Request("http://localhost/api/v1/erase", { method: "POST", headers: { authorization: `Bearer ${by}`, "content-type": "application/json" }, body: JSON.stringify(body) })); return [answer.status, await answer.json()]; };
    const day = (await sql("select 'd' || repeat('a', 21) as id"))[0].id, take = "Take the one that the script keeps in the browser of somebody who agreed, as frondsight_id.";
    expect(await send({ visitorId: day })).toEqual([400, { error: `This id lasts one day and can belong to several people. ${take}` }]);
    for (const id of ["anna", 7, {}, [VID], "x".repeat(60), `${VID}'`]) expect(await send({ visitorId: id }), String(id)).toEqual([400, { error: `This is not the id of a visitor. ${take}` }]);
    expect(await send({ visitorId: VID, userId: "u1" })).toEqual([400, { error: "Send one id at a time." }]); expect(await send({ visitorId: "" })).toEqual([400, { error: "Send accountId, userId or visitorId." }]);
    expect((await send({ visitorId: VID }, read))[0]).toBe(403); expect(await left()).toEqual([1, 1, 0]); expect(await sql("select 1 from frondsight.erased")).toEqual([]);
    expect(await send({ visitor_id: ID })).toEqual([200, { ok: true, found: true, eventsDeleted: 1, visitsDeleted: 1 }]); expect(await send({ visitorId: VID })).toEqual([200, { ok: true, found: false, eventsDeleted: 0, visitsDeleted: 0 }]);
  });
  it("takes along the visit they are in, and none of the others behind the same address", async () => {
    const rows = () => sql("select left(visitor_id, 1) as id, user_id, utm_source, pageviews from frondsight.sessions order by started_at, visitor_id"), page = (path: string, more: object = {}) => ({ u: `https://www.example.com${path}`, ...more });
    for (const who of [{}, { uid: "u1" }]) {
      await reset(); const visitor = browser(await makeSite()), mine = (path: string) => page(path, agreed({ vn: 1, ...who })), user_id = "uid" in who ? "u1" : null;
      // They agree in an app that stays open, so everything from there says that the id is new.
      await visitor("10:00", "$pageview", page("/app", { us: "google", um: "cpc", ...who })); await visitor("10:01", "$ping", mine("/app"));
      const theirs = { id: "p", user_id, utm_source: "google", pageviews: 1 }, others = { id: "d", user_id: null, utm_source: "partner", pageviews: 1 }; expect(await rows()).toEqual([theirs]);
      await visitor("10:02", "$pageview", page("/", { us: "partner", um: "email" })); await visitor("10:03", "$pageview", mine("/app/orders")); await visitor("10:04", "opened", mine("/app/orders"));
      await visitor("10:05", "$pageview", page("/pricing")); await visitor("10:06", "$ping", mine("/app/orders")); expect(await rows()).toEqual([{ ...theirs, pageviews: 2 }, { ...others, pageviews: 2 }]);
      // Back in the afternoon, on the same page, while the others are still there.
      await visitor("10:30", "$pageview", page("/blog")); await visitor("10:55", "$pageview", page("/docs")); await visitor("11:00", "$pageview", mine("/app"));
      expect(await rows()).toEqual([{ ...theirs, pageviews: 2 }, { ...others, pageviews: 4 }, { ...theirs, utm_source: null }]);
    }
  });
  describe("whose id from another domain comes a moment after the page was counted", () => {
    const AD = { u: "https://www.example.com/", us: "google", um: "cpc" }, there = (more: object = {}) => ({ u: "https://app.example.org/welcome", r: "https://www.example.com", ...more }), late = (more: object = {}) => there(agreed({ vn: 2, ...more }));
    const one = { visitor_id: ID, user_id: null, account_id: null, pageviews: 2, channel: "Paid search", entry_path: "/", exit_path: "/welcome" }, rows = () => sql(`select ${Object.keys(one)} from frondsight.sessions order by started_at, visitor_id`);
    const loose = () => sql("select 1 from frondsight.events e left join frondsight.sessions s on s.id = e.session_id where s.id is null or e.visitor_id <> s.visitor_id or e.user_id <> s.user_id or e.account_id <> s.account_id");
    /** Somebody who agreed on the first domain comes from an ad at ten. */
    const start = async (who: object = {}, id = VID) => { await reset(); const visitor = browser(await makeSite("s1", { hostnames: ["example.com", "example.org"] })); await visitor("10:00", "$pageview", { ...AD, vid: id, ...who }); return visitor; };
    it("goes on with the visit that the id has already", async () => {
      const visitor = await start(); await visitor("10:01", "$pageview", there()); expect(await rows()).toHaveLength(2);
      await visitor("10:01", "$ping", late()); expect(await rows()).toEqual([one]); expect(await loose()).toEqual([]);
      await visitor("10:02", "$pageview", agreed({ u: "https://app.example.org/next" })); await visitor("10:03", "$pageview", agreed({ u: "https://app.example.org/last" })); expect(await rows()).toEqual([{ ...one, pageviews: 4, exit_path: "/last" }]);
    });
    it("takes along who signed up there, and what brought them first counts for the account", async () => {
      const visitor = await start(), u1 = { uid: "u1", aid: "a1" }, theirs = { user_id: "u1", account_id: "a1" };
      await visitor("2026-11-24T10:00:00", "$pageview", { ...agreed(), u: AD.u, us: "news", um: "email" });
      // The page behind a form says at once who is there.
      for (const name of ["$pageview", "$identify", "signup_completed"]) await visitor("10:01", name, there(u1)); expect(await account()).toMatchObject({ channel: "Direct", attributed_by: "visit" });
      await visitor("10:01", "$ping", late(u1)); expect(await account()).toMatchObject({ channel: "Email", utm_source: "news", attributed_by: "visit" });
      expect(await rows()).toMatchObject([{ ...theirs, channel: "Email", pageviews: 1 }, { ...one, ...theirs }]); expect(await loose()).toEqual([]);
    });
    it("stays a visit of its own when it came from somewhere, was another person's, or the one before is over", async () => {
      const after = async (visitor: ReturnType<typeof browser>, time: string, page: object = {}, who: object = {}) => { await visitor(time, "$pageview", there({ ...page, ...who })); await visitor(time, "$ping", late(who)); expect(await loose()).toEqual([]); expect(new Set((await rows()).map(row => row.visitor_id))).toEqual(new Set([ID])); return (await rows()).map(row => [row.user_id, row.pageviews]); };
      expect(await after(await start(), "10:01", { r: "https://partner.example/", us: "partner" })).toEqual([[null, 1], [null, 1]]); expect(await after(await start(), "10:31")).toEqual([[null, 1], [null, 1]]);
      expect(await after(await start({ uid: "u1" }), "10:01", {}, { uid: "u2" })).toEqual([["u1", 1], ["u2", 1]]); expect(await after(await start({ uid: "u1" }), "10:01", {}, { uid: "u1" })).toEqual([["u1", 2]]);
      const out = await start({ uid: "u1" }); expect(await out("10:01", "$reset", agreed({ u: AD.u, uid: "u1" }))).toBe("ok"); expect(await after(out, "10:02")).toEqual([["u1", 1], [null, 1]]);
    });
    it("finds that page also where the message from the page before came after it", async () => {
      const visitor = await start(); await visitor("10:01", "$pageview", there()); await visitor("2026-12-01T10:01:01", "$ping", { ...AD, ...agreed() }); await visitor("2026-12-01T10:01:02", "$ping", late()); expect(await rows()).toEqual([one]);
      // Where nothing was counted there, the visit just goes on.
      const alone = await start(); await alone("10:01", "$ping", late()); await alone("10:02", "$pageview", agreed({ u: "https://app.example.org/welcome" })); expect(await rows()).toEqual([one]);
    });
    it("loses nothing when all of it arrives at once", async () => {
      const visitor = await start(); for (let n = 1; n < 12; n++) await visitor("10:00", "$pageview", { ...AD, vid: `${VID.slice(0, -2)}${n + 10}` });
      await Promise.all(Array.from({ length: 12 }, (_, n) => { const id = n ? `${VID.slice(0, -2)}${n + 10}` : VID; return ["$pageview", "opened", "$ping"].map(name => visitor("10:01", name, name === "$ping" ? late({ vid: id }) : there())); }).flat());
      expect(await loose()).toEqual([]); expect((await sql("select sum(pageviews)::int as pages, sum(custom_events)::int as events from frondsight.sessions"))[0]).toEqual({ pages: 24, events: 12 });
    });
  });
  it("is a stranger from then on, also where the id is still in the browser", async () => {
    const site = await makeSite(), visitor = browser(site);
    await visitor("10:00", "$pageview", agreed()); await eraseVisitor("s1", ID);
    await visitor("10:01", "$pageview", agreed()); await visitor("10:02", "$ping", agreed()); await visitor("10:03", "$pageview", agreed({ uid: "u1" })); await visitor("10:04", "$reset", agreed()); await visitor("10:05", "$pageview", agreed());
    expect(await visitors()).toEqual([["day", 2], ["day", 1]]); expect(await left()).toEqual([0, 0, 0]);
    expect((await sql("select user_id, ended from frondsight.sessions order by started_at"))).toEqual([{ user_id: "u1", ended: true }, { user_id: null, ended: false }]);
  });
  it("does not come back with what arrives while the erasing goes on", async () => {
    const site = await makeSite(), visitor = browser(site); await visitor("10:00", "$pageview", agreed());
    await Promise.all([...Array.from({ length: 8 }, (_, i) => visitor(`10:0${i + 1}`, "$pageview", agreed())), eraseVisitor("s1", VID), ...Array.from({ length: 8 }, (_, i) => visitor(`10:1${i + 1}`, "$pageview", agreed()))]);
    expect(await left()).toEqual([0, 0, 0]);
  });
  it("is not mixed up with somebody else by a slip, and nothing is blocked by one", async () => {
    const site = await makeSite(), visitor = browser(site); await visitor("10:00", "$pageview", agreed());
    expect(await eraseVisitor("s1", "7b9d3c52-1111-4222-8333-abcdefabcdee")).toMatchObject({ found: false }); expect(await sql("select * from frondsight.erased")).toEqual([]); await makeSite("s2"); expect(await eraseVisitor("s2", VID)).toMatchObject({ found: false }); expect(await visitors()).toEqual([[ID, 1]]);
  });
});
