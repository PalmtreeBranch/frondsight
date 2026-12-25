import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { hostedOn } from "./helpers.ts";
import { insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import Settings from "../app/[site]/settings/page.tsx";
import Shared, { generateMetadata } from "../app/share/[id]/page.tsx";
import { openShared } from "../app/actions/shared.ts";
import { changeSharing, endSharing, shareSite } from "../app/actions/shares.ts";
import { GET as readList } from "../app/share/[id]/list/route.ts";
import { GET as readNow } from "../app/share/[id]/now/route.ts";
import { GET as readPicture } from "../app/share/[id]/picture.png/route.tsx";
import { rateOf } from "../components/arc-pro/analytics/metric-board.tsx";
import { canDraw } from "../components/share/picture.tsx";
import { forgetSite, siteById } from "../lib/core/sites.ts";
import { nameEvent } from "../lib/event-names.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { periodOf } from "../lib/query/period.ts";
import { giveProof, listShares, openShare, type Opened } from "../lib/share/links.ts";
import { sharedCards, sharedOverview, speak } from "../lib/share/overview.ts";
import { forgetStanding } from "../lib/workspace/standing.ts";

let ann: Browser, vic: Browser, nobody: Browser, off = () => {};
const at = (hours: number) => new Date(Date.now() - hours * 3_600_000), FORM = { name: "Investors", shows: ["web"], password: "", ends: "30" };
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
    const shown = String(await see(id, nobody, { from: day, to: day })); expect(shown).not.toContain("to open it"); expect(String(await see(id, nobody, { range: "7d" }))).toContain("a day to open it");
  });

  it("keeps amounts out of what is sent, unless they were chosen", async () => {
    const site = (await siteById("s1"))!, range = await periodOf(site, { range: "30d" }), ask = async (shows: string[]) => { const it = (await openShare(await make({ shows }))) as Opened; return sharedOverview(it, range, await sharedCards(it)); };
    const plain = JSON.stringify(await ask(["web"])), all = JSON.stringify(await ask(["web", "money"]));
    for (const word of ["4321", "revenue", "customers", "recurring", "fresh", "refunds"]) { expect(plain, word).not.toContain(`${word}`); } expect(all).toContain("4321"); expect(all).toContain('"customers"');
    const page = String(await see(await make({ shows: ["web", "money"] }))); expect(page).toContain("Revenue"); expect(page).toContain("4,321");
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
    const site = (await siteById("s1"))!, range = await periodOf(site, { range: null }), it = (await openShare(id)) as Opened, one = await sharedOverview(it, range, await sharedCards(it)); expect(one).toMatchObject({ board: { totals: { visitors: 9 } } });
    let last = ""; for (let i = 0; i < 45; i++) last = String(await see(id, nobody, { range: "custom", from: new Date(Date.now() - (i + 3) * 86_400_000).toISOString().slice(0, 10), to: at(24).toISOString().slice(0, 10) }));
    expect(last).toContain("Many people are looking at this right now."); expect(await see(id)).toContain("Sweden");
    // Only opening the link counts, not looking around in it, and not a chat that wants to know what it says.
    const views = async () => (await listShares("s1"))[0].views; expect(await views()).toBe(0); const agent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";
    nobody.headers.set("user-agent", agent); await see(id); await see(id, nobody, { range: "7d" }); expect(await views()).toBe(1); nobody.headers.set("sec-fetch-dest", "document"); await see(id, nobody, { range: "7d" }); expect(await views()).toBe(2); nobody.headers.set("sec-fetch-dest", "empty"); await see(id); expect(await views()).toBe(2);
    nobody.headers.delete("sec-fetch-dest"); nobody.headers.set("user-agent", "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)"); await see(id); expect(await views()).toBe(2);
  }, 120_000);
});

