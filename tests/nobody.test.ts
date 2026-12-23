import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { from, makeSite, reset, sql, stop } from "./helpers.ts";
import { NETWORKS, writeMmdb } from "./write-mmdb.ts";
import { POST as fromPage } from "../app/api/e/route.ts";
import { POST as throughSite } from "../app/p/[key]/e/route.ts";
import { POST as events } from "../app/api/v1/events/route.ts";
import { POST as identify } from "../app/api/v1/identify/route.ts";
import { POST as leads } from "../app/api/v1/leads/route.ts";
import { createKey } from "../lib/auth/keys.ts";
import { FIELDS } from "../lib/ingest/names.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { skippedWritten } from "../lib/ingest/skipped.ts";
import { lookAgain } from "../lib/places/file.ts";
import { ADDRESS_HEADER, pathKey } from "../lib/through/path.ts";
import { written } from "../lib/usage/meter.ts";

vi.mock("next/server", async real => ({ ...(await real<object>()), after: () => {} }));
beforeEach(async () => {
  await reset(); vi.spyOn(console, "warn").mockImplementation(() => {});
  const path = join(mkdtempSync(join(tmpdir(), "places-")), "small.mmdb"); writeFileSync(path, writeMmdb(NETWORKS)); vi.stubEnv("PLACES", path); lookAgain();
});
afterAll(async () => { vi.unstubAllEnvs(); lookAgain(); await stop(); });

/** What says who somebody is: where they sit, what they use, and what a page or a server can say about them by mistake. */
const SEAT = ["192.0.2.9", "2001:db8:77::5", "198.51.100.177"], AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1 Acme/77.4.1";
const SAID = ["anna.berg@example.net", "+46 70 123 45 67"], SHORT = SEAT[0], WRONG = [...SAID, ...SEAT.slice(1)];
/** Details with it in every place. Inside a longer text only what somebody is reached by counts: an address of a server can be a detail of an event. */
const details = (said: string): object[] => [{ email: said, plan: "pro" }, { plan: said }, { [said]: true }, ...(SAID.includes(said) ? [{ note: `Call ${said}` }, { plan: `for ${said}` }, { link: `https://mail.example/${said}` }, { path: `/users/${said}` }] : [])];
const TRACES = [...SEAT, "15e148", "77.4.1", "anna.berg", "example.net", "70 123 45 67", "46701234567", "0701234567"];

/** Every column with a trace of somebody in it, once, and what stands there. */
async function traces() {
  await skippedWritten(); await written(true);
  const tables = (await sql<{ name: string }>("select table_name as name from information_schema.tables where table_schema = 'frondsight' and table_type = 'BASE TABLE' and table_name <> 'migrations'")).map(row => row.name), found = new Map<string, string>();
  expect(tables.length).toBeGreaterThan(50);
  const plain = (text: string) => { try { return decodeURIComponent(text).toLowerCase(); } catch { return text.toLowerCase(); } };
  for (const table of tables) for (const { row } of await sql<{ row: Record<string, unknown> }>(`select to_jsonb(t) as row from frondsight.${table} t`)) for (const [column, value] of Object.entries(row)) {
    const text = plain(JSON.stringify(value)), trace = TRACES.find(one => text.includes(one));
    if (trace) found.set(`${table}.${column}: ${trace}`, text.slice(0, 120));
  }
  return [...found].map(([where, text]) => `${where} in ${text}`);
}
const count = async (table: string) => (await sql<{ n: number }>(`select count(*)::int as n from frondsight.${table}`))[0].n;
const roomAgain = () => { for (const limiter of Object.values(limits)) (limiter as unknown as { buckets: Map<string, unknown> }).buckets.clear(); };

const PAGE = { s: "s1", n: "$pageview", u: "https://shop.example/pricing", tz: "Europe/Stockholm", r: "https://news.example/today" }, AWAY = { ...PAGE, n: "outbound_link_clicked", p: { to: "partner.example" } };
const KINDS: object[] = [PAGE, { ...PAGE, n: "report_exported" }, { ...PAGE, n: "lead", p: { kind: "Demo" } }, { ...PAGE, n: "$identify", uid: "u1", aid: "a1" }, { ...PAGE, n: "$reset", uid: "u1" }, AWAY];
const send = (body: object, address: string) => (roomAgain(), fromPage(new Request("https://stats.example.com/api/e", { method: "POST", headers: from(address, AGENT), body: JSON.stringify(body) })));
/** A page says it in every field that there is. One at a time, so no mistake hides behind another that has the whole message turned away. */
async function pageSays(said: string) {
  for (const kind of KINDS) for (const field of Object.keys(FIELDS).filter(name => name !== "s"))
    for (const value of field === "u" ? [`https://shop.example/users/${said}/edit?email=${said}#${said}`] : field === "r" ? [`https://mail.example/inbox/${said}?to=${said}`] : field === "p" || field === "up" ? [...details(said), { kind: said }, ...(kind === AWAY ? [{ to: "partner.example", path: `/users/${said}` }, { to: said }] : [])] : field === "ids" ? [{ gclid: said }] : [said]) await send({ ...kind, [field]: value }, SEAT[2]);
}

