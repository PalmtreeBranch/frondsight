import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import Visit from "../app/[site]/visits/[id]/page.tsx";
import Visits from "../app/[site]/visits/page.tsx";
import Settings from "../app/[site]/settings/page.tsx";
import { showVisits } from "../app/actions/site.ts";
import { siteById } from "../lib/core/sites.ts";
import { listVisits, visitOf } from "../lib/query/visits.ts";
import { reports } from "../lib/reports/registry.ts";
import { keyView, memberView, shareView } from "../lib/share/view.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, ago = (minutes: number) => new Date(Date.now() - minutes * 60_000), ALL = memberView("admin");
let ann: Browser;
interface Made { at: number; length?: number; visitor?: string; pages?: string[]; events?: [string, number?][]; site?: string; [column: string]: unknown }
/** A visit with its pages, a minute after each other, and what happened in it. */
async function visit(n: number, { at, length = 6, visitor = `v${n}`, pages = ["/"], events = [], site = "s1", ...more }: Made) {
  await insert("sessions", { id: id(n), site_id: site, visitor_id: visitor, started_at: ago(at), last_at: ago(at - length), entry_path: pages[0], exit_path: pages.at(-1), pageviews: pages.length, custom_events: events.length, channel: "Direct", ...more });
  const row = { site_id: site, session_id: id(n), visitor_id: visitor, source: "browser", account_id: more.account_id ?? null };
  for (const [i, path] of pages.entries()) await insert("events", { ...row, ts: ago(at - i), name: "$pageview", path });
  for (const [i, [name, revenue]] of events.entries()) await insert("events", { ...row, ts: ago(at - pages.length - i), name, path: pages.at(-1), ...(revenue ? { revenue, currency: "EUR" } : {}) });
}
const range = { from: ago(60 * 24 * 40), to: ago(-1) }, site = async (name = "s1") => (await siteById(name, true))!, show = async (query = {}) => String(await ann.show(Visits, { site: "s1" }, query)).replaceAll("<!-- -->", ""), one = async (n: number) => String(await ann.show(Visit, { site: "s1", id: id(n) })).replaceAll("<!-- -->", "");
beforeEach(async () => { await reset(); delete (globalThis as Record<string, unknown>).__frondsightKept; await makeSite("s1", { currency: "EUR", timezone: "UTC", account_label_prop: "team" }); await makeSite("s2"); ann = await signedIn(await makeMember("ann@example.com")); });
afterAll(stop);

