import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { GET as rows } from "../app/api/v1/export/[table]/route.ts";
import { makeKey, type Hand, type Wanted } from "../lib/auth/making.ts";
import { siteById } from "../lib/core/sites.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { running } from "../lib/workspace/download.ts";
import { ROWS } from "../lib/workspace/rows.ts";

const HOUR = 3_600_000;
let ws: string, ann: Hand, key: string;
const make = async (wanted: Partial<Wanted> = {}, by = ann) => (await makeKey(by, ws, { name: "Warehouse", rights: ["read", "visits", "money", "export"], sites: ["s1"], ...wanted })).key;
const take = async (table: string, query = "", by = key) => {
  const answer = await rows(new Request(`https://stats.example.com/api/v1/export/${table}${query && `?${query}`}`, { headers: { authorization: `Bearer ${by}` } }), { params: Promise.resolve({ table }) }), text = await answer.text();
  return { status: answer.status, after: answer.headers.get("x-after"), headers: answer.headers, rows: answer.status === 200 ? text.split("\n").filter(Boolean).map(line => JSON.parse(line)) : [], body: answer.status === 200 ? {} as any : JSON.parse(text) };
};
const visit = (i: number, more: Record<string, unknown> = {}) => insert("sessions", { id: randomUUID(), site_id: "s1", visitor_id: `v${i}`, started_at: new Date(Date.UTC(2026, 11, 1, 12) + i * HOUR), last_at: new Date(Date.UTC(2026, 11, 1, 13) + i * HOUR), pageviews: 1, ...more });
beforeEach(async () => { await reset(); for (const one of Object.values(limits)) (one as any).buckets?.clear(); const first = await makeMember("ann@example.com"); ws = first.workspace!; ann = { person: first.id, role: "admin", sites: null }; await makeSite("s1", { workspace_id: ws }); key = await make(); });
afterAll(stop);

it("are taken every night by the script in the guide", async () => {
  for (const i of [0, 1]) await visit(i, { started_at: new Date(Date.now() - i * 24 * HOUR) }); await visit(9, { started_at: new Date(Date.now() - 20 * 24 * HOUR) });
  const text = readFileSync(new URL("../docs/api.md", import.meta.url), "utf8"), code = text.split("```js\n").map(part => part.split("```")[0]).find(part => part.includes("node:fs"))!, files: Record<string, string> = {}; let asked = 0;
  const run = Object.getPrototypeOf(async () => {}).constructor("fetch", "process", "writeFile", "appendFile", "setTimeout", code.replace(/^import .*$/m, ""));
  const call = async (url: URL, init: RequestInit) => (asked++ === 1 ? new Response("{}", { status: 503, headers: { "retry-after": "4" } }) : rows(new Request(url, init), { params: Promise.resolve({ table: url.pathname.split("/").at(-1)! }) }));
  await run(call, { env: { FRONDSIGHT_ROWS_KEY: key } }, async (name: string, text: string) => { files[name] = text; }, async (name: string, text: string) => { files[name] += text; }, (done: () => void) => done());
  expect(Object.keys(files).sort()).toEqual(Object.keys(ROWS).map(name => `${name}.jsonl`).sort()); expect(files["visits.jsonl"].trim().split("\n").map(line => JSON.parse(line).visitor_id)).toEqual(["v1", "v0"]);
});

