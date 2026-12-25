import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { beginUpload, countImport, finishUpload, goOnImport, lookAtTool, readTool, undoImport } from "../app/actions/imports.ts";
import Overview from "../app/[site]/page.tsx";
import Imports from "../app/[site]/import/page.tsx";
import { PUT } from "../app/api/app/[site]/import/[id]/[n]/route.ts";
import { rateOf } from "../components/arc-pro/analytics/metric-board.tsx";
import { imports as chore } from "../lib/chores/imports.ts";
import { runChores } from "../lib/chores/run.ts";
import type { Site } from "../lib/core/sites.ts";
import { siteById } from "../lib/core/sites.ts";
import { placeOf } from "../lib/history/clean.ts";
import { openFiles } from "../lib/history/files.ts";
import { lookThrough } from "../lib/history/look.ts";
import { piecesOf } from "../lib/history/pieces.ts";
import { planOf } from "../lib/history/plan.ts";
import { listImports, whatIsThere } from "../lib/history/store.ts";
import { periodOf } from "../lib/query/period.ts";
import { breakdown, webOverview, type BreakdownKey } from "../lib/query/web.ts";
import { forgetStanding } from "../lib/workspace/standing.ts";
import { CASES, FILES, VISITS } from "./history-example.ts";
import { datafastWorld, sumsBy, visitsFor, world } from "./history-services.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { zipOf } from "./zip.ts";

/* The page that brings in what another tool counted, from the button to the reports. How files are read, cut and added up stands in the tests of lib/history. */

let ann: Browser, vic: Browser, site: Site, end: (() => Promise<void>) | undefined;
beforeEach(async () => {
  await reset(); (globalThis as { __frondsightLines?: unknown }).__frondsightLines = undefined;
  site = await makeSite("s1", { name: "Acme", hostnames: ["example.com"], timezone: "Europe/Stockholm" });
  ann = await signedIn(await makeMember("ann@example.com", "admin", site.workspace_id)); vic = await signedIn(await makeMember("vic@example.com", "viewer", site.workspace_id));
});
afterEach(async () => { vi.restoreAllMocks(); await end?.(); end = undefined; });
afterAll(stop);

/** What the page does in the browser with the example of an export: looks through it, makes the plan, and sends it. */
const example = async () => { const opened = await openFiles([{ name: "export.zip", blob: zipOf(FILES) }]), look = await lookThrough(opened); return { opened, look }; };
const put = (who: Browser, id: number, n: number, body: string, headers: Record<string, string> = {}, on = "s1") => who.run(() => PUT(new Request(`http://localhost/api/app/${on}/import/${id}/${n}`, { method: "PUT", headers: { "content-type": "text/csv", "sec-fetch-site": "same-origin", ...headers }, body }), { params: Promise.resolve({ site: on, id: String(id), n: String(n) }) })) as Promise<Response>;
const own = async () => { for (const visit of VISITS) {
  await insert("sessions", { id: visit.id, site_id: "s1", visitor_id: visit.visitor, started_at: visit.started, last_at: new Date(Date.parse(visit.started) + visit.seconds * 1_000), pageviews: visit.pages.length, custom_events: visit.events.length, entry_path: visit.pages[0], exit_path: visit.pages.at(-1), channel: visit.channel, auto_channel: visit.channel, referrer_host: visit.referrer_host, utm_source: visit.utm_source, utm_medium: visit.utm_medium, utm_campaign: visit.utm_campaign, country: visit.country, device: visit.device, browser: visit.browser, os: visit.os });
  for (const [i, name] of [...visit.pages.map(() => "$pageview"), ...visit.events].entries()) await insert("events", { site_id: "s1", ts: new Date(Date.parse(visit.started) + i * 1_000), name, source: "browser", session_id: visit.id, visitor_id: visit.visitor, ...(name === "$pageview" ? { path: visit.pages[i] } : {}) });
} };
const bring = async () => {
  const { opened, look } = await example(), plan = planOf(look, await whatIsThere(site)), wanted = { days: plan.days, mark: look.mark };
  const begun = await ann.run(() => beginUpload("s1", "plausible", wanted)); if (!begun.ok) throw new Error(begun.error);
  let pieces = 0; for await (const { n, text } of piecesOf(opened, look, begun.days, { have: begun.pieces, place: placeOf(site) })) { pieces = n + 1; if (text !== null) expect((await put(ann, begun.id, n, text)).status).toBe(200); }
  const answer = await ann.run(() => finishUpload("s1", begun.id, pieces)); return { id: begun.id, answer, wanted, pieces };
};

