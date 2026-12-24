import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { threeVisitors } from "./three.ts";
import Accounts from "../app/[site]/accounts/page.tsx";
import OneEvent from "../app/[site]/events/[name]/page.tsx";
import Events from "../app/[site]/events/page.tsx";
import OneFunnel from "../app/[site]/funnels/[id]/page.tsx";
import Journeys from "../app/[site]/journeys/page.tsx";
import Leads from "../app/[site]/leads/page.tsx";
import Overview from "../app/[site]/page.tsx";
import Retention from "../app/[site]/retention/page.tsx";
import Revenue from "../app/[site]/revenue/page.tsx";
import Sources from "../app/[site]/sources/page.tsx";
import Visits from "../app/[site]/visits/page.tsx";
import { GET as LIST } from "../app/api/app/[site]/breakdown/route.ts";
import { GET as TABLE } from "../app/api/app/[site]/export/route.ts";
import { applied, asTyped } from "../components/app/filter-editor.tsx";
import { SeenBefore } from "../components/app/seen-before.tsx";
import { changed } from "../components/app/use-query.ts";
import { siteById } from "../lib/core/sites.ts";
import { filterWords, loose } from "../lib/labels.ts";
import { silentWords } from "../lib/query/accounts.ts";
import { readFilters, testsOf, type FilterKey, type FilterTest } from "../lib/query/filters.ts";
import { resolveRange } from "../lib/query/range.ts";
import { breakdown, webOverview } from "../lib/query/web.ts";
import { addSegment } from "../lib/segments.ts";
import { keyView, memberView, shareView, type Viewer } from "../lib/share/view.ts";

/** What somebody reads and downloads when a report is narrowed. That the numbers are right is held against a plain count in `filters-pages.test.ts`. */
let me: Browser, funnel: string;
type Query = Record<string, string | string[]>;
const plain = (html: string) => html.replace(/<(script|style|template)[\s\S]*?<\/\1>/g, "").replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replaceAll("&amp;", "&").replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replace(/\s+/g, " ");
const shows = async (page: any, query: Query, more: Record<string, string> = {}) => { const html: string = await me.show(page, { site: "s1", ...more }, query); return { html, text: plain(html) }; };
const KIRUNA = { city: "SE:Norrbotten:Kiruna" }, FEW = "Too few people live there to list anybody one by one. Choose the country, or a larger place.", OUT = "Nobody is listed one by one while a region or a city is left out or searched. Choose the one you mean instead.";

beforeAll(async () => {
  await reset(); await threeVisitors(); me = await signedIn(await makeMember());
  await insert("funnels", { site_id: "s1", name: "Start", steps: JSON.stringify([{ event: "looked" }, { event: "report_made" }]) }); funnel = (await sql<{ id: string }>("select id from frondsight.funnels"))[0].id;
});
afterAll(stop);

