import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Site } from "../lib/core/sites.ts";
import { ruleFor } from "../lib/ingest/channel.ts";
import { FILES, ROWS, SOURCES } from "./history-example.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { TABLES } from "./history-tables.ts";
import { zipOf } from "./zip.ts";

const { placeOf } = await import("../lib/history/clean.ts"), { rowText } = await import("../lib/history/csv.ts"), { openFiles } = await import("../lib/history/files.ts"), { lookThrough } = await import("../lib/history/look.ts"), { piecesOf } = await import("../lib/history/pieces.ts"), { planOf } = await import("../lib/history/plan.ts");
const { COLUMNS, COUNTS } = await import("../lib/history/rows.ts"), store = await import("../lib/history/store.ts");
type Days = import("../lib/history/rows.ts").Days;

const NOW = new Date("2026-12-23T12:00:00Z"), HEAD = rowText([...COLUMNS, "channel", "rest"]);
let site: Site;
beforeAll(async () => { await reset(); await sql(TABLES); });
beforeEach(async () => { await reset(); site = await makeSite("s1", { hostnames: ["example.com"] }); });
afterAll(stop);

const visit = (n: number, at: string, more: Record<string, unknown> = {}) => insert("sessions", { id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, site_id: "s1", visitor_id: `v${n}`, started_at: at, last_at: at, pageviews: 1, custom_events: 0, entry_path: "/", exit_path: "/", channel: "Direct", ...more });
const example = () => openFiles([{ name: "export.zip", blob: zipOf(FILES) }]);
const csv = (rows: string) => openFiles([{ name: "x.csv", blob: new Blob([rows]) }]);
const rowsOf = (id?: number) => sql(`select * from frondsight.imported ${id ? `where import_id = ${id}` : ""} order by id`);
const plain = (rows: Record<string, unknown>[]) => rows.map(row => JSON.stringify(row.kind === "source" ? [row.day, row.channel, row.referrer_host, row.utm_source, row.utm_medium, row.utm_campaign, row.utm_content, row.utm_term, ...COUNTS.map(name => row[name])] : [row.day, row.kind, row.value, ...COUNTS.map(name => row[name])])).sort();
const totals = (days: string[], n = 1, name = "all") => days.map(day => `${day},${name === "all" ? "total" : name},,${n}\n`).join("");
/** Brings sums of these days in, by itself. */
const bring = async (days: Days, { n = 1, take, on = site, now = NOW }: { n?: number; take?: number[]; on?: Site; now?: Date } = {}) => {
  const { id } = await store.beginImport(on, { source: "csv", days, mark: `${n} ${JSON.stringify(days)}`, take }, now);
  await store.takePiece(on, id, 0, `${HEAD}${days.flatMap(([first, last]) => { const all: string[] = []; for (let at = Date.parse(first); at <= Date.parse(last); at += 86_400_000) all.push(rowText([new Date(at).toISOString().slice(0, 10), "total", "", "", "", "", "", "", n, n, n, 0, 0, 0, "", ""])); return all; }).join("")}`);
  return { id, end: await store.finishImport(on, id, { pieces: 1, now }) };
};
const daysOf = async (id: number) => (await store.listImports(site)).find(one => one.id === id)?.days;
/** What counts of each day, whoever has it. */
const counted = async () => Object.fromEntries((await sql("select d.day, sum(d.visitors) as n from frondsight.imported d join frondsight.imports i on i.id = d.import_id where i.ready and (i.days is null or i.days @> d.day) and d.kind = 'all' group by 1 order by 1")).map(({ day, n }) => [day.slice(5), n]));