describe("raw rows by key", () => {
  it("are for a key that may take them, made by an admin, for its own sites", async () => {
    expect((await take("visits")).status).toBe(200);
    const reads = await make({ rights: ["read", "visits", "money"] });
    expect((await take("visits", "", reads)).body).toMatchObject({ code: "no_right" }); expect((await take("visits", "", "fs_nothing")).status).toBe(401);
    const other = await makeMember("eve@example.com"); await makeSite("theirs", { workspace_id: other.workspace }); expect((await take("visits", "site=theirs")).body).toMatchObject({ code: "unknown_site" });
    // Whoever is made an editor takes the way along that the key had.
    await sql("update frondsight.workspace_members set role = 'editor' where member_id = $1", [ann.person]); expect((await take("visits")).body).toMatchObject({ code: "no_right" });
  });
  it("name every column, and none that could name a person or a place where few live", async () => {
    await visit(1, { country: "SE", region: "Norrbotten", city: "Kiruna", lat: 67.8, lon: 20.2, click_id: "gclid", click_ids: { gclid: "secret-click" } }); await visit(2, { country: "SE", region: "Stockholm", city: "Stockholm" });
    const [small, large] = (await take("visits")).rows; expect(small).toMatchObject({ country: "SE", city: null, visitor_id: "v1" }); expect(large).toMatchObject({ city: "Stockholm", region: "Stockholm" });
    for (const [name, { columns }] of Object.entries(ROWS)) { expect(columns.split(" "), name).not.toEqual(expect.arrayContaining(["lat"])); expect(columns, name).not.toMatch(/\b(lat|lon|click_ids?|trusted_keys|told)\b/); await sql(`select ${columns.split(" ").join(", ")} from frondsight.${ROWS[name].from ?? name} limit 0`); }
    expect(JSON.stringify(small)).not.toContain("secret-click");
    // What a customer keeps about an account can go by the same names.
    await insert("accounts", { site_id: "s1", id: "a1", props: { region: "North", note: 'a "region":"x"' }, created_at: new Date(), country: "SE", region: "Gotland" }); const [account] = (await take("accounts")).rows; expect(account).toMatchObject({ props: { region: "North", note: 'a "region":"x"' }, country: "SE", region: null });
  });
  it("come page by page, each row once, also when two came in the same moment", async () => {
    await sql(`insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at) select gen_random_uuid(), 's1', 'v' || i, '2026-12-01T12:00:00Z'::timestamptz + (i / 10) * interval '1 microsecond', now() from generate_series(1, 5200) i`);
    const first = await take("visits"), second = await take("visits", `after=${first.after}`); expect([first.rows.length, second.rows.length, second.after]).toEqual([5_000, 200, null]);
    expect(new Set([...first.rows, ...second.rows].map(row => row.id)).size).toBe(5_200);
  });
  it("are those of the days that were asked for, in the time zone of the site", async () => {
    for (const i of [0, 24, 48]) await visit(i); await visit(100, { started_at: "2026-12-02T23:30:00Z" });
    expect((await take("visits", "from=2026-12-02&to=2026-12-02")).rows.map(row => row.visitor_id)).toEqual(["v24"]); expect((await take("visits", "from=2026-12-03")).rows.map(row => row.visitor_id)).toEqual(["v100", "v48"]);
  });
  it("have payments, accounts and events with numbers as they were sent", async () => {
    await recordServerEvents((await siteById("s1"))!, [{ event: "order", accountId: "a1", revenue: 49.99, currency: "SEK", properties: { size: 12345678901234 } }, { event: "seen", accountId: "a2" }] as never);
    expect((await take("payments")).rows).toEqual([expect.objectContaining({ revenue: 49.99, account_id: "a1" })]); expect((await take("events")).rows).toHaveLength(2); expect((await take("accounts")).rows.map(row => row.id)).toEqual(["a1", "a2"]);
    for (const table of ["leads", "subscriptions"]) expect(await take(table)).toMatchObject({ status: 200, rows: [], after: null });
  });
  it("say what was wrong with a question, and guess nothing", async () => {
    for (const [query, code] of [["form=2026-12-01", "unknown_argument"], ["from=yesterday", "wrong_value"], ["from=2026-02-31", "wrong_value"], ["from=2026-12-02&to=2026-12-01", "wrong_value"], ["from=2026-12-01&from=2026-12-02", "twice"], ["after=", "wrong_value"], ["after=x", "wrong_value"], [`after=${Buffer.from('["now","x"]').toString("base64url")}`, "wrong_value"], [`after=${Buffer.from('["2026-12-01"]').toString("base64url")}`, "wrong_value"]]) {
      const { status, body } = await take("visits", query); expect([status, body.code], query).toEqual([400, code]);
    }
    expect((await take("visit")).body).toMatchObject({ code: "unknown_name", error: expect.stringContaining('"visits"') }); expect((await take("accounts", "from=2026-12-01")).body).toMatchObject({ code: "unknown_argument", field: "from" });
    expect((await take("constructor")).status).toBe(404);
  });
  it("wait for a file of the same workspace, and are not given where single visits are off", async () => {
    running.add(ws); const busy = await take("visits"); running.delete(ws); expect([busy.status, busy.body.code]).toEqual([503, "busy"]); expect(busy.headers.get("retry-after")).toBeTruthy();
    await makeSite("s2", { workspace_id: ws, single_visits: false }); const both = await make({ sites: null });
    for (const table of ["visits", "events"]) expect((await take(table, "site=s2", both)).body).toMatchObject({ code: "switched_off" }); expect((await take("payments", "site=s2", both)).status).toBe(200);
  });
});
