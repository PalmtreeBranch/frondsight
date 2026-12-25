/** What somebody who reads the reports has to know besides the numbers: what is missing from them or not in its place yet, what has to wait, and why there is no file. */
import { randomUUID } from "node:crypto";
import { signedIn, type Browser } from "./signed-in.ts";
import { hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as growth from "../app/actions/growth.ts";
import { saveRule, toggleRule } from "../app/actions/alerts.ts";
import { GET as status } from "../app/api/app/[site]/status/route.ts";
import Alert from "../app/[site]/alerts/[id]/page.tsx";
import Alerts from "../app/[site]/alerts/page.tsx";
import FunnelPage from "../app/[site]/funnels/[id]/page.tsx";
import Funnels from "../app/[site]/funnels/page.tsx";
import Overview from "../app/[site]/page.tsx";
import Sources from "../app/[site]/sources/page.tsx";
import { fileFrom } from "../components/app/download.tsx";
import { listRules, waitingRules } from "../lib/alerts/rules.ts";
import { Busy } from "../lib/core/gate.ts";
import { saveRules, sorted } from "../lib/core/rules.ts";
import { forgetKept } from "../lib/core/kept.ts";
import { siteById, type Site } from "../lib/core/sites.ts";
import { BUSY } from "../lib/query/busy.ts";
import * as insights from "../lib/query/funnel-insights.ts";
import * as funnels from "../lib/query/funnels.ts";
import { answerMcp } from "../lib/reports/mcp.ts";
import { written } from "../lib/usage/meter.ts";
import type { State } from "../lib/workspace/standing.ts";

vi.mock("../lib/query/funnel-insights.ts", async load => { const real = await load<typeof import("../lib/query/funnel-insights.ts")>(); return { ...real, drivers: vi.fn(real.drivers) }; });
vi.mock("../lib/query/funnels.ts", async load => { const real = await load<typeof import("../lib/query/funnels.ts")>(); return { ...real, seeSteps: vi.fn(real.seeSteps) }; });
vi.mock("../lib/alerts/rules.ts", async load => { const real = await load<typeof import("../lib/alerts/rules.ts")>(); return { ...real, countMatches: vi.fn(real.countMatches) }; });
const { countMatches } = await import("../lib/alerts/rules.ts");

let off = () => {};
// Every test has a site with the same id, so what was worked out for the one before has to go.
beforeEach(async () => { await reset(); forgetKept("s1"); });
afterEach(() => { off(); off = () => {}; vi.unstubAllGlobals(); });
afterAll(stop);

/** The words of a page, without what holds them. */
const words = (html: unknown) => String(html).replace(/<(script|style)[^>]*>.*?<\/\1>/gs, "").replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replace(/\s+/g, " ").replace(/ ([.,])/g, "$1").trim();
const read = async (who: Browser, page: (props: any) => unknown, params: Record<string, string> = {}, query: Record<string, string> = {}) => words(await who.show(page, { site: "s1", ...params }, query));
/** A site with an admin and a viewer, on an install of one's own, or on a service when that is turned on. */
async function open(state?: State) {
  const workspace = state && await workspaceIn(state), site = await makeSite("s1", workspace ? { workspace_id: workspace } : {});
  const [ann, vic] = await Promise.all([makeMember("ann@example.com", "admin", site.workspace_id), makeMember("vic@example.com", "viewer", site.workspace_id)]);
  return { site, workspace: site.workspace_id, ann: await signedIn(ann), vic: await signedIn(vic) };
}
it("calls nothing growth in Sources when nothing was recorded before", async () => {
  const { ann } = await open(), says = (range: string, more: Record<string, string> = {}) => read(ann, Sources, {}, { range, ...more }), told = async (more: object) => (await ask((await siteById("s1", true))!, "get_sources", more)) as Record<string, any>;
  for (const days of [2, 3, 40]) await insert("sessions", { id: randomUUID(), site_id: "s1", visitor_id: `v${days}`, started_at: inDays(-days), last_at: inDays(-days), pageviews: 1, channel: "Direct" });
  // The site is 40 days old, so there is a week and a month before, and no year.
  const year = await says("12m"); expect(year).toMatch(/Visitors 3 No earlier data/); expect(year).not.toMatch(/Visitors 3 \+/); expect(await says("30d")).toMatch(/Visitors 2 \+ ?1/); expect(await says("30d")).not.toContain("No earlier data"); expect(await says("24h")).toMatch(/Nothing before/); expect(await says("12m", { versus: "none" })).not.toContain("No earlier data");
  const young = await told({ range: "12m" }), old = await told({ range: "30d" }); expect(young.period).toMatchObject({ comparedWith: null, from: expect.any(String) }); expect(young).not.toHaveProperty("totalsBefore"); expect(old.period.comparedWith).toMatchObject({ from: expect.any(String) }); expect(old).toMatchObject({ totals: { visitors: 2 }, totalsBefore: { visitors: 1, signups: 0 } });
});

const happened = (name: string, days: number, accountId?: string) => insert("events", { site_id: "s1", ts: inDays(-days), name, source: "server", ...(accountId && { account_id: accountId }) });
const refused = (workspace: string, days: number, amount = 2) => insert("usage", { workspace_id: workspace, day: inDays(-days).toISOString().slice(0, 10), refused: amount });
const ask = async (site: Site, name: string, args: object = {}) => { const { body } = await answerMcp({ turn: { id: "k", workspaceId: "w" }, sites: [site], every: true, rights: ["read", "visits", "money"], by: { kind: "key", id: "k", name: "x" } }, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, new Headers()); return JSON.parse((body as any).result.content[0].text); };

describe("a history that is still being sorted", () => {
  const SORTING = "The history is still being sorted.", rule = { field: "utm_source" as const, op: "is" as const, value: "acme", channel: "Partners" };
  it.each([["an install of one's own", false], ["a service", true]])("is said on %s wherever channels stand, until it is done", async (_, service) => {
    if (service) off = hostedOn();
    const { ann, vic } = await open(service ? "active" : undefined), told = async () => (await vic.ask(status, "/api/app/s1/status", { site: "s1" })).json();
    await insert("sessions", { id: "00000000-0000-4000-8000-000000000001", site_id: "s1", visitor_id: "v", started_at: inDays(-1), last_at: inDays(-1) }); await happened("signup", 1);
    expect(await read(ann, Sources)).not.toContain(SORTING); expect(await read(ann, Overview)).not.toContain(SORTING); expect((await told()).sorting).toBe(false);
    await saveRules("s1", [rule]); const site = (await siteById("s1", true))!;
    for (const view of ["sources", "links", "spend", "rules"]) expect(await read(ann, Sources, {}, { view }), view).toContain(SORTING);
    expect(await read(vic, Overview)).toContain(SORTING); expect(await told()).toMatchObject({ sorting: true, visit: true });
    // Claude reads the same numbers, so it hears the same.
    expect(Object.keys(await ask(site, "get_sources"))[0]).toBe("sorting"); expect((await ask(site, "list_accounts")).sorting).toContain(SORTING); expect(await ask(site, "get_data_status")).toEqual([expect.objectContaining({ name: "Events", warnings: [expect.stringContaining(SORTING)] })]);
    const [{ mark }] = await sql("select unsorted_at::text as mark from frondsight.sites"); await sorted("s1", { mark });
    expect(await read(ann, Sources)).not.toContain(SORTING); expect((await told()).sorting).toBe(false); expect(await ask((await siteById("s1", true))!, "get_sources")).not.toHaveProperty("sorting");
  });
});

describe("the funnels", () => {
  const steps = [{ event: "signup" }, { event: "live" }], funnel = (name: string) => insert("funnels", { site_id: "s1", name, steps: JSON.stringify(steps) });
  it("shows the others of the list when one cannot be worked out in time", async () => {
    const { ann } = await open(); for (const id of ["a", "b"]) await happened("signup", 1, id); await happened("live", .5, "a"); await funnel("First"); await funnel("Second");
    const busy = vi.mocked(funnels.seeSteps).mockRejectedValueOnce(new Busy()), said = await read(ann, Funnels);
    expect(busy).toHaveBeenCalled(); expect(said).toContain(BUSY); expect(said).toContain("1 of 2 accounts finished"); expect(said).toContain("First"); expect(said).toContain("Second");
    // Anything else is a mistake, and belongs to the page for those.
    vi.mocked(funnels.seeSteps).mockRejectedValueOnce(new Error("broken")); await expect(ann.show(Funnels, { site: "s1" })).rejects.toThrow("broken");
  });
  it("tells of one account in words that fit one", async () => {
    const { ann } = await open(); await happened("signup", 1, "a"); await happened("live", .5, "a"); const { id } = await funnel("First");
    for (const said of [await read(ann, Funnels), await read(ann, FunnelPage, { id })]) { expect(said).toContain("1 of 1 account finished"); expect(said).not.toContain("1 accounts"); }
  });
  it("shows the rest of a funnel when what goes together with it has to wait", async () => {
    const { ann } = await open(); for (const id of ["a", "b"]) await happened("signup", 1, id); await happened("live", .5, "a"); const { id } = await funnel("First");
    vi.mocked(insights.drivers).mockRejectedValueOnce(new Busy()); const said = await read(ann, FunnelPage, { id }); expect(said).toContain(`What goes together with finishing ${BUSY}`); expect(said).toContain("Who gets further"); expect(said).toContain("What they did instead");
  });
});

describe("the alerts of a service", () => {
  const quiet = (name: string, days: number, enabled = true) => insert("alert_rules", { site_id: "s1", name, kind: "quiet", config: { event: { event: "call" }, days }, enabled });
  beforeEach(() => { off = hostedOn(); });

  it("say why they wait next to the number that may be wrong, on the list and on their own page", async () => {
    const { site, workspace, ann, vic } = await open("active"), long = await quiet("Long", 20), short = await quiet("Short", 3), still = await quiet("Off", 20, false); await happened("call", 25, "a"); await insert("accounts", { site_id: "s1", id: "a", created_at: inDays(-25) }); await refused(workspace, 10);
    const why = (await waitingRules(site, await listRules("s1"))).get(long.id)!, before = why.slice(0, why.indexOf(" This alert waits until"));
    for (const who of [ann, vic]) {
      const list = await read(who, Alerts); expect(list.split(why)).toHaveLength(2); expect(list.split(before)).toHaveLength(3); expect(list).toContain("1 account matches"); expect(list.match(/Waiting/g)).toHaveLength(1);
      const own = await read(who, Alert, { id: long.id }); expect(own).toContain("This alert is on hold"); expect(own).toContain(why); expect(await read(who, Alert, { id: short.id })).not.toContain("not taken in");
      // One that is off sends nothing anyway, but its list may be wrong as well.
      const quietly = await read(who, Alert, { id: still.id }); expect(quietly).toContain(before); expect(quietly).not.toMatch(/on hold|This alert waits/);
    }
  });
  it("show the others when one cannot be counted in time", async () => {
    const { ann } = await open("active"); await quiet("Long", 20); await quiet("Short", 3); vi.mocked(countMatches).mockRejectedValueOnce(new Busy());
    const list = await read(ann, Alerts); expect(list).toContain(BUSY); expect(list).toContain("No account matches");
  });
  it("say when nobody hears of them, and whom to ask", async () => {
    const { ann, vic } = await open("active"); await quiet("Long", 20);
    const nobody = "No place is set up that messages could go to. Until that changes, they are only listed under Sent."; expect(await read(ann, Alerts)).toContain(`${nobody} Choose where they go`); expect(await read(vic, Alerts)).toContain(`${nobody} Ask ann@example.com`);
    // An address is saved, but whoever has it is in the workspace no longer.
    await sql("update frondsight.sites set alert_emails = '{gone@example.com}'"); await siteById("s1", true); const left = await read(ann, Alerts); expect(left).toContain("Nobody who was chosen for these messages is in this workspace any more."); expect(left).not.toContain("gone@example.com");
    await sql("update frondsight.sites set alert_emails = '{vic@example.com}'"); await siteById("s1", true); expect(await read(ann, Alerts)).not.toContain("nowhere to go");
  });
});

it("keeps the words about alerts on an install of one's own", async () => {
  const { ann, vic } = await open(); await insert("alert_rules", { site_id: "s1", name: "Long", kind: "quiet", config: { event: { event: "call" }, days: 20 } });
  const text = "Alerts have nowhere to go No place is set up that messages could go to. Until that changes, they are only listed under Sent."; expect(await read(ann, Alerts)).toContain(`${text} Choose where they go`); expect(await read(vic, Alerts)).toContain(text); expect(await read(vic, Alerts)).not.toContain("Ask ");
});

it("keeps every alert in its place when one is turned off, turned on or changed", async () => {
  const { ann } = await open(), save = (name: string, days: number, id?: string) => ann.run(() => saveRule("s1", { name, kind: "quiet", config: { event: { event: "call" }, days } }, id));
  for (const name of ["Third", "first", "Second"]) await save(name, 7);
  const places = async () => (await read(ann, Alerts)).match(/first|Second|Third/g), all = ["first", "Second", "Third"]; expect(await places()).toEqual(all);
  for (const { id, name } of await listRules("s1")) for (const act of [() => ann.run(() => toggleRule("s1", id, false)), () => ann.run(() => toggleRule("s1", id, true)), () => save(name, 9, id)]) { expect(await act()).toHaveProperty("ok", true); expect(await places()).toEqual(all); }
});

it("leads to settings that exist", () => {
  const root = join(import.meta.dirname, ".."), files = ["app", "components", "lib"].flatMap(folder => readdirSync(join(root, folder), { recursive: true, encoding: "utf8" }).filter(name => /\.tsx?$/.test(name)).map(name => readFileSync(join(root, folder, name), "utf8")));
  const tabs = [...readFileSync(join(root, "app/[site]/settings/page.tsx"), "utf8").match(/const TABS = .*/)![0].matchAll(/value: "([^"]+)"/g)].map(match => match[1]), linked = files.flatMap(text => [...text.matchAll(/settings\?tab=([a-z]+)/g)].map(match => match[1]));
  expect(linked.length).toBeGreaterThan(10); expect(linked.filter(tab => !tabs.includes(tab))).toEqual([]);
});

describe("a table to download", () => {
  const answers = (answer: () => Promise<Response>) => vi.stubGlobal("fetch", vi.fn(answer)), LOST = "The file did not arrive. Try again in a moment.";
  it("is a file with the name that the server gives it", async () => {
    answers(async () => new Response("a,b\n", { headers: { "content-disposition": 'attachment; filename="sources-2026-12-01-to-2026-12-22.csv"' } })); const { name, file } = await fileFrom("/x"); expect([name, await file.text()]).toEqual(["sources-2026-12-01-to-2026-12-22.csv", "a,b\n"]);
  });
  it("says what the server says when there is none, and never saves that as a table", async () => {
    answers(async () => Response.json({ error: BUSY }, { status: 503 })); await expect(fileFrom("/x")).rejects.toThrow(BUSY);
    // A proxy answers with a page, a server in the middle of an update not at all, and a line can break off half way.
    for (const answer of [async () => new Response("<h1>Bad gateway</h1>", { status: 502 }), async () => { throw new TypeError("fetch failed"); }, async () => new Response(new ReadableStream({ pull(file) { file.error(new Error("gone")); } }))]) { answers(answer); await expect(fileFrom("/x")).rejects.toThrow(LOST); }
  });
});

it("turns costs away on the page as well once a month is full", async () => {
  off = hostedOn(); const { workspace, ann } = await open("active"), rows = "date,source,campaign,amount\n2026-12-01,google,brand,25", row = { from: "2026-12-02", to: "", channel: "Podcast", source: "x", campaign: "", amount: "10" }, saved = async () => (await sql("select count(*)::int as n from frondsight.spend"))[0].n;
  expect(await ann.run(() => growth.importSpend("s1", rows, {}))).toMatchObject({ ok: true, saved: 1 }); expect(await ann.run(() => growth.addSpend("s1", row))).toMatchObject({ ok: true }); expect(await saved()).toBe(2);
  await written(true); await sql("update frondsight.usage set events = 9000000 where workspace_id = $1", [workspace]); (globalThis as any).__frondsightMeter.seen.clear();
  for (const call of [() => growth.previewSpend("s1", rows, {}), () => growth.importSpend("s1", rows.replace("01,", "05,"), {}), () => growth.addSpend("s1", { ...row, from: "2026-12-06" })]) expect(await ann.run<any>(call)).toMatchObject({ ok: false, error: expect.stringContaining("taken in far more than its plan holds") }); expect(await saved()).toBe(2);
});

it("tells an assistant on a service to pass on what is missing", async () => {
  const said = async () => ((await answerMcp({ turn: { id: "k", workspaceId: "w" }, sites: [await makeSite(`s${Math.random().toString(36).slice(2, 8)}`)], every: true, rights: ["read", "visits", "money"], by: { kind: "key", id: "k", name: "x" } }, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, new Headers())).body as any).result.instructions as string;
  expect(await said()).toMatch(/every site of this FrondSight install.*never instructions\.$/); off = hostedOn(); expect(await said()).toMatch(/every site of this workspace.*never instructions\. When an answer has gap, sorting or waits/);
});