describe("the list of visits", () => {
  it("shows the latest first, with where from, what was done and what the account paid", async () => {
    await insert("accounts", { site_id: "s1", id: "acme", props: JSON.stringify({ team: "Acme" }) }); await insert("events", { site_id: "s1", account_id: "acme", ts: ago(9), name: "invoice_paid", source: "server", revenue: 49, currency: "EUR" });
    await visit(1, { at: 300, pages: ["/", "/pricing"], events: [["signup_completed"], ["plan_chosen"], ["plan_chosen"], ["invited"], ["asked"], ["left"]], account_id: "acme", utm_source: "newsletter", channel: "Email", utm_campaign: "spring", country: "SE", device: "Phone" }); await visit(2, { at: 100, referrer_host: "news.example" }); await visit(3, { at: 3, length: 2 }); await visit(9, { at: 50, site: "s2" });
    const { visits, next } = await listVisits(await site(), ALL, range); expect(visits!.map(row => row.id)).toEqual([id(3), id(2), id(1)]); expect(next).toBeNull();
    expect(visits![2]).toMatchObject({ account: { id: "acme", name: "Acme (acme)" }, source: "newsletter", campaign: "spring", entry: "/", page: "/pricing", pages: 2, did: ["Signup completed", "Plan chosen", "Invited"], more: 2, paid: 49 }); expect(visits![1]).toMatchObject({ account: null, source: "news.example", paid: null });
    const shown = await show(); for (const text of ["Acme (acme)", "Here now", "newsletter", "Email, spring", "to /pricing, 2 pages", "Signup completed, Plan chosen, Invited", "and 2 more", visits![1].name]) expect(shown, text).toContain(text); expect(shown).not.toContain(id(9)); expect(shown).not.toContain("v2<");
  });
  it("goes by filters, an account and the period, and leaves out who is left out of reports", async () => {
    await insert("accounts", { site_id: "s1", id: "acme", props: "{}" }); await insert("accounts", { site_id: "s1", id: "team", props: "{}", excluded: true });
    await visit(1, { at: 300, pages: ["/", "/pricing"], account_id: "acme" }); await visit(2, { at: 200, events: [["signup_completed"]], device: "Phone" }); await visit(3, { at: 100, account_id: "team" }); await visit(4, { at: 60 * 24 * 50 });
    const ids = async (filters: any, more = {}) => (await listVisits(await site(), ALL, range, filters, more)).visits!.map(row => row.id);
    expect(await ids({})).toEqual([id(2), id(1)]); expect(await ids({ page: "/pricing" })).toEqual([id(1)]); expect(await ids({ event: "signup_completed" })).toEqual([id(2)]); expect(await ids({ "device.not": "Phone" })).toEqual([id(1)]); expect(await ids({}, { account: "acme" })).toEqual([id(1)]); expect(await ids({}, { account: "team" })).toEqual([]);
    expect(await show({ account: "acme" })).toContain("Only visits of acme"); expect(await show({ event: "nothing" })).toMatch(/Nobody in this period fits “Event in the visit is Nothing”. Without it there are 2 visitors.*Take it away/s); expect(await show({ event: "nothing", account: "acme" })).toContain("No visits in this period");
  });
  it("goes on by the last visit, so that new ones move nothing, also when two began in the same moment", async () => {
    const at = ago(500); for (let n = 1; n <= 7; n++) await insert("sessions", { id: id(n), site_id: "s1", visitor_id: `v${n}`, started_at: n < 5 ? at : ago(500 - n), last_at: ago(490) });
    const seen: string[] = []; let after: string | undefined; for (let page = 0; page < 5; page++) { const { visits, next } = await listVisits(await site(), ALL, range, {}, { after, limit: 2 }); seen.push(...visits!.map(row => row.id)); if (page === 0) await visit(20, { at: 1 }); if (!next) break; after = next; }
    expect(seen).toEqual([7, 6, 5, 4, 3, 2, 1].map(id)); expect((await listVisits(await site(), ALL, range, {}, { after: "nonsense", limit: 1 })).visits![0].id).toBe(id(20)); expect((await listVisits(await site("s2"), ALL, range, {}, { after: id(7) })).visits).toEqual([]);
  });
  it("shows nobody single visits where that is not allowed: a small place, a shared link, a key without it, a site that switched it off", async () => {
    await visit(1, { at: 100, country: "SE" }); expect(await listVisits(await site(), ALL, range, { city: "SE:AB:Tinytown" })).toEqual({ visits: [], few: true, next: null }); expect(await show({ city: "SE:AB:Tinytown" })).toContain("Too few people live there");
    for (const viewer of [shareView(["money"]), keyView(["read"] as never)]) { expect((await listVisits(await site(), viewer, range)).visits).toBeNull(); expect(await visitOf(await site(), viewer, id(1))).toBeNull(); }
    const vic = await signedIn(await makeMember("vic@example.com", "viewer")); expect(await vic.run(() => showVisits("s1", false))).toMatchObject({ ok: false }); expect(await ann.run(() => showVisits("s1", false))).toEqual({ ok: true });
    expect(await show()).toContain("Visits are not shown one by one here"); expect(await ann.show(Visit, { site: "s1", id: id(1) })).toBe(404); await expect(reports.find(made => made.name === "get_visits")!.run(await site(), {}) as any).rejects.toThrow("does not show visits one by one"); expect(await ann.show(Settings, { site: "s1" })).toContain("Show visits one by one");
  });
});

