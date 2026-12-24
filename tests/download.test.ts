import { crc32, inflateRawSync } from "node:zlib";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pool } from "../lib/core/db.ts";
import { isBusy } from "../lib/core/gate.ts";
import { forgetKept } from "../lib/core/kept.ts";
import { forgetSite, siteById, type Site } from "../lib/core/sites.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { closeSite } from "../lib/workspace/close.ts";
import { download, EVERYTHING, FILES, mayDownload, type Days } from "../lib/workspace/download.ts";
import { zip } from "../lib/zip.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";

let off = () => {}, n = 0;
beforeEach(async () => { await reset(); off = hostedOn(); vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); off(); });
afterAll(stop);

/** A site with an admin, in a workspace of its own. Nobody has downloaded anything there yet. */
async function shop(extra: Partial<Site> = {}): Promise<{ site: Site; me: string; workspace: string }> {
  const workspace = await workspaceIn("active"), id = `shop${++n}`; await makeSite(id, { workspace_id: workspace, name: "Acme", timezone: "UTC", ...extra });
  return { site: (await siteById(id, true))!, me: (await makeMember(`${id}@example.com`, "admin", workspace)).id, workspace };
}
const events = (site: Site, count: number, at = "timestamptz '2027-03-01 10:00:00+00' + n * interval '1 microsecond'", props = "'{}'") =>
  sql(`insert into frondsight.events (site_id, ts, name, source, props) select $1, ${at}, 'e' || n, 'server', ${props}::jsonb from generate_series(1, $2::int) n`, [site.id, count]);
/** The whole file, as text. */
const text = async (stream: ReadableStream<Uint8Array>) => new Response(stream).text();
const rows = (file: string): Record<string, any>[] => file.split("\n").slice(0, -1).map(line => JSON.parse(line));
const get = async (me: string, site: Site, table: string, days?: Days) => rows(await text((await download(me, site, table, days)).stream));
/** What the code asks the database for a page, one entry for each. */
function questions(): { text: string; values: unknown[] }[] {
  const asked: { text: string; values: unknown[] }[] = [], real = pool().query.bind(pool()) as (...args: unknown[]) => Promise<unknown>;
  vi.spyOn(pool(), "query").mockImplementation((async (...args: unknown[]) => { if (String(args[0]).includes("string_agg(line")) asked.push({ text: String(args[0]), values: args[1] as unknown[] }); return real(...args); }) as never);
  return asked;
}
const SECOND = "Another file of this workspace is being downloaded right now. Try again in a few minutes.";

/** A row for every file: the table it comes from, and what stands there. */
const FILLED: Record<string, [string, Record<string, unknown>]> = {
  events: ["events", { ts: "2027-03-01T10:00:00Z", name: "e", source: "server" }], sessions: ["sessions", { id: "00000000-0000-4000-8000-000000000001", visitor_id: "v", started_at: "2027-03-01T10:00:00Z", last_at: "2027-03-01T10:00:00Z" }],
  users: ["users", { id: "u1" }], accounts: ["accounts", { id: "a1" }], leads: ["leads", { id: "l1", source: "server", at: "2027-03-01T10:00:00Z", kind: "Demo", kind_key: "demo" }],
  subscriptions: ["subscriptions", { id: "s1", source: "server", status: "active", currency: "EUR", monthly: 5, started_at: "2027-03-01T10:00:00Z" }], subscription_changes: ["subscription_changes", { subscription_id: "s1", at: "2027-03-01T10:00:00Z", monthly: 5, how: "start" }],
  stripe_customers: ["stripe_customers", { customer_id: "cus_1", account_id: "a1" }], spend: ["spend", { first_day: "2027-03-01", last_day: "2027-03-03", channel: "Paid search", auto_channel: "Paid search", amount: "12.30" }],
  links: ["links", { name: "x", url: "https://example.com", utm_source: "x" }], campaigns: ["campaigns", { id: "1", name: "x" }], channel_rules: ["channel_rules", { field: "utm_source", op: "is", value: "x", channel: "x" }],
  funnels: ["funnels", { name: "x", steps: "[]" }], alerts: ["alert_rules", { id: "00000000-0000-4000-8000-000000000002", name: "x", kind: "quiet", config: "{}" }],
  sent_alerts: ["sent", { kind: "event", key: "x", place: "slack", account_id: "a1", at: "2027-03-01T10:00:00Z" }], databases: ["sources", { name: "x", address_enc: "SECRET", mapping: "{}" }],
  segments: ["segments", { name: "x", filters: "{}" }], event_names: ["event_names", { name: "x" }], notes: ["notes", { day: "2027-03-01", body: "x", made_by: "person" }], note_sources: ["note_sources", { kind: "github", secret_enc: "SECRET" }],
  crawls: ["crawls", { hour: "2027-03-01T10:00:00Z", bot: "x", proof: "name", path: "/" }], skipped: ["skipped", { day: "2027-03-01", why: "page" }], imports: ["imports", { source: "csv", first_day: "2027-03-01", last_day: "2027-03-02" }],
  // Its import has to be there first.
  imported: ["imported", { day: "2027-03-01", kind: "all" }],
};
const fill = async (site: Site, without: string[] = [], change = (row: Record<string, unknown>) => row) => { const made: Record<string, any> = {}; for (const [table, row] of Object.values(FILLED)) if (!without.includes(table)) made[table] = await insert(table, { site_id: site.id, ...change(row), ...(table === "imported" && { import_id: made.imports.id }) }); };