describe("a page where nothing fits", () => {
  it("names the filter in the way, and takes it away with one press", async () => {
    const one = await shows(Overview, { country: "NO", range: "30d" }); expect(one.text).toContain("Nobody in this period fits “Country is Norway”. Without it there are 3 visitors. Take it away"); expect(one.html).toContain('href="/s1?range=30d"');
    const two = await shows(Sources, { country: "NO", channel: "Email", by: "referrer" }); expect(two.text).toContain("Nobody in this period fits all of this. Without “Country is Norway” it is 3 visitors."); expect(two.html).toContain('href="/s1/sources?channel=Email&amp;by=referrer&amp;range=30d"');
    const none = await shows(Visits, { country: "NO", device: "Tablet", p: "3" }); expect(none.text).toContain("Nobody in this period fits all of this, whichever filter is taken away. A longer period may have more. Clear filters"); expect(none.html).toContain('href="/s1/visits?range=30d"');
  });
  it("counts what the page is made of", async () => {
    expect((await shows(Accounts, { "account:plan": "Gold" })).text).toContain("No company fits “Company: plan is Gold”. Without it there are 3 companies.");
    expect((await shows(Events, { channel: "Podcast" })).text).toContain("Nothing that happened in this period fits “Channel is Podcast”. Without it there are 7 events."); expect((await shows(OneEvent, { channel: "Podcast" }, { name: "looked" })).text).toContain("Without it there are 4 events.");
  });
  it("does not blame a filter when somebody fits and only did nothing of this kind", async () => {
    expect((await shows(Leads, { city: "Stockholm" })).text).toContain("No leads in this period. 1 visitor fits your filters.");
  });
  it("does not blame a filter either when there is nothing at all", async () => {
    const early = { from: "2020-01-01", to: "2020-01-31", country: "SE" };
    for (const page of [Overview, Sources, Visits, Journeys, Leads]) expect((await shows(page, early)).text).toMatch(/Nobody came in this period, with or without filters\. Choose a longer one to see more\./);
    expect((await shows(Events, early)).text).toContain("Nothing happened in this period, with or without filters."); expect((await shows(OneEvent, early, { name: "looked" })).text).toContain("It did not happen in this period, with or without filters.");
  });
  it("suggests a longer period only where there is one", async () => {
    expect((await shows(Visits, { country: "NO", device: "Tablet", range: "all" })).text).toContain("Nobody fits all of this, whichever filter is taken away. Clear filters"); expect((await shows(Overview, { country: "NO", range: "all" })).text).toContain("Nobody fits “Country is Norway”. Without it there are 3 visitors.");
    await makeSite("s2"); const said = async (page: any, query: Query = {}) => (await shows(page, { ...query, range: "all" }, { site: "s2" })).text;
    for (const page of [Visits, Journeys]) expect(await said(page, { country: "SE" })).toContain("Nobody has come yet, with or without filters. Clear filters"); expect(await said(Events, { country: "SE" })).toContain("Nothing has happened yet, with or without filters. Clear filters");
    expect(await said(Visits)).toContain("No visits yet"); expect(await said(Journeys)).toContain("No journeys yet"); expect(await said(Events)).toContain("No events yet"); for (const page of [Visits, Journeys, Events]) for (const query of [{}, { country: "SE" }] as Query[]) expect(await said(page, query)).not.toMatch(/longer/);
  });
  it("says that nobody knows, instead of a zero", async () => {
    expect((await shows(Accounts, { browser: "Chrome" })).text).toContain("Nobody knows the browser for any of these companies, so none can be shown here. Without “Browser is Chrome” it is 3 companies.");
    expect((await shows(Accounts, { country: "SE" })).text).toContain("For 2 of 3 companies nobody knows the country, so they are left out."); expect((await shows(Overview, { browser: "Chrome" })).text).toContain("Nobody knows the browser for any company, so how many are active or pay cannot be told.");
    for (const page of [Retention, Journeys]) expect((await shows(page, { browser: "Chrome", unit: "account", show: "events" })).text).toContain("Nobody knows the browser for any of these companies");
    expect((await shows(Revenue, { country: "SE" })).text).toContain("SEK 40 more came without a recorded visit. Nobody knows whether that fits your filters, so it is left out."); expect((await shows(Revenue, {})).text).not.toContain("without a recorded visit. Nobody");
  });
  it("tells of an event that belongs to no visit, and leads to everybody who did it", async () => {
    const { html, text } = await shows(Visits, { event: "report_made", reached: "signed_up" }); expect(text).toContain("Report made comes from your server, so it belongs to no visit. Show everybody who ever did it"); expect(html).toContain('href="/s1/visits?range=30d&amp;reached=signed_up&amp;reached=report_made"');
    expect((await shows(Events, { event: "report_made" })).text).toContain("Report made comes from your server, so it belongs to no visit.");
  });
});

