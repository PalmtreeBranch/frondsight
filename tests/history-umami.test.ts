import { afterAll, describe, expect, it } from "vitest";
import { ROWS, SOURCES } from "./history-example.ts";
import { stop } from "./helpers.ts";

const { tx } = await import("../lib/core/db.ts"), { placeOf, rowFor } = await import("../lib/history/clean.ts"), { rowText } = await import("../lib/history/csv.ts"), { linesOf, openFiles } = await import("../lib/history/files.ts"), { gather, lookThrough } = await import("../lib/history/look.ts");
const { COLUMNS, COUNTS } = await import("../lib/history/rows.ts"), { UMAMI_FILE, UMAMI_SQL, umamiCommands } = await import("../lib/history/umami.ts");
afterAll(stop);

const SITE = "98defd6e-e70d-4b1d-8a41-6cecdf391f58", ZONE = "Europe/Stockholm";
/** The columns of Umami 3.5.1 that the script reads, written down from its migrations. */
const TABLES = `create temporary table website_event (event_id uuid primary key, website_id uuid not null, session_id uuid not null, created_at timestamptz default now(), url_path varchar(500) not null, url_query varchar(500), referrer_domain varchar(500), event_type integer not null default 1, event_name varchar(50),
    visit_id uuid not null, hostname varchar(100), utm_source varchar(255), utm_medium varchar(255), utm_campaign varchar(255), utm_content varchar(255), utm_term varchar(255), gclid varchar(255), msclkid varchar(255)) on commit drop;
  create temporary table session (session_id uuid primary key, website_id uuid not null, browser varchar(20), os varchar(20), device varchar(20), country char(2)) on commit drop;`;
interface Step { visit: number; who?: number; at: string; /** Seconds later. */ after?: number; page?: string; query?: string; from?: string; type?: number; name?: string; host?: string; site?: string; more?: Record<string, string> }
type Session = [who: number, browser: string | null, os: string | null, device: string | null, country: string | null];
const id = (kind: number, n: number) => `0000000${kind}-0000-4000-8000-${String(n).padStart(12, "0")}`, quoted = (value: unknown) => (value === null || value === undefined ? "null" : `'${String(value).replaceAll("'", "''")}'`);
/** What `psql` does with the script, without `psql`: its commands go, its variables are filled in, and the table that it writes is asked for. Its function would go with the `rollback`. */
async function run(steps: Step[], sessions: Session[], zone = ZONE): Promise<string> {
  const script = UMAMI_SQL.replace(/^(\\set .*|begin;|rollback;)$/gm, "").replaceAll(":'website'", quoted(SITE)).replaceAll(":'zone'", quoted(zone)).replace(/^copy \(\n([\s\S]*)\n\) to stdout with \(format csv, header\);$/m, "$1;");
  const rows = steps.map(({ visit, who = visit, at, after = 0, page = "/", query = "", from, type = 1, name, host = "example.com", site = SITE, more = {} }, n) => {
    const row: Record<string, unknown> = { event_id: id(1, n), website_id: site, session_id: id(2, who), visit_id: id(3, visit), url_path: page, url_query: query, referrer_domain: from, event_type: type, event_name: name, hostname: host, ...more };
    return `insert into website_event (created_at, ${Object.keys(row).join(", ")}) values ('${at} ${zone}'::timestamptz + interval '${after} seconds', ${Object.values(row).map(quoted).join(", ")});`;
  });
  return tx(async db => {
    const found = await db.query([TABLES, ...sessions.map(([who, ...rest]) => `insert into session values (${[id(2, who), SITE, ...rest].map(quoted).join(", ")});`), ...rows, script, "drop function pg_temp.tag(text, text);"].join("\n")) as unknown as { rows: Record<string, unknown>[]; fields: { name: string }[] }[], { rows: table, fields } = found.findLast(({ fields }) => fields?.length)!;
    return [fields.map(({ name }) => name), ...table.map(row => fields.map(({ name }) => row[name]))].map(rowText).join("");
  });
}
const MAC: [string, string, string] = ["chrome", "Mac OS", "desktop"], open = (text: string) => openFiles([{ name: "umami.csv", blob: new Blob([text]) }]);
async function rowsIn(text: string) {
  const { own } = placeOf({ hostnames: ["example.com"] }), rows: ReturnType<typeof rowFor>[] = [];
  let bad = 0;
  for await (const { groups, ...step } of gather(linesOf(await open(text)))) { bad = step.bad; for (const { lines } of groups) rows.push(...lines.map(line => rowFor(line, { own }))); }
  expect(bad).toBe(0);
  return rows;
}
const plain = (rows: Awaited<ReturnType<typeof rowsIn>>) => rows.map(row => JSON.stringify(row.kind === "source" ? [row.day, row.channel, row.referrer_host, row.utm_source, row.utm_medium, row.utm_campaign, row.utm_content, row.utm_term, ...COUNTS.map(name => row[name])] : [row.day, row.kind, row.value, ...COUNTS.map(name => row[name])])).sort();