describe("a file", () => {
  it("holds every value as it is stored", async () => {
    const { site, me } = await shop();
    await sql(`insert into frondsight.events (id, site_id, ts, received_at, name, source, revenue, currency, path, user_id, props) overriding system value values
      (9007199254740, $1, '2027-03-28T03:30:00.123456+02:00', '2027-03-28T01:30:01Z', E'two\nlines "quoted" \\\\ ''x'' \u2028 é 日本 🎉', 'server', 12.5, 'EUR', '', null, '{"big": 12345678901234567890, "small": 0.10, "text": "1", "flag": true, "none": ""}')`, [site.id]);
    const file = await text((await download(me, site, "events")).stream), [event] = rows(file); expect(file.match(/\n/g)).toHaveLength(1); expect(file.endsWith("}\n")).toBe(true);
    expect(event).toMatchObject({ id: 9007199254740, ts: "2027-03-28T01:30:00.123456Z", received_at: "2027-03-28T01:30:01.000000Z", name: 'two\nlines "quoted" \\ \'x\' \u2028 é 日本 🎉', path: "", user_id: null, currency: "EUR" });
    // What a program reads as a number of its own would be rounded, so the text itself counts.
    expect(file).toContain('"revenue":12.500,'); expect(file).toContain('"big": 12345678901234567890'); expect(file).toContain('"small": 0.10'); expect(file).toContain('"text": "1"'); expect(event.props.flag).toBe(true);
    await insert("subscriptions", { site_id: site.id, id: "s", source: "stripe", status: "active", currency: "EUR", monthly: "33.3333", started_at: "0099-01-01T00:00:00Z", lasting: ["a", 'b"c'] }); await insert("spend", { site_id: site.id, first_day: "2027-03-01", last_day: "2027-03-31", channel: "x", auto_channel: "x", amount: "1234567890.10" });
    expect(await text((await download(me, site, "subscriptions")).stream)).toContain('"monthly":33.3333,"started_at":"0099-01-01T00:00:00.000000Z","trial_ends_at":null'); expect((await get(me, site, "subscriptions"))[0].lasting).toEqual(["a", 'b"c']);
    const spend = await text((await download(me, site, "spend")).stream); expect(spend).toContain('"amount":1234567890.10,'); expect(spend).toContain('"first_day":"2027-03-01","last_day":"2027-03-31"');
  });
  it("says the same whatever the clock and the dates of the database are set to", async () => {
    const { site, me } = await shop(); await fill(site); const files = async () => { const all: Record<string, string> = {}; for (const { table } of FILES) all[table] = await text((await download(me, site, table)).stream); limits.download.allow(site.workspace_id, -FILES.length); return all; }, before = await files();
    // For this database only, and only connections that are made from now on know of it.
    const mine = `alter database "${(await sql("select current_database() as name"))[0].name}"`, anew = async () => { for (let i = 0; i < 10; i++) (await pool().connect()).release(new Error("Not this one again.")); }; await sql(`${mine} set timezone = 'Asia/Kolkata'`); await sql(`${mine} set datestyle = 'German'`);
    try { await anew(); expect((await sql("select now()::text as now"))[0].now).toMatch(/^\d\d\.\d\d\.\d{4}/); expect(await files()).toEqual(before); }
    finally { await sql(`${mine} reset timezone`); await sql(`${mine} reset datestyle`); await anew(); }
  });
  it("has a name that says what it is, and that every browser takes", async () => {
    const { site, me } = await shop({ name: "Käse & Söhne \"GmbH\"" }), name = async (table: string, days?: Days) => { const file = await download(me, { ...site, name: site.name }, table, days); await file.stream.cancel(); return file.name; }, today = new Date().toISOString().slice(0, 10);
    expect(await name("events")).toBe(`kase-sohne-gmbh-events-${today}.jsonl`); expect(await name("subscription_changes", { from: "2027-01-01", to: "2027-01-31" })).toBe("kase-sohne-gmbh-subscription-changes-2027-01-01-to-2027-01-31.jsonl");
    expect(await name("events", { from: "2026-01-01", to: "" })).toBe(`kase-sohne-gmbh-events-2026-01-01-to-${today}.jsonl`); expect(await name("events", { from: null, to: "2027-01-31" })).toBe("kase-sohne-gmbh-events-to-2027-01-31.jsonl"); expect(await name("links", { from: "2027-01-01", to: "2027-01-31" })).toBe(`kase-sohne-gmbh-links-${today}.jsonl`);
    site.name = "日本"; expect(await name("links")).toBe(`${site.id}-links-${today}.jsonl`); site.name = "a\r\nSet-Cookie: x=\"1\"; ../../etc/".repeat(9); expect(await name("links")).toMatch(/^[a-z0-9-]+\.jsonl$/);
  });
  it("is whole when it is empty, and when it ends with a full page", async () => {
    const { site, me } = await shop(), get = async () => text((await download(me, site, "events")).stream); expect(await get()).toBe(""); await events(site, 5_000); expect(rows(await get())).toHaveLength(5_000);
  });
  it("is one of those that there are", async () => {
    const { site, me } = await shop(); for (const table of ["", "members", "api_keys", "events; drop table x", "constructor", "__proto__", "alert_rules"]) await expect(download(me, site, table), table).rejects.toThrow("There is no such file."); mayDownload(site, "events");
  });
});

