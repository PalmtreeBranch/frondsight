/** What the reference says about the addresses that take data: each example is sent to the real one, and so is every field that it names. */
import { readdirSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { before, odd, paths, STEPS } from "./docs-fits.ts";
import { POST as change } from "../app/api/v1/changes/[name]/route.ts";
import { insert, keyTo, makeSite, reset, sql, stop } from "./helpers.ts";
import { OLD_KEYS } from "../lib/auth/roles.ts";
import { CHANGES } from "../lib/docs/changing.ts";
import { TAKES } from "../lib/docs/sending.ts";
import { changes } from "../lib/reports/changes.ts";
import { paymentChanges } from "../lib/reports/payments.ts";
import { siteChanges } from "../lib/reports/sites.ts";
import type { Fields } from "../lib/docs/answers.ts";

vi.mock("next/server", () => ({ after: () => {} }));
const names = Object.keys(TAKES), [VISIT, OTHER] = ["0a1b2c3d-0000-4000-8000-00000000000a", "0a1b2c3d-0000-4000-8000-00000000000b"], today = new Date().toISOString().slice(0, 10);
let key: string;
async function send(name: string, body: unknown, query = "") {
  const { POST } = await import(`../app/api/v1/${name}/route.ts`), answer: Response = await POST(new Request(`https://analytics.example.com/api/v1/${name}${query}`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) }));
  return { status: answer.status, answer: await answer.json() };
}
beforeAll(async () => {
  await reset(); await makeSite("s1", { currency: "EUR", hostnames: ["example.com"] }); key = await keyTo("s1", ...OLD_KEYS.write, "manage", "remove", "share");
  for (const id of [VISIT, OTHER]) {
    await insert("sessions", { id, site_id: "s1", visitor_id: id, started_at: new Date(Date.now() - 60_000), last_at: new Date(), pageviews: 1, entry_path: "/pricing", exit_path: "/pricing", channel: id === VISIT ? "Email" : "Paid search", hostname: "example.com" });
    // The script gives each page view its name, and `frondsight.visit` is that name.
    await insert("events", { site_id: "s1", ts: new Date(Date.now() - 60_000), name: "$pageview", source: "browser", visitor_id: id, session_id: id, path: "/pricing", dedupe_key: `b:${id}` });
  }
}, 60_000);
afterAll(stop);

it("has every address that takes data, and no other", () => {
  expect(names.toSorted()).toEqual(readdirSync(new URL("../app/api/v1", import.meta.url)).filter(name => !["reports", "changes", "sites", "export", "openapi.json", "[...rest]"].includes(name)).toSorted()); expect(Object.keys(CHANGES).toSorted()).toEqual(changes.map(({ name }) => name).toSorted());
  for (const { about, says } of Object.values(TAKES)) { expect(about).toMatch(/^[A-Z].{10,108}[.]$/); expect(says).not.toMatch(/\]\(/); }
  for (const { about } of Object.values(CHANGES)) expect(about).toMatch(/^[A-Z].{10,108}[.]$/);
});

/** What else to send, so that every part of an answer is seen. */
const MORE: Record<string, unknown[]> = {
  events: [{ events: [{ event: "a", accountId: "x", props: { email: "somebody@example.com" } }, { event: "" }] }], leads: [{ leads: [{ id: "call_81", status: "won" }, {}] }],
  spend: [{ rows: [{ date: "2026-12-01", source: "google", campaign: "spring-launch", campaignId: "21837465910", amount: 0 }, { date: "never", amount: 1 }] }, { from: "2026-11-01", to: "2026-11-30", source: "google", campaign: "autumn", amount: 100 }, { date: "2026-11-03", source: "google", campaign: "autumn", amount: 4 }, { date: "2026-11-04", source: "google", campaign: "autumn", amount: 4, currency: "XXX" }],
  payments: [{ id: "p1", amount: 1, customer: "9", datafast_visitor_id: "x" }, { id: "p2" }, { id: "p3", amount: 1, email: "somebody@example.com", props: { note: "somebody@example.com" } }], subscriptions: [{ id: "s", status: "on" }, { id: "s", status: "active", accountId: "org_1", monthly: 5, plan: "somebody@example.com", email: "somebody@example.com" }],
  notes: [], crawls: [{ url: "https://example.com/", ua: "Mozilla/5.0" }, "::1 - - [oops"], identify: [{ accountId: "org_1", accountProps: { email: "somebody@example.com" } }, { userId: "user_7", visit: "0a1b2c3d-0000-4000-8000-0000000000ff" }], erase: [{ userId: "nobody" }, { visitorId: "0a1b2c3d-0000-4000-8000-0000000000ff" }],
};
/** What needs more than one request to come about. */
const UNSEEN = new Set(["spend.notes", "crawls.hint"]);