describe("an import", () => {
  it("becomes the rows that were worked out by hand", async () => {
    await visit(1, "2026-11-04T08:00:00Z"); await visit(2, "2026-11-04T19:30:00Z");
    const { id: by } = await makeMember(), said: string[] = [], end = await store.bringIn(site, await example(), { by, now: NOW, say: (_, there) => { said.push(JSON.stringify(there.own)); } });
    expect(said).toEqual(['{"first":"2026-11-04","visits":2,"again":null}']);
    expect(end).toMatchObject({ days: [["2026-11-01", "2026-11-03"]], lost: [] });
    expect(plain(await rowsOf())).toEqual([...ROWS, ...SOURCES].map(row => JSON.stringify(row)).sort());
    expect(await sql("select source, first_day, last_day, days, ready, rows, created_by, file_name, secret_enc, state from frondsight.imports")).toEqual([{ source: "plausible", first_day: "2026-11-01", last_day: "2026-11-03", days: "{[2026-11-01,2026-11-04)}", ready: true, rows: 83, created_by: by, file_name: null, secret_enc: null, state: { wants: [["2026-11-01", "2026-11-03"]] } }]);
    expect(await store.listImports(site)).toMatchObject([{ id: end!.id, name: "Plausible", status: "ready", days: [["2026-11-01", "2026-11-03"]], rows: 83, byKey: false, done: null, notes: [] }]);
    expect(await store.takeBack(site, end!.id)).toBe(true);
    expect(await sql("select (select count(*) from frondsight.imports) + (select count(*) from frondsight.imported) as n")).toEqual([{ n: 0 }]);
  });
  it("goes on where it broke off, and a piece that comes twice counts once", async () => {
    const opened = await csv(`date,list,value,visitors\n${totals(["2026-01-01", "2026-01-02"], 5_000)}${["2026-01-01", "2026-01-02"].flatMap(day => Array.from({ length: 2_900 }, (_, i) => `${day},page,/${i % 100}/${Math.floor(i / 100)}/how/to/choose/a-rope/and-a/saddle/for-the/first-tree/of-the/year/how/to/choose/a-rope/and-a/saddle/for-the/first-tree/of-the/year/how/to/choose/a-rope/and-a/saddle,1\n`)).join("")}`);
    const look = await lookThrough(opened), plan = planOf(look, await store.whatIsThere(site, NOW)), ask = { source: "csv" as const, days: plan.days, mark: look.mark }, begun = await store.beginImport(site, ask, NOW);
    const pieces: string[] = []; for await (const { text } of piecesOf(opened, look, begun.days, { place: placeOf(site) })) pieces.push(text!);
    expect(pieces.length).toBeGreaterThan(1);
    // The same piece twice at the same moment, as from two tabs.
    await Promise.all([1, 2, 3].map(() => store.takePiece(site, begun.id, 1, pieces[1])));
    expect(await store.finishImport(site, begun.id, { pieces: pieces.length, now: NOW })).toEqual({ ready: false, done: 0, missing: pieces.map((_, i) => i).filter(i => i !== 1) });
    expect(await store.listImports(site)).toMatchObject([{ status: "arriving" }]);
    expect(await counted()).toEqual({});
    const again = await store.beginImport(site, ask, NOW);
    expect(again).toEqual({ id: begun.id, days: begun.days, pieces: [1] });
    for await (const { n, text } of piecesOf(opened, look, again.days, { have: again.pieces, place: placeOf(site) })) if (text !== null) await store.takePiece(site, again.id, n, text);
    expect(await store.finishImport(site, begun.id, { pieces: pieces.length, now: NOW })).toMatchObject({ ready: true, days: [["2026-01-01", "2026-01-02"]] });
    expect(await sql("select kind, count(*) as n, sum(visitors) as v from frondsight.imported group by 1 order by 1")).toEqual([{ kind: "all", n: 2, v: 10_000 }, { kind: "page", n: 5_800, v: 5_800 }]);
    expect((await store.listImports(site))[0]).toMatchObject({ rows: 5_802, status: "ready" });
    // Whatever comes afterwards changes nothing.
    await store.takePiece(site, begun.id, 0, pieces[0]); await store.takePiece(site, begun.id, 9, pieces[0]);
    expect(await store.finishImport(site, begun.id, { now: NOW })).toMatchObject({ ready: true });
    expect(await sql("select count(*) as n from frondsight.imported")).toEqual([{ n: 5_802 }]);
  });
  it("takes no piece that nobody asked for", async () => {
    const { id } = await store.beginImport(site, { source: "csv", days: [["2026-01-01", "2026-01-01"]], mark: "x" }, NOW), row = rowText(["2026-01-01", "total", "", "", "", "", "", "", 1, 1, 1, 0, 0, 0, "", ""]), other = await makeSite("s2", {});
    await expect(store.takePiece(other, id, 0, HEAD + row)).rejects.toThrow("This import was taken back.");
    await expect(store.finishImport(other, id, { pieces: 0 })).rejects.toThrow("This import was taken back.");
    expect(await store.takeBack(other, id)).toBe(true);
    await expect(store.takePiece(site, id, -1, HEAD + row)).rejects.toThrow("no number");
    await expect(store.takePiece(site, id, 0, "date,visitors\n2026-01-01,1\n")).rejects.toThrow("This piece of the file cannot be read.");
    expect(await rowsOf()).toEqual([]);
    // A day outside of what was agreed on, and a text with an address in it.
    await store.takePiece(site, id, 0, HEAD + row + rowText(["2026-01-02", "total", "", "", "", "", "", "", 1, 1, 1, 0, 0, 0, "", ""]) + rowText(["2026-01-01", "page", "/u/jo@example.com", "", "", "", "", "", 1, 1, 1, 0, 0, 0, "", ""]) + rowText(["2026-01-01", "source", "", "jo@example.com", "", "", "", "", 1, 1, 1, 0, 0, 0, "", ""]));
    expect((await rowsOf(id)).map(({ day, kind, value, utm_source, channel }) => [day, kind, value, utm_source, channel])).toEqual([["2026-01-01", "all", null, null, null], ["2026-01-01", "page", "/u/:redacted", null, null], ["2026-01-01", "source", null, null, "Direct"]]);
    await store.takeBack(site, id);
    await expect(store.takePiece(site, id, 1, HEAD + row)).rejects.toThrow("This import was taken back.");
  });
  it("makes the rows of a day what they have to be, whatever came in", async () => {
    const day = "2026-01-05", row = (list: string, value: string, counts: (number | "")[], more: Partial<Record<"source" | "channel" | "rest", string | number>> = {}, on = day) => rowText([on, list, value, more.source ?? "", "", "", "", "", ...counts, more.channel ?? "", more.rest ?? ""]);
    const { id } = await store.beginImport(site, { source: "csv", days: [[day, day], ["2026-01-07", "2026-01-08"]], mark: "x" }, NOW);
    await store.takePiece(site, id, 0, HEAD + [
      row("total", "", [10, 12, 20, 5, 300, 0]), row("browser", "Chrome", [4, 5, 9, 1, 100, 0]), row("browser", "Chrome Mobile", [1, 1, 1, 1, 0, 0]), row("browser", "", [1, 1, 2, 0, 50, 0]), row("page", "/a?x=1", [3, 3, 4, 0, 0, 0]),
      row("source", "Google", [2, 2, 2, 2, 0, 0]), row("country", "SE", [8, "", "", "", "", ""]), row("operating_system", "macOS", [12, 12, 20, 5, 300, 0]),
      row("total", "", [2, 2, 2, 2, 0, 0], {}, "2026-01-07"), row("total", "", [3, 0, 7, 0, 0, 0], {}, "2026-01-08"),
    ].join(""));
    await store.takePiece(site, id, 1, HEAD + [row("page", "/a", [1, 1, 2, 0, 0, 0]), row("source", "google.com", [1, 1, 1, 1, 0, 0]), row("browser", "chrome", [1, 1, 1, 0, 9, 0])].join(""));
    const { ready } = await store.finishImport(site, id, { pieces: 2, now: NOW }), found = await sql("select day, kind, value, visitors, visits, pageviews, bounces, seconds from frondsight.imported where kind not in ('all', 'source') order by day, kind, value nulls last");
    expect(ready).toBe(true);
    expect(found.map(row => Object.values(row).map(value => (typeof value === "string" ? value.replace("2026-01-0", "") : value)))).toEqual([
      // What Chrome is called on a phone is the same browser, and the visits that nobody could tell are one row with those that the file could not tell.
      ["5", "browser", "Chrome", 6, 7, 11, 2, 109], ["5", "browser", null, 4, 5, 9, 3, 191],
      // There were no visits in the list of countries, so nobody says how many are missing.
      ["5", "country", "SE", 8, 0, 0, 0, 0], ["5", "country", null, 2, 0, 0, 0, 0], ["5", "os", "macOS", 12, 12, 20, 5, 300], ["5", "page", "/a", 4, 4, 6, 0, 0],
      ...["7", "8"].flatMap(day => ["browser", "country", "os"].map(kind => [day, kind, null, ...(day === "7" ? [2, 2, 2, 2, 0] : [3, 0, 7, 0, 0])])),
    ]);
    // The list of sources speaks for three of twelve visits, so nine came from somewhere else. That is not "directly", and not unknown to the other tool either.
    expect((await sql("select day, referrer_host, channel, rest, visitors, visits, bounces from frondsight.imported where kind = 'source' order by day, rest")).map(row => Object.values(row))).toEqual([["2026-01-05", "google.com", "Organic search", false, 3, 3, 3], ["2026-01-05", null, null, true, 7, 9, 2], ["2026-01-07", null, null, true, 2, 2, 2], ["2026-01-08", null, null, true, 3, 0, 0]]);
    expect((await store.listImports(site))[0].rows).toBe((await rowsOf()).length);
  });
  it("adds up what is too much for a day, also when a page did not", async () => {
    const row = (list: string, value: string, n: number, more: [string, string] = ["", ""]) => rowText(["2026-01-05", list, value, "", "", "", "", "", n, n, 2 * n, 0, 0, 0, ...more]), { id } = await store.beginImport(site, { source: "csv", days: [["2026-01-05", "2026-01-05"]], mark: "x" }, NOW);
    await store.takePiece(site, id, 0, HEAD + row("total", "", 9_000) + Array.from({ length: 3_500 }, (_, i) => row("page", `/p${i}/a`, 1 + (i % 9))).join("") + row("page", "", 50, ["", "1"]) + Array.from({ length: 2_000 }, (_, i) => row("source", `s${i}.example.net`, 1 + (i % 5))).join("") + row("source", "", 70, ["Email", "1"]) + row("source", "", 30, ["Referral", "1"]) + row("device", "Mobile", 9_000));
    await store.takePiece(site, id, 1, HEAD + row("source", "", 5, ["Email", "1"]));
    expect(await store.finishImport(site, id, { pieces: 2, now: NOW })).toMatchObject({ ready: true });
    const kinds = await sql("select kind, count(*) as n, count(*) filter (where rest) as rests, sum(visitors) as visitors, sum(pageviews) as pageviews from frondsight.imported group by 1 order by 1"), n = (length: number, most: number, more: number) => Array.from({ length }, (_, i) => 1 + (i % most)).reduce((a, b) => a + b, more);
    expect(kinds).toEqual([
      { kind: "all", n: 1, rests: 0, visitors: 9_000, pageviews: 18_000 }, { kind: "device", n: 1, rests: 0, visitors: 9_000, pageviews: 18_000 },
      { kind: "page", n: 1_480, rests: 1, visitors: n(3_500, 9, 50), pageviews: 2 * n(3_500, 9, 50) }, { kind: "source", n: 1_482, rests: 3, visitors: 9_000, pageviews: 18_000 },
    ]);
    // The largest ones are those that stay.
    expect(await sql("select min(visitors) as n from frondsight.imported where kind = 'page' and not rest")).toEqual([{ n: 6 }]);
    expect(await sql("select channel, visitors > 30 as more from frondsight.imported where kind = 'source' and rest order by 1")).toEqual([{ channel: "Email", more: true }, { channel: "Referral", more: true }, { channel: null, more: true }]);
    expect(await sql("select sum(visitors) as n from frondsight.imported where kind = 'source' and channel is not null")).toEqual([{ n: n(2_000, 5, 105) }]);
    expect((await store.listImports(site))[0].rows).toBe(2_964);
  });
  it("gives the same when its days are added up before the end as well", async () => {
    const other = await makeSite("s2", { hostnames: ["example.com"] }), row = (day: string, list: string, value: string, n: number, more: [string, string] = ["", ""]) => rowText([day, list, value, "", "", "", "", "", n, n, 2 * n, 0, 0, 0, ...more]);
    const lines = ["2026-01-05", "2026-01-06", "2026-01-31"].map((day, on) => row(day, "total", "", 9_000 + on) + Array.from({ length: 2_500 }, (_, i) => row(day, "page", `/p${i}/a`, 1 + ((i + on) % 9))).join("") + Array.from({ length: 1_400 }, (_, i) => row(day, "source", `s${i}.example.net`, 1 + (i % 5))).join("") + row(day, "source", "", 70, ["Email", "1"]) + row(day, "browser", "Chrome", 4_000) + row(day, "browser", "Chrome Mobile", 1_000));
    const all: string[][] = [];
    for (const on of [site, other]) {
      const { id } = await store.beginImport(on, { source: "csv", days: [["2026-01-05", "2026-01-31"]], mark: "x" }, NOW);
      for (const [n, line] of lines.entries()) { await store.takePiece(on, id, n, HEAD + line); if (on === other) { await store.settleDays(on, id, "2026-01-05", ["2026-01-05", "2026-01-20", "2026-01-31"][n]); expect((await store.listImports(on))[0].rows).toBeLessThanOrEqual(3_000 * (n + 1)); } }
      expect(await store.finishImport(on, id, { pieces: 3, now: NOW })).toMatchObject({ ready: true });
      const rows = await sql("select day, kind, value, rest, channel, auto_channel, referrer_host, visitors, visits, pageviews from frondsight.imported where import_id = $1", [id]);
      expect((await store.listImports(on))[0].rows).toBe(rows.length);
      all.push(rows.map(row => JSON.stringify(Object.values(row))).sort());
    }
    expect(all[1]).toEqual(all[0]);
    expect([all[0].length > 8_700, all[0].length <= 9_000]).toEqual([true, true]);
    // An import that counts, or that is gone, stays as it is.
    const [{ id }] = await store.listImports(other);
    await store.settleDays(other, id, "2026-01-05", "2026-01-31"); await store.settleDays(site, id, "2026-01-05", "2026-01-31");
    expect(await sql("select count(*) as n from frondsight.imported")).toEqual([{ n: 2 * all[0].length }]);
  });
  it("stores nothing when somebody only looks", async () => {
    expect(await store.bringIn(site, await example(), { now: NOW, say: () => false })).toBeNull();
    expect(await store.listImports(site)).toEqual([]);
  });
});