describe("what is in the files", () => {
  /** What is in no file of its site, and why. */
  const OUT: Record<string, string> = {
    api_keys: "only the key is of use, and nobody has that but its owner", stripe_connections: "only the key is of use, and it is a secret", oauth_grants: "belongs to a person", erased: "about people who asked to be forgotten", signals: "when something was last heard, for the page about the setup",
    former_sources: "how far a database that is gone had been read", source_cursors: "how far a database has been read",
    payment_connections: "only the keys are of use, and they are secrets", outside: "the sign-in of a person", outside_answers: "what somebody outside answered in the last hours", hooks: "the address is a secret", shares: "the address is the secret, and it shows nothing that is not in the other files",
    seen_hosts: "which sites had sent somebody before, which the visits say too", crawl_ids: "what was reported in the last two days, so nothing counts twice", site_names: "an address that leads here, for as long as it does", alert_firings: "which accounts an alert has spoken about already, and what it said stands in sent_alerts",
    alert_queue: "what the alerts look at next", mail_stops: "about people who want no more mails", changes: "what keys changed belongs to the workspace", chores: "how far the work in the background got", usage_sites: "what counts towards the plan",
    checkouts: "which page view a payment of the last three days came back to, which the visit says by then",
    site_icons: "the picture that their own site gives out",
  };
  const LEFT: Record<string, string[]> = {
    // Secrets, where the site belongs, and how far its own work got.
    settings: ["slack_webhook_enc", "stripe_secret_enc", "workspace_id", "closed_at", "delete_after", "unsorted_at", "setup_hidden", "last_weekly_on", "last_monthly_on", "summaries_ended_at", "shield_since", "shield_until", "usual", "removing"],
    databases: ["address_enc", "url_env", "last_started_at", "last_ok_at", "last_error", "warnings", "version", "full_at", "wanted_at"], sent_alerts: ["attempts", "try_at"],
    // People, and places with a secret. What an alert waits for is worked out from its settings.
    alerts: ["to_whom", "awaits"], notes: ["member_id"], note_sources: ["secret_enc", "created_by", "state"], imports: ["secret_enc", "created_by", "state", "redo_from"], segments: ["created_by"],
    // Only says which news is the newer one.
    subscriptions: ["told_at"],
  };
  const tableOf = (file: string) => (file === "settings" ? "sites" : FILLED[file][0]);
  it("is every table that belongs to a site, and every column of it", async () => {
    const { site, me } = await shop(); await fill(site); expect(FILES.map(file => file.table).sort()).toEqual([...Object.keys(FILLED), "settings"].sort());
    const under = (await sql("select distinct c.conrelid::regclass::text as name from pg_constraint c where c.contype = 'f' and c.confrelid in ('frondsight.sites'::regclass, 'frondsight.subscriptions'::regclass, 'frondsight.sources'::regclass, 'frondsight.imports'::regclass, 'frondsight.outside'::regclass)")).map(row => row.name.replace("frondsight.", ""));
    expect([...FILES.map(file => tableOf(file.table)).filter(table => table !== "sites"), ...Object.keys(OUT)].sort()).toEqual(under.sort());
    for (const { table } of FILES) {
      const columns = await sql("select a.attname::text as name, format_type(a.atttypid, null) as type from pg_attribute a where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped", [`frondsight.${tableOf(table)}`]), [row] = await get(me, site, table);
      expect([...Object.keys(row), ...(table === "settings" ? [] : ["site_id"]), ...(LEFT[table] ?? [])].sort(), table).toEqual(columns.map(column => column.name).sort());
      // A moment that is not written in UTC would say something else on another server, and one of this type keeps its line breaks.
      for (const { name, type } of columns) { if (type === "timestamp with time zone" && row[name]) expect(row[name], `${table}.${name}`).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/); expect(type).not.toBe("json"); }
    }
  });
  it("begins each page after something that is never empty, and that an index finds", async () => {
    const { site, me } = await shop(), asked = questions(); for (const { table } of FILES) await get(me, site, table);
    for (const [i, { table }] of FILES.entries()) {
      const by = /row_number\(\) over \(order by ([^)]+)\)/.exec(asked[i].text)![1].split(", ").map(name => name.slice(2)), from = `frondsight.${tableOf(table)}`;
      expect((await sql("select attname::text as name from pg_attribute where attrelid = $1::regclass and attname = any($2) and attnotnull", [from, by])).length, table).toBe(by.length);
      const unique = (await sql("select array_agg(a.attname::text) as names from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey::int[]) where i.indrelid = $1::regclass and i.indisunique and i.indpred is null group by i.indexrelid", [from])).map(row => row.names as string[]);
      expect(unique.some(names => names.every(name => name === "site_id" || by.includes(name))), `${table} by ${by}`).toBe(true);
    }
  });
  it("is no secret, and nothing of anybody else", async () => {
    const { site, me } = await shop(), other = await shop({ name: "Other" }); await fill(site);
    for (const each of [site, other.site]) await sql("update frondsight.sites set slack_webhook_enc = 'SECRET', stripe_secret_enc = 'SECRET' where id = $1", [each.id]);
    await insert("api_keys", { site_id: site.id, name: "x", kind: "read", prefix: "SECRET", hash: "SECRET" }); await insert("stripe_connections", { site_id: site.id, key_enc: "SECRET", key_end: "SECRET", heard_at: new Date() });
    await fill(other.site, [], row => ({ ...row, ...(typeof row.id === "string" && row.id.startsWith("0000") ? { id: row.id.replace(/^0/, "9") } : {}) }));
    for (const { table } of FILES) { const file = await text((await download(me, site, table)).stream); expect(rows(file), table).toHaveLength(1); expect(file, table).not.toMatch(/SECRET|Other/); }
    expect((await get(me, site, "settings"))[0]).toMatchObject({ id: site.id, name: "Acme", timezone: "UTC" });
  });
});