describe("the address", () => {
  it.each(names)("%s takes the example and answers with what the reference says", async name => {
    const { send: example, given, answer: fields } = TAKES[name], seen = new Set<string>(), first = await send(name, example);
    expect(first, name).toMatchObject({ status: 200 }); expect(odd(first.answer, fields, name, seen)).toEqual([]);
    const plain = (value: unknown) => JSON.parse(JSON.stringify(value, (key, one) => (key === "id" || key === "eventsDeleted" ? 0 : key === "found" || key === "created" ? true : one)));
    expect(plain(first.answer)).toEqual(plain(given));
    for (const body of MORE[name]) expect(odd((await send(name, body)).answer, fields, name, seen), JSON.stringify(body)).toEqual([]);
    expect(paths(fields, name).filter(path => !seen.has(path) && !UNSEEN.has(path)), "a sentence without a field").toEqual([]);
  });
});

it("makes every change as the reference says, and nothing at all with dry", async () => {
  const make = async (name: string, body: object) => { const answer = await change(new Request(`https://analytics.example.com/api/v1/changes/${name}`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body) }), { params: Promise.resolve({ name }) }); return { status: answer.status, answer: await answer.json() }; };
  const plain = (value: Record<string, unknown>) => JSON.parse(JSON.stringify(value, (key, one) => (["id", "open", "day", "at", "endsAt"].includes(key) ? "" : key === "address" ? String(one).replace(/^.*(?=\/share\/)|[^/]+$/g, "") : one)));
  // tests/api-sites.test.ts does the same for sites, which need another key, and tests/api-payments.test.ts for payments.
  for (const { name } of changes.filter(change => ![...siteChanges, ...paymentChanges].includes(change))) {
    const { send, answer: fields, given } = CHANGES[name], seen = new Set<string>();
    const ready = () => before(name, "s1", make);
    await ready(); const first = await make(name, send); expect(first, name).toMatchObject({ status: 200 }); expect(odd(first.answer, fields, name, seen)).toEqual([]); expect(plain(first.answer), name).toEqual(plain(given));
    await ready(); const tried = await make(name, { ...send, dry: true }); expect(odd(tried.answer, fields, name, seen)).toEqual([]); if ("dry" in fields) expect(tried.answer.dry, name).toBe(true); // Only what an assistant deletes is hidden, and this is a key.
    // Not every example has a step with everything in it.
    const whole = name === "save_funnel" ? { ...send, steps: STEPS } : name === "switch_funnel" ? { id: (CHANGES.order_funnels.send.ids as string[])[0], on: false } : name === "save_bots" ? { off: [] } : name === "change_share" ? { ...send, days: 90 } : null; if (whole) { await ready(); expect(odd((await make(name, whole)).answer, fields, name, seen)).toEqual([]); }
    expect(paths(fields, name).filter(path => !seen.has(path) && path !== "delete_note.hidden"), "a sentence without a field").toEqual([]);
  }
  await sql("delete from frondsight.sessions where visitor_id = 'fake'");
});

