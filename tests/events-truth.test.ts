import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { at, insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { signedIn } from "./signed-in.ts";
import { GET as file } from "../app/api/app/[site]/export/route.ts";
import type { Site } from "../lib/core/sites.ts";
import { nameEvent } from "../lib/event-names.ts";
import { eventList, eventReport, everybody } from "../lib/query/events.ts";
import { resolveRange } from "../lib/query/range.ts";
import type { Filters } from "../lib/query/filters.ts";

/** The list of events, the page of one, their file and a plain count of the same rows: four ways to one number. */
const DAY = 86_400_000, now = at("2026-12-20T12:00:00Z"), range = resolveRange({ from: "2026-12-05", to: "2026-12-14" }, "Europe/Stockholm", now), FROM = range.from.getTime();
interface Row { name: string; ts: number; account_id: string | null; revenue: number | null; currency: string | null; session_id: string | null }
let site: Site, rows: Row[], visits: Map<string, { channel: string; country: string }>, left: Set<string>, seed = 11;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647, one = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)], uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

beforeAll(async () => {
  await reset(); site = await makeSite("s1", { currency: "EUR" });
  const accounts = Array.from({ length: 50 }, (_, i) => ({ site_id: "s1", id: `a${i}`, excluded: i % 10 === 0, channel: one(["Email", "Direct"]), country: one(["SE", "DE"]), first_seen_at: new Date(FROM - 20 * DAY), last_seen_at: now }));
  for (const account of accounts) await insert("accounts", account);
  const sessions = Array.from({ length: 700 }, (_, i) => { const n = Math.floor(random() * 90), start = new Date(FROM - 12 * DAY + Math.floor(random() * 24 * DAY)); return { site_id: "s1", id: uuid(i), visitor_id: `v${n}`, account_id: n < 50 && random() < .7 ? `a${n}` : null, user_id: null, started_at: start, last_at: new Date(start.getTime() + 600_000), channel: one(["Email", "Direct", "Paid social"]), country: one(["SE", "DE", "FR"]), entry_path: "/" }; });
  await sql("insert into frondsight.sessions (site_id, id, visitor_id, account_id, started_at, last_at, channel, country, entry_path) select site_id, id, visitor_id, account_id, started_at, last_at, channel, country, entry_path from json_populate_recordset(null::frondsight.sessions, $1)", [JSON.stringify(sessions)]);
  const events = Array.from({ length: 4_000 }, () => {
    const web = random() < .6, visit = web ? one(sessions) : null, name = web ? one(["$pageview", "signup", "=1+1", "export"]) : one(["export", "invoice_paid", "refund"]), money = name === "invoice_paid" || name === "refund";
    return { site_id: "s1", ts: visit ? new Date(visit.started_at.getTime() + Math.floor(random() * 600_000)) : new Date(FROM - 12 * DAY + Math.floor(random() * 24 * DAY)), name, source: web ? "browser" : "server", visitor_id: visit?.visitor_id ?? null, session_id: visit?.id ?? null, account_id: visit ? visit.account_id : random() < .95 ? `a${Math.floor(random() * 50)}` : null, revenue: money ? (name === "refund" ? -1 : 1) * Math.round(random() * 9_000) / 100 : null, currency: money ? (random() < .9 ? "EUR" : "USD") : null };
  });
  await sql("insert into frondsight.events (site_id, ts, name, source, visitor_id, session_id, account_id, revenue, currency, props) select site_id, ts, name, source, visitor_id, session_id, account_id, revenue, currency, '{}' from json_populate_recordset(null::frondsight.events, $1)", [JSON.stringify(events)]);
  rows = events.map(row => ({ ...row, ts: row.ts.getTime() })); visits = new Map(sessions.map(row => [row.id, row])); left = new Set(accounts.filter(row => row.excluded).map(row => row.id));
}, 60_000);
afterAll(stop);

const cents = (value: number) => Math.round(value * 100);
describe.each<[string, Filters]>([["everything", {}], ["a channel", { channel: "Email" }], ["not a country", { "country.not": "SE" } as Filters]])("events with %s", (what, filters) => {
  it("say the same in the list and on the page of each, and never more than everybody", async () => {
    const { rows: list, missing } = await eventList(site, range, filters), all = await everybody(site, range, filters); expect(list.map(row => row.name).sort()).toEqual(["=1+1", "export", "invoice_paid", "refund", "signup"]); expect(missing).toEqual([]);
    for (const row of list) {
      const { totals, previous, points, activity, origins } = (await eventReport(site, range, row.name, filters))!;
      expect([row.name, totals.count, totals.accounts, totals.visitors, cents(totals.revenue), previous.count, activity, origins]).toEqual([row.name, row.count, row.accounts, row.visitors, cents(row.revenue), row.previous, row.activity, row.origins]);
      expect(points.map(point => point.count)).toEqual(row.trend); expect(cents(points.reduce((sum, point) => sum + point.revenue, 0))).toBe(cents(row.revenue));
      expect(row.visitors, row.name).toBeLessThanOrEqual(all.visitors); if (row.activity) expect(row.accounts, row.name).toBeLessThanOrEqual(all.accounts);
    }
  });
  if (what === "everything") it("are the rows that there are, without the accounts that are left out", async () => {
    const mine = (name: string) => rows.filter(row => row.name === name && row.ts >= FROM && row.ts < range.to.getTime() && !left.has(row.account_id ?? "")), { rows: list } = await eventList(site, range);
    for (const row of list) expect([row.name, row.count, row.accounts, cents(row.revenue)]).toEqual([row.name, mine(row.name).length, new Set(mine(row.name).map(({ account_id }) => account_id).filter(Boolean)).size, mine(row.name).reduce((sum, { revenue, currency }) => sum + (currency === "EUR" ? cents(revenue!) : 0), 0)]);
  });
  if (what === "a channel") it("are those of its visits, when they came from a browser", async () => {
    const { rows: list } = await eventList(site, range, filters);
    for (const name of ["signup", "=1+1"]) expect(list.find(row => row.name === name)!.count, name).toBe(rows.filter(row => row.name === name && row.ts >= FROM && row.ts < range.to.getTime() && !left.has(row.account_id ?? "") && visits.get(row.session_id!)!.channel === "Email").length);
  });
});

it("write names for a spreadsheet that runs none of them, and leave out what is hidden", async () => {
  const ann = await signedIn(await makeMember("ann@example.com")), ask = async (): Promise<string> => { const answer: Response = await ann.ask(file, "/api/app/s1/export?report=events&from=2026-12-05&to=2026-12-14", { site: "s1" }); expect(answer.status).toBe(200); return answer.text(); };
  await nameEvent(site, "signup", { title: "=HYPERLINK(\"http://example.com\")" }); await nameEvent(site, "export", { title: "@here, <b>\u202Eelif\u0000" }); await nameEvent(site, "refund", { hidden: true });
  const text = await ask(), cells = text.replace(/^\ufeff/, "").split("\r\n").flatMap(line => line.match(/("([^"]|"")*"|[^,]*)(,|$)/g) ?? []).map(cell => cell.replace(/,$/, "").replace(/^"/, ""));
  expect(cells.filter(cell => /^[=+@\t\r]|^-\D/.test(cell))).toEqual([]); expect(text).toContain("HYPERLINK"); expect(text).toContain("invoice_paid"); expect(text).not.toContain("refund"); expect(text).not.toMatch(/[\u202e\0]/);
});