describe("a long file", () => {
  it("has every row once and in order, also when many are of the same moment", async () => {
    const { site, me } = await shop(), other = await shop(); await events(other.site, 300, "timestamptz '2027-03-01 10:00:00+00'");
    // More than a page at one moment, then many that are only microseconds apart, put in the wrong way round.
    await events(site, 7_000, "timestamptz '2027-03-01 10:00:00+00'"); await events(site, 6_000, "timestamptz '2027-03-01 11:00:00+00' - n * interval '1 microsecond'");
    const asked = questions(), file = await get(me, site, "events"); expect(asked).toHaveLength(3); expect(file).toHaveLength(13_000); expect(new Set(file.map(row => row.id)).size).toBe(13_000);
    expect(file.map(row => row.id)).toEqual((await sql("select id from frondsight.events where site_id = $1 order by ts, id", [site.id])).map(row => row.id));
  });
  it("does so for every file, whatever its rows are sorted by", async () => {
    const { site, me } = await shop(), many = 5_001, fills = (table: string, columns: string, values: string) => sql(`insert into frondsight.${table} (site_id, ${columns}) select $1, ${values} from generate_series(1, ${many}) n`, [site.id]), day = "timestamptz '2027-03-01' + (n / 100) * interval '1 day'";
    await fills("sessions", "id, visitor_id, started_at, last_at", `gen_random_uuid(), 'v', ${day}, now()`); await fills("users", "id", "'ü' || n"); await fills("accounts", "id", "case when n % 2 = 0 then 'A' else 'b' end || n || ' \"x\"'"); await fills("leads", "id, source, at, kind, kind_key", `'l' || n, 'server', ${day}, 'x', 'x'`);
    await fills("subscriptions", "id, source, status, currency, monthly, started_at", "'s' || n, 'server', 'active', 'EUR', n, now()"); await sql("insert into frondsight.subscription_changes (site_id, subscription_id, at, how) select $1, 's' || (n % 7 + 1), timestamptz '2027-03-01' + n * interval '1 microsecond', 'seen' from generate_series(1, 5001) n", [site.id]);
    await fills("stripe_customers", "customer_id, account_id", "'cus_' || n, 'a'"); await fills("spend", "first_day, last_day, channel, auto_channel, amount", "date '2027-01-01' + n % 9, date '2027-02-01', 'x', 'x', n"); await fills("links", "name, url, utm_source, created_at", `'x', 'x', 'x', ${day}`); await fills("campaigns", "id, name", "n, 'x'");
    await fills("channel_rules", "field, op, value, channel, position", "'utm_source', 'is', 'x', 'x', n % 50"); await fills("funnels", "name, steps, position", "'x', '[]', 0"); await fills("alert_rules", "name, kind, config, created_at", `'x', 'quiet', '{}', ${day}`); await fills("sources", "name, url_env, mapping, created_at", `'x', 'X', '{}', ${day}`);
    await fills("segments", "name, filters", "'x', '{}'"); await fills("event_names", "name", "'E' || n"); await fills("notes", "day, body, made_by", "date '2027-01-01' + n % 9, 'x', 'person'"); await fills("note_sources", "kind", "'feed'"); await fills("skipped", "day, why", "date '2027-01-01' + n / 2, case when n % 2 = 0 then 'page' else 'rush' end");
    await fills("crawls", "span, hour, bot, proof, path, status", "case when n % 3 = 0 then 'month' else 'hour' end, timestamptz '2027-03-01' + n % 9 * interval '1 hour', 'b' || n % 7, case when n % 2 = 0 then 'none' else 'name' end, '/' || n / 5, n % 2 * 200");
    await fills("imports", "source, first_day, last_day", "'csv', date '2027-01-01', date '2027-01-02'"); await sql("insert into frondsight.imported (import_id, site_id, day, kind) select min(i.id) over (), i.site_id, date '2027-01-01' + (i.id % 9)::int, case when i.id % 2 = 0 then 'page' else 'all' end from frondsight.imports i where i.site_id = $1", [site.id]);
    await fills("sent", "kind, key, place, at", `'event', 'k' || n, 'slack', ${day}`); await fills("sent", "kind, key, place", "'broken', 'r' || n, 'raised'");
    for (const { table } of FILES) if (table !== "events" && table !== "settings") { const lines = (await text((await download(me, site, table)).stream)).split("\n").slice(0, -1); expect(lines, table).toHaveLength(many); expect(new Set(lines).size, table).toBe(many); }
  }, 60_000);
  it("goes on where it was when rows come and go in between", async () => {
    const { site, me } = await shop(); await events(site, 9_000); const file = await download(me, site, "events"), reader = file.stream.getReader(); await reader.read();
    await sql("delete from frondsight.events where site_id = $1 and name = any(array['e10', 'e5000', 'e8000'])", [site.id]); await sql("insert into frondsight.events (site_id, ts, name, source) values ($1, '2020-01-01', 'early', 'server'), ($1, '2030-01-01', 'late', 'server')", [site.id]);
    const left: Uint8Array[] = []; for (let part = await reader.read(); !part.done; part = await reader.read()) left.push(part.value); const names = (await new Response(Buffer.concat(left)).text()).split("\n").slice(1, -1).map(line => JSON.parse(line).name);
    // The first page had been read already.
    expect(names).toContain("e5000"); expect(names).not.toContain("e8000"); expect(names).not.toContain("early"); expect(names.at(-1)).toBe("late"); expect(names.filter(name => name === "e5001")).toHaveLength(1); expect(new Set(names).size).toBe(names.length);
  });
  it("is read a page at a time, and only when the browser has taken the last one", async () => {
    const { site, me } = await shop(); await events(site, 12_000); const asked = questions(), { stream } = await download(me, site, "events"), reader = stream.getReader(); expect(asked).toHaveLength(1);
    let taken = 0; const pages: number[] = []; for (let part = await reader.read(); !part.done; part = await reader.read()) { expect(part.value.length).toBeLessThanOrEqual(65_536); taken += part.value.length; pages.push(asked.length); await new Promise(resolve => setImmediate(resolve)); expect(asked.length).toBe(pages.at(-1)); }
    expect(taken).toBeGreaterThan(3_000_000); expect(pages.filter(page => page === 1).length).toBeGreaterThan(10); expect(asked.map(question => question.values.at(-1))).toEqual([5_000, 5_000, 5_000]);
  });
  it("never holds much, however large its rows are and however many download, and turns nobody away for that", async () => {
    const { site, me } = await shop(); await events(site, 900, undefined, "(select jsonb_object_agg('key' || k, repeat('x', 1000)) from generate_series(1, 30) k)");
    const sizes: number[] = [], real = pool().query.bind(pool()) as (...args: unknown[]) => Promise<{ rows: { lines?: string }[] }>; vi.spyOn(pool(), "query").mockImplementation((async (...args: unknown[]) => { const answer = await real(...args), lines = answer.rows[0]?.lines; if (lines !== undefined) sizes.push(lines.length, args[1] ? Number((args[1] as unknown[]).at(-1)) : 0); return answer; }) as never);
    expect(await get(me, site, "events")).toHaveLength(900); for (let i = 0; i < sizes.length; i += 2) expect(sizes[i]).toBeLessThan(4_050_000);
    // After the first page it no longer has Postgres write thousands of lines that nobody gets.
    expect(sizes.filter((_, i) => i % 2).slice(1).every(most => most <= 300)).toBe(true);
    const { running } = (globalThis as unknown as { __frondsightDownloads: { running: Set<string> } }).__frondsightDownloads; for (let i = 1; i < 125; i++) running.add(`x${i}`); sizes.length = 0;
    try { expect(await get(me, site, "events")).toHaveLength(900); } finally { running.clear(); } for (let i = 0; i < sizes.length; i += 2) expect(sizes[i]).toBeLessThan(850_000);
  });
});