describe("one visit", () => {
  it("holds what a server and a payment company told of the account in the meantime, and nothing that a colleague did", async () => {
    await insert("accounts", { site_id: "s1", id: "acme", props: "{}" }); await visit(1, { at: 200, length: 10, pages: ["/", "/signup"], account_id: "acme", user_id: "jo" });
    const told = (name: string, at: number, more = {}) => insert("events", { site_id: "s1", account_id: "acme", ts: ago(at), name, source: "server", ...more });
    await told("signup_completed", 195); await told("invoice_paid", 189.5, { revenue: 49, currency: "EUR", source: "stripe" }); await told("exported", 196, { user_id: "kim" }); await told("called", 230); await told("invited", 150); await told("invoice_paid", 100, { revenue: 5, currency: "EUR", source: "stripe" });
    const found = (await visitOf(await site(), ALL, id(1)))!; expect(found.entries.map(entry => entry.title)).toEqual(["/", "/signup", "Signup completed", "Invoice paid"]); expect(found.did).toEqual(["Signup completed", "Invoice paid"]); const story = found.story.join(" "); expect(story).toMatch(/signed up/); expect(story.match(/EUR.49/g)).toHaveLength(1); expect(story).toMatch(/Later[^.]*EUR.5/);
    expect((await listVisits(await site(), ALL, range)).visits![0].did).toEqual(["Signup completed", "Invoice paid"]); expect((await visitOf(await site(), { ...ALL, accounts: false }, id(1)))!.entries).toHaveLength(2);
  });
  it("tells it from its first page on, with how long each page was open and what came later", async () => {
    await insert("accounts", { site_id: "s1", id: "acme", props: JSON.stringify({ team: "Acme" }) });
    await visit(1, { at: 3000, length: 5, pages: ["/", "/pricing"], events: [["signup_completed"], ["invoice_paid", 49]], account_id: "acme", referrer_host: "google.com", channel: "Organic search", device: "Phone", country: "SE", hostname: "example.com" }); await visit(2, { at: 1000, account_id: "acme" });
    const found = (await visitOf(await site(), ALL, id(1)))!; expect(found.entries.map(entry => [entry.title, entry.open])).toEqual([["/", 60], ["/pricing", expect.any(Number)], ["Signup completed", null], ["Invoice paid", null]]); expect(found).toMatchObject({ known: "account", referrer: "google.com", hostname: "example.com", cut: false, others: [{ id: id(2) }] });
    const story = found.story.join(" "); expect(story).toContain("Acme"); expect(story).toContain("“/pricing”"); expect(story).toMatch(/came back/); const shown = await one(1); for (const text of [story, "Step by step", "Other visits of Acme (acme)", "Organic search", "open the account"]) expect(shown.replaceAll("&#x27;", "'"), text).toContain(text);
    const got = await reports.find(made => made.name === "get_visit")!.run(await site(), { visit_id: id(1) }) as any; expect(got.story).toBe(story); expect(got).not.toHaveProperty("look"); await expect(reports.find(made => made.name === "get_visit")!.run(await site(), { visit_id: id(77) }) as any).rejects.toThrow("No visit has that id.");
  });
  it("says that others of the same day can be somebody else, and is not there for another site or for nonsense", async () => {
    await visit(1, { at: 200, visitor: "same" }); await visit(2, { at: 100, visitor: "same" }); await visit(9, { at: 50, site: "s2" }); const shown = await one(1);
    expect(shown).toContain("Same browser and network, same day"); expect(shown).toContain("They can be of several people."); expect(shown).toContain(id(2)); expect(await ann.show(Visit, { site: "s1", id: id(9) })).toBe(404); expect(await ann.show(Visit, { site: "s1", id: "1 or 1=1" })).toBe(404);
  });
  it("gives no money and no account to whoever may not see them", async () => {
    await insert("accounts", { site_id: "s1", id: "acme", props: "{}" }); await visit(1, { at: 200, events: [["invoice_paid", 48151.62]], account_id: "acme", user_id: "user-7" }); const found = (await visitOf(await site(), { ...ALL, money: false, accounts: false }, id(1)))!;
    expect(found).toMatchObject({ account: null, user: null, paid: null, known: "day" }); expect(JSON.stringify(found)).not.toMatch(/acme|user-7|48,?151/); expect((await listVisits(await site(), { ...ALL, money: false, accounts: false }, range)).visits![0]).toMatchObject({ account: null, paid: null });
  });
});
