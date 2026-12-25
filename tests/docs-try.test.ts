/** A report asked from its page in the documentation: the same answer as for a program with a key, for whoever may see the site and for nobody else. */
import { signedIn, type Browser } from "./signed-in.ts";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import Chapter from "../app/(public)/docs/[...path]/page.tsx";
import { POST } from "../app/api/app/[site]/try/route.ts";
import { GET } from "../app/api/v1/reports/[name]/route.ts";
import { curlOf, filterOf } from "../lib/docs/asking.ts";
import { tryingOf } from "../lib/docs/trying.ts";
import { FILTER_NAMES, parseName } from "../lib/query/filters.ts";
import { askedIn } from "../lib/reports/asked.ts";
import { answerMcp } from "../lib/reports/mcp.ts";
import { reports } from "../lib/reports/registry.ts";
import { lacks } from "../lib/reports/rights.ts";
import { createKey } from "../lib/auth/keys.ts";
import { ROLES } from "../lib/auth/roles.ts";
import { readerFor } from "../lib/auth/oauth.ts";
import { Busy } from "../lib/core/gate.ts";
import { forgetStanding } from "../lib/workspace/standing.ts";

let off = () => {};
beforeEach(reset); afterEach(() => { off(); off = () => {}; vi.restoreAllMocks(); }); afterAll(stop);
const ask = async (browser: Browser, site: string, report: unknown, settings: unknown = "", body?: string) => { const answer = await browser.ask(POST as any, `/api/app/${site}/try`, { site }, { method: "POST", body: body ?? JSON.stringify({ report, settings }) }); return { status: answer.status, body: await answer.json() }; };

async function service() {
  off = hostedOn(); const ours = await workspaceIn("active"), theirs = await workspaceIn("active"); await makeSite("ours", { workspace_id: ours }); await makeSite("theirs", { workspace_id: theirs });
  for (const [site, page] of [["ours", "/pricing"], ["theirs", "/secret"]]) await insert("sessions", { id: randomUUID(), site_id: site, visitor_id: `v-${site}`, started_at: new Date(Date.now() - 60_000), last_at: new Date(), entry_path: page, exit_path: page, channel: "Email", country: "SE", pageviews: 1 });
  return { ours, vic: await signedIn(await makeMember("vic@example.com", "viewer", ours)), bob: await signedIn(await makeMember("bob@example.com", "admin", theirs)), nobody: await signedIn() };
}