describe("the days of several imports", () => {
  it("belong to one of them each, and nobody loses one for good", async () => {
    const a = await bring([["2026-03-01", "2026-03-10"]], { n: 1 }), b = await bring([["2026-03-08", "2026-03-15"]], { n: 10 });
    // The one that was there first keeps what both have.
    expect(b.end).toMatchObject({ ready: true, days: [["2026-03-11", "2026-03-15"]], lost: [] });
    const c = await bring([["2026-03-05", "2026-03-20"]], { n: 100, take: [b.id] });
    expect(c.end).toMatchObject({ days: [["2026-03-11", "2026-03-20"]] });
    expect(await daysOf(b.id)).toEqual([]);
    const d = await bring([["2026-03-04", "2026-03-12"]], { n: 1_000, take: [a.id, c.id] });
    expect(await Promise.all([a, b, c, d].map(({ id }) => daysOf(id)))).toEqual([[["2026-03-01", "2026-03-03"]], [], [["2026-03-13", "2026-03-20"]], [["2026-03-04", "2026-03-12"]]]);
    const days = (first: number, last: number, n: number) => Object.fromEntries(Array.from({ length: last - first + 1 }, (_, i) => [`03-${String(first + i).padStart(2, "0")}`, n]));
    expect(await counted()).toEqual({ ...days(1, 3, 1), ...days(4, 12, 1_000), ...days(13, 20, 100) });
    // Without it everything is as before, and the newer of two that had a day gets it.
    await store.takeBack(site, d.id);
    expect(await counted()).toEqual({ ...days(1, 10, 1), ...days(11, 20, 100) });
    await store.takeBack(site, c.id);
    expect(await counted()).toEqual({ ...days(1, 10, 1), ...days(11, 15, 10) });
    await store.takeBack(site, a.id);
    expect(await counted()).toEqual(days(11, 15, 10));
    expect(await sql("select first_day, last_day from frondsight.imports")).toEqual([{ first_day: "2026-03-11", last_day: "2026-03-15" }]);
  });
  it("are given to the one that is done first, when two want them at the same moment", async () => {
    const days: Days = [["2026-03-01", "2026-03-10"]], [a, b] = await Promise.all([1, 10].map(n => bring(days, { n })));
    const ready = [a, b].map(({ end }) => (end.ready ? end : null));
    expect(ready.map(end => end?.days.length).sort()).toEqual([0, 1]);
    expect(ready.map(end => end?.lost.length).sort()).toEqual([0, 1]);
    const all = await counted(), winner = ready[0]!.days.length ? 0 : 1;
    expect(Object.values(all)).toEqual(Array(10).fill(winner ? 10 : 1));
    // The other one has its rows still, so it steps in when the first one goes.
    await store.takeBack(site, [a, b][winner].id);
    expect(Object.values(await counted())).toEqual(Array(10).fill(winner ? 1 : 10));
  });
  it("end before the first visit of our own, and before today", async () => {
    const now = new Date("2026-11-04T22:30:00Z"), none = await store.whatIsThere(site, now);
    // It is not midnight in Stockholm yet, half an hour before.
    expect(none).toEqual({ today: "2026-11-04", own: null, imports: [], room: null });
    expect((await store.whatIsThere(site, new Date("2026-11-04T23:30:00Z"))).today).toBe("2026-11-05");
    expect((await bring([["2026-11-02", "2026-11-05"]], { now })).end).toMatchObject({ days: [["2026-11-02", "2026-11-03"]] });
    await reset(); site = await makeSite("s1", { hostnames: ["example.com"] });
    // 23:30 in London on the 1st is the 2nd in Stockholm.
    await visit(1, "2026-11-01T23:30:00Z"); await visit(2, "2026-11-02T10:00:00Z"); await visit(3, "2026-11-09T10:00:00Z");
    const there = await store.whatIsThere(site, NOW);
    expect(there.own).toEqual({ first: "2026-11-02", visits: 2, again: null });
    await sql("update frondsight.sessions set started_at = '2026-11-10T10:00:00Z' where visitor_id = 'v3'");
    expect((await store.whatIsThere(site, NOW)).own).toEqual({ first: "2026-11-02", visits: 2, again: "2026-11-10" });
    expect((await bring([["2026-10-31", "2026-11-05"]])).end).toMatchObject({ days: [["2026-10-31", "2026-11-01"]] });
    await expect(bring([["2026-11-05", "2026-11-06"]])).rejects.toThrow("There is no day left to bring in.");
    // An account that reports leave out is nobody's visit.
    await insert("accounts", { site_id: "s1", id: "a1", excluded: true, first_seen_at: "2026-11-01", last_seen_at: "2026-11-01" }); await sql("update frondsight.sessions set account_id = 'a1' where visitor_id in ('v1', 'v2')");
    expect((await store.whatIsThere(site, NOW)).own?.first).toBe("2026-11-10");
  });
  it("are free again only up to the sums that we made of our own old visits", async () => {
    await visit(1, "2026-11-04T08:00:00Z");
    const own = await insert("imports", { site_id: "s1", source: "own", first_day: "2026-06-01", last_day: "2026-11-03", ready: true });
    expect(await store.whatIsThere(site, NOW)).toMatchObject({ own: { first: "2026-06-01", visits: 0, again: null }, imports: [{ id: own.id, source: "own", days: [["2026-06-01", "2026-11-03"]] }] });
    expect((await bring([["2026-05-30", "2026-07-01"]])).end).toMatchObject({ days: [["2026-05-30", "2026-05-31"]] });
    // They are not an import, so nobody sees them among those or takes them back.
    expect((await store.listImports(site)).map(({ source }) => source)).toEqual(["csv"]);
    await store.takeBack(site, own.id);
    expect(await sql("select count(*) as n from frondsight.imports where source = 'own' and ready")).toEqual([{ n: 1 }]);
  });
  it("change in the last moment, when a visit was counted in the meantime", async () => {
    const { id } = await store.beginImport(site, { source: "csv", days: [["2026-03-01", "2026-03-04"]], mark: "x" }, NOW);
    await store.takePiece(site, id, 0, HEAD + ["01", "02", "03", "04"].map(day => rowText([`2026-03-${day}`, "total", "", "", "", "", "", "", 1, 1, 1, 0, 0, 0, "", ""])).join(""));
    await visit(1, "2026-03-03T10:00:00Z");
    expect(await store.finishImport(site, id, { pieces: 1, now: NOW })).toEqual({ ready: true, days: [["2026-03-01", "2026-03-02"]], lost: [["2026-03-03", "2026-03-04"]] });
    expect(await counted()).toEqual({ "03-01": 1, "03-02": 1 });
  });
});