describe("what a link shows", () => {
  /** Noon of that day in UTC, so that visits and what comes of them keep their order at every time of day. */
  const noon = (hours: number, seconds = 0) => new Date(at(hours).setUTCHours(12, 0, seconds, 0)), HOUR = 3_600;
  /** So many people on one day, each with a visit of one page. */
  const come = async (from: number, n: number, visit: Record<string, unknown>, hours = 30) => { for (let i = from; i < from + n; i++) {
    const id = `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`, day = noon(hours, i);
    await insert("sessions", { id, site_id: "s1", visitor_id: `w${i}`, started_at: day, last_at: day, pageviews: 1, entry_path: "/", exit_path: "/", channel: "Referral", country: "NO", device: "Mobile", ...visit });
    await insert("events", { site_id: "s1", ts: day, name: "$pageview", source: "browser", visitor_id: `w${i}`, session_id: id, path: "/" });
  } };
  /** An account that came with one of these visits, and paid. */
  const buys = async (i: number, amount: number) => {
    await insert("accounts", { site_id: "s1", id: `c${i}`, created_at: noon(30, HOUR), first_seen_at: noon(30, HOUR), last_seen_at: at(1) }); await sql("update frondsight.sessions set account_id = $1 where visitor_id = $2", [`c${i}`, `w${i}`]);
    await insert("events", { site_id: "s1", ts: noon(30, 2 * HOUR), name: "invoice_paid", source: "server", account_id: `c${i}`, revenue: amount, currency: "EUR" });
  };

  it("says so when nothing that it may show has been counted", async () => {
    const id = await make(); for (const table of ["sessions", "events", "accounts"]) await sql(`delete from frondsight.${table}`);
    await insert("events", { site_id: "s1", ts: at(3), name: "report_exported", source: "server" }); expect(await see(id)).toContain("Nothing has been counted yet.");
  });

  it("does not say that nobody came where it was too few to list", async () => {
    await come(500, 2, {}, 24 * 60); const id = await make(), day = at(24 * 60).toISOString().slice(0, 10), before = at(24 * 61).toISOString().slice(0, 10);
    const few = String(await see(id, nobody, { from: day, to: day })); expect(few).toContain("Nothing that 3 visitors or more share."); expect(few).not.toContain("No visits in this period."); expect(few).not.toContain("Norway");
    expect(String(await see(id, nobody, { from: before, to: before }))).toContain("No visits in this period.");
  });
  const list = async (id: string, by: string, more = "", who = nobody) => { const answer = await who.run(() => readList(new Request(`http://localhost:3000/share/${id}/list?range=30d&by=${by}${more}`), { params: Promise.resolve({ id }) })) as Response; return answer.status === 200 ? answer.json() : answer.status; };
  const now = async (id: string, more = "", who = nobody) => { const answer = await who.run(() => readNow(new Request(`http://localhost:3000/share/${id}/now${more}`), { params: Promise.resolve({ id }) })) as Response; return answer.status === 200 ? answer.json() : answer.status; };
  const values = (rows: { value: string }[]) => rows.map(row => row.value);

  it("is the overview, Live or both, and the rest goes with the overview", async () => {
    for (const shows of [[], ["money"], ["sources", "filter"], "web", null, ["constructor"]]) expect(await ann.run(() => shareSite("s1", { ...FORM, shows: shows as string[] }))).toEqual({ ok: false, error: "Choose what the link shows: the overview, Live, or both." });
    await make({ shows: ["live", "money", "filter", "sources"] }); await make({ shows: ["filter", "web", "x", "money"] }); expect((await listShares("s1")).map(link => link.shows).sort()).toEqual([["live"], ["web", "money", "filter"]]);
  });

  it("names services and campaigns only when that was ticked", async () => {
    await come(0, 4, { referrer_host: "news.ycombinator.com", utm_campaign: "launch" }); await come(10, 2, { referrer_host: "intranet.acme.example", utm_campaign: "for-jo" });
    const plain = await make(), more = await make({ shows: ["web", "sources"] });
    for (const by of ["service", "utm_campaign"]) expect(await list(plain, by), by).toBe(404);
    expect(String(await see(plain))).not.toMatch(/Service|Campaign|Hacker News/); expect(String(await see(more))).toMatch(/Service.*Campaign/);
    expect(values(await list(more, "utm_campaign"))).toEqual(["launch"]); expect(values(await list(more, "service", "&limit=500"))).toContain("Hacker News"); expect(JSON.stringify([await list(more, "service", "&limit=500"), await list(more, "utm_campaign", "&limit=500")])).not.toMatch(/intranet|for-jo/);
    // Nothing that is no list of this page, and nothing about accounts.
    for (const by of ["referrer", "plan", "account", "whole_link", "utm_term", "", "constructor"]) expect(await list(more, by), by).toBe(404);
  });

  it("says what each source and country brought, but not what one or two customers pay", async () => {
    await come(0, 6, {}); const id = await make({ shows: ["web", "money"] }), row = async (by: string, value: string) => (await list(id, by)).find((one: { value: string }) => one.value === value); const forget = () => { (globalThis as any).__frondsightKept = undefined; };
    await buys(0, 100); await buys(1, 20); expect(await row("country", "NO")).toMatchObject({ visitors: 6, brought: { signups: 2, customers: 0, revenue: 0 } });
    // The whole says it, as whoever ticked the amounts wanted. With a third one, whoever subtracts that row from it would have the bill of the only other customer.
    expect(String(await see(id))).toContain("4,441"); forget(); await buys(2, 3); const all = [["country", "NO"], ["channel", "Referral"], ["page", "/"]];
    for (const [by, value] of all) expect(await row(by, value), by).toMatchObject({ visitors: 6, brought: { customers: 3, revenue: 0 } }); expect(String(await see(id))).toContain("what one or two others paid");
    forget(); await sql("delete from frondsight.events where account_id = 'acme' and revenue is not null"); for (const [by, value] of all) expect(await row(by, value), by).toMatchObject({ visitors: 6, brought: { customers: 3, revenue: 123 } });
    expect(JSON.stringify(await list(await make(), "country"))).not.toMatch(/revenue|customers|123/);
  });
  it("does not put a row into a list for what it earned, unless amounts were chosen", async () => {
    const names = Array.from({ length: 11 }, (_, i) => `launch-${i + 10}`); for (const [i, utm_campaign] of names.entries()) await come(i * 4, 4, { utm_campaign });
    await come(50, 3, { utm_campaign: "quiet" }); for (const i of [50, 51, 52]) await buys(i, 500); await sql("update frondsight.accounts set created_at = null");
    expect(values(await list(await make({ shows: ["web", "sources"] }), "utm_campaign"))).toEqual(names); expect(values(await list(await make({ shows: ["web", "sources", "money"] }), "utm_campaign"))).toEqual([...names, "quiet"]);
  });

  it("says as many amounts as it can without telling what is left over", () => {
    const told = (numbers: Record<string, number>, whole: number) => [...speak(Object.entries(numbers), whole)].sort().join("");
    expect(told({ a: 10, b: 6, c: 3 }, 19)).toBe("abc"); expect(told({ a: 10, b: 6, c: 3, d: 1, e: 1 }, 21)).toBe("ab"); expect(told({ a: 10, b: 6, c: 1 }, 17)).toBe("a"); expect(told({ a: 10, b: 1 }, 11)).toBe(""); expect(told({ a: 10, b: 2, c: 2 }, 14)).toBe("a");
    // Somebody who paid can stand in several rows of pages, so these add up to more than all.
    expect(told({ a: 10, b: 9, c: 1 }, 11)).toBe("ab"); expect(told({}, 5)).toBe(""); expect(told({ a: 2 }, 2)).toBe("");
  });

  it("has every list for the period of the page, and every period by itself", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-24T15:00:00Z")); await sql("delete from frondsight.events"); await sql("delete from frondsight.sessions"); await sql("update frondsight.sites set timezone = 'America/New_York'");
    const seen = async (from: number, n: number, when: string) => { await come(from, n, {}); await sql("update frondsight.sessions set started_at = $1, last_at = $1 where substr(visitor_id, 2)::int >= $2", [new Date(when), from]); }, id = await make();
    await seen(0, 7, "2026-12-04T15:00:00Z"); await seen(10, 5, "2026-12-23T15:00:00Z"); await seen(20, 20, "2026-12-24T14:00:00Z");
    const whole = async (query: string) => { const answer = await nobody.run(() => readList(new Request(`http://localhost:3000/share/${id}/list?by=country&${query}`), { params: Promise.resolve({ id }) })) as Response; return (await answer.json())[0].visitors; };
    const page = async (query: string) => /Visitors[^]*?>(\d+)</.exec(String(await see(id, nobody, Object.fromEntries(new URLSearchParams(query)))))?.[1];
    // Nothing is forgotten in between: an answer is kept for a minute, and until yesterday is another question than until now.
    for (const [query, n] of [["range=30d", 32], ["range=7d", 25], ["range=custom&from=2026-12-20&to=2026-12-23", 5], ["range=custom&from=2026-12-20&to=2026-12-24", 25], ["range=today", 20], ["range=yesterday", 5]] as const) { expect(await whole(query), query).toBe(n); expect(await page(query), query).toBe(String(n)); }
    // Seconds later it is the next day there.
    await seen(50, 4, "2026-12-25T05:00:05Z"); const late = async (query: string) => { const rows = await whole(query); return rows; };
    vi.setSystemTime(new Date("2026-12-25T04:59:50Z")); expect(await late("range=today")).toBe(20); vi.setSystemTime(new Date("2026-12-25T05:00:20Z")); expect(await late("range=today")).toBe(4); expect(await late("range=yesterday")).toBe(20);
  });

  it("names no event that says who paid, and none that the team hid, and calls the others as the team does", async () => {
    await come(0, 12, {}); const site = { id: "s1" }, day = noon(30, 40);
    for (let i = 0; i < 12; i++) { await buys(i, 10); for (const name of ["saw_demo", "inner_test"]) await insert("events", { site_id: "s1", ts: day, name, source: "browser", visitor_id: `w${i}`, session_id: `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`, path: "/" }); }
    await sql("update frondsight.events set ts = $1 where name = 'invoice_paid'", [day]); await nameEvent(site, "saw_demo", { title: "Watched the tour" }); await nameEvent(site, "inner_test", { hidden: true, title: "Secret plan" });
    for (const shows of [["web", "filter"], ["web", "money", "filter"]]) {
      const id = await make({ shows }), page = String(await see(id, nobody, { range: "30d" })); expect(await list(id, "event")).toMatchObject([{ value: "saw_demo", visitors: 12, called: "Watched the tour" }]); expect(page).toContain("Watched the tour"); expect(page).not.toMatch(/invoice.paid|inner.test|Secret plan/i);
      expect(String(await see(id, nobody, { range: "30d", event: "saw_demo" }))).toMatch(/aria-label="Remove [^":]+: Watched the tour"/);
      for (const event of ["invoice_paid", "paid", "subscription_started", "inner_test"]) { expect(String(await see(id, nobody, { range: "30d", event })), event).toContain("cannot be narrowed like that"); expect(await list(id, "country", `&event=${event}`), event).toBe(404); }
    }
    // As the main figure of the site it would say the same.
    await sql("update frondsight.sites set aim = 'event:invoice_paid'"); forgetSite("s1"); (globalThis as any).__frondsightKept = undefined; expect(String(await see(await make(), nobody, { range: "30d" }))).not.toMatch(/invoice.paid/i); expect(String(await see(await make({ shows: ["web", "money"] }), nobody, { range: "30d" }))).toMatch(/invoice paid/i);
  });

  it("is narrowed only when that was ticked, and says nothing about few people", async () => {
    await come(0, 11, { browser: "Firefox" }); await come(20, 9, { country: "FI", browser: "Firefox" }); await come(40, 6, { country: "DK", browser: "Safari" }); await come(50, 6, { country: "DK", browser: "Safari" }, 60);
    const plain = await make(), free = await make({ shows: ["web", "filter"] }), page = async (id: string, query: Record<string, string | string[]>) => String(await see(id, nobody, { range: "30d", ...query } as Record<string, string>));
    expect(await page(plain, { country: "NO" })).toContain("cannot be narrowed like that"); expect(await list(plain, "device", "&country=NO")).toBe(404); expect(await page(plain, {})).not.toContain("Filter by this"); expect(await page(free, {})).toContain("Filter by this");
    const norway = await page(free, { country: "NO" }); expect(norway).toContain("Remove Country: Norway"); expect(norway).toMatch(/Visitors[^]*?>11</); expect(await list(free, "browser", "&country=NO")).toMatchObject([{ value: "Firefox", visitors: 11 }]);
    // Of the list itself the others stay, so that another one can be chosen.
    expect(values(await list(free, "country", "&country=NO"))).toEqual(expect.arrayContaining(["NO", "DK", "SE"]));
    // Nine on one day, and twelve on two days, are not ten on one.
    for (const country of ["FI", "DK", "DE", "XX"]) { expect(await page(free, { country }), country).toContain("Fewer than 10 visitors a day"); expect(await list(free, "browser", `&country=${country}`), country).toEqual([]); }
    // With two rows of one list, and then one of the two, anybody could subtract.
    expect(await page(free, { country: ["NO", "FI"] })).toContain("cannot be narrowed like that"); expect(await list(free, "browser", "&country=NO&country=FI")).toBe(404); expect(norway).toContain("Remove this filter"); expect(norway).not.toContain("Add this to the filter");
    // Never the numbers without their filters.
    for (const query of [{ "country.not": "NO" }, { "account:plan": "pro" }, { service: "Google" }, { segment: "1" }, { "account:tier": "x" }, { visits: "1" }] as Record<string, string>[]) { expect(await page(free, query), JSON.stringify(query)).toContain("cannot be narrowed like that"); expect(await list(free, "browser", `&${new URLSearchParams(query)}`)).toBe(404); }
  });

  it("says nothing about money once it is narrowed, however many paid", async () => {
    await come(0, 12, {}); await come(20, 12, {}, 24 * 40); const id = await make({ shows: ["web", "money", "filter"] }), forget = () => { (globalThis as any).__frondsightKept = undefined; };
    const ask = async (filters: object) => { forget(); const it = (await openShare(id)) as Opened, made = await sharedOverview(it, await periodOf(it.site, { range: "30d" }), await sharedCards(it), filters); if (!made.any || made.few) throw new Error("nothing"); return made; };
    for (const [i, amount] of [7013, 7017, 7019, 7027].entries()) await buys(i, amount); for (const i of [20, 21, 22]) { await buys(i, 7); await sql("update frondsight.events set ts = $1 where account_id = $2", [at(24 * 39), `c${i}`]); await sql("update frondsight.accounts set created_at = $1, first_seen_at = $1 where id = $2", [at(24 * 39), `c${i}`]); }
    // Each on a day of its own the chart would name every one of these bills.
    const some = await ask({ country: "NO" }); expect(some).toMatchObject({ unpaid: true, board: { totals: { visitors: 12, signups: 4 }, previousTotals: { visitors: 12 } } }); expect(JSON.stringify(some)).not.toMatch(/revenue|customers|recurring|fresh|repeat|refunds|70(13|17|19|27)|28,?076/);
    expect(String(await see(id, nobody, { range: "30d", country: "NO" }))).toContain("A page with a filter says nothing about money"); expect(JSON.stringify(await list(id, "browser", "&country=NO"))).not.toMatch(/revenue|customers/);
    // All together may be read, as whoever ticked the amounts wanted.
    expect(await ask({})).toMatchObject({ unpaid: false, board: { totals: { revenue: 4321 + 28_076 }, previousTotals: { revenue: 21 } } }); expect(String(await see(id))).not.toContain("says nothing about money");
    // What is in no sum is said without the amount, and only to those who see amounts.
    const plain = await make({ shows: ["web"] }), told = async (link: string, query?: object) => { forget(); return String(await see(link, nobody, { range: "30d", ...query })); }; expect(await told(id)).not.toContain("another currency");
    await insert("events", { site_id: "s1", ts: at(28), name: "payment", source: "server", revenue: 777, currency: "NOK" });
    expect(await told(id)).toContain("The amounts are in EUR. What was paid in another currency is not in them."); expect(await told(id)).not.toMatch(/777|NOK/);
    for (const page of [await told(plain), await told(id, { country: "NO" })]) expect(page).not.toContain("another currency");
    // What is not known is no zero.
    expect(rateOf({ key: "revenue", unit: "money" }, some.board.totals)).toBeNull();
  });

  it("says what buyers have in common only together with amounts, and nothing of one or two of them", async () => {
    await make({ shows: ["web", "buyers"] }); expect((await listShares("s1"))[0].shows).toEqual(["web"]);
    await come(0, 60, { channel: "Organic search", utm_campaign: "spring" }); await come(100, 40, { channel: "Email" }); for (let i = 0; i < 24; i++) await buys(i, 10); await buys(100, 9_999);
    for (let i = 0; i < 5; i++) await insert("events", { site_id: "s1", ts: at(27.5), name: i < 3 ? "saw_demo" : "asked_jo", source: "server", account_id: `c${i}` });
    const id = await make({ shows: ["web", "money", "buyers"] }), forget = () => { (globalThis as any).__frondsightKept = undefined; }, look = async () => { forget(); const shown = String(await see(id, nobody, { view: "buyers", by: "utm_campaign", service: "Google" })); return { shown, words: shown.replace(/<style.*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/&nbsp;|\u00a0/g, " ").replace(/\s+/g, " ") }; }, { shown, words } = await look();
    expect(words).toMatch(/Most money came from Organic search\./); expect(words).toContain("What brought fewer than 30 visitors or 3 customers is left out."); expect(words).toMatch(/saw demo/i);
    expect(words).toContain("Half of them pay"); expect(words).toContain("Without consent everybody is new on the next day"); expect(shown).toMatch(/title="[^"]*: 2[56] payments"/); expect(shown).toMatch(/title="[^"]*: Fewer than 3 payments"/);
    expect(shown).not.toMatch(/9,999|asked.jo|spring|Email|href="\/s1|>c\d+</i);
    // What the two others paid would be the total less this row, so how much it was does not stand there.
    expect(words).toMatch(/Organic search 60 24 40(\.0)?% How|Organic search 60 24 40(\.0)?% What/); expect(words).not.toContain("EUR 240"); expect(words).toContain("An amount is missing where it would tell"); await sql("delete from frondsight.events where account_id = 'c100' and revenue is not null");
    // Neither does it while the only other one is a customer from long ago, who is no new customer in this period.
    await insert("events", { site_id: "s1", ts: at(24 * 90), name: "invoice_paid", source: "server", account_id: "acme", revenue: 4321, currency: "EUR" }); await sql("update frondsight.accounts set created_at = $1, first_seen_at = $1 where id = 'acme'", [at(24 * 90)]);
    const old = (await look()).words; expect(old).toMatch(/New customers 24 /); expect(old).toContain("An amount is missing where it would tell"); expect(old).not.toContain("EUR 240");
    await sql("delete from frondsight.events where account_id = 'acme' and revenue is not null"); const alone = (await look()).words; expect(alone).toMatch(/Organic search 60 24 40(\.0)?% EUR 240 100%/); expect(alone).not.toContain("An amount is missing");
    // Campaigns have a tick of their own, and without the one for buyers there is only the overview.
    expect(String(await see(await make({ shows: ["web", "money", "buyers", "sources"] }), nobody, { view: "buyers", by: "utm_campaign" }))).toContain("spring"); expect(String(await see(await make({ shows: ["web", "money"] }), nobody, { view: "buyers" }))).not.toMatch(/Where they come from|>Buyers</);
  });

  it("is how many are there now and where, without a word about one of them", async () => {
    for (let i = 0; i < 3; i++) { const id = `00000000-0000-4000-9000-${String(90 + i).padStart(12, "0")}`, then = new Date(Date.now() - 60_000); await insert("sessions", { id, site_id: "s1", visitor_id: `n${i}`, account_id: i ? null : "acme", started_at: then, last_at: then, pageviews: 1, entry_path: "/secret", exit_path: "/secret", channel: "Direct", country: i ? "SE" : "JP", referrer_host: "mail.example" }); }
    const plain = await make(), live = await make({ shows: ["live"] }), both = await make({ shows: ["web", "live"] }), said = await now(live);
    expect(said).toMatchObject({ visitors: 3, people: null, events: null, places: expect.arrayContaining([{ country: "SE", name: "Sweden", visitors: 2 }, { country: "JP", name: "Japan", visitors: 1 }]) }); expect(Object.keys(said).sort()).toEqual(["at", "events", "minutes", "people", "places", "visitors"]); expect(JSON.stringify(said)).not.toMatch(/secret|acme|mail|last/);
    expect(await now(plain)).toBe(404); expect(await now(live, "?today=1")).toBe(404); expect(await now(both, "?today=1")).toMatchObject({ visitors: expect.any(Number), results: expect.not.arrayContaining([expect.objectContaining({ key: "revenue" })]) });
    // The one link has nothing but this, and its other addresses are not there.
    const page = String(await see(live)); expect(page).toContain("Acme shop"); expect(page).toContain("Loading who is there now"); expect(page).not.toMatch(/Page views|Overview|Bounce/); expect(await list(live, "country")).toBe(404); expect(String(await see(live, nobody, { view: "overview" }))).not.toContain("Page views");
    expect(String(await see(both))).toMatch(/Overview[^]*Live/); expect(String(await see(both, nobody, { view: "live" }))).toContain("Loading who is there now"); expect(String(await see(plain, nobody, { view: "live" }))).toContain("Page views");
  });

  it("can be changed, and the address stays", async () => {
    const id = await make({ ends: "7" }), change = (more: Partial<Parameters<typeof changeSharing>[2]>, who = ann) => who.run(() => changeSharing("s1", id, { ...FORM, newPassword: false, ends: "same", ...more })), [before] = await listShares("s1");
    expect(await change({ name: "Board", shows: ["live"] })).toEqual({ ok: true }); expect(await listShares("s1")).toMatchObject([{ id, name: "Board", shows: ["live"], ends: before.ends, password: false }]); expect(await now(id)).toMatchObject({ visitors: 0 });
    expect(await change({ password: "correct horse", newPassword: true, ends: "never" })).toEqual({ ok: true }); expect(await listShares("s1")).toMatchObject([{ ends: null, password: true, shows: ["web"] }]); expect(await see(id)).toContain("This page needs a password"); expect(await now(id)).toBe(404); expect(await enter(id, "correct horse")).toBe(`/share/${id}`); expect(await see(id)).toContain("Acme shop");
    // What stands in the field counts only when a new one is wanted. Without one, nobody is asked.
    expect(await change({ password: "something else" })).toEqual({ ok: true }); expect(await see(id)).toContain("Acme shop"); const other = await signedIn(); expect(await see(id, other)).toContain("This page needs a password"); expect(await change({ newPassword: true })).toEqual({ ok: true }); expect(await see(id, other)).toContain("Acme shop");
    // One that has ended works again when it gets another day.
    await sql("update frondsight.shares set expires_at = now() - interval '1 minute'"); expect(await change({})).toEqual({ ok: true }); expect(await see(id)).toBe(404); expect(await change({ ends: "30" })).toEqual({ ok: true }); expect(await see(id)).toContain("Acme shop");
    for (const wrong of [{ name: "" }, { shows: [] }, { ends: "5" }, { password: "short", newPassword: true }]) expect(await change(wrong), JSON.stringify(wrong)).toMatchObject({ ok: false }); expect(await change({ name: "Mine" }, vic)).toMatchObject({ ok: false });
    await makeSite("s2"); expect(await ann.run(() => changeSharing("s2", id, { ...FORM, newPassword: false, ends: "same" }))).toEqual({ ok: false, error: "This link is not there any more." }); expect((await listShares("s1"))[0].name).toBe("Investors");
  });
});

