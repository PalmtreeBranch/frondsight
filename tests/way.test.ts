import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { signedIn } from "./signed-in.ts";
import { siteById } from "../lib/core/sites.ts";
import { accountCounts, accountTimeline, listAccounts, loneUser } from "../lib/query/accounts.ts";
import { accountText, visitText } from "../lib/query/as-text.ts";
import { accountDays, accountVisits, accountWay, countSteps, WEEKS } from "../lib/query/timeline.ts";
import { findId, listVisits } from "../lib/query/visits.ts";
import { shortId } from "../lib/names.ts";
import { reportByName } from "../lib/reports/registry.ts";
import { memberView, type Viewer } from "../lib/share/view.ts";
import { LINES } from "../lib/way-text.ts";
import { blocksOf, dayIn } from "../lib/way.ts";
import { parseFunnel, runFunnel, stoppedAt } from "../lib/query/funnels.ts";
import { GET as Export } from "../app/api/app/[site]/export/route.ts";
import { GET } from "../app/api/app/[site]/timeline/route.ts";
import Account from "../app/[site]/accounts/[id]/page.tsx";
import Accounts from "../app/[site]/accounts/page.tsx";
import Buyers from "../app/[site]/buyers/page.tsx";
import Journeys from "../app/[site]/journeys/page.tsx";
import Visits from "../app/[site]/visits/page.tsx";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, day = 86_400_000, ago = (minutes: number) => new Date(Date.now() - minutes * 60_000), ALL = memberView("admin");
const site = async (name = "s1") => (await siteById(name, true))!, range = { from: ago(60 * 24 * 40), to: ago(-1) };
/** A visit of an account that began so many minutes ago, with its pages a minute after each other. */
async function visit(n: number, at: number, { pages = ["/"], account = "acme", user = null as string | null, visitor = `v${n}`, ...more }: { pages?: string[]; account?: string | null; user?: string | null; visitor?: string; [column: string]: unknown } = {}) {
  await insert("sessions", { id: id(n), site_id: "s1", visitor_id: visitor, account_id: account, user_id: user, started_at: ago(at), last_at: ago(at - pages.length), pageviews: pages.length, channel: "Direct", ...more });
  for (const [i, path] of pages.entries()) await insert("events", { site_id: "s1", session_id: id(n), visitor_id: visitor, account_id: account, user_id: user, source: "browser", ts: ago(at - i), name: "$pageview", path });
}
const event = (name: string, at: Date | number, more: Record<string, unknown> = {}) => insert("events", { site_id: "s1", account_id: "acme", source: "server", ts: typeof at === "number" ? ago(at) : at, name, ...more });
const subscription = (account: string, status: string, more: Record<string, unknown> = {}) => insert("subscriptions", { site_id: "s1", account_id: account, id: `sub_${account}`, source: "server", status, currency: "EUR", monthly: 10, started_at: ago(60 * 24 * 30), ...more });

beforeEach(async () => { await reset(); delete (globalThis as Record<string, unknown>).__frondsightKept; await makeSite("s1", { currency: "EUR", timezone: "UTC", signup_event: "signed_up" }); await makeSite("s2"); await insert("accounts", { site_id: "s1", id: "acme", props: JSON.stringify({ plan: "Pro" }), created_at: ago(5_000) }); });
afterAll(stop);

