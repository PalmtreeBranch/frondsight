import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, from, makeSite, reset, sql, stop, UA } from "./helpers.ts";
import { tx } from "../lib/core/db.ts";
import { applyRules, saveRules } from "../lib/core/rules.ts";
import { dropOldData } from "../lib/core/scheduler.ts";
import { siteById } from "../lib/core/sites.ts";
import { eraseAccount, eraseUser } from "../lib/ingest/erase.ts";
import { recordLeads, removeLead, tieLead } from "../lib/ingest/leads.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";
import { renameCampaign } from "../lib/spend.ts";
import { moveAccount } from "../lib/stripe/owner.ts";
import { createKey } from "../lib/auth/keys.ts";
import { createFrondSight } from "../sdk/frondsight.mjs";
import { POST } from "../app/api/v1/leads/route.ts";

vi.mock("next/server", async real => ({ ...(await real<object>()), after: () => {} }));

let site: Awaited<ReturnType<typeof makeSite>>;
beforeEach(async () => { await reset(); site = await makeSite("s1", { hostnames: ["shop.se"] }); });
afterAll(stop);

const START = at("2026-12-01T09:00:00Z"), minutes = (n: number, start = START) => new Date(start.getTime() + n * 60_000);
let count = 0;
/** One message of the script. Returns the name of the page view, the way a hidden field in a form would hold it. */
async function hit(name: string, when: Date, extra: Record<string, unknown> = {}, ip = "1.2.3.4") {
  const k = `view-${String(++count).padStart(6, "0")}`;
  expect(await recordBrowserHit(site, { s: "s1", n: name, u: "https://shop.se/demo", k, ...extra } as any, from(ip, UA), when)).toBe("ok");
  return `fs_visit_${k}`;
}
const visitFrom = (source: string, when: Date, ip?: string) => hit("$pageview", when, { us: source, um: "cpc" }, ip);
const lead = (kind: string, when: Date, props = {}, ip?: string, extra = {}) => hit("lead", when, { p: { ...props, kind }, ...extra }, ip);
const leads = () => sql("select id, source, kind, status, account_id, path, channel, utm_source, props, at from frondsight.leads order by at, id");
const events = () => sql("select dedupe_key, source, account_id, path, channel, country, props, ts from frondsight.events where name = 'lead' order by ts, dedupe_key");
const account = async (id: string) => (await sql("select channel, utm_source, attributed_by, made_by from frondsight.accounts where id = $1", [id]))[0];

describe("a lead from a page", () => {
  it("is a row and an event, once per visit and kind", async () => {
    await visitFrom("google", START);
    await lead("Demo request", minutes(1), { size: "5 rooms" }); await lead("demo_request", minutes(2)); await lead("Phone", minutes(3));
    expect(await leads()).toMatchObject([{ source: "browser", kind: "Demo request", path: "/demo", account_id: null, channel: null, props: { size: "5 rooms" } }, { kind: "Phone" }]);
    expect(await events()).toMatchObject([{ source: "browser", channel: "Paid search", props: { kind: "Demo request", size: "5 rooms" } }, { props: { kind: "Phone" } }]);
    // The next day is another visit, and asking again then is worth knowing.
    await lead("Demo request", minutes(1440)); expect(await leads()).toHaveLength(3);
  });
  it("has a plain name when it says none, and keeps out what names a person", async () => {
    await lead("", START); await lead("Call from anna@example.com", minutes(1), {}, "5.5.5.5");
    await hit("lead", minutes(2), { p: { kind: "Form", email: "anna@example.com", name: "Anna", rooms: 5 } }, "6.6.6.6");
    expect((await leads()).map(row => [row.kind, row.props])).toEqual([["Lead", {}], ["Lead", {}], ["Form", { rooms: 5 }]]);
  });
  it("belongs to whoever is signed in, now or later", async () => {
    await lead("Demo request", START); expect((await leads())[0].account_id).toBeNull();
    await hit("$identify", minutes(2), { aid: "org1", uid: "u1" });
    expect((await leads())[0].account_id).toBe("org1"); expect((await events())[0].account_id).toBe("org1");
    await lead("Phone", minutes(4)); expect((await leads())[1].account_id).toBe("org1");
  });
  it("is followed over days by an id the visitor agreed to, also from before they agreed", async () => {
    const vid = "11111111-2222-4333-8444-555555555555";
    await visitFrom("news", START); await lead("Demo request", minutes(1)); await hit("$ping", minutes(2), { vid, vn: 1 });
    expect((await sql("select visitor_id from frondsight.leads"))[0].visitor_id).toBe(`p${vid}`);
    await hit("$pageview", minutes(3 * 1440), { vid }, "9.9.9.9"); await hit("$identify", minutes(3 * 1440 + 1), { vid, aid: "org1", uid: "u1" }, "9.9.9.9");
    expect((await leads())[0].account_id).toBe("org1");
  });
});