const DETAILS = ["props", "accountProps", "userProps"], EVENT = { event: "seat_added", accountId: "a1", userId: "u1", props: {}, revenue: 1, currency: "EUR", timestamp: "2026-12-01T10:00:00Z", id: "1", path: "/", visit: "fs_visit_1" };
const WHO = { accountId: "a1", userId: "u1", accountProps: {}, userProps: {}, accountCreatedAt: "2026-12-01T10:00:00Z", visit: "fs_visit_1", attribution: {} }, LEAD = { id: "l1", kind: "Demo", userId: "u1", accountId: "a1", timestamp: "2026-12-01T10:00:00Z", visit: "fs_visit_1", status: "won", props: {}, path: "/", attribution: {} };
/** And your server, in the same way. */
async function serverSays(said: string, key: string) {
  const tell = (route: (request: Request) => Promise<Response>, body: object) => (roomAgain(), route(new Request("https://stats.example.com/api/v1", { method: "POST", headers: { authorization: `Bearer ${key}`, "x-forwarded-for": SEAT[2], "user-agent": AGENT }, body: JSON.stringify(body) })));
  for (const [route, whole, list] of [[events, EVENT, "events"], [identify, WHO, null], [leads, LEAD, "leads"]] as const) for (const field of Object.keys(whole))
    for (const value of field === "attribution" ? [{ utm_source: said }, { utm_campaign: said }, { channel: said }, { referrer: `https://mail.example/${said}` }, { landing_page: `/users/${said}` }] : DETAILS.includes(field) ? details(said) : field === "path" ? [`/users/${said}?to=${said}`] : [said]) { const one = { ...whole, id: `${field}-${JSON.stringify(value).length}`, [field]: value }; await tell(route, list ? { [list]: [one] } : one); }
}

it("keeps nothing of who a visitor is, whatever field of a message it stands in", async () => {
  await makeSite("s1", { privacy_guard: true, keep_click_ids: true });
  for (const address of SEAT) {
    await send(PAGE, address);
    const headers = from("198.51.100.1", AGENT); headers.set(ADDRESS_HEADER, address);
    expect((await throughSite(new Request("https://stats.example.com/p", { method: "POST", headers, body: JSON.stringify(PAGE) }), { params: Promise.resolve({ key: pathKey("s1") }) })).status).toBe(202);
    expect((await send([{ ...PAGE, u: "app://com.example.shop/home", vid: "7d0c9d3e-5c1b-4b7e-9d53-0f2f0b8a1c11" }], address)).status).toBeLessThan(300);
  }
  for (const said of WRONG) await pageSays(said);
  expect(await count("sessions")).toBeGreaterThan(1); expect(await count("events")).toBeGreaterThan(50); expect(await count("skipped")).toBeGreaterThan(3);
  expect(await traces()).toEqual([]);
}, 240_000);

it("keeps nothing of what your server says about somebody by mistake", async () => {
  await makeSite("s1", { privacy_guard: true }); const key = await createKey("s1", "server", "write");
  for (const said of WRONG) await serverSays(said, key);
  expect(await count("events")).toBeGreaterThan(20); expect(await count("accounts")).toBe(1); expect(await count("leads")).toBeGreaterThan(5);
  expect(await traces()).toEqual([]);
}, 240_000);

it("takes an address as short as a version for a version, but never as an id", async () => {
  await makeSite("s1", { privacy_guard: true, keep_click_ids: true }); const key = await createKey("s1", "server", "write");
  await pageSays(SHORT); await serverSays(SHORT, key);
  // Where it stays, as docs/privacy.md says: names, properties, paths and tags. A column that comes along has to be thought about, and none of ids may.
  expect([...new Set((await traces()).map(found => found.split(":")[0]))].sort()).toEqual(["accounts.props", "accounts.trusted_keys", "events.channel", "events.name", "events.path", "events.props",
    "leads.auto_channel", "leads.channel", "leads.kind", "leads.path", "leads.props", "leads.status", "leads.utm_campaign", "leads.utm_source", "sessions.utm_campaign", "sessions.utm_medium", "sessions.utm_source", "users.props"]);
}, 240_000);