describe("a file", () => {
  it("comes into every report beside the visits of our own, and goes out again", async () => {
    await own(); const { id, answer } = await bring(); expect(answer).toMatchObject({ ok: true, end: { ready: true, lost: [] } });
    const range = await periodOf(site, { from: "2026-11-01", to: "2026-11-05" });
    for (const [name, { filters, totals, series, lists }] of Object.entries(CASES)) {
      const web = await webOverview(site, range, filters); expect(web.totals, name).toMatchObject(totals); expect(web.series.map(({ visitors, visits, pageviews, imported }) => [visitors, visits, pageviews, imported]), name).toEqual(series);
      for (const [key, rows] of Object.entries(lists)) if (key !== "host") {
        const mine = await breakdown(site, range, key as BreakdownKey, filters, 100), seen = (all: { value: string; visitors: number; extra?: number; imported?: number }[]) => all.map(row => [row.value === "(none)" ? "(none)" : row.value, row.visitors, row.extra ?? null, row.imported ?? 0]).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1));
        expect(seen(mine), `${name} ${key}`).toEqual(seen(rows));
      }
    }
    // All time begins with the first day that was brought in.
    expect((await periodOf(site, { range: "all" })).from.toISOString()).toBe("2026-10-31T23:00:00.000Z");
    const page = String(await ann.show(Overview, { site: "s1" }, { from: "2026-11-01", to: "2026-11-05" })); expect(page).toContain("1 November 2026 to 3 November 2026 come from Plausible, as totals of each day. Nobody knows what those visitors did later, so rates leave them out.");
    expect(String(await ann.show(Imports, { site: "s1" }))).toMatch(/Plausible[^]*Take back/);
    expect(await ann.run(() => undoImport("s1", id))).toEqual({ ok: true }); expect((await webOverview(site, range)).totals).toMatchObject({ visitors: 3, imported: 0 }); expect(await sql("select 1 from frondsight.imported")).toEqual([]);
  });
  it("opens the overview of a site that has nothing else yet, and leaves the script on its list", async () => {
    await bring(); const page = String(await ann.show(Overview, { site: "s1" }, { range: "all" }));
    expect(page).toContain("Where from"); expect(page.replaceAll("<!-- -->", "")).toContain("0 of 6 done");
  });
  it("goes on where it broke off, and says what is wrong with a piece", async () => {
    const { opened, look } = await example(), wanted = { days: look.stretches, mark: look.mark }, begun = await ann.run(() => beginUpload("s1", "plausible", wanted)); if (!begun.ok) throw new Error(begun.error);
    const texts: string[] = []; for await (const { text } of piecesOf(opened, look, begun.days, { place: placeOf(site) })) texts.push(text!);
    expect(await ann.run(() => finishUpload("s1", begun.id, texts.length))).toMatchObject({ ok: true, end: { ready: false, missing: texts.map((_, i) => i) } });
    expect(String(await ann.show(Imports, { site: "s1" }))).toContain("Choose the same file again, and it goes on where it was");
    const broken = await put(ann, begun.id, 0, "nonsense"); expect(broken.status).toBe(422); expect((await broken.json()).error).toMatch(/cannot be read/);
    for (const [n, text] of texts.entries()) { expect((await put(ann, begun.id, n, text)).status).toBe(200); expect((await put(ann, begun.id, n, text)).status).toBe(200); }
    expect(await ann.run(() => beginUpload("s1", "plausible", wanted))).toMatchObject({ ok: true, id: begun.id, pieces: texts.map((_, i) => i) });
    expect(await ann.run(() => finishUpload("s1", begun.id, texts.length))).toMatchObject({ ok: true, end: { ready: true } }); expect((await listImports(site)).map(({ status }) => status)).toEqual(["ready"]);
  });
});