/** One thing with every field that the reference names. */
const FULL: Record<string, Record<string, unknown>> = {
  events: { event: "order_paid", accountId: "acme", userId: "ada", id: "order:1", timestamp: new Date(Date.now() - 1_000).toISOString(), props: { plan: "pro" }, revenue: 20, currency: "EUR", renewal: false, refunded: false, path: "/checkout", visit: `fs_visit_${VISIT}` },
  payments: { id: "PAY-9", amount: 5, currency: "EUR", visit: `fs_visit_${VISIT}`, accountId: "acme", userId: "ada", customer: "8", renewal: true, refunded: true, of: "PAY-4711", is_free_trial: false, timestamp: new Date(Date.now() - 1_000).toISOString(), plan: "Pro", props: { seats: 3 } },
  subscriptions: { id: "sub-9", status: "active", accountId: "acme", userId: "ada", customer: "8", visit: `fs_visit_${VISIT}`, monthly: 10, amount: 30, interval: "quarter", currency: "EUR", plan: "Pro", startedAt: "2026-03-01T09:00:00Z", trialEndsAt: "2026-03-15T09:00:00Z", endsAt: "2027-03-01T09:00:00Z", endedAt: undefined, timestamp: new Date(Date.now() - 1_000).toISOString() },
  identify: { accountId: "beta", userId: "bob", accountProps: { plan: "pro" }, userProps: { role: "owner" }, accountCreatedAt: "2026-03-01T09:00:00Z", visit: `fs_visit_${OTHER}`, attribution: { utm_source: "newsletter", utm_medium: "email", utm_campaign: "spring", utm_content: "top", utm_term: "crm", referrer: "https://example.org", landing_path: "/start", channel: "Email" } },
  leads: { id: "form_1", kind: "Demo request", status: "new", visit: `fs_visit_${VISIT}`, accountId: "acme", userId: "ada", timestamp: new Date(Date.now() - 1_000).toISOString(), path: "/demo", props: { size: "10" }, attribution: { utm_source: "facebook", utm_medium: "paid_social", utm_campaign: "autumn", utm_content: "video", utm_term: "crm", referrer: "https://facebook.com", landing_path: "/lp", channel: "Paid social" } },
  spend: { date: "2026-12-02", from: "2026-12-02", to: "2026-12-02", amount: 12, currency: "EUR", source: "bing", campaign: "brand", campaignId: "77", channel: "Paid search", clicks: 3, impressions: 90, id: "row-1" },
  notes: { text: "Shipped", link: "https://example.com/changes", kind: "note", day: today, time: "00:00", at: undefined, key: "own-1" },
  crawls: { url: "https://example.com/docs", method: "GET", status: 200, ua: "Mozilla/5.0 (compatible; GPTBot/1.4; +https://openai.com/gptbot)", ip: "203.0.113.7", time: new Date().toISOString(), id: "req-1" },
  erase: { accountId: "gone", userId: undefined, visitorId: undefined },
};
it("names every field that can be sent, and each of them does something", async () => {
  const has = (body: Record<string, unknown>, fields: Fields): string[] => Object.entries(fields).flatMap(([name, { of }]) => (name in body ? (of ? has(body[name] as Record<string, unknown>, of) : []) : [name]));
  for (const name of names) { expect(has(FULL[name], TAKES[name].body), `${name}: not sent here`).toEqual([]); expect(Object.keys(FULL[name]).filter(field => !(field in TAKES[name].body)), name).toEqual([]); }
  for (const name of names) { const { status, answer } = await send(name, JSON.parse(JSON.stringify(FULL[name]))); expect(status, `${name}: ${JSON.stringify(answer)}`).toBe(200); expect(answer.errors ?? [], name).toEqual([]); }
  expect(await sql("select account_id, user_id, props, revenue::float8, currency, path from frondsight.events where name = 'order_paid'")).toEqual([{ account_id: "acme", user_id: "ada", props: { plan: "pro" }, revenue: 20, currency: "EUR", path: "/checkout" }]);
  expect(await sql("select account_id, user_id from frondsight.sessions where site_id = 's1' order by id")).toEqual([{ account_id: "acme", user_id: "ada" }, { account_id: "beta", user_id: "bob" }]);
  expect(await sql("select props, created_at, channel, utm_source, utm_medium, utm_campaign, utm_content, utm_term, referrer_host, landing_path from frondsight.accounts where id = 'beta'")).toEqual([{ props: { plan: "pro" }, created_at: new Date("2026-03-01T09:00:00Z"), channel: "Email", utm_source: "newsletter", utm_medium: "email", utm_campaign: "spring", utm_content: "top", utm_term: "crm", referrer_host: "example.org", landing_path: "/start" }]);
  expect(await sql("select kind, status, account_id, user_id, path, props, session_id from frondsight.leads where id::text = 'form_1' or status = 'new' and account_id = 'acme'")).toEqual([{ kind: "Demo request", status: "new", account_id: "acme", user_id: "ada", path: "/demo", props: { size: "10" }, session_id: VISIT }]);
  expect(await sql("select first_day::text as day, channel, utm_source, utm_campaign, campaign_id, amount::float8, clicks::int, impressions::int from frondsight.spend where utm_source = 'bing'")).toEqual([{ day: "2026-12-02", channel: "Paid search", utm_source: "bing", utm_campaign: "brand", campaign_id: "77", amount: 12, clicks: 3, impressions: 90 }]);
  expect(await sql("select body, link, kind from frondsight.notes where body = 'Shipped'")).toEqual([{ body: "Shipped", link: "https://example.com/changes", kind: "note" }]);
});

it("refuses what the reference calls needed when it is missing", async () => {
  for (const name of ["events", "spend"]) for (const [field, { needed }] of Object.entries(TAKES[name].body)) if (needed) { const { [field]: _, ...rest } = FULL[name]; expect((await send(name, rest)).status, `${name} without ${field}`).toBe(400); }
  for (const name of ["events", "identify", "erase"]) { const { accountId: _, userId: __, visit: ___, ...rest } = FULL[name]; expect((await send(name, { ...rest })).status, name).toBe(400); }
});