describe("a place where few people live", () => {
  it("is told in sums, and nobody from there one by one", async () => {
    for (const [page, more] of [[Visits], [Leads], [Revenue], [OneEvent, { name: "looked" }], [OneFunnel, { id: funnel }]] as [any, Record<string, string>?][]) { const { html, text } = await shows(page, KIRUNA, { ...more }); expect(text).toContain("Too few people live there"); expect(html).not.toMatch(/accounts\/a[123]\b/); }
    for (const [page, query] of [[Accounts, { "region.not": "SE:Stockholm" }], [Accounts, { "region.has": "norr" }], [Revenue, { view: "recurring", "region.not": "SE:Stockholm" }]] as [any, Query][]) { const { html, text } = await shows(page, query); expect(text).toContain(OUT); expect(html).not.toMatch(/accounts\/a[123]\b/); }
    expect((await shows(Accounts, { country: "SE" })).html).toMatch(/accounts\/a1\b/);
  });
  it("neither in a download, which goes by the same filters as its page", async () => {
    const table = async (report: string, query: Query, more = "") => { const search = new URLSearchParams(more); search.set("report", report); search.set("range", "30d"); for (const [name, value] of Object.entries(query)) for (const one of [value].flat()) search.append(name, one); const answer = await me.ask(TABLE, `/api/app/s1/export?${search}`, { site: "s1" }), text = await answer.text(); return answer.status === 200 ? text.replace(/^\uFEFF/, "").trim().split(/\r?\n/).slice(1) : [answer.status, JSON.parse(text).error]; };
    for (const [report, more] of [["lead_list"], ["accounts"], ["changes"], ["event_accounts", "name=looked"], ["stopped", `id=${funnel}&step=1`]] as [string, string?][]) {
      // An account keeps no city, so its tables leave that filter out as their page does.
      if (!["accounts", "changes"].includes(report)) expect(await table(report, KIRUNA, more), report).toEqual([403, FEW]);
      expect(await table(report, { "region.not": "SE:Stockholm" }, more), report).toEqual([403, OUT]); expect(await table(report, { country: "SE" }, more), report).toHaveLength(1);
    }
    expect((await table("sources", KIRUNA)).join()).toMatch(/^Email,1,1,/); expect(await table("leads", { country: "NO" })).toEqual([]); expect((await table("breakdown", { country: "SE" }, "by=device")).join()).toMatch(/^Mobile,2,/);
    expect((await table("accounts", { "account:plan": ["Pro", "Free"] })).map(line => String(line).split(",")[0]).sort()).toEqual(["a1", "a2"]); expect(await table("event", { country: "SE" }, "name=looked&by=device")).toEqual(["Mobile,2,1"]);
  });
});

describe("a list to choose from", () => {
  const list = async (query: string) => ((await (await me.ask(LIST, `/api/app/s1/breakdown?range=30d&${query}`, { site: "s1" })).json()) as { value: string; visitors: number; brought?: { leads: number } }[]).map(row => [row.value, row.visitors, ...(row.brought ? [row.brought.leads] : [])]);
  it("keeps what is chosen and what else there is, each with its own numbers", async () => {
    expect(await list("by=country&country=SE")).toEqual([["SE", 2]]); expect(await list("by=country&country=SE&choose=1")).toEqual([["SE", 2], ["(none)", 1]]);
    // What is chosen is there although others had more visitors.
    expect(await list("by=country&country=(none)&choose=1&limit=1")).toEqual([["SE", 2], ["(none)", 1]]); expect(await list("by=country&country=SE&country=NO&choose=1")).toEqual([["SE", 2], ["(none)", 1]]);
    // What is left out is no choice of this list, and the filters of other fields count. Last stands who paid without a visit that anybody knows of.
    expect(await list("by=country&country.not=SE&choose=1")).toEqual([["(none)", 1]]); expect(await list("by=country&country=SE&reached=paid&choose=1")).toEqual([["SE", 1]]); expect(await list("by=country&country=SE&choose=1&results=1")).toEqual([["SE", 2, 1], ["(none)", 1, 0], ["(unknown)", 0, 0]]);
  });
});

describe("an address that names two segments", () => {
  it("goes by the first of them, on the page, in its lists and in its links", async () => {
    const site = (await siteById("s1"))!, [phones, north] = [await addSegment(site, { accounts: true, member: null }, { name: "Nobody", filters: { device: "Tablet" } }), await addSegment(site, { accounts: true, member: null }, { name: "North", filters: { country: "SE" } })];
    const { html, text } = await shows(Sources, { range: "30d", segment: [phones.id, north.id] }); expect(text).toContain("Nobody in this period fits the segment “Nobody”."); expect(html).not.toContain(`segment=${north.id}`);
    expect(await (await me.ask(LIST, `/api/app/s1/breakdown?range=30d&by=country&segment=${phones.id}&segment=${north.id}`, { site: "s1" })).json()).toEqual([]);
    await sql("delete from frondsight.segments");
  });
});