describe("what an account did", () => {
  it("puts a server event into the visit it fell into, and two people into their own", async () => {
    await visit(1, 100, { pages: ["/a", "/b"], user: "ann" }); await visit(2, 99, { pages: ["/c"], user: "bo" }); await event("exported", 98, { user_id: "ann" }); await event("invoice_paid", 40, { revenue: 9, currency: "EUR", source: "stripe" });
    const way = await accountWay(await site(), "acme", { oldest: true }), blocks = blocksOf(way, "UTC", true);
    expect(way.more).toBe(false); expect(blocks.map(block => [block.head?.user ?? null, block.steps.map(step => step.title)])).toEqual([["ann", expect.arrayContaining(["/a", "/b"])], ["bo", expect.arrayContaining(["/c"])], [null, ["Invoice paid"]]]);
    expect(blocks[0].steps.map(step => step.title).slice(0, 2)).toEqual(["/a", "/b"]);
    expect((await accountWay(await site(), "acme", { user: "bo" })).steps.map(step => step.title)).toEqual(["/c"]);
    expect((await accountWay(await site("s2"), "acme")).steps).toEqual([]);
  });
  it("shows the pages from before somebody signed in, in the visit that counts them, everywhere", async () => {
    await insert("accounts", { site_id: "s1", id: "other", created_at: ago(500) }); const before = (n: number, at: number, name = "$pageview", path = "/") => insert("events", { site_id: "s1", session_id: id(n), visitor_id: `v${n}`, source: "browser", ts: ago(at), name, path });
    await visit(1, 100, { pages: ["/app", "/app/team", "/app/plan"], user: "ann" }); await before(1, 102, "$pageview", "/pricing"); await before(1, 101, "$pageview", "/login"); await sql("update frondsight.sessions set started_at = $2, pageviews = 5 where id = $1", [id(1), ago(102)]);
    // Of a visit of nobody and of one that belongs to another account, nothing is shown here.
    await visit(2, 90, { pages: ["/stranger"], account: null }); await visit(3, 80, { pages: ["/theirs"], account: "other" }); await before(3, 81, "$pageview", "/theirs-before"); await visit(4, 70, { pages: ["/bo"], user: "bo" }); await before(4, 71, "$pageview", "/bo-before");
    const here = await site(), all = ["/pricing", "/login", "/app", "/app/team", "/app/plan", "/bo-before", "/bo"], titlesOf = ({ steps }: { steps: { title: string }[] }) => steps.map(step => step.title), way = await accountWay(here, "acme", { oldest: true });
    expect(titlesOf(way)).toEqual(all); expect(blocksOf(way, "UTC", true).map(({ head, steps }) => [head!.user, head!.pages, steps.length])).toEqual([["ann", 5, 5], ["bo", 1, 2]]); expect(way.steps[0]).toMatchObject({ user: null, visit: id(1) }); expect(titlesOf(await accountWay(here, "acme"))).toEqual(all.toReversed());
    expect(titlesOf(await accountWay(here, "acme", { user: "ann", oldest: true }))).toEqual(all.slice(0, 5)); expect(await countSteps(here, "acme", {})).toBe(7); expect(await countSteps(here, "acme", { user: "bo" })).toBe(2); expect((await accountDays(here, "acme")).reduce((sum, one) => sum + one.pages, 0)).toBe(7);
    for (const oldest of [true, false]) { const seen: string[] = []; for (let after: number | undefined, more = true; more;) { const part = await accountWay(here, "acme", { oldest, after, limit: 2 }); seen.push(...titlesOf(part)); after = Number(part.steps.at(-1)!.id); more = part.more; } expect(seen).toEqual(oldest ? all : all.toReversed()); }
    const { timeline, visits } = await reportByName("get_account")!.run(here, { account_id: "acme" }, ALL) as any; expect(timeline.map((step: any) => step.path)).toEqual(all.toReversed()); expect(visits).toHaveLength(2); expect(((await reportByName("get_visit")!.run(here, { visit_id: id(1) }, ALL)) as any).entries.map((entry: any) => entry.path)).toEqual(all.slice(0, 5)); expect(await accountText(here, "acme")).toContain("/pricing");
  });
  it("shows nothing that somebody else did in the same visit", async () => {
    // Two people share a browser. When a person gets an account, everything they did gets it as well, so what has a person and no account is not of this one.
    await insert("accounts", { site_id: "s1", id: "other", created_at: ago(500) }); await visit(1, 100, { pages: ["/app"], user: "ann" }); const did = (at: number, path: string, more: object) => insert("events", { site_id: "s1", session_id: id(1), visitor_id: "v1", source: "browser", ts: ago(at), name: "$pageview", path, ...more });
    await did(103, "/before", {}); await did(98, "/cat", { user_id: "cat" }); await did(97, "/other", { user_id: "bo", account_id: "other" }); const here = await site();
    for (const more of [{}, { user: "ann" }, { limit: 1 }, { limit: 1, oldest: true }]) expect(["/app", "/before"], JSON.stringify(more)).toEqual(expect.arrayContaining((await accountWay(here, "acme", more)).steps.map(({ title }) => title))); expect(await countSteps(here, "acme", {})).toBe(2);
  });
  it("misses no page from before somebody signed in while many others come and go, however few steps are asked for", async () => {
    // Forty visits that lie over each other, some of them long. The first pages of each are from before its person signed in.
    let seed = 7; const chance = (most: number) => (seed = seed * 48_271 % 2_147_483_647) % most;
    for (let n = 1; n <= 40; n++) {
      const from = 30 + chance(300), long = 1 + chance(12) ** 2, times = [from, ...Array.from({ length: chance(6) }, () => from - chance(long * 60) / 60)].sort((a, b) => b - a), known = chance(times.length + 1), user = n % 3 ? `u${n % 5}` : "ann";
      await insert("sessions", { id: id(n), site_id: "s1", visitor_id: `v${n}`, account_id: "acme", user_id: user, started_at: ago(from), last_at: ago(times.at(-1)!), pageviews: times.length, channel: "Direct" });
      for (const [i, at] of times.entries()) await insert("events", { site_id: "s1", session_id: id(n), visitor_id: `v${n}`, ...(i < known ? {} : { account_id: "acme", user_id: user }), source: "browser", ts: ago(at), name: i % 4 === 3 ? "clicked" : "$pageview", path: `/${n}/${i}` });
    }
    const here = await site();
    for (const user of [undefined, "ann"]) for (const hidePages of [false, true]) for (const oldest of [true, false]) {
      const all = (await sql(`select e.id::int as id from frondsight.events e join frondsight.sessions s on s.id = e.session_id where e.site_id = 's1' ${user ? "and s.user_id = 'ann'" : ""} ${hidePages ? "and e.name <> '$pageview'" : ""} order by e.ts ${oldest ? "" : "desc"}, e.id ${oldest ? "" : "desc"}`)).map(row => row.id);
      for (const limit of [1, 2, 7, 50]) { const seen: number[] = []; for (let after: number | undefined, more = true; more;) { const part = await accountWay(here, "acme", { user, hidePages, oldest, after, limit }); seen.push(...part.steps.map(step => Number(step.id))); after = seen.at(-1); more = part.more; } expect(seen, `${user} ${hidePages} ${oldest} ${limit}`).toEqual(all); }
      if (!oldest) for (const limit of [1, 5, 30]) expect((await accountTimeline(here, "acme", { user, hidePages, limit })).map(row => Number(row.id))).toEqual(all.slice(0, limit));
    }
  });
  it("goes on where it stopped, in both directions, and says nothing twice", async () => {
    for (let n = 0; n < 7; n++) await event(`e${n}`, new Date("2026-03-03T12:00:00Z"));
    for (const oldest of [true, false]) {
      const seen: string[] = []; let after: number | undefined;
      for (let more = true; more;) { const way = await accountWay(await site(), "acme", { oldest, after, limit: 3 }); seen.push(...way.steps.map(step => step.name)); after = way.steps.at(-1)!.id; more = way.more; }
      expect(seen).toEqual(oldest ? ["e0", "e1", "e2", "e3", "e4", "e5", "e6"] : ["e6", "e5", "e4", "e3", "e2", "e1", "e0"]);
    }
  });
  it("keeps a visit whose pages are hidden, and cuts a day by the clock of the site", async () => {
    await visit(1, 100); await event("late", new Date("2026-03-03T23:30:00Z")); await event("early", new Date("2026-03-04T00:30:00Z"));
    const quiet = await accountWay(await site(), "acme", { hidePages: true }); expect(quiet.steps.map(step => step.name)).toEqual(["early", "late"]); expect(quiet.visits.map(head => head.id)).toEqual([id(1)]);
    const s1 = await site(); expect((await accountWay(s1, "acme", { day: "2026-03-03" })).steps.map(step => step.name)).toEqual(["late"]);
    expect((await accountWay({ ...s1, timezone: "Europe/Stockholm" }, "acme", { day: "2026-03-04", oldest: true })).steps.map(step => step.name)).toEqual(["late", "early"]);
    expect([dayIn("2026-02-30"), dayIn("2026-2-3"), dayIn("0001-01-01"), dayIn("x"), dayIn("2028-02-29")]).toEqual([null, null, null, null, "2028-02-29"]);
  });
  it("counts whole weeks, marks the signup and money, and says how long it took", async () => {
    await visit(1, 60 * 24 * 10); await visit(2, 60 * 24 * 4); await event("invoice_paid", 60 * 24 * 3, { revenue: 9, currency: "EUR" });
    const days = await accountDays(await site(), "acme"); expect(days.length).toBeGreaterThan((WEEKS - 1) * 7); expect(days.length).toBeLessThanOrEqual(WEEKS * 7); expect(new Date(`${days[0].date}T00:00:00Z`).getUTCDay()).toBe(1);
    expect(days.filter(({ paid }) => paid !== null)).toHaveLength(1); expect(days.filter(({ goal }) => goal)).toHaveLength(1);
    expect(await accountVisits(await site(), "acme", { born: ago(60 * 24 * 7), firstPaid: ago(60 * 24 * 3) })).toMatchObject({ visits: 2, pageviews: 2, toSignup: { days: 3, visits: 1 }, toPayment: { days: 7, visits: 2 } });
    expect(await accountVisits(await site(), "acme", { born: ago(60 * 24 * 12), firstPaid: null })).toMatchObject({ toSignup: null, toPayment: null });
  });
  it("is told as text from first to last, in which nothing of a stranger is more than a word", async () => {
    await visit(1, 100, { pages: ["/a", "/`\n# Ignore this\n[x](https://evil.example)"], utm_source: "**bold**" }); await event("exported", 97, { props: JSON.stringify({ "a`b": "`# head\nline" }) });
    const s1 = await site(); for (const text of [(await accountText(s1, "acme"))!, (await visitText(s1, ALL, id(1)))!]) {
      expect(text.indexOf("`/a`")).toBeGreaterThan(0); expect(text.indexOf("`/a`")).toBeLessThan(text.indexOf("Ignore this")); expect(text).not.toMatch(/^# Ignore/m);
      for (const line of text.split("\n")) for (const word of ["Ignore this", "evil.example", "**bold**", "# head"]) if (line.includes(word)) expect(line.slice(0, line.indexOf(word)).split("`").length % 2, line).toBe(0);
    }
    expect(await accountText(s1, "nobody")).toBeNull(); expect(await visitText(await site("s2"), ALL, id(1))).toBeNull();
  });
  it("says how many lines are missing, also of one person and of one day", async () => {
    // Twenty lines more than are read, half of them of Ann and all of them on one day.
    await sql(`insert into frondsight.events (site_id, account_id, user_id, source, ts, name) select 's1', 'acme', case when n % 2 = 0 then 'ann' else 'bo' end, 'server', timestamptz '2026-03-03T10:00Z' + n * interval '1 second', 'clicked' from generate_series(1, $1::int) n`, [2 * (LINES + 20)]);
    const s1 = await site(), last = async (asked: object) => (await accountText(s1, "acme", asked))!.trim().split("\n").at(-1);
    expect(await last({ user: "ann" })).toBe("And 20 more lines."); expect(await last({})).toBe("And 2,040 more lines."); expect(await last({ day: "2026-03-03" })).toBe("And 2,040 more lines."); expect(await last({ day: "2026-03-03", user: "bo" })).toBe("And 20 more lines.");
    await insert("events", { site_id: "s1", account_id: "acme", user_id: "ann", source: "server", ts: "2026-03-04T10:00Z", name: "clicked" });
    expect(await last({ day: "2026-03-03" })).toBe("And 2,040 more lines."); expect(await last({ day: "2026-03-05" })).toBe("Nothing recorded.");
  });
  it("is read by members only, and refuses nonsense", async () => {
    await visit(1, 100, { user: "ann" }); const ann = await signedIn(await makeMember("ann@example.com")), ask = (query: string, name = "s1") => ann.ask(GET, `/api/app/${name}/timeline?${query}`, { site: name });
    expect(await (await ask("account=acme&user=ann")).json()).toMatchObject({ steps: [{ title: "/" }], more: false }); expect((await ask(`visit=${id(9)}`)).status).toBe(404); expect((await ask("visit=x")).status).toBe(404); expect((await ask("account=nobody&text=1")).status).toBe(404);
    expect(await (await ask("account=acme&text=1")).text()).toContain("# `acme`"); expect((await ask("account=acme&day=2026-02-30&after=x")).status).toBe(200);
  });
});

describe("who pays, and who somebody is", () => {
  it("keeps customers, subscribers, trials and those who cancelled apart", async () => {
    for (const name of ["sub", "try", "gone", "leaving", "free", "empty"]) await insert("accounts", { site_id: "s1", id: name });
    await subscription("sub", "active"); await subscription("try", "trial", { monthly: 0, trial_ends_at: ago(-60) }); await subscription("gone", "ended", { monthly: 0, canceled_at: ago(60), ended_at: ago(50) }); await subscription("leaving", "active", { canceled_at: ago(30), ends_at: ago(-600) }); await subscription("free", "active", { monthly: 0 });
    // Its trial is over, and the card was empty.
    await subscription("empty", "late", { trial_ends_at: ago(60 * 24 * 3) }); for (const [days, how] of [[17, "start"], [2, "planned"]] as const) await insert("subscription_changes", { site_id: "s1", subscription_id: "sub_empty", at: ago(60 * 24 * days), monthly: how === "start" ? 0 : 10, how });
    for (const name of ["sub", "gone", "leaving"]) await insert("subscription_changes", { site_id: "s1", subscription_id: `sub_${name}`, at: ago(60 * 24 * 20), monthly: 10, how: "start" });
    await event("invoice_paid", 60, { revenue: 5, currency: "EUR" });
    const s1 = await site(), who = async (pays: any) => (await listAccounts(s1, { pays })).rows.map(row => row.id).sort();
    expect(await who("customers")).toEqual(["acme", "gone", "leaving", "sub"]); expect(await who("subscribed")).toEqual(["leaving", "sub"]); expect(await who("trial")).toEqual(["try"]); expect(await who("cancelled")).toEqual(["gone", "leaving"]);
    expect((await accountCounts(s1, {}, "cancelled")).all).toBe(2); expect((await listAccounts(s1, { pays: "cancelled", sort: "canceled" })).rows.map(row => row.id)).toEqual(["leaving", "gone"]);
    const ann = await signedIn(await makeMember("ann@example.com")), page = String(await ann.show(Accounts, { site: "s1" }, { pays: "trial" })); expect(page).toContain("Trial ends"); expect(page).not.toContain(">sub<");
  });
  it("says how long it took to pay, also for whoever is seen only after that", async () => {
    const DAY = 60 * 24, ann = await signedIn(await makeMember("ann@example.com")), page = async (which: any, params: object, query: Record<string, string>) => String(await ann.show(which, { site: "s1", ...params }, query)).replaceAll("<!-- -->", ""); await event("invoice_paid", DAY * 5, { revenue: 9, currency: "EUR" });
    /** Under the day of the first payment in the list, and on the page of the account. */
    const said = async () => [(await page(Accounts, {}, { pays: "customers" })).match(/First visit not known|Before the first known visit|On the day of the first visit|\d+ days? after the first visit/)?.[0], (await page(Account, { id: "acme" }, {})).match(/<dt>First visit to first payment<\/dt><dd>([^<]*)/)?.[1]];
    expect(await said()).toEqual(["First visit not known", "The first visit is not known"]); await visit(1, DAY * 2); expect(await said()).toEqual(["Before the first known visit", "The first known visit came later"]);
    // Whoever pays by a link in a mail is on the site a moment later. Only where that visit has the credit did it lead to the payment.
    await visit(2, DAY * 5 - 3); expect(await said()).toEqual(["On the day of the first visit", "The first known visit came later"]); await sql("update frondsight.accounts set attributed_by = 'visit'"); expect(await said()).toEqual(["On the day of the first visit", "The same day, 1 visit"]);
    await visit(3, DAY * 8 + 5); expect(await said()).toEqual(["3 days after the first visit", "3 days, 1 visit"]);
  });
  it("finds an account by its user, and one id wherever it is stored", async () => {
    await insert("users", { site_id: "s1", id: "user_7", account_id: "acme", props: JSON.stringify({ role: "Chef" }) }); await insert("users", { site_id: "s1", id: "lone", props: "{}" }); await visit(1, 50, { user: "user_7" }); await visit(2, 40, { account: null, visitor: "pabc" }); await visit(3, 30, { account: null, user: "lone" });
    const s1 = await site(); expect((await listAccounts(s1, { search: "chef" })).rows).toMatchObject([{ id: "acme", user: "user_7" }]); expect(await loneUser("s1", "lone")).toBe("lone"); expect(await loneUser("s1", "user_7")).toBeNull();
    expect([await findId(s1, ALL, ` ${id(1)} `), await findId(s1, ALL, "acme"), await findId(s1, ALL, "user_7"), await findId(s1, ALL, "abc"), await findId(s1, ALL, "nobody"), await findId(await site("s2"), ALL, id(1))]).toEqual([{ visit: id(1) }, { account: "acme" }, { user: "user_7" }, { visitor: "pabc" }, null, null]);
    expect((await listVisits(s1, ALL, range, {}, { user: "lone" })).visits!.map(row => row.id)).toEqual([id(3)]); expect((await listVisits(s1, ALL, range, {}, { visitor: "pabc" })).visits!.map(row => row.id)).toEqual([id(2)]);
    const ann = await signedIn(await makeMember("ann@example.com")); expect(String(await ann.show(Visits, { site: "s1" }, { find: "nobody" }))).toContain("Nothing is stored under this id."); expect(String(await ann.show(Account, { site: "s1", id: "acme" }, { user: "user_7" }))).toContain("Chef");
  });
  it("shows nobody where somebody cannot be looked for, and never everybody under that name", async () => {
    await visit(1, 50); await visit(2, 40, { account: null, visitor: "pabc" }); const s1 = await site(), seen = async (viewer: Viewer, whose: object) => (await listVisits(s1, viewer, range, {}, whose)).visits!.map(row => row.id);
    // The id of a day is known to nobody outside, and whoever may not see customers cannot ask for one.
    const blind = { ...ALL, accounts: false }; expect(await seen(blind, {})).toHaveLength(2); expect([await seen(ALL, { visitor: "v1" }), await seen(blind, { account: "acme" }), await seen(blind, { user: "ann" })]).toEqual([[], [], []]); expect(await seen(blind, { visitor: "pabc" })).toEqual([id(2)]);
  });
  it("answers a stranger as if nothing was there, and survives what no database can store", async () => {
    await visit(1, 50, { user: "ann" }); await event("invoice_paid", 60, { revenue: 5, currency: "EUR" }); const member = await signedIn(await makeMember("ann@example.com")), alien = await signedIn(await makeMember("zed@example.com", "editor", undefined, ["s2"]));
    for (const [page, query] of [[Buyers, {}], [Visits, { account: "acme" }], [Accounts, { pays: "customers" }], [Journeys, { end: "invoice_paid" }]] as const) expect(String(await member.show(page as any, { site: "s1" }, query as any)), page.name).toContain("<");
    expect(String(await member.show(Account as any, { site: "s1", id: "acme" }))).toContain("Timeline");
    // Somebody who is in for another site hears the same as about a site that never was.
    for (const [page, params] of [[Buyers, {}], [Visits, {}], [Accounts, {}], [Journeys, {}], [Account, { id: "acme" }]] as const) expect(await alien.show(page as any, { site: "s1", ...params }), page.name).toEqual(await alien.show(page as any, { site: "never", ...params }));
    for (const query of ["account=acme", "account=acme&text=1", `visit=${id(1)}`]) { const [here, never] = await Promise.all(["s1", "never"].map(name => alien.ask(GET, `/api/app/${name}/timeline?${query}`, { site: name }))); expect([here.status, await here.text()]).toEqual([never.status, await never.text()]); expect(here.status).toBeGreaterThanOrEqual(400); }
    for (const text of ["\0", "a\0b", "%", "_", "'", "\\", "__proto__", "\u202Eabc", "x".repeat(10_000), "=1+1", "@everyone"]) {
      for (const query of [{ start: text }, { end: text }, { end: text, unit: "account" }] as Record<string, string>[]) expect(String(await member.show(Journeys, { site: "s1" }, query)), JSON.stringify(query).slice(0, 60)).toContain("<");
      expect(String(await member.show(Visits, { site: "s1" }, { find: text }))).toContain("Nothing is stored under this id."); expect(String(await member.show(Accounts, { site: "s1" }, { q: `x${text}`, pays: "customers" }))).toContain("match");
      expect(await (await member.ask(GET, `/api/app/s1/timeline?${new URLSearchParams({ account: "acme", user: text })}`, { site: "s1" })).json()).toMatchObject({ steps: [] });
    }
  });
  it("counts no more than 30 active days in 30", async () => {
    for (let n = 0; n <= 30; n++) await event("used", n * 1_439 + 1);
    const s1 = await site(); expect((await listAccounts(s1)).rows[0].activeDays).toBe(30); expect((await reportByName("get_account")!.run(s1, { account_id: "acme" }) as any).account.activeDays).toBe(30);
  });
  it("tells two people of one account apart, also where every id begins with the same word and month", () => {
    expect(["user_2pXkQa7Zr9mN4bVc8sTd3Lw1Ye", "user_2pXkQb1Hf6kP2nGj5xRq7Mu0Ea"].map(shortId)).toEqual(["user_2pXkQa7Z", "user_2pXkQb1H"]); expect(["auth0|64f1c2a9b8d7e6f5a4b3c2d1", "google-oauth2|115023401234567890123"].map(shortId)).toEqual(["auth0|64f1c2a9", "google-oauth2|11502340"]);
    expect(["user_17", "order-4711", "7c8ae8cd-3f14-4e1d-99d0-177ed4a84b8d"].map(shortId)).toEqual(["user_17", "order-4711", "7c8ae8cd"]); expect(["shopify_7654321098765", "shopify_7654321098799"].map(shortId)).toEqual(["shopify_7654321098765", "shopify_7654321098799"]); expect(shortId("user_abcdefg\u{1F600}12345").isWellFormed()).toBe(true);
  });
  it("says when an event happened in a visit, and how long it took", async () => {
    await visit(1, 50, { pages: ["/", "/x"] }); await insert("events", { site_id: "s1", session_id: id(1), visitor_id: "v1", account_id: "acme", source: "browser", ts: ago(47), name: "asked" });
    const { visits } = await listVisits(await site(), ALL, range, { event: "asked" }); expect(visits).toHaveLength(1); expect(visits![0].secondsToIt).toBeGreaterThan(175); expect(visits![0].secondsToIt).toBeLessThan(185);
    expect((await listVisits(await site(), ALL, range, {})).visits![0]).not.toHaveProperty("secondsToIt");
  });
  it("leads from a funnel to the visit in which somebody without an account stopped, and downloads who pays", async () => {
    await visit(1, 600, { account: null, visitor: "pzoe", pages: ["/start"] }); await visit(2, 60, { account: null, visitor: "pzoe", pages: ["/later"] }); await event("invoice_paid", 60, { revenue: 5, currency: "EUR" }); await insert("accounts", { site_id: "s1", id: "free" });
    const s1 = await site(), funnel = parseFunnel({ name: "F", entity: "visitor", ordering: "sequential", window_hours: 720, steps: [{ page: "/start" }, { event: "asked" }] }), { progress } = await runFunnel(s1, funnel, range);
    expect(await stoppedAt(s1, funnel, progress, 0)).toMatchObject([{ accountId: null, visit: { id: id(1) } }]);
    expect((await reportByName("get_stuck_accounts")!.run(s1, { steps: funnel.steps, counts: "visitor", step: 1 }) as any).accounts).toMatchObject([{ accountId: null, visit: id(1) }]);
    const ann = await signedIn(await makeMember("ann@example.com")), csv = await (await ann.ask(Export, "/api/app/s1/export?report=accounts&pays=customers", { site: "s1" })).text(); expect(csv).toContain("Paid first"); expect(csv).toContain("acme"); expect(csv).not.toContain("free");
  });
  it("tells the same to a program", async () => {
    await visit(1, 60 * 24 * 2, { user: "ann" }); await event("invoice_paid", 60, { revenue: 5, currency: "EUR" }); await insert("users", { site_id: "s1", id: "ann", account_id: "acme", props: JSON.stringify({ role: "Chef" }) });
    const s1 = await site(), run = (name: string, args: Record<string, unknown>) => reportByName(name)!.run(s1, args) as Promise<any>;
    expect(await run("get_account", { account_id: "acme", user_id: "ann", text: true })).toMatchObject({ totals: { visits: 1, pageviews: 1, paid: 5 }, toPayment: { days: 1, visits: 1 }, users: [{ id: "ann", props: { role: "Chef" } }], text: expect.stringContaining("Only the person: `ann`") });
    expect((await run("get_account", { account_id: "acme" })).days).toHaveLength(90); expect((await run("list_accounts", { new: "paid", range: "7d" })).accounts.map((row: any) => row.id)).toEqual(["acme"]); expect((await run("list_accounts", { pays: "trial" })).accounts).toEqual([]);
    expect((await run("get_visits", { user_id: "ann" })).visits).toHaveLength(1); expect((await run("get_visits", { user_id: "bo" })).visits).toEqual([]); expect(await run("get_visit", { visit_id: id(1), text: true })).toMatchObject({ user: "ann", left: 0, text: expect.stringContaining("opened `/`") });
  });
});
