import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { from, makeSite, reset, sql, stop } from "./helpers.ts";
import { tx } from "../lib/core/db.ts";
import { recordLeads } from "../lib/ingest/leads.ts";
import { recordBrowserHit, recordServerEvents } from "../lib/ingest/record.ts";
import { saveSubscription } from "../lib/ingest/subscriptions.ts";

const signedIn = vi.hoisted(() => ({ now: true }));
vi.mock("../lib/auth/session.ts", () => ({ currentMember: async () => (signedIn.now ? { id: 1, role: "viewer" } : null) }));
const { GET } = await import("../app/api/app/[site]/export/route.ts");

beforeEach(async () => { signedIn.now = true; await reset(); });
afterAll(stop);
const DAY = 86_400_000, ago = (days: number) => new Date(Date.now() - days * DAY);
const get = async (query: string, site = "s1") => { const response = await GET(new Request(`http://localhost/api/app/${site}/export?${query}`), { params: Promise.resolve({ site }) }); return { status: response.status, name: response.headers.get("content-disposition"), text: await response.text() }; };
const rowsOf = (text: string) => text.replace(/^\uFEFF/, "").trim().split(/\r?\n/);

async function shop() {
  const site = await makeSite();
  await recordBrowserHit(site, { n: "$pageview", u: "https://x.se/", us: "newsletter", um: "email", aid: "a", uid: "u" }, from(), ago(20));
  await recordServerEvents(site, [{ event: "order", accountId: "a", revenue: 50, timestamp: ago(12).toISOString(), props: { size: "L" } }]);
  const sub = { id: "one", source: "server" as const, accountId: "a", plan: "Starter", status: "active" as const, currency: "SEK", monthly: 100, startedAt: ago(10), byDates: true };
  await tx(db => saveSubscription(db, "s1", sub, ago(10)));
  await tx(db => saveSubscription(db, "s1", { ...sub, plan: "=Pro", monthly: 300 }, ago(3)));
  const [funnel] = await sql("insert into frondsight.funnels (site_id, name, steps) values ('s1', 'F', '[{\"event\":\"order\"},{\"event\":\"live\"}]') returning id"), [rule] = await sql("insert into frondsight.alert_rules (site_id, name, kind, config) values ('s1', 'Quiet', 'quiet', '{\"event\":{\"event\":\"order\"},\"days\":3}') returning id");
  await recordBrowserHit(site, { n: "lead", u: "https://x.se/demo", aid: "a", uid: "u", us: "newsletter", um: "email", p: { kind: "Demo request", rooms: "=5" } }, from(), ago(14));
  await recordLeads(site, [{ id: "call-7", kind: "Phone call", status: "new", timestamp: ago(2).getTime() }]);
  return { funnel: funnel.id, rule: rule.id };
}

it("gives every table of the dashboard as a file", async () => {
  const { funnel, rule } = await shop();
  for (const query of ["sources", "leads", "leads&by=kind", "lead_list", "revenue", "recurring", "changes", `alert&id=${rule}`, `stopped&id=${funnel}&step=1`, "events", "event&name=order&by=prop:size", "event_accounts&name=order", "accounts"]) {
    const { status, name, text } = await get(`report=${query}&range=30d`);
    expect(status, query).toBe(200);
    expect(name, query).toMatch(new RegExp(`^attachment; filename="${query.split("&")[0]}-(\\d{4}-\\d\\d-\\d\\d-to-)?\\d{4}-\\d\\d-\\d\\d\\.csv"$`));
    expect(rowsOf(text).length, query).toBeGreaterThan(1);
  }
});

it("writes recurring revenue the way the page shows it, and nothing a spreadsheet would run", async () => {
  await shop();
  const [head, ...rows] = rowsOf((await get("report=recurring&range=30d&split=channel")).text);
  expect(head).toBe("Channel,A month at the end SEK,A month at the start SEK,Paying at the end,Paying at the start,New,New SEK,Came back,Came back SEK,Upgraded,Upgraded SEK,Downgraded,Downgraded SEK,Lost,Lost SEK,Lost per month");
  expect(rows).toEqual([expect.stringMatching(/^Email,300,0,1,0,1,100,0,0,1,200,0,0,0,0,/)]);
  const [columns, latest, first] = rowsOf((await get("report=changes&range=30d")).text);
  expect(columns).toBe("When,Id,Customer in Stripe,What,Plan before,Plan after,A month before SEK,A month after SEK");
  expect(latest).toMatch(/,a,,Upgraded,Starter,'=Pro,100,300$/);
  expect(first).toMatch(/,a,,New,,Starter,0,100$/);
});

it("writes leads with what became of them, each on a line of its own too", async () => {
  await shop();
  const [head, ...rows] = rowsOf((await get("report=leads&range=30d&by=kind")).text);
  expect(head).toBe("Kind,Leads,Signed up,Customers,New recurring revenue a month SEK,Revenue SEK,Ad spend SEK"); expect(rows).toEqual(["Demo request,1,1,1,300,50,", "Phone call,1,0,0,0,0,"]);
  expect(rowsOf((await get("report=leads&range=30d&by=prop:rooms")).text)[0]).toMatch(/^rooms,Leads,/);
  const [columns, latest, first] = rowsOf((await get("report=lead_list&range=30d")).text);
  expect(columns).toBe("When,Kind,Id,Status,Page,Channel,Campaign source,Medium,Campaign,Ad or link,Search term,Referring site,First page,Country,Device,Sent from,Account,Customer,Days to customer,rooms");
  expect(latest).toMatch(/^[^,]+,Phone call,call-7,new,,,,,,,,,,,,[^,]+,,no,,$/); expect(first).toMatch(/^[^,]+,Demo request,,,\/demo,Email,newsletter,email,,,,,\/demo,[^,]*,Desktop,[^,]+,a,yes,2,'=5$/);
  expect(rowsOf((await get("report=lead_list&range=30d&kind=phonecall")).text)).toHaveLength(2); expect(rowsOf((await get("report=sources&range=30d")).text)[0]).toMatch(/^Channel,Visitors,Leads,/);
});

it("says no to a stranger, and says what is missing", async () => {
  await shop();
  expect(await get("report=nothing")).toMatchObject({ status: 404, text: expect.stringContaining("There is no such table.") });
  expect((await get("report=alert&id=9e107d9d-372b-4b6a-8f3a-000000000000")).status).toBe(404);
  expect((await get("report=sources", "other")).status).toBe(404);
  signedIn.now = false;
  expect(await get("report=accounts")).toMatchObject({ status: 401, text: expect.not.stringContaining("Created") });
});