it("says that a segment is gone, shows everybody, and names it in none of its links", async () => {
  const gone = "00000000-0000-4000-8000-000000000001", { html, text } = await shows(Sources, { range: "30d", country: "SE", segment: gone }), all = await shows(Sources, { range: "30d", country: "SE" });
  expect(text).toContain("This segment was deleted. Your other filters still count."); expect(text.replace(/This segment was deleted\.[^.]*\. ?/, "")).toBe(all.text); expect(html).not.toContain(gone);
});

describe("a filter in words", () => {
  it("is a sentence, whatever is compared", () => {
    const words = (query: Record<string, string[]>, whole = false) => testsOf(readFilters(query, { accounts: true })).map(item => Object.values(filterWords(item, "company", undefined, whole)).join(" "));
    expect(words({ country: ["SE", "NO"], "channel.not": ["(none)"], "page.has": ["/blog"], "utm_campaign.hasnt": ["spring"], reached: ["paid"], "reached.not": ["demo_booked"], "visits.least": ["2"], "account:plan": ["Pro"], city: ["US:Illinois:Springfield"] })).toEqual([
      "Channel is not Unknown channel", "Campaign does not contain spring", "Country is Sweden or Norway", "City is Springfield, Illinois, United States", "Page seen contains /blog", "Reached Paid", "Never reached Demo booked", "Number of visits is at least 2", "Company: plan is Pro"]);
    const many = { country: ["SE", "NO", "DK", "FI", "DE"] }; expect(words(many)).toEqual(["Country is Sweden, Norway or 3 others"]); expect(words(many, true)).toEqual(["Country is Sweden, Norway, Denmark, Finland or Germany"]);
  });
  it("and so is what nobody knows", () => {
    expect(silentWords({ keys: ["channel", "country", "entry", "device"] as FilterKey[], many: 1, of: 2 }, "company")).toBe("For 1 of 2 companies nobody knows the visit behind them, the country and the device, so it is left out.");
    expect(silentWords({ keys: ["region"] as FilterKey[], many: 2, of: 2 }, "event")).toBe("Nobody knows the region for any of these events, so none can be shown here.");
  });
});

describe("what somebody types to find a name", () => {
  it("finds it without its accents, and with a space for what stands between its words", () => {
    const finds = (typed: string, name: string) => loose(name).includes(loose(typed));
    for (const [typed, name] of [["malmo", "Malmö"], ["Zürich", "zurich"], ["company size", "company_size"], ["my post", "/blog/my-post"], ["team_size", "Team size"], ["  PLAN ", "plan"], ["two  words", "two words"]]) expect(finds(typed, name), `${typed} in ${name}`).toBe(true);
    for (const [typed, name] of [["companysize", "company_size"], ["malmo", "Molnlycke"], ["%", "plan"], ["a_b", "aXb"]]) expect(finds(typed, name), `${typed} in ${name}`).toBe(false);
  });
});

describe("a value that somebody typed", () => {
  it("counts as it stands, but not where the list names all there are", () => {
    expect([asTyped("page", "is", "/new"), asTyped("browser", "not", "Vivaldi"), asTyped("visits", "least", "12"), asTyped("visits", "is", "many"), asTyped("channel", "is", "")]).toEqual(["/new", "Vivaldi", "12", undefined, undefined]);
    // "pho" is no device, and neither is "phone": the lists say Mobile. A part of a name can come out of an address, and is one all the same.
    expect([asTyped("device", "is", "pho"), asTyped("device", "not", "Mobile"), asTyped("country", "is", "Swe"), asTyped("device", "has", "tab")]).toEqual([undefined, undefined, undefined, "tab"]);
  });
});