/** The twelve visits of the example, as Umami keeps them: who, when, from where, with which first address, for how long and what they did. */
const VISITS: [who: number, at: string, from: string | undefined, query: string, /** Whether Umami has the tag in a column of its own. */ filled: boolean, pages: string[], seconds: number, events: string[]][] = [
  [1, "2026-11-01 10:00", "google.com", "", true, ["/", "/pricing"], 95, []],
  [2, "2026-11-01 11:00", undefined, "", true, ["/"], 0, []],
  [3, "2026-11-01 12:00", "mail.google.com", "utm_source=Newsletter&utm_medium=email&utm_campaign=Spring%20Sale&utm_content=top+button", false, ["/pricing", "/signup/"], 240, ["Signup"]],
  [4, "2026-11-01 23:30", "google.com", "gclid=abc", true, ["/pricing/"], 0, []],
  [5, "2026-11-02 00:10", "google.com", "", true, ["/blog/how-to-choose"], 0, []],
  [5, "2026-11-02 09:00", undefined, "", true, ["/", "/pricing#faq"], 61, []],
  [6, "2026-11-02 10:00", "com.google.android.gm", "", true, ["/blog/how-to-choose/"], 0, []],
  [7, "2026-11-02 11:00", "news.ycombinator.com", "", true, ["/", "/blog/how-to-choose", "/pricing"], 310, ["outbound_link_clicked", "outbound_link_clicked"]],
  [8, "2026-11-02 12:00", undefined, "utm_source=producthunt", false, ["/users/48213/settings"], 0, []],
  [9, "2026-11-03 08:00", "chatgpt.com", "", true, ["/", "/docs"], 44, []],
  [10, "2026-11-03 09:00", undefined, "utm_source=facebook&utm_medium=paid_social&utm_campaign=Retargeting+Q4", false, ["/users/51877/settings"], 0, []],
  [11, "2026-11-03 10:00", "checkout.stripe.com", "", true, ["/signup", "/thanks"], 20, ["Signup", "404"]],
];
const SESSIONS: Session[] = [
  [1, ...MAC, "SE"], [2, "ios", "iOS", "mobile", "SE"], [3, "firefox", "Windows 10", "desktop", "DE"], [4, "crios", "Android OS", "mobile", "NO"], [5, ...MAC, "SE"], [6, "samsung", "Android OS", "mobile", "SE"], [7, "edge-chromium", "Windows 10", "laptop", "GB"],
  [8, "firefox", "Linux", "desktop", null], [9, ...MAC, "GB"], [10, "safari", "iOS", "tablet", null], [11, "ios", "iOS", "mobile", "SE"],
];
const STEPS = VISITS.flatMap(([who, at, from, query, filled, pages, seconds, events], visit): Step[] => [
  ...pages.map((page, i): Step => ({ visit, who, at, page, after: i && i === pages.length - 1 ? seconds : i, ...(i ? {} : { query, from, more: filled && query.startsWith("gclid=") ? { gclid: query.slice(6) } : {} }) })),
  ...events.map((name): Step => ({ visit, who, at, page: pages[0], after: 1, type: 2, name })),
]);