describe("taking an import back", () => {
  it("counts nothing from the first moment on, and deletes the rest in steps", async () => {
    const { id } = await bring([["2026-03-01", "2026-03-10"]]);
    await sql(`insert into frondsight.imported (import_id, site_id, day, kind, value, visitors) select ${id}, 's1', '2026-03-01', 'page', '/' || n, 1 from generate_series(1, 45000) n`);
    expect(await store.takeBack(site, id, { forMs: 0 })).toBe(false);
    expect(await counted()).toEqual({});
    expect(await store.listImports(site)).toMatchObject([{ status: "leaving" }]);
    expect((await store.whatIsThere(site, NOW)).imports).toEqual([]);
    expect((await rowsOf()).length).toBe(25_010);
    // The same days can be brought in at once, before everything is gone.
    expect((await bring([["2026-03-01", "2026-03-10"]], { n: 10 })).end).toMatchObject({ days: [["2026-03-01", "2026-03-10"]] });
    expect(await store.takeBack(site, id)).toBe(true);
    expect(await store.takeBack(site, id)).toBe(true);
    expect((await rowsOf()).length).toBe(10);
  });
  it("goes away with the site", async () => {
    await bring([["2026-03-01", "2026-03-10"]]);
    await sql("delete from frondsight.sites where id = 's1'");
    expect(await rowsOf()).toEqual([]);
  });
});

