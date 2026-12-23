import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Site } from "../lib/core/sites.ts";
import { ruleFor } from "../lib/ingest/channel.ts";
import { FILES, ROWS, SOURCES } from "./history-example.ts";
import { hostedOn, insert, inDays, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { zipOf } from "./zip.ts";

const { placeOf } = await import("../lib/history/clean.ts"), { rowText } = await import("../lib/history/csv.ts"), { openFiles } = await import("../lib/history/files.ts"), { lookThrough } = await import("../lib/history/look.ts"), { piecesOf } = await import("../lib/history/pieces.ts"), { planOf } = await import("../lib/history/plan.ts");
const { COLUMNS, COUNTS } = await import("../lib/history/rows.ts"), store = await import("../lib/history/store.ts");
type Days = import("../lib/history/rows.ts").Days;

/** What the tables of this branch do not have yet. It stands in the report for whoever writes the migration. */
export const TABLES = `alter table frondsight.imports add column if not exists days datemultirange, add column if not exists rows integer not null default 0, add column if not exists timezone text,
  add column if not exists secret_enc text, add column if not exists state jsonb not null default '{}', add column if not exists error text`;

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
  it("stores nothing when somebody only looks", async () => {
    expect(await store.bringIn(site, await example(), { now: NOW, say: () => false })).toBeNull();
    expect(await store.listImports(site)).toEqual([]);
  });
});
