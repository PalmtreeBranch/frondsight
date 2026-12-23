import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, insert, makeMember, makeSite, reset, workspaceIn } from "./helpers.ts";
import { signedIn } from "./signed-in.ts";
import Home from "../app/page.tsx";
import Sites from "../app/sites/page.tsx";
import { keepPref, orderSites, prefsOf } from "../lib/auth/prefs.ts";
import { sql } from "../lib/core/db.ts";
import { openPage } from "../lib/page.ts";
import { figuresOfAll } from "../lib/query/sites.ts";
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

  it("shows only what somebody may open, and money only to whoever may see it", async () => {
    off = hostedOn(); const mine = await workspaceIn("active", { name: "Mine" }), other = await workspaceIn("active", { name: "Theirs" }), over = await workspaceIn("ended", { name: "Over" });
    await makeSite("one", { workspace_id: mine, name: "First shop" }); await makeSite("two", { workspace_id: other, name: "Not yours" }); await makeSite("old", { workspace_id: over, name: "Old shop" }); await came("one", 1, 5);
    const jo = await makeMember("jo@example.com", "viewer", mine); await sql("insert into frondsight.workspace_members (workspace_id, member_id, role) values ($1, $2, 'viewer')", [over, jo.id]);
    const text = plain(await (await signedIn(jo)).show(Sites, {}, {})); expect(text).toMatch(/Mine.*First shop.*Visitors 1/); expect(text).toMatch(/Over.*Old shop.*reports are closed/); expect(text).not.toContain("Not yours");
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

  it("goes on without the figures of a site that cannot be asked or takes too long", async () => {
    await makeSite("one"); await makeSite("two"); await came("two", 2, 3); const told = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = Promise.reject(new Error("no answer")); broken.catch(() => {});
    (globalThis as any).__frondsightKept = { answers: new Map([["one\ncard 7d with money", { until: 0, work: broken }]]), size: 0 }; const some = await figuresOfAll([{ id: "one", role: "admin" }, { id: "two", role: "admin" }, { id: "gone", role: "admin" }], "7d");
    expect([...some.keys()]).toEqual(["two"]); expect(some.get("two")!.visitors).toBe(2); expect(told).toHaveBeenCalledTimes(1); expect(await figuresOfAll([{ id: "two", role: "admin" }], "30d", 0)).toEqual(new Map());
  });
});