describe("a filter that is changed", () => {
  const tests = (query: Record<string, string[]>): FilterTest[] => testsOf(readFilters(query)), there = tests({ country: ["SE"], "country.not": ["NO", "DK"], "visits.least": ["2"], visits: ["1"] }), chip = (name: string) => there.find(item => item.name === name)!;
  it("takes the place of what it was, and joins one that asks the same", () => {
    expect(applied(there, null, "device", "is", ["Mobile"])).toEqual({ changes: { device: ["Mobile"], p: null, after: null }, name: "device" });
    // The chip of Sweden is made to leave out: it joins what is left out already.
    expect(applied(there, chip("country"), "country", "not", ["SE", "DK"])).toEqual({ changes: { country: null, "country.not": ["NO", "DK", "SE"], p: null, after: null }, name: "country.not" });
    expect(applied(there, chip("country"), "country", "has", ["we"])).toEqual({ changes: { country: null, "country.has": ["we"], p: null, after: null }, name: "country.has" });
    // Of a number there is only one, so the new one counts.
    expect(applied(there, chip("visits"), "visits", "least", ["3"])).toEqual({ changes: { visits: null, "visits.least": ["3"], p: null, after: null }, name: "visits.least" });
    // Without a value the filter goes, and the one it would have joined stays.
    expect(applied(there, chip("country"), "country", "is", [])).toEqual({ changes: { country: [], p: null, after: null }, name: null }); expect(applied(there, chip("country"), "country", "not", [])).toEqual({ changes: { country: null, p: null, after: null }, name: null });
  });
  it("changes only its own part of the address", () => {
    expect(String(changed("?range=7d&country=SE&country=NO&p=4", { country: ["DK", "FI"], p: null }))).toBe("range=7d&country=DK&country=FI"); expect(String(changed("country=SE&range=7d", { country: null, city: undefined }))).toBe("range=7d");
  });
});