describe("days", () => {
  it("are those of the site, both included, also when the clock changes", async () => {
    const { site, me } = await shop({ timezone: "Europe/Stockholm" }), at = ["2027-03-26T22:59:59.999999Z", "2027-03-26T23:00:00Z", "2027-03-28T21:59:59.999999Z", "2027-03-28T22:00:00Z", "2027-03-29T21:59:59.999999Z", "2027-03-29T22:00:00Z"];
    for (const [i, ts] of at.entries()) { await insert("events", { site_id: site.id, ts, name: String(i), source: "server" }); await insert("sessions", { id: `00000000-0000-4000-8000-00000000000${i}`, site_id: site.id, visitor_id: "v", started_at: ts, last_at: ts }); await insert("leads", { site_id: site.id, id: String(i), source: "server", at: ts, kind: "x", kind_key: "x" }); await insert("subscriptions", { site_id: site.id, id: String(i), source: "server", status: "active", currency: "EUR", monthly: 1, started_at: ts }); await insert("subscription_changes", { site_id: site.id, subscription_id: String(i), at: ts, how: "seen" }); }
    const which = async (table: string, from?: string, to?: string) => (await get(me, site, table, { from, to })).map(row => String(row.name ?? row.subscription_id ?? row.id).at(-1)).join("");
    // Summer time begins on the 28th, so that day has 23 hours.
    for (const table of ["events", "sessions", "leads", "subscription_changes"]) expect([await which(table, "2027-03-27", "2027-03-28"), await which(table, "2027-03-28", "2027-03-28"), await which(table, "2027-03-29"), await which(table, undefined, "2027-03-26"), await which(table)], table).toEqual(["12", "2", "345", "0", "012345"]);
    expect(FILES.filter(file => file.days).map(file => file.table)).toEqual(["events", "sessions", "leads", "subscription_changes", "spend", "sent_alerts", "crawls"]); expect(await which("subscriptions", "2027-03-29", "2027-03-29")).toBe("012345");
  });
  it("find a cost that reaches into them", async () => {
    const { site, me } = await shop({ timezone: "America/New_York" }); for (const [title, first_day, last_day] of [["before", "2027-02-01", "2027-02-28"], ["into", "2027-02-15", "2027-03-01"], ["around", "2027-01-01", "2027-12-31"], ["out of", "2027-03-31", "2027-04-30"], ["after", "2027-04-01", "2027-04-01"]]) await insert("spend", { site_id: site.id, title, first_day, last_day, channel: "x", auto_channel: "x", amount: 1 });
    expect((await get(me, site, "spend", { from: "2027-03-01", to: "2027-03-31" })).map(row => row.title)).toEqual(["around", "into", "out of"]); expect((await get(me, site, "spend", { from: "2027-04-01" })).map(row => row.title)).toEqual(["around", "out of", "after"]);
  });
  it("go on being asked for on every page", async () => { const { site, me } = await shop(); await events(site, 12_000, "timestamptz '2027-03-01' + n * interval '1 minute'"); const file = await get(me, site, "events", { from: "2027-03-02", to: "2027-03-08" }); expect(file).toHaveLength(7 * 1_440); expect([file[0].ts, file.at(-1)!.ts]).toEqual(["2027-03-02T00:00:00.000000Z", "2027-03-08T23:59:00.000000Z"]); });
  it("have to be days", async () => {
    const { site, me } = await shop(); for (const day of ["2027-02-30", "2027-13-01", "27-01-01", "today", "2027-3-1", "2027-03-01T10:00", "0050-01-01", " "]) for (const days of [{ from: day }, { to: day }]) expect(() => mayDownload(site, "events", days), day).toThrow("Write the days like 2027-03-31.");
    await expect(download(me, site, "events", { from: "2027-03-02", to: "2027-03-01" })).rejects.toThrow("The last day is before the first one. Choose them the other way round."); await get(me, site, "events", { from: "2027-03-01", to: "2027-03-01" }); await get(me, site, "links", { from: "x" });
  });
});