describe("a lead from your server", () => {
  it("is the one the page sent, whoever comes first", async () => {
    const first = await visitFrom("google", START); await lead("Demo request", minutes(1), { from: "page" });
    expect(await recordLeads(site, [{ id: 812, kind: "demo_request", visit: first, props: { size: "5 rooms" }, timestamp: minutes(1).getTime() + 900 }], minutes(1))).toMatchObject({ added: 0, updated: 1, errors: [] });
    const second = await visitFrom("meta", START, "5.5.5.5");
    expect(await recordLeads(site, [{ id: 813, kind: "Demo request", visit: second }], minutes(2))).toMatchObject({ added: 1, updated: 0 });
    await lead("Demo request", minutes(2), {}, "5.5.5.5");
    expect(await leads()).toMatchObject([{ id: "s:812", source: "server", kind: "demo_request", path: "/demo", props: { from: "page", size: "5 rooms" }, at: minutes(1) }, { id: "s:813", path: "/demo", channel: null }]);
    expect(await events()).toMatchObject([{ dedupe_key: "l:s:812", source: "browser", channel: "Paid search", props: { kind: "demo_request", size: "5 rooms" } }, { dedupe_key: "l:s:813", source: "server", channel: "Paid social" }]);
  });
  it("is the same one also when both arrive at the same moment", async () => {
    for (let i = 0; i < 12; i++) {
      const ip = `7.7.7.${i}`, visit = await visitFrom("google", START, ip);
      await Promise.all([lead("Demo request", minutes(1), {}, ip), recordLeads(site, [{ id: i, kind: "Demo request", visit }], minutes(1)), recordLeads(site, [{ id: i, kind: "Demo request", visit }], minutes(1))]);
    }
    expect(await leads()).toHaveLength(12); expect(await events()).toHaveLength(12);
  });
  it("goes by its visit when it has no id, and stays two when it has two", async () => {
    const visit = await visitFrom("google", START); await lead("Demo request", minutes(1)); await lead("Phone", minutes(2));
    // Without a kind, it is about the last thing that happened in that visit.
    expect(await recordLeads(site, [{ visit, status: "booked" }, { visit, kind: "Demo request", status: "called" }], minutes(3))).toMatchObject({ updated: 2 });
    expect((await leads()).map(row => [row.kind, row.status, row.source])).toEqual([["Demo request", "called", "browser"], ["Phone", "booked", "browser"]]);
    await recordLeads(site, [{ id: "a", kind: "Phone", visit }, { id: "b", kind: "Phone", visit }], minutes(4));
    expect((await leads()).map(row => row.id).filter(id => id.startsWith("s:"))).toEqual(["s:a", "s:b"]);
  });
  it("stays one when the page was blocked, and when it gets its id only later", async () => {
    const blocked = "fs_visit_11111111-2222-4333-8444-555555555555";
    expect(await recordLeads(site, [{ kind: "Demo request", visit: blocked }, { kind: "Demo request", visit: blocked }, { visit: blocked, status: "called" }, { kind: "Phone", visit: blocked }], START)).toMatchObject({ added: 2, updated: 2 });
    expect(await recordLeads(site, [{ id: 7, kind: "Demo request", visit: blocked, accountId: "org1" }], START)).toMatchObject({ added: 0, updated: 1 });
    expect((await leads()).map(row => [row.id, row.kind, row.status, row.account_id]).sort()).toEqual([["s:11111111-2222-4333-8444-555555555555:phone", "Phone", null, null], ["s:7", "Demo request", "called", "org1"]]);
    const visit = await visitFrom("google", START); await recordLeads(site, [{ kind: "Callback", visit }], minutes(1));
    expect(await recordLeads(site, [{ id: 8, kind: "Callback", visit }], minutes(2))).toMatchObject({ added: 0, updated: 1 });
    expect(await recordLeads(site, [{ id: 9, kind: "Callback", visit }], minutes(3))).toMatchObject({ added: 1 }); expect(await events()).toHaveLength(4);
  });
  it("becomes a customer later: the visit behind it is theirs, and the account knows where it came from", async () => {
    const visit = await visitFrom("google", START);
    await recordLeads(site, [{ id: "812", kind: "Demo request", visit }], minutes(1));
    await recordIdentify(site, { accountId: "org5", accountCreatedAt: "2026-12-09T08:00:00Z" }, at("2026-12-09T08:00:00Z"));
    expect(await account("org5")).toMatchObject({ channel: null });
    expect(await recordLeads(site, [{ id: "812", accountId: "org5", status: "won" }], at("2026-12-09T08:00:01Z"))).toMatchObject({ updated: 1 });
    expect(await leads()).toMatchObject([{ id: "s:812", kind: "Demo request", status: "won", account_id: "org5", at: minutes(1) }]);
    expect(await account("org5")).toMatchObject({ channel: "Paid search", utm_source: "google", attributed_by: "visit" });
    expect((await sql("select account_id from frondsight.sessions"))[0].account_id).toBe("org5");
    // Saying it again changes nothing, and another account is a correction.
    await recordLeads(site, [{ id: "812", accountId: "org5" }]); await recordLeads(site, [{ id: "812", accountId: "org6" }]);
    expect((await leads())[0]).toMatchObject({ account_id: "org6", status: "won" }); expect((await events())[0].account_id).toBe("org6");
  });
  it("is found through the visit that was saved with it, when the account is made", async () => {
    const visit = await visitFrom("news", START); await lead("Demo request", minutes(1));
    await recordIdentify(site, { accountId: "org5", accountCreatedAt: "2026-12-20T08:00:00Z", visit }, at("2026-12-20T08:00:00Z"));
    expect((await leads())[0].account_id).toBe("org5"); expect((await account("org5")).utm_source).toBe("news");
  });
  it("says itself where it came from when there was no visit, and the first of all is what counts", async () => {
    await recordLeads(site, [{ id: "call1", kind: "Phone call", timestamp: "2026-12-02T10:00:00Z", attribution: { utm_source: "Meta", utm_medium: "cpc", utm_campaign: "Spring Sale" } }], at("2026-12-02T10:05:00Z"));
    expect((await leads())[0]).toMatchObject({ channel: "Paid social", utm_source: "meta", path: null }); expect((await events())[0]).toMatchObject({ channel: "Paid social", ts: at("2026-12-02T10:00:00Z") });
    const later = await visitFrom("google", at("2026-12-04T10:00:00Z"));
    await recordServerEvents(site, [{ event: "signup_completed", accountId: "org1", visit: later }], at("2026-12-04T10:05:00Z"));
    expect(await account("org1")).toMatchObject({ channel: "Paid search", attributed_by: "visit" });
    await recordIdentify(site, { accountId: "org2", accountCreatedAt: "2026-12-05T10:00:00Z" }); await recordLeads(site, [{ id: "call1", accountId: "org2" }]);
    expect(await account("org2")).toMatchObject({ channel: "Paid social", utm_source: "meta", attributed_by: "lead" });
    // A call long after somebody became a customer did not bring them.
    await recordIdentify(site, { accountId: "org3", accountCreatedAt: "2026-11-01T10:00:00Z" });
    await recordLeads(site, [{ id: "call2", kind: "Phone call", accountId: "org3", timestamp: "2026-12-05T10:00:00Z", attribution: { utm_source: "meta" } }]);
    expect((await account("org3")).channel).toBeNull();
  });
  it("takes the source along from a visit that belongs to somebody else", async () => {
    const visit = await visitFrom("google", START); await hit("$identify", minutes(1), { aid: "partner", uid: "p1" });
    await recordIdentify(site, { accountId: "new", accountCreatedAt: minutes(5).toISOString() }, minutes(5));
    await recordLeads(site, [{ id: "ref", kind: "Referral", visit, accountId: "new" }], minutes(6));
    expect((await leads())[0]).toMatchObject({ account_id: "new", channel: "Paid search", utm_source: "google" });
    expect((await sql("select account_id from frondsight.sessions"))[0].account_id).toBe("partner"); expect(await account("new")).toMatchObject({ utm_source: "google", attributed_by: "lead" });
  });
  it("can also be sent as an event", async () => {
    expect(await recordServerEvents(site, [{ event: "lead", id: 9, accountId: "org1", props: { kind: "Upgrade", plan: "pro" } }, { event: "lead", id: 9, accountId: "org1", props: { kind: "Upgrade" } }], START)).toMatchObject({ accepted: 1, duplicates: 1 });
    expect(await leads()).toMatchObject([{ id: "s:9", kind: "Upgrade", account_id: "org1", props: { plan: "pro" } }]); expect(await events()).toHaveLength(1);
  });
  it("is refused with a reason, and the others are saved", async () => {
    const { errors, added, droppedProps } = await recordLeads(site, [null, {}, { kind: "Call anna@example.com" }, { kind: "Demo", accountId: "anna@example.com" }, { kind: "Demo", timestamp: "yesterday" }, { kind: "Demo", attribution: "google" }, { kind: "Demo", id: {} }, { kind: "Demo", status: 4 }, { kind: "Demo", props: { phone: "070-123 45 67", rooms: 5 } }] as any, START);
    expect(errors.map(error => [error.index, error.message.split(/[ .]/)[0]])).toEqual([[0, "Each"], [1, "Send"], [2, "kind"], [3, "accountId"], [4, "timestamp"], [5, "attribution"], [6, "id"], [7, "status"]]);
    expect([added, droppedProps]).toEqual([1, ["phone"]]); expect((await leads())[0].props).toEqual({ rooms: 5 });
    // An id that is an email address still tells doubles apart, and is not kept.
    await recordLeads(site, [{ id: "anna@example.com", kind: "Demo" }, { id: "anna@example.com", kind: "Demo" }]); expect(await leads()).toHaveLength(2);
    expect(JSON.stringify(await leads())).not.toContain("anna");
  });
});