describe("the picture for a chat", () => {
  const picture = async (id: string, who = nobody) => await who.run(() => readPicture(new Request("http://localhost:3000"), { params: Promise.resolve({ id }) })) as Response;
  const about = (id: string) => nobody.run(() => generateMetadata({ params: Promise.resolve({ id }) })) as Promise<{ openGraph?: { images?: { url: string }[] }; twitter?: unknown }>;
  it("is drawn from what the link shows, asks nobody else for anything, and is not there behind a password", async () => {
    const asked = vi.spyOn(globalThis, "fetch"), id = await make({ shows: ["web", "money"] }), shown = await picture(id), bytes = Buffer.from(await shown.arrayBuffer());
    expect(shown.status).toBe(200); expect(shown.headers.get("content-type")).toBe("image/png"); expect([bytes.toString("latin1", 1, 4), bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual(["PNG", 1200, 630]);
    expect((await about(id)).openGraph!.images).toEqual([{ url: `http://localhost:3000/share/${id}/picture.png`, width: 1200, height: 630, alt: "" }]);
    const secret = await make({ password: "correct horse" }); expect((await picture(secret)).status).toBe(404); await enter(secret, "correct horse"); expect((await picture(secret)).status).toBe(404); expect(await about(secret)).toMatchObject({ title: "Acme shop" }); expect(JSON.stringify(await about(secret))).not.toContain("picture");
    // Two sites whose names the font does not know: one is drawn with its domain.
    await makeSite("s3", { name: "\u8336\u8449\u5e97 \ud83c\udf75", hostnames: ["xn--tea.example"] }); const [{ id: other }] = await sql<{ id: string }>("insert into frondsight.shares (id, site_id, name, shows) values ('abcdefghijklmnopqrstuv', 's3', 'x', '{web,live}') returning id"); expect((await picture(other)).status).toBe(200);
    // The drawing program reads its own parts from a text in it. Nothing goes over the network.
    expect(asked.mock.calls.map(([to]) => String(to)).filter(to => !to.startsWith("data:"))).toEqual([]); expect((await picture("a".repeat(22))).status).toBe(404); expect(canDraw("Sm\u00f8rrebr\u00f8d & Caf\u00e9 \u2013 \u0141\u00f3d\u017a 100 %")).toBe(true); for (const none of ["\u8336", "\ud83c\udf75", "\u041f\u0440\u0438\u0432\u0435\u0442", ""]) expect(canDraw(none)).toBe(false);
  });
});