describe("who may, and how many at a time", () => {
  it("is an admin of its workspace, and nobody else", async () => {
    const { site, me, workspace } = await shop(), other = await shop(), viewer = await makeMember("viewer@example.com", "viewer", workspace); await events(site, 1); await sql("insert into frondsight.workspace_members (workspace_id, member_id, role) values ($1, $2, 'viewer') on conflict (workspace_id, member_id) do update set role = 'viewer'", [workspace, viewer.id]);
    for (const id of [viewer.id, other.me, "00000000-0000-4000-8000-000000000009"]) await expect(download(id, site, "events")).rejects.toThrow("no longer for whoever downloads it"); expect(await get(me, site, "events")).toHaveLength(1);
  });
  it("ends in the middle for somebody who is no longer one, and when the site is deleted", async () => {
    // Another process can have deleted the site, and this one still remembers it.
    const changes: ((shop: { site: Site; me: string }) => Promise<unknown>)[] = [({ me }) => sql("delete from frondsight.workspace_members where member_id = $1", [me]), ({ me }) => sql("update frondsight.workspace_members set role = 'viewer' where member_id = $1", [me]), ({ site }) => closeSite(site.id), ({ site }) => sql("update frondsight.sites set closed_at = now() where id = $1", [site.id])];
    for (const change of changes) {
      const mine = await shop(); await events(mine.site, 6_000); const reader = (await download(mine.me, mine.site, "events")).stream.getReader(); await reader.read(); await change(mine);
      let parts = 0; await expect((async () => { while (!(await reader.read()).done) parts++; })()).rejects.toThrow("no longer for whoever downloads it"); expect(parts).toBeGreaterThan(5); forgetSite(mine.site.id); expect(() => mayDownload(mine.site, "events")).not.toThrow();
    }
  });
  it("is one file for a workspace, over all of its sites, and others are not held up", async () => {
    const { site, me, workspace } = await shop(), other = await shop(); await events(site, 6_000); await events(other.site, 6_000); await makeSite("second", { workspace_id: workspace }); const second = (await siteById("second"))!;
    const slow = await download(me, site, "events"); for (const again of [site, second]) { const error = await download(me, again, "links").catch(error => error); expect(error.message).toBe(SECOND); expect(isBusy(error)).toBe(true); expect(() => mayDownload(again, "links")).toThrow(SECOND); }
    expect(await get(other.me, other.site, "events")).toHaveLength(6_000); expect(rows(await text(slow.stream))).toHaveLength(6_000); expect(await get(me, second, "links")).toEqual([]);
  });
  it("counts two clicks at the same moment as one", async () => { const { site, me } = await shop(), done = await Promise.allSettled([1, 2, 3].map(() => download(me, site, "events"))); expect(done.map(one => one.status).sort()).toEqual(["fulfilled", "rejected", "rejected"]); });
  it("gives the place back however it ends", async () => {
    const { site, me } = await shop(); await events(site, 6_000); const free = () => { mayDownload(site, "events"); return true; };
    // Somebody closes the window, before the first piece, after it, and while the next page is being read.
    await (await download(me, site, "events")).stream.cancel(); expect(free()).toBe(true); const begun = (await download(me, site, "events")).stream.getReader(); await begun.read(); await begun.cancel(); expect(free()).toBe(true);
    const asked = questions(), reading = (await download(me, site, "events")).stream.getReader(); let pending = reading.read(); while (asked.length < 2) { await Promise.race([pending, new Promise(resolve => setImmediate(resolve))]); if (asked.length < 2) pending = reading.read(); } await reading.cancel(); await pending; expect(free()).toBe(true); vi.restoreAllMocks();
    // The database is gone for the first page, or for a later one.
    const gone = (after: number) => { const real = pool().query.bind(pool()) as (...args: unknown[]) => Promise<unknown>; let pages = 0; return vi.spyOn(pool(), "query").mockImplementation((async (...args: unknown[]) => { if (String(args[0]).includes("string_agg(line") && ++pages > after) throw new Error("Connection terminated unexpectedly"); return real(...args); }) as never); };
    const log = vi.spyOn(console, "error").mockImplementation(() => {}); gone(0); await expect(download(me, site, "events")).rejects.toThrow("Connection terminated"); expect(free()).toBe(true); vi.mocked(pool().query).mockRestore();
    gone(1); const broken = await download(me, site, "events"); await expect(text(broken.stream)).rejects.toThrow("Connection terminated"); expect(free()).toBe(true); expect(log.mock.calls.map(call => call[0])).toEqual([`[frondsight] ${site.id}: the download of events broke off:`]); vi.mocked(pool().query).mockRestore();
    expect(await get(me, site, "events")).toHaveLength(6_000); expect(free()).toBe(true);
  });
  it("cuts off a browser that takes nothing, and only that one", async () => {
    const { site, me } = await shop(); await events(site, 6_000);
    const never = await download(me, site, "events", {}, 30); await vi.waitFor(() => mayDownload(site, "events")); await expect(text(never.stream)).rejects.toThrow("The browser has taken nothing for too long.");
    const stuck = (await download(me, site, "events", {}, 30)).stream.getReader(); expect((await stuck.read()).value!.length).toBe(65_536); await vi.waitFor(() => mayDownload(site, "events")); await expect(stuck.read()).rejects.toThrow("taken nothing for too long");
    // The time that the database takes is not the browser's.
    const real = pool().query.bind(pool()) as (...args: unknown[]) => Promise<unknown>; vi.spyOn(pool(), "query").mockImplementation((async (...args: unknown[]) => { if (String(args[0]).includes("string_agg(line")) await new Promise(resolve => setTimeout(resolve, 400)); return real(...args); }) as never);
    expect(rows(await text((await download(me, site, "events", {}, 300)).stream))).toHaveLength(6_000);
  });
  it("reads two pages at the same time in all, however many download", async () => {
    const shops = await Promise.all(Array.from({ length: 6 }, () => shop())); for (const { site } of shops) await events(site, 5_500); let now = 0, most = 0; const real = pool().query.bind(pool()) as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(pool(), "query").mockImplementation((async (...args: unknown[]) => { if (!String(args[0]).includes("string_agg(line")) return real(...args); most = Math.max(most, ++now); try { return await real(...args); } finally { now--; } }) as never);
    expect((await Promise.all(shops.map(({ site, me }) => get(me, site, "events")))).map(file => file.length)).toEqual(Array(6).fill(5_500)); expect(most).toBe(2);
  });
  it("ends at thirty files in a row", async () => {
    const { site, me } = await shop(); vi.spyOn(Date, "now").mockReturnValue(Date.now()); for (let i = 0; i < 100; i++) mayDownload(site, "links"); for (let i = 0; i < 30; i++) await get(me, site, "links");
    const error = await download(me, site, "links").catch(error => error); expect(error.message).toBe("This workspace has downloaded a lot of files in the last hour. Try again in a few minutes."); expect(isBusy(error)).toBe(true); expect(() => mayDownload(site, "links")).toThrow("in the last hour"); expect(limits.download.allow("somebody else")).toBe(true);
  });
});