describe("asking from a page of the documentation", () => {
  it("gives what a program with a read key gets, mistakes included", async () => {
    const { vic } = await service(), member = await makeMember("ann@example.com", "admin", (await sql("select workspace_id from frondsight.sites where id = 'ours'"))[0].workspace_id), key = await createKey("ours", "Report", "read", member.id);
    const program = async (name: string, settings: string) => { const answer = await GET(new Request(`https://stats.example.com/api/v1/reports/${name}?${settings}`, { headers: { authorization: `Bearer ${key}` } }), { params: Promise.resolve({ name }) }); return { status: answer.status, body: await answer.json() }; };
    // What moves with the clock between two questions is not what this is about.
    const still = (value: unknown) => JSON.parse(JSON.stringify(value).replace(/"\d{4}-\d\d-\d\dT[\d:.]+Z"/g, '"then"'));
    for (const [name, settings, status] of [["get_overview", "range=7d&filter.channel=Email", 200], ["get_breakdown", "by=page&filter.country=SE&filter.country=NO", 200], ["list_events", "", 200], ["get_bots", "unconfirmed=true", 200], ["get_overview", "range=soon", 400], ["get_overview", "filter.colour=red", 400], ["get_bots", "unconfirmed=perhaps", 400], ["run_funnel", "steps=[", 400], ["get_breakdown", "", 400]] as const) {
      const here = await ask(vic, "ours", name, settings), there = await program(name, settings); expect(here.status, `${name}?${settings}`).toBe(status); expect(still(here), `${name}?${settings}`).toEqual(still(there));
    }
    expect(JSON.stringify((await ask(vic, "ours", "get_breakdown", "by=page&range=7d")).body)).not.toContain("/secret");
  });
  it("is for whoever may see the site, and says to a stranger what it says about no site", async () => {
    const { ours, vic, bob, nobody } = await service();
    expect(await ask(vic, "ours", "get_overview")).toMatchObject({ status: 200 }); expect(await ask(nobody, "ours", "get_overview")).toEqual({ status: 401, body: { error: "Sign in again." } });
    const gone = { status: 404, body: { error: "This site no longer exists." } }; expect(await ask(bob, "ours", "get_overview")).toEqual(gone); expect(await ask(vic, "theirs", "get_overview")).toEqual(gone); expect(await ask(vic, "nothing", "get_overview")).toEqual(gone);
    await sql("update frondsight.workspaces set suspended_at = now() where id = $1", [ours]); forgetStanding(ours); expect((await ask(vic, "ours", "get_overview")).status).toBe(402);
  });
  it("says when it was no mistake of whoever asked, and nothing that belongs into the log", async () => {
    const { vic } = await service(), report = reports.find(({ name }) => name === "get_overview")!, assistant = (await readerFor(new Headers({ authorization: `Bearer ${await createKey("ours", "Report", "read")}` })))!, log = vi.spyOn(console, "error").mockImplementation(() => {}), run = vi.spyOn(report, "run");
    const broken = "The report could not be made. Try again in a moment.", busy = "There is a lot going on right now. Try again in a few seconds.";
    for (const [error, status, says] of [[new Error("timeout exceeded when trying to connect"), 503, busy], [Object.assign(new Error("terminating connection"), { code: "57P01" }), 503, busy], [new Busy(), 503, busy], [new TypeError("rows is undefined"), 500, broken], [Object.assign(new Error('relation "frondsight.x" does not exist'), { code: "42P01" }), 500, broken], [new Error("There is no event of that name."), 400, "There is no event of that name."]] as const) {
      run.mockRejectedValue(error); const answer = await vic.ask(POST as any, "/api/app/ours/try", { site: "ours" }, { method: "POST", body: JSON.stringify({ report: "get_overview", settings: "" }) });
      expect([answer.status, answer.headers.get("retry-after")], error.message).toEqual([status, status === 503 ? "5" : null]); expect((await answer.json()).error, error.message).toMatch(new RegExp(`^${says.replaceAll(".", "\\.")}`));
      const told = (await answerMcp(assistant, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_overview", arguments: {} } }, new Headers())).body as any; expect(told.result.isError).toBe(true); expect(told.result.content[0].text.startsWith(says), error.message).toBe(true);
    }
    // Everything that is not a sentence for whoever asked stands in the log, once for each of the two.
    expect(log).toHaveBeenCalledTimes(8);
  });
  it("ends when whoever asked has gone, without a word in the log", async () => {
    const { vic } = await service(), key = await createKey("ours", "Report", "read"), log = vi.spyOn(console, "error").mockImplementation(() => {}), blocker = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await blocker.connect();
    const stuck = async () => (await blocker.query("select count(*)::int as n from pg_locks where not granted and relation = 'frondsight.sessions'::regclass")).rows[0].n, until = async (n: number) => { while ((await stuck()) !== n) await new Promise(resolve => setTimeout(resolve, 5)); };
    for (const asks of [(signal: AbortSignal) => vic.ask(POST as any, "/api/app/ours/try", { site: "ours" }, { method: "POST", signal, body: JSON.stringify({ report: "get_overview", settings: "" }) }), (signal: AbortSignal) => GET(new Request("https://stats.example.com/api/v1/reports/get_overview", { signal, headers: { authorization: `Bearer ${key}` } }), { params: Promise.resolve({ name: "get_overview" }) })]) {
      await blocker.query("begin"); await blocker.query("lock table frondsight.sessions in access exclusive mode"); const gone = new AbortController(), answer = asks(gone.signal);
      // Three questions at once are what a workspace gets. The database can only stop what it has begun.
      await until(3); gone.abort(); expect((await answer).status).toBe(499); await until(0); await blocker.query("rollback");
    }
    expect(log).not.toHaveBeenCalled(); await blocker.end();
  });
  it("is not upset by nonsense", async () => {
    const { vic } = await service(), none = { status: 404, body: { error: "There is no such report." } };
    for (const report of ["nothing", "constructor", "__proto__", "", null, 7, ["get_overview"], { name: "get_overview" }]) expect(await ask(vic, "ours", report), String(report)).toEqual(none);
    for (const body of ["", "null", "[]", "5", "{", "\0", "x".repeat(40_000)]) expect(await ask(vic, "ours", "", "", body), body.slice(0, 10)).toEqual(none);
    // A long list of values is a question that was too long, and not a report that is not there.
    for (const body of ["x".repeat(40_001), JSON.stringify({ report: "get_overview", settings: `filter.page=${"x".repeat(50_000)}` })]) expect(await ask(vic, "ours", "", "", body)).toEqual({ status: 413, body: { error: "The settings are larger than 40 kB. Ask for less at once." } });
    for (const settings of [null, 7, { range: "7d" }]) expect((await ask(vic, "ours", "get_overview", settings)).status, "whatever is no text is no setting").toBe(200);
  });
});

describe("the form on the page of a report", () => {
  it("has a field for every setting, and every filter with all that can stand behind its name", () => {
    for (const { name, input } of reports) {
      const { fields, filters } = tryingOf(name)!, wanted = Object.keys(input.properties); expect([...fields.map(field => field.name), ...(filters.length ? ["filters"] : [])].sort(), name).toEqual(wanted.sort()); expect(fields.filter(field => field.needed).map(field => field.name).sort()).toEqual([...(input.required ?? [])].sort());
      if (filters.length) expect(filters.flatMap(({ key, tests }) => tests.map(test => key + test)).sort()).toEqual([...FILTER_NAMES, "account:", "account:.not", "account:.has", "account:.hasnt"].sort());
      // It begins with settings that fit any site, so that a click on the button brings numbers wherever nothing else is needed.
      for (const { name: field, start, options } of fields) if (start !== undefined) { expect(options === undefined || options.includes(start), `${name}: ${field}`).toBe(true); expect(field).not.toMatch(/_id$|^(event|goal)$/); }
    }
    expect(tryingOf("nothing")).toBeUndefined(); expect(tryingOf("constructor")).toBeUndefined(); expect(tryingOf("events")).toBeUndefined();
  });
  it("answers at the first click wherever nothing has to be filled in, and says what is missing where a funnel has to be named", async () => {
    const { ours, vic } = await service(), amy = await signedIn(await makeMember("amy@example.com", "admin", ours));
    // Search terms wait until somebody opens them to programs.
    for (const { name } of reports.filter(report => report.name !== "get_search_terms")) {
      const { fields } = tryingOf(name)!; if (fields.some(field => field.needed && !field.start)) continue; const settings = new URLSearchParams(fields.flatMap(({ name, start }) => (start ? [[name, start]] : []))).toString();
      for (const [who, role] of [[vic, "viewer"], [amy, "admin"]] as const) {
        const { status, body } = await ask(who, "ours", name, settings), says = `${role}: ${name}?${settings}`; if (lacks(name, ROLES[role].rights)) { expect([status, body.code], says).toEqual([403, "no_right"]); continue; }
        expect([status, body.error], says).toEqual("funnel_id" in reports.find(report => report.name === name)!.input.properties && status !== 200 ? [400, "Give a funnel_id, or steps."] : [200, undefined]);
      }
    }
  });
  it("is there for whoever has a site, and says to everybody else how to get there", async () => {
    const { vic, nobody } = await service(), show = async (browser: Browser, path: string) => { browser.headers.set("x-path", `/docs/${path}`); return (await browser.show(Chapter, { path: path.split("/") } as any)).replaceAll("<!-- -->", ""); };
    const form = await show(vic, "api/get_breakdown"); expect(form).toMatch(/<h2 id="try-it">/); expect(form).toMatch(/<select name="by" required=""/); expect(form).toContain('<input type="hidden" name="site" value="ours"/>'); expect(form.indexOf('id="try-it"')).toBeGreaterThan(form.indexOf('id="ask"')); expect(form.indexOf('id="settings"')).toBeGreaterThan(form.indexOf('id="try-it"')); expect(form.match(/href="#try-it"/g)).toHaveLength(3);
    const out = await show(nobody, "api/get_breakdown"); expect(out).toContain('href="/login?next=%2Fdocs%2Fapi%2Fget_breakdown">Sign in</a> to ask with your own numbers.'); expect(out).not.toContain('name="by"');
    const fresh = await signedIn(await makeMember("jo@example.com", "viewer", null)); expect(await show(fresh, "api/get_breakdown")).toContain("As soon as there is");
    // An address that takes data is not tried out, because it would write something.
    for (const path of ["api/events", "api/spend", "api"]) expect(await show(vic, path), path).not.toContain("try-it");
  });
  it("asks by a property of an account as well, whatever that is called", async () => {
    const { vic } = await service(); for (const [id, plan] of [["a1", "Pro"], ["a2", "Free"]]) await insert("accounts", { id, site_id: "ours", props: { plan, "it's 100% \"fun\" & more": "yes", "plan.not": plan }, last_seen_at: new Date() });
    for (const [property, test, value, means] of [["plan", "", "Pro", "is"], ["plan", ".not", "Pro", "not"], ["plan", ".has", "ro", "has"], ["it's 100% \"fun\" & more", "", "yes", "is"], ["plan.not", "", "Pro", "is"], [" plan ", "", "Pro", "is"]] as const) {
      const name = filterOf("account:", test, property); expect(parseName(name.slice("filter.".length)), name).toMatchObject({ key: `account:${property.trim()}`, test: means });
      const { status, body } = await ask(vic, "ours", "list_accounts", new URLSearchParams([[name, value]]).toString()); expect([status, body.accounts?.length], name).toEqual([200, property.startsWith("it") ? 2 : 1]);
    }
    expect(filterOf("channel", ".not")).toBe("filter.channel.not"); expect(filterOf("visits", ".least", "left from before")).toBe("filter.visits.least");
    // In an address the name of a setting is written like its value, and to a command line a quotation mark is the end.
    const strange = filterOf("account:", "", "it's 100% \"fun\" & more"), written = /'([^']+)'/.exec(curlOf("list_accounts", [["sort", "revenue"], [strange, "a b"]]))![1]; expect(askedIn(new URLSearchParams(`${written.split("=")[0]}=a+b`))).toEqual({ filters: { [strange.slice("filter.".length)]: ["a b"] } });
    expect(curlOf("list_accounts", [[strange, "Pro"]])).toContain(`/list_accounts?filter.account:it%27s%20100%25%20%22fun%22%20%26%20more=Pro"`); expect(curlOf("list_accounts", [[filterOf("account:", "", "plan"), "Pro"]])).toContain(`/list_accounts?filter.account:plan=Pro"`);
  });
  it("shows the same question for a command line, whatever stands in the fields", () => {
    expect(curlOf("get_overview", [], { address: "https://stats.example.com", key: "fs_read_..." })).toBe('curl "https://stats.example.com/api/v1/reports/get_overview" \\\n  -H "Authorization: Bearer fs_read_..."');
    const hostile = "x' ; rm -rf ~ #\" $(id) `id` &a=1", line = curlOf("get_overview", [["range", "7d"], ["filter.channel.has", hostile]]); expect(line).toContain(`--data-urlencode 'filter.channel.has=x'\\'' ; rm -rf ~ #" $(id) \`id\` &a=1'`);
    expect(askedIn(new URLSearchParams([["filter.channel.has", hostile]]))).toEqual({ filters: { "channel.has": [hostile] } });
  });
});
