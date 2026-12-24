import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, insert, makeMember, makeSite, reset, workspaceIn } from "./helpers.ts";
import { signedIn } from "./signed-in.ts";
import Account from "../app/account/page.tsx";
import { orderSites as orderMine } from "../app/actions/account.ts";
import Home from "../app/page.tsx";
import Sites from "../app/sites/page.tsx";
import { keepPref, orderSites, prefsOf } from "../lib/auth/prefs.ts";
import { sql } from "../lib/core/db.ts";
import { siteById } from "../lib/core/sites.ts";
import { openPage } from "../lib/page.ts";
import { isoDate } from "../lib/query/range.ts";
import { figuresOfAll, together } from "../lib/query/sites.ts";
import { closeSite, reopenSite } from "../lib/workspace/close.ts";
import { forgetStanding } from "../lib/workspace/standing.ts";

let off: (() => void) | undefined;
const HOUR = 3_600_000, ago = (hours: number) => new Date(Date.now() - hours * HOUR);
beforeEach(async () => { await reset(); delete (globalThis as any).__frondsightKept; });
afterEach(() => { off?.(); off = undefined; vi.restoreAllMocks(); });

/** So many visitors with one page each, so many hours ago. */
async function came(site: string, visitors: number, hours: number) {
  for (let i = 0; i < visitors; i++) {
    const id = `00000000-0000-4000-8000-${(hours * 1_000 + i).toString(16).padStart(6, "0")}${Buffer.from(site.padEnd(3)).toString("hex").slice(0, 6)}`, at = ago(hours);
    await insert("sessions", { id, site_id: site, visitor_id: `${site}-${hours}-${i}`, started_at: at, last_at: at, pageviews: 1, entry_path: "/", exit_path: "/" });
    await insert("events", { site_id: site, session_id: id, visitor_id: `${site}-${hours}-${i}`, ts: at, name: "$pageview", source: "browser", path: "/" });
  }
}
const paid = (site: string, amount: number, hours: number) => insert("events", { site_id: site, account_id: "acme", ts: ago(hours), name: "invoice_paid", source: "stripe", revenue: amount, currency: "EUR" });
const plain = (html: unknown) => String(html).replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\u00a0/g, " ").replace(/\s+/g, " ");