/** The files in an archive, found the way a program finds them: through the list at its end. */
function unpack(archive: Uint8Array, most = 0xffffffff): Record<string, string> {
  const file = Buffer.from(archive), far = (at: number) => Number(file.readBigUInt64LE(at)), end = file.lastIndexOf("PK\x05\x06"), found: Record<string, string> = {}; let at = file.readUInt32LE(end + 16); if (at === 0xffffffff) at = far(far(end - 12) + 48);
  for (let left = file.readUInt16LE(end + 10); left > 0; left--) {
    expect(file.toString("latin1", at, at + 4)).toBe("PK\x01\x02"); const title = file.readUInt16LE(at + 28), more = file.readUInt16LE(at + 30), rest = at + 46 + title, name = file.toString(file.readUInt16LE(at + 8) & 0x800 ? "utf8" : "latin1", at + 46, rest), [size, packed, start] = more ? [far(rest + 4), far(rest + 12), far(rest + 20)] : [file.readUInt32LE(at + 24), file.readUInt32LE(at + 20), file.readUInt32LE(at + 42)]; expect(!!more, name).toBe(Math.max(size, packed, start) >= most);
    expect(file.toString("utf8", start + 30, start + 30 + title)).toBe(name); const from = start + 30 + title + file.readUInt16LE(start + 28), text = inflateRawSync(file.subarray(from, from + packed)); expect([text.length, crc32(text)], name).toEqual([size, file.readUInt32LE(at + 16)]);
    // What reads it from the front finds the same after the file.
    expect([file.toString("latin1", from + packed, from + packed + 4), file.readUInt32LE(from + packed + 4)]).toEqual(["PK\x07\x08", crc32(text)]); found[name] = text.toString(); at = rest + more;
  }
  return found;
}
const whole = async (stream: ReadableStream<Uint8Array>) => new Response(stream).bytes();