describe("what happens to leads afterwards", () => {
  const told = (id: string, extra = {}) => recordLeads(site, [{ id, kind: "Demo request", ...extra }], minutes(30));
  it("goes with the account that is erased, and does not come back", async () => {
    const visit = await visitFrom("google", START); await told("1", { visit, accountId: "org1", userId: "u1" }); await told("2", { userId: "u1" }); await told("3");
    await eraseAccount("s1", "org1");
    expect((await leads()).map(row => row.id)).toEqual(["s:3"]); expect(await events()).toHaveLength(1);
    expect(await told("1")).toMatchObject({ added: 0, erased: 1 }); expect(await told("4", { accountId: "org1" })).toMatchObject({ erased: 1 }); expect(await told("5", { userId: "u1" })).toMatchObject({ erased: 1 });
    await told("6", { userId: "u2", accountId: "org2" }); await eraseUser("s1", "u2"); expect((await leads()).map(row => row.id)).toEqual(["s:3"]);
  });
  it("moves along when two accounts turn out to be one", async () => {
    await told("1", { accountId: "cus_1" }); await tx(db => moveAccount(db, "s1", "cus_1", "org1"));
    expect((await leads())[0].account_id).toBe("org1");
  });
  it("follows your channel rules and the names of your campaigns", async () => {
    await told("1", { attribution: { utm_source: "podcast-x", utm_campaign: "21837465910" } }); expect((await leads())[0].channel).toBe("Other campaign");
    await saveRules("s1", [{ field: "utm_source", op: "is", value: "podcast-x", channel: "Podcast" }]); await applyRules("s1");
    await renameCampaign("s1", "21837465910", "spring");
    expect((await leads())[0].channel).toBe("Podcast"); expect((await events())[0].channel).toBe("Podcast"); expect((await sql("select utm_campaign from frondsight.leads"))[0].utm_campaign).toBe("spring");
    site = (await siteById("s1", true))!; await told("2", { attribution: { utm_source: "podcast-x", utm_campaign: "21837465910" } });
    expect((await leads())[1].channel).toBe("Podcast"); expect((await sql("select distinct utm_campaign from frondsight.leads"))).toHaveLength(1);
    await saveRules("s1", []); await applyRules("s1"); expect((await leads()).map(row => row.channel)).toEqual(["Other campaign", "Other campaign"]);
  });
  it("outlives its visit, and takes along where it came from", async () => {
    await visitFrom("google", START); await lead("Demo request", minutes(1)); await told("call", { attribution: { utm_source: "meta" } });
    await dropOldData({ id: "s1", retention_months: 1 }, at("2027-02-01T00:00:00Z"));
    expect((await sql("select count(*) as n from frondsight.sessions"))[0].n).toBe(0);
    expect(await sql("select kind, channel, utm_source, landing_path, visitor_id, session_id from frondsight.leads order by at")).toEqual([
      { kind: "Demo request", channel: "Paid search", utm_source: "google", landing_path: "/demo", visitor_id: null, session_id: null }, { kind: "Demo request", channel: "Organic social", utm_source: "meta", landing_path: null, visitor_id: null, session_id: null }]);
    expect(await sql("select props->>'kind' as kind, visitor_id, session_id from frondsight.events")).toEqual([{ kind: "Demo request", visitor_id: null, session_id: null }, { kind: "Demo request", visitor_id: null, session_id: null }]);
    // Half a year later it still brings its source to the customer.
    const [{ id }] = await leads(); await recordIdentify(site, { accountId: "org1", accountCreatedAt: "2027-06-01T10:00:00Z" }, at("2027-06-01T10:00:00Z"));
    await sql("update frondsight.leads set id = 's:1' where id = $1", [id]); await recordLeads(site, [{ id: 1, accountId: "org1" }], at("2027-06-01T10:00:00Z"));
    expect(await account("org1")).toMatchObject({ channel: "Paid search", attributed_by: "lead" });
  });
  it("can be taken out when it was a test", async () => {
    const visit = await visitFrom("google", START); await lead("Demo request", minutes(1)); await told("7");
    const [mine] = await leads(); expect(await removeLead("s1", mine.id)).toBe(true); expect(await removeLead("s1", mine.id)).toBe(false); await removeLead("s1", "s:7");
    expect(await leads()).toEqual([]); expect(await events()).toEqual([]);
    expect(await told("7")).toMatchObject({ erased: 1 }); await lead("Demo request", minutes(3)); expect(await leads()).toHaveLength(1); expect(visit).toBeTruthy();
  });
});