describe("the room for imports", () => {
  it("is smaller during a trial, shared by all sites, and never there on an install of one's own", async () => {
    expect((await store.whatIsThere(site, NOW)).room).toBeNull();
    const back = hostedOn();
    try {
      const workspace = await workspaceIn("trial"), other = await workspaceIn("active"), a = await makeSite("a", { workspace_id: workspace }), b = await makeSite("b", { workspace_id: workspace }), paid = await makeSite("c", { workspace_id: other });
      expect((await store.whatIsThere(a, NOW)).room).toEqual({ most: 200_000, left: 200_000 });
      expect((await store.whatIsThere(paid, NOW)).room).toEqual({ most: 1_000_000, left: 1_000_000 });
      const { id } = await bring([["2026-03-01", "2026-03-10"]], { on: a });
      await sql("update frondsight.imports set rows = 199995 where id = $1", [id]);
      await insert("imports", { site_id: "b", source: "own", first_day: "2026-06-01", last_day: "2026-06-02", ready: true, rows: 50_000 });
      expect((await store.whatIsThere(b, NOW)).room).toEqual({ most: 200_000, left: 5 });
      // What fits to the last row comes in.
      const exact = await bring([["2026-03-01", "2026-03-05"]], { on: b });
      expect((await store.whatIsThere(b, NOW)).room!.left).toBe(0);
      await store.takeBack(b, exact.id);
      await expect(bring([["2026-03-01", "2026-03-06"]], { on: b })).rejects.toThrow("Your workspace has room for 200,000 rows of history during the trial. Choose fewer days, or take back an import that you no longer need.");
      // The piece that did not fit left nothing behind, and what does fit comes in.
      expect(await sql("select count(*) as n from frondsight.imported where site_id = 'b'")).toEqual([{ n: 0 }]);
      expect((await bring([["2026-03-01", "2026-03-04"]], { on: b })).end).toMatchObject({ ready: true });
      await store.takeBack(a, id, { forMs: 0 });
      expect((await store.whatIsThere(b, NOW)).room!.left).toBeGreaterThan(199_000);
      for (let i = 0; i < 5; i++) await store.beginImport(paid, { source: "csv", days: [["2026-03-01", "2026-03-04"]], mark: `${i}` }, NOW);
      await expect(store.beginImport(paid, { source: "csv", days: [["2026-03-01", "2026-03-04"]], mark: "5" }, NOW)).rejects.toThrow("are not complete yet");
    } finally { back(); }
  });
  it("does not count what arrived of the same file before", async () => {
    const opened = await csv(`date,visitors\n${Array.from({ length: 28 }, (_, i) => `2026-02-${String(i + 1).padStart(2, "0")},1\n`).join("")}`), look = await lookThrough(opened), there = { today: "2026-12-23", own: null, room: { most: 30, left: 10 }, imports: [{ id: 1, source: "csv" as const, days: [["2026-02-01", "2026-02-20"]] as Days, ready: false, rows: 15, mark: look.mark }] };
    expect(planOf(look, there)).toMatchObject({ rows: 25, full: 3 });
    expect(planOf(look, { ...there, imports: [{ ...there.imports[0], mark: "another" }] })).toMatchObject({ rows: 10, full: 18 });
  });
});

describe("the channels of an import", () => {
  it("follow the rules of the site, before and after they change", async () => {
    await store.bringIn(site, await example(), { now: NOW });
    const rules = [{ id: "1", field: "utm_campaign", op: "is", value: "Spring Sale", channel: "Spring" }, { id: "2", field: "referrer_host", op: "is", value: "chatgpt.com", channel: "Robots" }] as const, channels = async () => Object.fromEntries((await sql("select channel, count(*) as n from frondsight.imported where kind = 'source' group by 1 order by 1")).map(({ channel, n }) => [channel, n]));
    const before = await channels();
    expect(ruleFor([...rules], { utm_campaign: "spring-sale" })).toBe("Spring");
    expect(await store.sortImported("s1", [...rules])).toBe((await sql("select count(*) as n from frondsight.imported where utm_campaign = 'spring-sale' or referrer_host = 'chatgpt.com'"))[0].n);
    expect(await channels()).toMatchObject({ Spring: 1, Robots: 1 });
    expect(await store.sortImported("s1", [...rules])).toBe(0);
    expect(await store.sortImported("s1", [])).toBe(2);
    expect(await channels()).toEqual(before);
  });
});