describe("everything in one archive", () => {
  it("has every file as it would come on its own, and counts as one download", async () => {
    const { site, me } = await shop({ timezone: "Europe/Stockholm" }); await fill(site); await events(site, 6_000); vi.spyOn(Date, "now").mockReturnValue(Date.now());
    for (const days of [{}, { from: "2027-03-02", to: "" }, { from: "2027-03-01", to: "2027-03-01" }]) {
      const alone: Record<string, string> = {}; for (const { table } of FILES) { const file = await download(me, site, table, days); alone[file.name] = await text(file.stream); limits.download.allow(site.workspace_id, -1); }
      const file = await download(me, site, EVERYTHING, days), today = new Date().toLocaleDateString("sv-SE", { timeZone: site.timezone }); expect([file.name, file.type]).toEqual([`acme-${days.from ? `${days.from}-to-` : ""}${days.to || today}.zip`, "application/zip"]);
      const files = unpack(await whole(file.stream)); expect(Object.keys(files)).toEqual(Object.keys(alone)); expect(files).toEqual(alone); limits.download.allow(site.workspace_id, -1);
    }
    for (let i = 0; i < 29; i++) limits.download.allow(site.workspace_id); await whole((await download(me, site, EVERYTHING)).stream); expect(() => mayDownload(site, EVERYTHING)).toThrow("in the last hour");
    for (const days of [{ from: "2027-02-30" }, { from: "2027-03-02", to: "2027-03-01" }]) expect(() => mayDownload(site, EVERYTHING, days)).toThrow();
  });
  it("says who knew the regions and the cities, when somebody has to be named", async () => {
    const { site, me } = await shop(); await sql("insert into frondsight.chores (id, state) values ('places', '{\"used\":[\"DBIP-City-Lite\"]}')"); forgetKept("");
    const files = unpack(await whole((await download(me, site, EVERYTHING)).stream)); expect(Object.keys(files)).toHaveLength(FILES.length + 1); expect(files["places.txt"]).toBe("Regions and cities are estimated from the network of a visitor.\nIP Geolocation by DB-IP (https://db-ip.com)\n");
    await sql("delete from frondsight.chores"); forgetKept("");
  });
  it("is there for a site that has nothing yet", async () => { const { site, me } = await shop(), files = Object.entries(unpack(await whole((await download(me, site, EVERYTHING)).stream))); expect(files).toHaveLength(FILES.length); expect(files.filter(([, file]) => file).map(([name]) => name)).toEqual([expect.stringMatching(/^acme-settings-/)]); });
  it("keeps its place from the first file to the last, reads when the browser asks, and gives the place back however it ends", async () => {
    const { site, me } = await shop(); await fill(site); await events(site, 6_000); const asked = questions(), reader = (await download(me, site, EVERYTHING)).stream.getReader(); let parts = 0;
    for (let part = await reader.read(); !part.done; part = await reader.read()) { parts++; expect(() => mayDownload(site, "links"), `after ${parts}`).toThrow(SECOND); const before = asked.length; await new Promise(resolve => setImmediate(resolve)); expect(asked.length).toBe(before); } expect(parts).toBeGreaterThan(3 * FILES.length); mayDownload(site, "links");
    const left = (await download(me, site, EVERYTHING)).stream.getReader(); await left.read(); await left.read(); await left.cancel(); mayDownload(site, "links");
    const lost = (await download(me, site, EVERYTHING)).stream.getReader(); await lost.read(); await sql("update frondsight.workspace_members set role = 'viewer' where member_id = $1", [me]); await expect((async () => { while (!(await lost.read()).done); })()).rejects.toThrow("no longer for whoever downloads it"); mayDownload(site, "links");
  });
  it("can be larger than four bytes can say", async () => {
    // Four gigabytes would take a minute here, so a smaller number stands for the largest one.
    const pages = async function* (...texts: string[]) { for (const text of texts) yield Buffer.from(text); }, files = () => [{ name: "käse-日本.jsonl", pages: pages("one\n".repeat(99), "two\n") }, { name: "empty.jsonl", pages: pages("") }, { name: "none.jsonl", pages: pages() }], wanted = { "käse-日本.jsonl": `${"one\n".repeat(99)}two\n`, "empty.jsonl": "", "none.jsonl": "" };
    for (const most of [undefined, 1, 100, 150]) { const parts: Uint8Array[] = []; for await (const part of zip(files(), new Date("2027-03-01T10:20:31Z"), most)) parts.push(part); expect(unpack(Buffer.concat(parts), most), String(most)).toEqual(wanted); }
  });
});