describe("who may bring something in", () => {
  it("is an admin of the site, with our own page", async () => {
    const { look } = await example(), wanted = { days: look.stretches, mark: look.mark }, begun = await ann.run(() => beginUpload("s1", "csv", wanted)); if (!begun.ok) throw new Error(begun.error);
    for (const call of [() => beginUpload("s1", "csv", wanted), () => finishUpload("s1", begun.id, 1), () => undoImport("s1", begun.id), () => countImport("s1", begun.id), () => goOnImport("s1", begun.id), () => lookAtTool("s1", "datafast", "x", ""), () => readTool("s1", "datafast", "x", "", wanted)]) expect(await vic.run(call as () => Promise<unknown>)).toMatchObject({ ok: false });
    expect((await put(vic, begun.id, 0, "x")).status).toBe(403); expect(String(await vic.show(Imports, { site: "s1" }))).toContain("Only an editor or an admin can do this.");
    expect((await put(ann, begun.id, 0, "x", { "sec-fetch-site": "cross-site" })).status).toBe(403); expect((await put(ann, begun.id, 0, "x", { "content-type": "text/plain" })).status).toBe(403);
    const other = await makeSite("s2", {}), eve = await signedIn(await makeMember("eve@example.com", "admin", other.workspace_id));
    expect((await put(eve, begun.id, 0, "x")).status).toBe(other.workspace_id === site.workspace_id ? 422 : 404); expect(await eve.run(() => undoImport("s2", begun.id))).toEqual({ ok: true }); expect(await listImports(site)).toHaveLength(1);
  });
  it("waits while a workspace of the service is suspended", async () => {
    const off = hostedOn(); try {
      const { look } = await example(), wanted = { days: look.stretches, mark: look.mark }, begun = await ann.run(() => beginUpload("s1", "csv", wanted)); if (!begun.ok) throw new Error(begun.error);
      await sql("update frondsight.workspaces set suspended_at = now()"); forgetStanding(site.workspace_id); expect((await put(ann, begun.id, 0, "x")).status).toBe(402);
      for (const call of [() => beginUpload("s1", "csv", wanted), () => finishUpload("s1", begun.id, 1), () => undoImport("s1", begun.id)]) expect(await ann.run(call as () => Promise<unknown>)).toMatchObject({ ok: false, error: expect.stringMatching(/suspended/) });
    } finally { off(); }
  });
  it("cannot store what our page would not send", async () => {
    const mark = "1.2.abc", days = [["2026-01-01", "2026-01-02"]];
    for (const wanted of [null, {}, { days: [], mark }, { days: [["2026-01-02", "2026-01-01"]], mark }, { days: [["x", "y"]], mark }, { days, mark: "a b" }, { days: "2026", mark }]) expect(await ann.run(() => beginUpload("s1", "csv", wanted as never))).toEqual({ ok: false, error: "Look at what there is first, and then bring it in." });
    for (const source of ["own", "google", "constructor", ""]) expect(await ann.run(() => beginUpload("s1", source, { days, mark } as never))).toEqual({ ok: false, error: "Choose the tool that your numbers come from." });
    for (const pieces of [0, -1, 1e9, .5, "1" as never]) expect(await ann.run(() => finishUpload("s1", 1, pieces))).toMatchObject({ ok: false });
    for (const id of [-1, 1e12, "x" as never, 77]) expect(await ann.run(() => finishUpload("s1", id, 1))).toEqual({ ok: false, error: "This import was taken back. Load the page again." });
    for (const n of [99_999, 1.5]) expect((await put(ann, 1, n, "x")).status).toBe(422);
    expect(await sql("select 1 from frondsight.imports")).toEqual([]);
  });
});

