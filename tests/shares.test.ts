import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { hostedOn } from "./helpers.ts";
import { insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import Settings from "../app/[site]/settings/page.tsx";
import Shared, { generateMetadata } from "../app/share/[id]/page.tsx";
import { openShared } from "../app/actions/shared.ts";
import { endSharing, shareSite } from "../app/actions/shares.ts";
import { siteById } from "../lib/core/sites.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { periodOf } from "../lib/query/period.ts";
import { giveProof, listShares } from "../lib/share/links.ts";
import { sharedOverview } from "../lib/share/overview.ts";
import { shareView } from "../lib/share/view.ts";
import { forgetStanding } from "../lib/workspace/standing.ts";

let ann: Browser, vic: Browser, nobody: Browser, off = () => {};
const at = (hours: number) => new Date(Date.now() - hours * 3_600_000), FORM = { name: "Investors", money: false, password: "", ends: "30" };
beforeEach(async () => {
  await reset(); (globalThis as any).__frondsightKept = undefined; (globalThis as any).__frondsightLimits && Object.assign(limits, { shared: new (limits.shared.constructor as any)(20, 40), shareTry: new (limits.shareTry.constructor as any)(1 / 6, 10), shareTries: new (limits.shareTries.constructor as any)(5, 300) });
  await makeSite("s1", { name: "Acme shop", currency: "EUR", signup_event: "signup" });
  ann = await signedIn(await makeMember("ann@example.com")); vic = await signedIn(await makeMember("vic@example.com", "viewer")); nobody = await signedIn();
  for (let i = 0; i < 9; i++) {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, country = i < 5 ? "SE" : i < 7 ? "DE" : "FR", path = i === 8 ? "/orders/secret-4711" : "/pricing";
    await insert("sessions", { id, site_id: "s1", visitor_id: `v${i}`, account_id: i === 0 ? "acme" : null, started_at: at(30 + i), last_at: at(30 + i), pageviews: 1, entry_path: path, exit_path: path, channel: "Direct", country, device: "desktop" });
    await insert("events", { site_id: "s1", ts: at(30 + i), name: "$pageview", source: "browser", visitor_id: `v${i}`, session_id: id, path });
  }
  await insert("accounts", { site_id: "s1", id: "acme", created_at: at(29), first_seen_at: at(29), last_seen_at: at(1) });
  await insert("events", { site_id: "s1", ts: at(28), name: "invoice_paid", source: "server", account_id: "acme", revenue: 4321, currency: "EUR" });
});
afterEach(() => { off(); off = () => {}; vi.useRealTimers(); });
afterAll(stop);

const make = async (changes: Partial<typeof FORM> = {}) => { const made = await ann.run(() => shareSite("s1", { ...FORM, ...changes })); if (!made.ok) throw new Error(made.error); return made.id; };
const see = async (id: string, who = nobody, query: Record<string, string> = {}) => { const shown = await who.show(Shared as any, { id } as any, query); return typeof shown === "string" ? shown.replaceAll("<!-- -->", "") : shown; };
const enter = (id: string, password: string, who = nobody) => who.run(() => openShared(null, Object.entries({ id, password }).reduce((form, [name, value]) => { form.set(name, value); return form; }, new FormData())));

describe("a link to the numbers of a site", () => {
  it("shows sums to somebody without an account, and nothing about one person", async () => {
    const id = await make(), page = String(await see(id));
    expect(id).toMatch(/^[a-z0-9]{22}$/); for (const word of ["Acme shop", "Visitors", "Sweden", "/pricing", "New accounts"]) expect(page, word).toContain(word);
    // Two people from Germany, two from France, and one page that a single visitor saw.
    for (const word of ["Germany", "France", "secret-4711", "acme", "ann@example.com", "/api/app", "/s1", "Revenue", "New paying", "4,321"]) expect(page, word).not.toContain(word);
    expect(await nobody.run(() => generateMetadata({ params: Promise.resolve({ id }) }))).toMatchObject({ title: "Acme shop", robots: { index: false } });
  });

  it("never comes closer than an hour, or single people could be picked out of it", async () => {
    const id = await make(), day = at(30).toISOString().slice(0, 10), heading = async (query: Record<string, string>) => /aria-label="Period: ([^"]*)"/.exec(String(await see(id, nobody, query)))?.[1];
    expect(await heading({ range: "30m" })).toBe("Last 24 hours"); expect(await heading({ from: `${day}T10:00Z`, to: `${day}T10:05Z`, per: "minute" })).toBe(day); expect(await heading({ range: "3m" })).toBe("Last 3 months");
    // And the chart does not know where its first hour begins, so no part of it can be opened.
    const shown = String(await see(id, nobody, { from: day, to: day })); expect(shown).not.toContain("Enter opens it"); expect(String(await see(id, nobody, { range: "7d" }))).toContain("Enter opens it");
  });

  it("keeps amounts out of what is sent, unless they were chosen", async () => {
    const site = (await siteById("s1"))!, range = await periodOf(site, { range: "30d" }), ask = (shows: string[]) => sharedOverview(site, range, shareView(shows), "x");
    const plain = JSON.stringify(await ask(["web"])), all = JSON.stringify(await ask(["web", "money"]));
    for (const word of ["4321", "revenue", "customers", "recurring", "fresh", "refunds"]) { expect(plain, word).not.toContain(`${word}`); } expect(all).toContain("4321"); expect(all).toContain('"customers"');
    const page = String(await see(await make({ money: true }))); expect(page).toContain("Revenue"); expect(page).toContain("4,321");
  });

  it("is made and ended by an admin, and is gone at once", async () => {
    for (const wrong of [{ name: " " }, { ends: "5" }, { password: "short" }]) expect(await ann.run(() => shareSite("s1", { ...FORM, ...wrong }))).toMatchObject({ ok: false });
    expect(await vic.run(() => shareSite("s1", FORM))).toMatchObject({ ok: false }); expect(await sql("select 1 from frondsight.shares")).toEqual([]);
    const id = await make(); expect(await vic.run(() => endSharing("s1", id))).toMatchObject({ ok: false }); expect(await see(id)).toContain("Acme shop");
    const settings = String(await ann.show(Settings, { site: "s1" }, { tab: "sharing" })); expect(settings).toContain(`/share/${id}`); expect(settings).toContain("Works until"); expect(String(await vic.show(Settings, { site: "s1" }, { tab: "sharing" }))).not.toContain(id);
    expect(await ann.run(() => endSharing("s1", id))).toEqual({ ok: true }); expect(await see(id)).toBe(404);
    for (const none of ["x", "a".repeat(22), "../../s1", "' or 1=1 --"]) expect(await see(none), none).toBe(404);
  });

  it("stops on its day, with its site, and with its workspace", async () => {
    const id = await make({ ends: "7" }), [{ days }] = await sql<{ days: number }>("select extract(epoch from expires_at - now())::float8 / 86400 as days from frondsight.shares"); expect(days).toBeCloseTo(7, 2);
    await sql("update frondsight.shares set expires_at = now() - interval '1 minute'"); expect(await see(id)).toBe(404); expect(await listShares("s1")).toMatchObject([{ ended: true }]);
    await sql("update frondsight.shares set expires_at = null"); expect(await see(id)).toContain("Acme shop");
    off = hostedOn(); const [{ workspace_id }] = await sql<{ workspace_id: string }>("select workspace_id from frondsight.sites where id = 's1'");
    await sql("update frondsight.workspaces set suspended_at = now(), suspended_for = 'x' where id = $1", [workspace_id]); forgetStanding(workspace_id); expect(await see(id)).toBe(404);
  });

  it("asks for its password first, and says no more than that", async () => {
    const id = await make({ password: "correct horse" }), page = String(await see(id)); expect(page).toContain("This page needs a password"); expect(page).not.toContain("Acme");
    expect(await nobody.run(() => generateMetadata({ params: Promise.resolve({ id }) }))).toMatchObject({ title: "A shared page" }); expect(JSON.stringify(await sql("select * from frondsight.shares"))).not.toContain("correct horse");
    expect(await enter(id, "wrong horse")).toEqual({ ok: false, error: "That is not the password." }); expect(await enter("a".repeat(22), "correct horse")).toEqual({ ok: false, error: "That is not the password." });
    expect(await enter(id, "correct horse")).toBe(`/share/${id}`); expect(await see(id)).toContain("Acme shop");
    // The proof belongs to this link and this password, and another browser has none.
    const other = await signedIn(), second = await make({ password: "correct horse" }); expect(await see(id, other)).toContain("This page needs a password"); expect(await giveProof(id, "correct horse")).not.toBe(await giveProof(second, "correct horse"));
    await sql("update frondsight.shares set password_hash = 'x' where id = $1", [id]); expect(await see(id)).toContain("This page needs a password");
    for (let i = 0; i < 12; i++) await enter(second, "wrong horse", other); expect(await enter(second, "correct horse", other)).toEqual({ ok: false, error: "Too many tries. Wait an hour." });
  });

  it("is worked out once a minute for everybody, and not without end for whoever turns the period", async () => {
    // The clock stands still, or a slow machine leaves time in which the link may ask for more again.
    vi.useFakeTimers({ toFake: ["Date"] });
    const id = await make(); expect(await see(id)).toContain("Acme shop"); await insert("sessions", { id: "00000000-0000-4000-8000-000000000099", site_id: "s1", visitor_id: "new", started_at: at(3), last_at: at(3), pageviews: 1, entry_path: "/", exit_path: "/", channel: "Direct", country: "SE" });
    const site = (await siteById("s1"))!, range = await periodOf(site, { range: null }), one = await sharedOverview(site, range, shareView(["web"]), id); expect(one.board.totals.visitors).toBe(9);
    let last = ""; for (let i = 0; i < 45; i++) last = String(await see(id, nobody, { range: "custom", from: new Date(Date.now() - (i + 3) * 86_400_000).toISOString().slice(0, 10), to: at(24).toISOString().slice(0, 10) }));
    expect(last).toContain("Many people are looking at this right now."); expect(await see(id)).toContain("Sweden");
    // Only opening the link counts, not looking around in it.
    expect(await listShares("s1")).toMatchObject([{ views: 2 }]);
  }, 120_000);
});