describe("a lead that only a person can place", () => {
  const born = (id: string) => recordIdentify(site, { accountId: id, accountCreatedAt: minutes(5000).toISOString() }, minutes(5000));
  it("is tied to an account by hand, and takes along where it came from", async () => {
    await visitFrom("meta", START); await lead("Phone", minutes(1)); await born("org1");
    const [{ id }] = await leads(), visits = () => sql("select account_id from frondsight.sessions where channel is not null");
    await tieLead(site, id, "org1");
    expect(await leads()).toMatchObject([{ account_id: "org1", channel: "Paid social", utm_source: "meta" }]); expect(await events()).toMatchObject([{ account_id: "org1" }]);
    // The visit stays nobody's. Another person may have made it, on a computer that many use.
    expect(await visits()).toEqual([{ account_id: null }]); expect(await account("org1")).toMatchObject({ channel: "Paid social", attributed_by: "lead" });
    await born("org2"); await tieLead(site, id, "org2"); expect(await leads()).toMatchObject([{ account_id: "org2", utm_source: "meta" }]);
    // What the wrong account had from this lead goes too.
    expect(await account("org1")).toMatchObject({ channel: null, utm_source: null, attributed_by: null }); expect(await account("org2")).toMatchObject({ utm_source: "meta" });
    await tieLead(site, id, null); expect(await leads()).toMatchObject([{ account_id: null }]); expect((await events())[0].account_id).toBeNull(); expect((await account("org2")).channel).toBeNull();
    await expect(tieLead(site, id, "org9")).rejects.toThrow(/no account with this id/); await expect(tieLead(site, "gone", null)).rejects.toThrow(/no longer exists/);
  });
  it("gives an account another source when your server names another one, or when the lead was only a test", async () => {
    const call = (id: string, day: number, source: string, extra = {}) => recordLeads(site, [{ id, kind: "Call", timestamp: minutes(day * 1440).getTime(), attribution: { utm_source: source }, ...extra }], minutes(5000));
    await born("org1"); await born("org2"); await call("1", 0, "meta", { accountId: "org1" }); await call("2", 1, "google", { accountId: "org1" }); expect((await account("org1")).utm_source).toBe("meta");
    await recordLeads(site, [{ id: "1", accountId: "org2" }], minutes(5000)); expect((await account("org1")).utm_source).toBe("google"); expect((await account("org2")).utm_source).toBe("meta");
    await removeLead("s1", "s:2"); expect(await account("org1")).toMatchObject({ channel: null, utm_source: null });
    // A source that somebody recorded at signup is not touched.
    await recordIdentify(site, { accountId: "org1", attribution: { utm_source: "partner" } }, minutes(5001)); await call("3", 2, "partner", { accountId: "org1" }); await removeLead("s1", "s:3"); expect((await account("org1")).utm_source).toBe("partner");
  });
  it("goes back to the account of its visit when that was wrong", async () => {
    await visitFrom("google", START); await lead("Demo request", minutes(1), {}, undefined, { aid: "org1", uid: "u1" }); await born("org2");
    const [{ id }] = await leads(); await tieLead(site, id, "org2"); expect((await leads())[0]).toMatchObject({ account_id: "org2", channel: "Paid search" });
    await tieLead(site, id, null); expect((await leads())[0].account_id).toBe("org1");
  });
});