describe("a tool with a key", () => {
  it("is looked at, read in the background, and tells the team when it is done", async () => {
    const visits = visitsFor("2026-09-20", 12), key = "dft" + "_abcdefgh12345678", website = "665f0b3c4d2e1a0012345678", there = await world(datafastWorld({ visits, admin: { "/websites": { data: [{ _id: website, domain: "example.com", name: "Example" }] } } }).say), mails: string[] = []; end = there.close;
    await sql("update frondsight.sites set alert_emails = '{ann@example.com}' where id = 's1'"); vi.spyOn(console, "log").mockImplementation((...given) => { mails.push(given.map(String).join(" ")); }); vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await ann.run(() => lookAtTool("s1", "datafast", "wrong", ""))).toMatchObject({ ok: false, error: expect.stringMatching(/not a key of DataFast/) });
    const several = await ann.run(() => lookAtTool("s1", "datafast", key, "")); expect(several).toMatchObject({ ok: true, found: { choices: [{ id: website }] } });
    const seen = await ann.run(() => lookAtTool("s1", "datafast", key, website)); if (!seen.ok || !("look" in seen.found)) throw new Error("no look");
    const { look } = seen.found, plan = planOf(look, await whatIsThere(site)); expect(await ann.run(() => readTool("s1", "datafast", key, website, { days: plan.days, mark: look.mark }, look.timezone))).toEqual({ ok: true });
    expect(String(await ann.show(Imports, { site: "s1" }))).toMatch(/DataFast, example\.com[^]*(Begins in a moment|questions)/); expect(JSON.stringify(await sql("select to_jsonb(i) as all from frondsight.imports i"))).not.toContain(key);
    for (let turn = 0; (await listImports(site))[0].status !== "ready"; turn++) { expect(turn).toBeLessThan(40); await runChores("outside", { chores: [chore], fresh: true }); }
    const all = Object.values(sumsBy(visits, visit => [visit.day])).reduce((sum, day) => sum + day.visits, 0), range = await periodOf(site, { from: "2026-09-20", to: "2026-10-01" }), web = await webOverview(site, range);
    expect(web.totals.visits).toBe(all); expect(web.totals.imported).toBe(web.totals.visitors); expect((await sql("select secret_enc from frondsight.imports"))[0].secret_enc).toBeNull();
  }, 40_000);
  it("stops when its key is gone, and goes on with another one", async () => {
    let gone = false; const visits = visitsFor("2026-09-20", 6), key = "dft" + "_abcdefgh12345678", website = "665f0b3c4d2e1a0012345678", there = await world(datafastWorld({ visits, first: () => (gone ? { status: 401, body: { error: "Unauthorized" } } : undefined) }).say); end = there.close; vi.spyOn(console, "error").mockImplementation(() => {});
    const seen = await ann.run(() => lookAtTool("s1", "datafast", key, website)); if (!seen.ok || !("look" in seen.found)) throw new Error("no look");
    const { look } = seen.found; await ann.run(() => readTool("s1", "datafast", key, website, { days: look.stretches, mark: look.mark }));
    gone = true; await runChores("outside", { chores: [chore], fresh: true }); const [{ id, error }] = await listImports(site); expect(error).toBeTruthy(); expect(String(await ann.show(Imports, { site: "s1" }))).toMatch(/Stopped[^]*Try again/);
    expect(await ann.run(() => goOnImport("s1", id, key, website))).toMatchObject({ ok: false }); gone = false; expect(await ann.run(() => goOnImport("s1", id, key, website))).toEqual({ ok: true });
    for (let turn = 0; (await listImports(site))[0].status !== "ready"; turn++) { expect(turn).toBeLessThan(40); await runChores("outside", { chores: [chore], fresh: true }); }
  }, 40_000);
});

it("counts nobody from another tool when it says how many of the visitors did something", () => {
  expect(rateOf({ unit: "count", key: "signups" }, { visitors: 110, imported: 100, signups: 5 })).toBe(.5); expect(rateOf({ unit: "count", key: "signups" }, { visitors: 100, imported: 100, signups: 0 })).toBeNull(); expect(rateOf({ unit: "count", key: "signups" }, { visitors: 10, signups: 5 })).toBe(.5);
});