describe("the script for Umami", () => {
  it("writes a table that becomes the rows of the example", async () => {
    const text = await run([...STEPS, { visit: 0, who: 1, at: "2026-11-01 10:59", type: 5 }, { visit: 0, who: 1, at: "2026-11-01 10:59", type: 3 }, { visit: 90, who: 1, at: "2026-11-01 10:59", site: id(9, 9) }], SESSIONS);
    expect(text.split("\n")[0]).toBe(COLUMNS.join(","));
    // Umami also says on which host a page was seen, and it counts whoever clicked twice as one person.
    const hosts = [["2026-11-01", "host", "example.com", 4, 4, 6, 0, 0, 0], ["2026-11-02", "host", "example.com", 4, 5, 8, 0, 0, 0], ["2026-11-03", "host", "example.com", 3, 3, 5, 0, 0, 0]];
    expect(plain(await rowsIn(text))).toEqual([...ROWS.map(row => (row[2] === "outbound_link_clicked" ? ["2026-11-02", "event", "outbound_link_clicked", 1, 0, 0, 0, 0, 2] : row)), ...SOURCES, ...hosts].map(row => JSON.stringify(row)).sort());
    expect(await lookThrough(await open(text))).toMatchObject({ first: "2026-11-01", last: "2026-11-03", sums: { visitors: 11, visits: 12, pageviews: 19 }, missing: [], bad: 0, without: 0 });
  });
  it("keeps a visit on the day on which it began, in the time zone that was asked for", async () => {
    const steps: Step[] = [{ visit: 1, at: "2026-11-01 23:59", page: "/late" }, { visit: 1, at: "2026-11-02 00:01", page: "/later" }, { visit: 1, at: "2026-11-02 00:02", type: 2, name: "read" }];
    const rows = await rowsIn(await run(steps, [[1, ...MAC, "SE"]]));
    expect(new Set(rows.map(({ day }) => day))).toEqual(new Set(["2026-11-01"]));
    expect(rows.filter(({ kind }) => kind === "all")).toMatchObject([{ visitors: 1, visits: 1, pageviews: 2, bounces: 0, seconds: 180 }]);
    // The same moment is a day earlier in New York than in Stockholm.
    expect(new Set((await rowsIn(await run([{ visit: 1, at: "2026-11-01 23:59" }], [], "America/New_York"))).map(({ day }) => day))).toEqual(new Set(["2026-11-01"]));
  });
  it("takes tags from their columns first, and out of the address where these are empty", async () => {
    const source = async (step: Partial<Step>) => { const { channel, referrer_host, utm_source, utm_medium, utm_campaign } = (await rowsIn(await run([{ visit: 1, at: "2026-11-01 10:00", ...step }], []))).find(({ kind }) => kind === "source")!; return [channel, referrer_host, utm_source, utm_medium, utm_campaign]; };
    expect(await source({ more: { utm_source: "x", utm_medium: "social", utm_campaign: "Launch" }, query: "utm_source=other" })).toEqual(["Organic social", null, "x", "social", "launch"]);
    expect(await source({ query: "a=1&utm_source=M%C3%BCnchen&utm_campaign=50%25+off%zz" })).toEqual([expect.any(String), null, "münchen", null, expect.stringContaining("50%-off")]);
    // Bytes that are no text stay as they were written, and nothing breaks off.
    expect((await source({ query: "utm_source=caf%E9&utm_medium=email" }))[3]).toBe("email");
    expect(await source({ from: "bing.com", query: "msclkid=abc" })).toEqual(["Paid search", "bing.com", "bing", null, null]);
    expect(await source({ from: "bing.com", query: "xmsclkid=abc" })).toEqual(["Organic search", "bing.com", null, null, null]);
  });
  it("gets by with visits that hold only an event, and with sessions that are gone", async () => {
    const text = await run([{ visit: 1, at: "2026-11-01 10:00", type: 2, name: "server did it" }, { visit: 2, at: "2026-11-01 11:00" }], []), rows = await rowsIn(text);
    expect(rows.filter(({ kind }) => kind === "all")).toMatchObject([{ visitors: 2, visits: 2, pageviews: 1, bounces: 1, events: 0 }]);
    expect(rows.filter(({ kind }) => kind === "event")).toMatchObject([{ value: "server did it", visitors: 1, events: 1 }]);
    expect(rows.filter(({ kind }) => kind === "country")).toMatchObject([{ value: null, visits: 2 }]);
    expect(await run([], [])).toBe(rowText(COLUMNS));
  });
});

describe("what to type for it", () => {
  it("names the website and the time zone", () => {
    expect(umamiCommands({ website: ` ${SITE.toUpperCase()} `, timezone: ZONE })).toEqual({
      direct: `psql "$DATABASE_URL" -v website=${SITE} -v zone=${ZONE} -f ${UMAMI_FILE} > umami.csv`,
      docker: `docker compose exec -T db psql -U umami -d umami -v website=${SITE} -v zone=${ZONE} < ${UMAMI_FILE} > umami.csv`,
    });
    expect(umamiCommands({ timezone: ZONE }).direct).toContain("-v website=WEBSITE_ID ");
  });
  it("never puts anything else into a line that somebody copies", () => {
    for (const website of ["1; rm -rf /", "example.com", `${SITE} -c "drop table website"`]) expect(() => umamiCommands({ website, timezone: ZONE })).toThrow("This is not the id of a website in Umami.");
  });
});