describe("over the network", () => {
  const post = async (body: unknown, key = write) => { const response = await POST(new Request("http://localhost/api/v1/leads", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) })); return { status: response.status, body: await response.json() }; };
  let write = "", read = "";
  beforeEach(async () => { write = await createKey("s1", "server", "write"); read = await createKey("s1", "claude", "read"); });
  it("takes one lead, a list, or an object with a list", async () => {
    expect(await post({ id: 1, kind: "Call" })).toEqual({ status: 200, body: { added: 1, updated: 0, erased: 0, errors: [], droppedProps: [] } });
    expect((await post([{ id: 1, status: "won" }, { id: 2, kind: "Call" }])).body).toMatchObject({ added: 1, updated: 1 });
    expect(await post({ leads: [{ id: 3, kind: "Call" }, { kind: 7 }] })).toMatchObject({ status: 200, body: { added: 1, errors: [{ index: 1 }] } });
    expect((await leads()).map(row => [row.id, row.status])).toEqual([["s:1", "won"], ["s:2", null], ["s:3", null]]);
  });
  it("says what is wrong", async () => {
    expect(await post({ kind: "Call" }, read)).toMatchObject({ status: 403 }); expect(await post({ kind: "Call" }, "nothing")).toMatchObject({ status: 401 });
    expect(await post("{")).toMatchObject({ status: 400 }); expect(await post([])).toMatchObject({ status: 400 }); expect(await post({})).toMatchObject({ status: 400, body: { errors: [{ message: "Send kind, id or visit." }] } });
    expect(await post(Array.from({ length: 101 }, () => ({ kind: "Call" })))).toMatchObject({ status: 400 }); expect(await leads()).toEqual([]);
  });
  it("is what the client for your server sends, once also when the answer got lost", async () => {
    const problems: string[] = []; let lose = true;
    const analytics = createFrondSight({ url: "http://localhost/", key: write, onError: error => problems.push(error.message), fetch: (async (url: string, init: RequestInit) => {
      expect(new URL(url).pathname).toBe("/api/v1/leads"); const answer = await POST(new Request(url, { method: "POST", headers: init.headers, body: init.body }));
      if (lose) { lose = false; throw new TypeError("connection lost"); } return answer;
    }) as typeof fetch });
    void analytics.lead({ kind: "Call", timestamp: new Date(), props: { rooms: 5 } }); await analytics.flush();
    expect(await leads()).toMatchObject([{ kind: "Call", source: "server", props: { rooms: 5 } }]); expect(problems).toEqual([]);
    await analytics.lead({ id: "7", kind: "someone@example.com" }); expect(problems).toEqual([expect.stringMatching(/kind must be/)]);
    await analytics.lead(undefined as any); expect(problems).toHaveLength(2); await createFrondSight({ url: "", key: "", onError: error => problems.push(error.message) }).lead({ kind: "Call" }); expect(problems).toHaveLength(2);
  });
  it("has an id for what it sends also where crypto is not around, as in Node 18", async () => {
    const bodies: any[] = [], problems: string[] = []; vi.stubGlobal("crypto", undefined);
    try {
      const analytics = createFrondSight({ url: "http://localhost", key: "k", onError: error => problems.push(error.message), fetch: (async (_: string, init: RequestInit) => { bodies.push(JSON.parse(init.body as string)); return Response.json({ accepted: 1 }); }) as typeof fetch });
      analytics.track("order_placed", { accountId: "org_1" }); await analytics.lead({ kind: "Call" }); await analytics.flush();
    } finally { vi.unstubAllGlobals(); }
    const ids = bodies.flatMap(body => body.events ?? [body]).map(({ id }) => id); expect(problems).toEqual([]); expect(ids).toHaveLength(2); expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