describe("all sites on one page", () => {
  it("shows each with its visitors and revenue, next to the period before", async () => {
    const jo = await makeMember(); await makeSite("one", { name: "First shop", currency: "EUR", timezone: "UTC", hostnames: ["one.example"] }); await makeSite("two", { name: "Second shop" });
    await came("one", 3, 30); await came("one", 2, 200); await came("one", 1, 0); await insert("accounts", { site_id: "one", id: "acme", props: "{}" }); await paid("one", 120, 30); await paid("one", 80, 200);
    const page = await (await signedIn(jo)).show(Sites, {}, {}), text = plain(page);
    expect(text).toMatch(/First shop.*one\.example.*1 here now.*Visitors 4 \+2.*Revenue .*120.*\+/); expect(text).toMatch(/Second shop.*Nothing has arrived here yet/); expect(page).toContain('href="/one?range=7d"');
    expect(plain(await (await signedIn(jo)).show(Sites, {}, { range: "24h" }))).toMatch(/last 24 hours.*Visitors 1/i);
  });

  it("adds them up, with one sum for each currency, and says when one is missing", async () => {
    const jo = await makeMember(), page = async () => plain(await (await signedIn(jo)).show(Sites, {}, {})); await makeSite("one", { currency: "EUR" }); await came("one", 3, 30); await came("one", 1, 200); await came("one", 1, 0);
    expect(await page()).not.toContain("Together"); await makeSite("new"); expect(await page()).not.toContain("Together");
    await makeSite("two", { currency: "USD" }); await came("two", 2, 5); await came("two", 2, 0); await insert("accounts", { site_id: "one", id: "acme", props: "{}" }); await insert("accounts", { site_id: "two", id: "acme", props: "{}" }); await paid("one", 120, 30); delete (globalThis as any).__frondsightKept;
    expect(await page()).toMatch(/Together Somebody who was on two of your sites counts twice\. Visitors 8 \+7\S* Here now 3 Revenue EUR 120/);
    await sql("insert into frondsight.events (site_id, account_id, ts, name, source, revenue, currency) values ('two', 'acme', now() - interval '3 hours', 'invoice_paid', 'stripe', 70, 'USD')"); delete (globalThis as any).__frondsightKept;
    expect(await page()).toMatch(/Here now 3 Revenue in EUR EUR 120.* Revenue in USD USD 70/);
    const one = { started: true, here: 1, visitors: 5, before: 4, bars: [], currency: "SEK", revenue: { value: 10.5, before: 2 }, missing: null };
    expect(together([one, { ...one, currency: "EUR", here: 0 }, { ...one, revenue: { value: 1, before: 0 } }, { ...one, currency: "NOK", revenue: null }])).toEqual({ sites: 4, visitors: 20, before: 16, here: 3, revenue: [{ currency: "SEK", value: 11.5, before: 2 }, { currency: "EUR", value: 10.5, before: 2 }] });
  });

  it("says whose payments are in the sum twice", async () => {
    const jo = await makeMember(), hint = async (range = "7d") => { delete (globalThis as any).__frondsightKept; return plain(await (await signedIn(jo)).show(Sites, {}, { range })).match(/Together (.*?) Visitors/)![1]; };
    for (const [id, name, currency] of [["one", "First shop", "EUR"], ["two", "Second shop", "EUR"], ["three", "Third shop", "EUR"], ["usd", "Fourth shop", "USD"]]) { await makeSite(id, { name, currency }); await came(id, 1, 5); await insert("accounts", { site_id: id, id: "acme", props: "{}" }); }
    const pay = (site: string, key: string, hours: number, revenue = 49, source = "stripe") => insert("events", { site_id: site, account_id: "acme", ts: ago(hours), name: "checkout_paid", source, revenue, currency: site === "usd" ? "USD" : "EUR", dedupe_key: key }), alone = "Somebody who was on two of your sites counts twice.";
    // Each has payments of its own. Two shops can have an order with the same number, a server says what it likes, and dollars are never added to euros.
    await pay("one", "stripe:1", 5); await pay("two", "stripe:2", 6); await pay("one", "woocommerce:727", 7, 20, "woocommerce"); await pay("two", "woocommerce:727", 90, 20, "woocommerce"); await pay("one", "order-1", 8, 5, "server"); await pay("two", "order-1", 8, 5, "server"); await pay("usd", "stripe:1", 5);
    expect(await hint()).toBe(alone);
    // Both count the same account at Stripe. That was longer ago than the shortest of the periods goes back.
    await pay("one", "stripe:3", 70); await pay("two", "stripe:3", 70); expect(await hint()).toBe(`${alone} So does a payment that both First shop and Second shop count.`); expect(await hint("24h")).toBe(alone);
    await pay("three", "stripe:2", 6); expect(await hint()).toBe(`${alone} So does a payment that several of these count: First shop, Second shop and Third shop.`);
    // Whoever may not open the second shop learns nothing of it, and in their sum nothing is there twice.
    await sql("update frondsight.workspace_members set role = 'viewer', only_sites = '{one,three}' where member_id = $1", [jo.id]); expect(await hint()).toBe(alone);
  });

  it("shows only what somebody may open, and money only to whoever may see it", async () => {
    off = hostedOn(); const mine = await workspaceIn("active", { name: "Mine" }), other = await workspaceIn("active", { name: "Theirs" }), over = await workspaceIn("ended", { name: "Over" });
    await makeSite("one", { workspace_id: mine, name: "First shop" }); await makeSite("two", { workspace_id: other, name: "Not yours" }); await makeSite("old", { workspace_id: over, name: "Old shop" }); await came("one", 1, 5);
    const jo = await makeMember("jo@example.com", "viewer", mine); await sql("insert into frondsight.workspace_members (workspace_id, member_id, role) values ($1, $2, 'viewer')", [over, jo.id]);
    const text = plain(await (await signedIn(jo)).show(Sites, {}, {})); expect(text).toMatch(/Mine.*First shop.*Visitors 1/); expect(text).toMatch(/Over.*Old shop.*reports are closed/); expect(text).not.toContain("Not yours");
  });

  it("comes in the order that each gives it, and says where that is changed", async () => {
    const jo = await makeMember(), names = async (Page: unknown) => [...String(await (await signedIn(jo)).show(Page as typeof Sites, {}, {})).matchAll(/<(?:article|li)[^>]*>.*?<\/(?:article|li)>/g)].map(([card]) => card.match(/<a[^>]*>([^<]+)<\/a>/)?.[1]).filter(Boolean), order = (ids: string[]) => signedIn(jo).then(who => who.run(() => orderMine(ids)));
    await makeSite("one", { name: "First shop", hostnames: ["one.example"], created_at: new Date("2026-03-03T23:30:00Z"), timezone: "Europe/Stockholm", currency: "SEK" }); expect(plain(await (await signedIn(jo)).show(Sites, {}, {}))).not.toContain("the order of your sites");
    await makeSite("two", { name: "Second shop", hostnames: ["xn--rksmrgs-5wao1o.example", "two.example", "three.example"], timezone: "America/New_York", currency: "USD" }); await makeSite("three", { name: "Third shop" });
    expect(await names(Sites)).toEqual(["First shop", "Second shop", "Third shop"]); expect(await order(["three", "one", "nowhere"])).toEqual({ ok: true }); expect(await names(Sites)).toEqual(["Third shop", "First shop", "Second shop"]);
    // The list to move them in stands in the account.
    expect(await (await signedIn(jo)).show(Sites, {}, {})).toContain('href="/account#sites"'); const text = plain(await (await signedIn(jo)).show(Account)); expect(text).toContain("First shop one.example Your role: Admin. Europe/Stockholm, SEK. Added 4 Mar 2026."); expect(text).toContain("Second shop räksmörgås.example and 2 more Your role: Admin. America/New York, USD. Added"); expect(text).toContain("Third shop No domain yet");
    expect(await (await signedIn()).run(() => orderMine(["one"]))).toBe("/login");
    // On a service somebody can be in several workspaces.
    off = hostedOn(); const mine = await workspaceIn("active", { name: "Mine" }), theirs = await workspaceIn("active", { name: "Theirs" }), kim = await makeMember("kim@example.com", "admin", mine); await makeSite("a", { workspace_id: mine, name: "A shop" }); await makeSite("b", { workspace_id: theirs, name: "B shop" });
    const page = async () => String(await (await signedIn(kim)).show(Account)); expect(await page()).toContain('id="sites"'); expect(await page()).not.toContain("Move a site"); await sql("insert into frondsight.workspace_members (workspace_id, member_id, role, only_sites) values ($1, $2, 'viewer', '{b}')", [theirs, kim.id]);
    expect(plain(await page())).toMatch(/Your sites Every list of your sites has this order, and nobody else sees it\. Move a site, and it stays there\. All sites .*A shop No domain yet Mine\. Your role: Admin\. .*B shop No domain yet Theirs\. Your role: Viewer\. /); expect(await (await signedIn(kim)).show(Sites, {}, {})).toContain('href="/account#sites"');
  });

  it("is not where somebody starts: that is the site which was open last, or else the first of their own order", async () => {
    const jo = await makeMember(), start = async (who: { id: string; session_epoch: number }) => (await signedIn(who)).show(Home); await makeSite("one"); expect(await start(jo)).toBe("/one"); await makeSite("two"); expect(await start(jo)).toBe("/one");
    await orderSites(jo.id, ["two", "one"]); expect(await start(jo)).toBe("/two"); const open = (site: string) => signedIn(jo).then(who => who.run(() => openPage(Promise.resolve({ site }))));
    await open("one"); expect(await start(jo)).toBe("/one"); expect(await prefsOf(jo.id)).toEqual({ order: ["two", "one"], last: "one" }); expect(await open("none")).toBe(404); expect(await start(jo)).toBe("/one");
    await closeSite("one"); expect(await start(jo)).toBe("/two"); await reopenSite("one"); await sql("update frondsight.members set prefs = '{\"order\": \"two\", \"last\": 7}'"); expect(await start(jo)).toBe("/one");
    off = hostedOn(); const full = await workspaceIn("active"), over = await workspaceIn("active"), kim = await makeMember("kim@example.com", "admin", full); await sql("insert into frondsight.workspace_members (workspace_id, member_id, role) values ($1, $2, 'viewer')", [over, kim.id]);
    await makeSite("a", { workspace_id: full }); await makeSite("b", { workspace_id: over }); await keepPref(kim.id, "last", "b"); expect(await start(kim)).toBe("/b");
    await sql("update frondsight.workspaces set suspended_at = now() where id = $1", [over]); forgetStanding(over); expect(await start(kim)).toBe("/a");
  });

  it("opens a site also when nobody can write down that it was the last one", async () => {
    const jo = await signedIn(await makeMember()); await makeSite("one"); await sql("create function frondsight.refuses() returns trigger language plpgsql as $$ begin raise exception 'no room on the disk'; end $$");
    try { await sql("create trigger refuses before update of prefs on frondsight.members for each row execute function frondsight.refuses()"); expect(await jo.run(() => openPage(Promise.resolve({ site: "one" })))).toMatchObject({ site: { id: "one" } }); }
    finally { await sql("drop function frondsight.refuses() cascade"); }
  });

  it("goes on without the figures of a site that cannot be asked or takes too long", async () => {
    await makeSite("one"); await makeSite("two"); await came("two", 2, 3); const told = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = Promise.reject(new Error("no answer")); broken.catch(() => {});
    (globalThis as any).__frondsightKept = { answers: new Map([[`one\ncard 7d ${isoDate(new Date(), (await siteById("one"))!.timezone)} with money`, { until: 0, work: broken }]]), size: 0 }; const some = await figuresOfAll([{ id: "one", role: "admin" }, { id: "two", role: "admin" }, { id: "gone", role: "admin" }], "7d");
    expect([...some.keys()]).toEqual(["two"]); expect(some.get("two")!.visitors).toBe(2); expect(told).toHaveBeenCalledTimes(1); expect(await figuresOfAll([{ id: "two", role: "admin" }], "30d", 0)).toEqual(new Map());
  });
});