describe("a row of a report", () => {
  const table = (html: string, label: string) => { const [, body] = new RegExp(`aria-label="${label}"[\\s\\S]*?<tbody>([\\s\\S]*?)</tbody>`).exec(html)!; return [...body.matchAll(/<tr[\s\S]*?<\/tr>/g)].map(([row]) => { const [, cell] = /<td[^>]*>([\s\S]*?)<\/td>/.exec(row)!; return { says: plain(cell).trim(), href: /href="([^"]+)"/.exec(cell)?.[1].replaceAll("&amp;", "&") ?? null }; }); };
  it("narrows Sources, Leads and Revenue to itself, unless nobody can be narrowed to it", async () => {
    const link = "/ No campaign tags", nobody = { says: "No known visit", href: null }, split = { by: "whole_link", range: "30d" };
    const [sources, leads, revenue] = await Promise.all([Sources, Leads, Revenue].map(page => shows(page, split)));
    expect(table(sources.html, "Sources")).toEqual([{ says: link, href: "/s1/sources?range=30d&entry=%2F&by=country" }, nobody]); expect(table(leads.html, "Leads by whole link")).toEqual([{ says: link, href: "/s1/leads?range=30d&entry=%2F&by=country" }]);
    expect(table(revenue.html, "Revenue by source")).toEqual([{ says: link, href: "/s1/revenue?range=30d&entry=%2F&by=country" }, nobody]); expect((await shows(Revenue, { range: "30d", entry: "/", by: "country" })).text).toContain("Sweden SEK 100 100%");
    // The comparison below says every way at once, and a subscription belongs to an account that can have had many visits.
    expect(table(revenue.html, "Revenue under every way to give credit").map(row => row.href)).toEqual([null, null]); expect(table((await shows(Revenue, { view: "recurring", split: "whole_link", range: "30d" })).html, "Recurring revenue by whole link")).toEqual([{ says: link, href: null }]);
  });
  it("is told how complete it is, for one and for several", async () => {
    const all = await shows(Sources, { range: "30d" }); expect(all.text).toContain("We know the visit behind 1 of 3 new companies and 1 of 2 new customers .");
    expect(all.text).toContain("Of the 3 new companies, 1 came from somewhere we can name and 2 were never seen ."); expect(all.text).toContain("Of the 2 new customers, 1 came from somewhere we can name and 1 was never seen .");
    // A payment that carries its visit is known without an account, so the way there stands beside the others.
    expect(all.text).toContain("Let every payment carry its visit"); expect(all.html).toContain('href="/s1/settings?range=30d&amp;tab=payments"');
    const nobody = { visit: 0, direct: 0, told: 0, never: 0 }, says = (signups: object, customers: object) => plain(renderToStaticMarkup(createElement(SeenBefore, { script: "/s1/settings", noun: "company", accounts: true, paying: true, to: () => "/s1/accounts", known: { signups: { ...nobody, ...signups }, customers: { ...nobody, ...customers } } })));
    expect(says({ direct: 1 }, { told: 1 })).toMatch(/We know the visit behind the 1 new company and 0 of 1 new customer \. .* The 1 new company came directly \. The 1 new customer has no visit, but their signup or a lead says where they came from \./);
    expect(says({ visit: 5 }, {})).toMatch(/We know the visit behind all 5 new companies \. What is known of them Of the 5 new companies, 5 came from somewhere we can name \./);
  });
  it("says one customer and several companies to whoever hears the table", async () => {
    const said = [...(await shows(Sources, { range: "30d" })).html.matchAll(/aria-label="([^"]+)\. List them"/g)].map(match => match[1]);
    expect(said).toEqual(["1 new company from Email", "1 new customer from Email", "2 new companies from No known visit", "1 new customer from No known visit"]);
  });
});

describe("what a server told of an account during a visit", () => {
  it("is in the list of events, about money only for whoever may see customers, and never on a shared page", async () => {
    const site = (await siteById("s1"))!, [{ at }] = await sql<{ at: Date }>("select started_at + interval '1 minute' as at from frondsight.sessions where account_id = 'a1'");
    for (const [name, source] of [["invoice_paid", "stripe"], ["call", "server"]]) await insert("events", { site_id: "s1", ts: at, name, source, account_id: "a1", props: "{}" });
    const names = async (viewer?: Viewer) => (await breakdown(site, resolveRange({ range: "30d" }, site.timezone), "event", {}, 10, [], viewer)).map(row => row.value).sort();
    expect(await names(memberView("viewer"))).toEqual(["call", "invoice_paid", "looked"]); expect(await names(keyView(["read", "visits"]))).toEqual(["call", "looked"]);
    expect(await names(shareView(["money"]))).toEqual(["looked"]); expect(await names()).toEqual(["looked"]);
  });
  it("belongs to the visit until a minute after its last page, and no longer", async () => {
    const site = (await siteById("s1"))!, range = resolveRange({ range: "30d" }, site.timezone), [{ last }] = await sql<{ last: Date }>("select last_at as last from frondsight.sessions where account_id = 'a1'");
    for (const [name, seconds] of [["told_soon", 59], ["told_late", 61]] as const) await insert("events", { site_id: "s1", ts: new Date(+last + seconds * 1_000), name, source: "server", account_id: "a1", props: "{}" });
    const listed = (await breakdown(site, range, "event", {}, 10, [], memberView("viewer"))).map(row => row.value), found = async (event: string) => (await webOverview(site, range, { event })).totals.visitors;
    expect([listed.includes("told_soon"), listed.includes("told_late")]).toEqual([true, false]); expect([await found("told_soon"), await found("told_late")]).toEqual([1, 0]);
  });
  it("happened once, also when two people of the account were there", async () => {
    const site = (await siteById("s1"))!, [{ at }] = await sql<{ at: Date }>("select started_at + interval '2 minutes' as at from frondsight.sessions where account_id = 'a1'");
    await insert("sessions", { site_id: "s1", id: "00000000-0000-4000-8000-000000000009", visitor_id: "p9".padEnd(19, "0"), account_id: "a1", started_at: new Date(+at - 60_000), last_at: new Date(+at + 60_000), channel: "Direct", entry_path: "/", exit_path: "/", pageviews: 1 });
    await insert("events", { site_id: "s1", ts: at, name: "told_once", source: "server", account_id: "a1", props: "{}" });
    const [row] = (await breakdown(site, resolveRange({ range: "30d" }, site.timezone), "event", {}, 10, [], memberView("viewer"))).filter(({ value }) => value === "told_once"); expect([row.visitors, row.extra]).toEqual([2, 1]);
  });
});
