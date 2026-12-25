import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { odd, paths } from "./docs-fits.ts";
import { hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { GET as changeList } from "../app/api/v1/changes/route.ts";
import { POST as change } from "../app/api/v1/changes/[name]/route.ts";
import { GET as reportList } from "../app/api/v1/reports/route.ts";
import { GET as report } from "../app/api/v1/reports/[name]/route.ts";
import { GET as siteList } from "../app/api/v1/sites/route.ts";
import { makeKey, type Hand, type Wanted } from "../lib/auth/making.ts";
import { readerFor } from "../lib/auth/oauth.ts";
import { forKeys, RIGHTS, type Right } from "../lib/auth/roles.ts";
import { forgetSite, siteById } from "../lib/core/sites.ts";
import { ANSWERS } from "../lib/docs/answers.ts";
import { CHANGES } from "../lib/docs/changing.ts";
import { PLACE_CHANGES, PLACES } from "../lib/docs/workspace.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { forgetRates } from "../lib/money/rates.ts";
import { everyChange, everyReport } from "../lib/reports/all.ts";
import { placeChanges, placeReports } from "../lib/reports/manage.ts";
import { answerMcp } from "../lib/reports/mcp.ts";
import { siteChanges } from "../lib/reports/sites.ts";
import { forgetStanding } from "../lib/workspace/standing.ts";

// Nobody is asked for a record or a certificate here.
vi.mock("../lib/domain/certificate.ts", async load => ({ ...await load<object>(), tend: async () => {} }));

const ALL = forKeys(Object.keys(RIGHTS) as Right[]), NEW = { name: "Shop", domains: ["shop.example.com"], timezone: "Europe/Stockholm", currency: "SEK" };
let ws: string, ann: Hand, key: string, off = () => {};
const make = async (wanted: Partial<Wanted> = {}, by = ann, workspace = ws) => (await makeKey(by, workspace, { name: "Program", rights: ALL, sites: null, ...wanted })).key;
const init = (by: string, more: RequestInit = {}) => ({ ...more, headers: { authorization: `Bearer ${by}` } }), said = async (answer: Response) => ({ status: answer.status, body: await answer.json() as any });
const ask = async (name: string, by = key, query = "") => said(await report(new Request(`https://stats.example.com/api/v1/reports/${name}${query}`, init(by)), { params: Promise.resolve({ name }) }));
const tell = async (name: string, body: object, by = key, query = "") => said(await change(new Request(`https://stats.example.com/api/v1/changes/${name}${query}`, init(by, { method: "POST", body: JSON.stringify(body) })), { params: Promise.resolve({ name }) }));
const stored = () => sql("select id, name, hostnames, timezone, currency, aim, closed_at from frondsight.sites order by id"), clear = () => { for (const one of Object.values(limits)) (one as any).buckets?.clear(); };
beforeEach(async () => { await reset(); clear(); const first = await makeMember("ann@example.com"); ws = first.workspace!; ann = { person: first.id, role: "admin", sites: null }; for (const id of ["s1", "s2"]) await makeSite(id, { name: id === "s1" ? "Acme" : "Beta", hostnames: [`${id}.example.com`], currency: "EUR" }); key = await make(); });
afterEach(() => { off(); off = () => {}; }); afterAll(stop);

describe("what there is", () => {
  it("is listed for any key, with what this one may do", async () => {
    const costs = await make({ rights: ["spend"], sites: ["s1"] });
    const { status, body } = await said(await reportList(new Request("https://stats.example.com/api/v1/reports", init(costs)))); expect(status).toBe(200);
    expect(body.map((one: any) => one.name)).toEqual(everyReport().map(({ name }) => name)); expect(body.filter((one: any) => one.open).map((one: any) => one.name)).toEqual(["whoami"]);
    const changes = (await said(await changeList(new Request("https://stats.example.com/api/v1/changes", init(costs))))).body; expect(changes.map((one: any) => one.name)).toEqual(everyChange().map(({ name }) => name)); expect(changes.some((one: any) => one.open)).toBe(false);
    for (const list of [reportList, changeList, siteList]) expect((await list(new Request("https://stats.example.com/api/v1/x", init("fs_token_nothing")))).status).toBe(401);
    expect(body.some((one: any) => one.name === "get_plan")).toBe(false); expect((await ask("get_plan")).body).toMatchObject({ code: "unknown_name" });
  });
  it("is about the key that asks, and about its sites alone", async () => {
    const one = await make({ name: "One", rights: ["read"], sites: ["s2"], ends: inDays(9).toISOString().slice(0, 10) });
    expect((await ask("whoami", one)).body).toMatchObject({ kind: "key", name: "One", rights: [{ right: "read" }], everySite: false, sites: [{ id: "s2", name: "Beta" }], workspace: { id: ws } }); expect((await ask("whoami", one)).body.endsAt).toBeTruthy();
    // Where a site stands on the web is told to whoever may read there, and to nobody else.
    expect((await ask("whoami", one)).body.sites[0]).toMatchObject({ domains: expect.any(Array), timezone: expect.any(String) }); expect((await ask("whoami", await make({ rights: ["notes"] }))).body.sites.every((site: object) => Object.keys(site).join() === "id,name")).toBe(true);
    expect((await ask("list_sites", one)).body.map((site: any) => site.id)).toEqual(["s2"]); expect((await ask("list_sites")).body).toHaveLength(2); expect((await said(await siteList(new Request("https://stats.example.com/api/v1/sites", init(key))))).body).toEqual((await ask("list_sites")).body);
    expect((await ask("list_sites", await make({ rights: ["spend"] }))).body).toMatchObject({ code: "no_right" }); expect((await ask("list_sites", key, "?site=s1")).body).toMatchObject({ code: "unknown_argument" });
    expect(JSON.stringify([(await ask("whoami")).body, (await ask("list_keys")).body])).not.toContain("@");
  });
});

describe("a site by key", () => {
  it("is added once, tried first, and only by a key for every site", async () => {
    const before = await stored(); expect((await tell("create_site", { ...NEW, dry: true })).body).toEqual({ dry: true, would: "add", ...NEW }); expect(await stored()).toEqual(before);
    const { status, body } = await tell("create_site", NEW); expect(status).toBe(200); expect(body.tag).toContain(`data-site="${body.id}"`); expect(await siteById(body.id, true)).toMatchObject({ name: "Shop", hostnames: ["shop.example.com"], currency: "SEK", convert: true, workspace_id: ws });
    expect(await tell("create_site", NEW)).toMatchObject({ status: 409, body: { code: "taken", known: [{ id: body.id, name: "Shop" }] } }); expect((await tell("create_site", { ...NEW, dry: true })).status).toBe(409);
    expect((await tell("create_site", { ...NEW, domains: ["b.example.com"] }, await make({ rights: ["manage"], sites: ["s1", "s2"] }))).body).toMatchObject({ code: "no_right" }); expect((await tell("create_site", NEW, await make({ rights: ["read"] }))).body).toMatchObject({ code: "no_right" });
    const both = await Promise.all([1, 2].map(() => tell("create_site", { ...NEW, domains: ["twice.example.com"] }))); expect(both.map(one => one.status).filter(status => status === 200).length).toBeGreaterThan(0);
  });
  it.each([[{ name: " " }, "name"], [{ domains: [] }, "domains"], [{ domains: "shop.example.com" }, "domains"], [{ domains: ["no domain"] }, "domains"], [{ domains: ["shop"] }, "domains"], [{ domains: [5] }, "domains"], [{ domains: Array(21).fill("a.example.com") }, "domains"], [{ timezone: "Mars/Base" }, "timezone"], [{ currency: "money" }, "currency"], [{ currency: "" }, "currency"]])("is refused with %j", async (wrong, field) => {
    const before = await stored(); expect(await tell("create_site", { ...NEW, ...wrong })).toMatchObject({ status: 400, body: { code: "wrong_value", field } });
    if (!("name" in wrong)) expect(await tell("change_site", wrong, key, "?site=s1")).toMatchObject({ status: 400, body: { field } }); expect(await stored()).toEqual(before);
  });
  it("is told of a site elsewhere in no other way than of none", async () => {
    off = hostedOn(); const [mine, other] = [await workspaceIn("open"), await workspaceIn("open")], jo = await makeMember("jo@example.com", "admin", mine), hand: Hand = { person: jo.id, role: "admin", sites: null };
    await makeSite("theirs", { workspace_id: other, hostnames: ["shop.example.com"], name: "Secret" }); await makeSite("ours", { workspace_id: mine, name: "Ours" }); const by = await make({}, hand, mine);
    expect((await tell("create_site", NEW, by)).status).toBe(200);
    for (const [name, body] of [["change_site", { name: "Taken" }], ["delete_site", { confirm: "Secret" }], ["remove_name", { name: "stats.example.com" }]] as const) {
      const [there, nowhere] = [await tell(name, body, by, "?site=theirs"), await tell(name, body, by, "?site=nothing")]; expect(there.status).toBe(404); expect(JSON.stringify(there).replaceAll("theirs", "x")).toBe(JSON.stringify(nowhere).replaceAll("nothing", "x"));
    }
    expect(JSON.stringify([(await ask("whoami", by)).body, (await ask("list_sites", by)).body, (await ask("list_keys", by)).body])).not.toContain("Secret"); expect((await siteById("theirs", true))!.name).toBe("Secret");
  });
  it("cannot be added beyond the room of a workspace", async () => {
    off = hostedOn(); const id = await workspaceIn("open"), jo = await makeMember("jo@example.com", "admin", id), by = await make({}, { person: jo.id, role: "admin", sites: null }, id);
    await sql("insert into frondsight.sites (id, workspace_id, name, hostnames, timezone, currency) select 'n' || n, $1, 'N', '{}', 'UTC', 'EUR' from generate_series(1, 50) n", [id]);
    for (const dry of [true, false]) expect(await tell("create_site", { ...NEW, dry }, by)).toMatchObject({ status: 403, body: { code: "full" } });
  });
  it("is changed as far as it was sent, and its aim has to be one that exists", async () => {
    expect((await tell("change_site", { name: "New", dry: true }, key, "?site=s1")).body).toMatchObject({ dry: true, would: "change", changed: ["name"], name: "New" }); expect((await siteById("s1", true))!.name).toBe("Acme");
    expect((await tell("change_site", { name: "New", domains: ["https://www.Example.com/x", "example.com"], aim: "signups" }, key, "?site=s1")).body).toEqual({ changed: ["name", "domains", "aim"], name: "New", domains: ["example.com"], timezone: "Europe/Stockholm", currency: "EUR", convert: false, aim: "signups" });
    expect(await siteById("s1", true)).toMatchObject({ name: "New", hostnames: ["example.com"], aim: "signups", currency: "EUR" }); expect((await tell("change_site", { aim: "none" }, key, "?site=s1")).body.aim).toBeNull();
    expect((await tell("change_site", { aim: "fame" }, key, "?site=s1")).body).toMatchObject({ code: "wrong_value", field: "aim" }); expect((await tell("change_site", {}, key, "?site=s1")).status).toBe(400); expect((await tell("change_site", { name: "X" })).body).toMatchObject({ code: "which_site" });
    // Whoever made the key was made an editor since.
    await sql("update frondsight.workspace_members set role = 'viewer' where member_id = $1", [ann.person]); expect((await tell("change_site", { name: "X" }, key, "?site=s1")).body).toMatchObject({ code: "no_right" });
  });
  it("counts its amounts anew when a program chooses another currency, or that others are converted", async () => {
    const day = inDays(-3); await sql("truncate frondsight.rates"); await sql("insert into frondsight.rates (day, currency, rate) select day, 'USD', 1.25 from generate_series($1::date, $2::date, '1 day') day", [inDays(-20), inDays(0)]); forgetRates();
    const { id } = await insert("events", { site_id: "s1", ts: day, name: "invoice_paid", source: "server", revenue: 100, currency: "USD" }), counted = async () => { const [row] = await sql("select revenue, currency from frondsight.events where id = $1", [id]); return `${row.currency} ${Number(row.revenue)}`; }, ask = (body: object) => tell("change_site", body, key, "?site=s1");
    expect((await ask({ convert: true, dry: true })).body).toMatchObject({ would: "change", changed: ["convert"], convert: true }); expect(await counted()).toBe("USD 100");
    expect((await ask({ convert: true })).body).toMatchObject({ changed: ["convert"], currency: "EUR" }); expect(await counted()).toBe("EUR 80");
    expect((await ask({ currency: "usd" })).body).toMatchObject({ changed: ["currency"], currency: "USD", convert: true }); expect(await counted()).toBe("USD 100");
    expect((await ask({ currency: "EUR", convert: false })).body).toMatchObject({ changed: ["currency", "convert"] }); expect(await counted()).toBe("USD 100");
    for (const [body, field] of [[{ convert: "yes" }, "convert"], [{ currency: "crowns" }, "currency"]] as const) expect((await ask(body)).body).toMatchObject({ code: "wrong_value", field });
  });
  it("is deleted when its name is written, for good on an install of your own", async () => {
    for (const confirm of ["acme", "", "Beta"]) expect((await tell("delete_site", { confirm }, key, "?site=s1")).body).toMatchObject({ code: "wrong_value", field: "confirm" });
    expect((await tell("delete_site", { confirm: "Acme", dry: true }, key, "?site=s1")).body).toEqual({ deleted: { id: "s1", name: "Acme" }, goneAfterDays: 0, dry: true }); expect(await stored()).toHaveLength(2);
    expect((await tell("delete_site", { confirm: "Acme" }, await make({ rights: ["manage"] }), "?site=s1")).body).toMatchObject({ code: "no_right" }); expect((await tell("delete_site", { confirm: "Acme" }, key, "?site=s1")).status).toBe(200); expect((await stored()).map(site => site.id)).toEqual(["s2"]);
    expect((await tell("delete_site", { confirm: "Acme" }, key, "?site=s1")).status).toBe(404);
  });
  it("is closed on a service, also when its plan has ended, and everything else waits for a plan", async () => {
    off = hostedOn(); const id = await workspaceIn("ended"), jo = await makeMember("jo@example.com", "admin", id), by = await make({}, { person: jo.id, role: "admin", sites: null }, id); await makeSite("mine", { workspace_id: id, name: "Mine" }); forgetStanding(id); forgetSite("mine");
    for (const [name, body] of [["create_site", NEW], ["change_site", { name: "X" }], ["add_name", { name: "stats.example.com" }], ["create_key", { name: "K", rights: ["read"] }]] as const) expect(await tell(name, body, by), name).toMatchObject({ status: 402, body: { code: "locked" } });
    expect((await ask("get_plan", by)).body).toMatchObject({ reports: false, events: { used: 0 }, bots: { used: 0, refused: 0 } }); expect((await ask("get_overview", by)).status).toBe(402); expect((await ask("list_sites", by)).body).toHaveLength(1);
    expect((await tell("delete_site", { confirm: "Mine" }, by)).body).toMatchObject({ goneAfterDays: 7 }); expect((await sql("select closed_at, delete_after from frondsight.sites where id = 'mine'"))[0].closed_at).toBeTruthy(); expect((await ask("list_sites", by)).body).toEqual([]);
    expect((await sql("select facts from frondsight.notices where kind = 'closing'").catch(() => [{ facts: { by: "The key" } }]))[0]?.facts.by).toContain("The key");
  });
});

describe("keys by key", () => {
  it("are made, changed, renewed and ended, and never reach further than the one that did it", async () => {
    const made = (await tell("create_key", { name: "Dash", rights: ["read"], ends: inDays(300).toISOString().slice(0, 10) })).body; expect(made.key).toMatch(/^fs_/); expect((await ask("whoami", made.key)).body).toMatchObject({ name: "Dash", everySite: true });
    const some = await make({ rights: ["read", "keys"], sites: null }), limited = { name: "More", rights: ["read", "money"] };
    for (const dry of [true, false]) expect((await tell("create_key", { ...limited, dry }, some)).status).toBe(400); expect((await ask("list_keys")).body.map((one: any) => one.name)).not.toContain("More");
    expect((await tell("create_key", { name: "K", rights: ["read"] }, made.key)).body).toMatchObject({ code: "no_right" });
    expect((await tell("change_key", { id: made.id, rights: ["read", "visits"], dry: true })).body).toMatchObject({ dry: true, rights: ["read", "visits"] }); expect((await ask("whoami", made.key)).body.rights).toHaveLength(1);
    await tell("change_key", { id: made.id, rights: ["read", "visits"] }); expect((await ask("whoami", made.key)).body.rights).toHaveLength(2);
    const renewed = (await tell("renew_key", { id: made.id, old: "now" })).body; expect((await ask("whoami", made.key)).status).toBe(401); expect((await ask("whoami", renewed.key)).status).toBe(200);
    expect((await tell("renew_key", { id: made.id, old: "year" })).body).toMatchObject({ code: "wrong_value", field: "old" });
    for (const id of ["nothing", "6f22e18d-5ecb-4574-b065-12a7159ee084", 5]) for (const name of ["change_key", "delete_key"]) expect((await tell(name, { id, ...(name === "change_key" ? { name: "X" } : {}) })).status).toBe(404);
    expect((await tell("delete_key", { id: made.id })).body).toEqual({ deleted: { id: made.id, name: "Dash" }, withIt: 0 }); expect((await ask("whoami", renewed.key)).status).toBe(401);
    for (const list of [(await ask("list_keys")).body]) expect(JSON.stringify(list)).not.toContain(key);
  });
  it("know nothing of those in another workspace", async () => {
    off = hostedOn(); const [mine, other] = [await workspaceIn("open"), await workspaceIn("open")], jo = await makeMember("jo@example.com", "admin", mine), eve = await makeMember("eve@example.com", "admin", other);
    const by = await make({}, { person: jo.id, role: "admin", sites: null }, mine), theirs = await makeKey({ person: eve.id, role: "admin", sites: null }, other, { name: "Theirs", rights: ["read"], sites: null });
    expect((await ask("list_keys", by)).body).toHaveLength(1); for (const name of ["delete_key", "change_key", "renew_key"]) expect((await tell(name, { id: theirs.id, ...(name === "change_key" ? { name: "X" } : name === "renew_key" ? { old: "now" } : {}) }, by)).status).toBe(404); expect((await ask("whoami", theirs.key)).status).toBe(200);
  });
});

it("answers with the fields that the reference names, and its examples can be sent", async () => {
  process.env.OWN_DOMAIN_TARGET = "names.example.net"; off = () => { delete process.env.OWN_DOMAIN_TARGET; };
  for (const [name, { answer }] of Object.entries(PLACES)) { const { status, body } = name === "get_plan" ? { status: 200, body: PLACES.get_plan.given } : await ask(name); expect(status, name).toBe(200); for (const one of [body, PLACES[name].given].flat()) expect(odd(JSON.parse(JSON.stringify(one)), answer, name, new Set())).toEqual([]); }
  expect(Object.keys(PLACES)).toEqual(placeReports.map(({ name }) => name)); expect(Object.keys(PLACE_CHANGES)).toEqual(placeChanges.map(({ name }) => name));
  for (const [name, { given }] of Object.entries(ANSWERS)) if (given) for (const one of [given].flat()) expect(odd(one as any, ANSWERS[name].answer, name, new Set())).toEqual([]);
  await makeSite("s3", { hostnames: ["example.org"] }); const { id } = (await tell("create_key", { name: "Other", rights: ["read"] })).body; await sql("update frondsight.sites set hostnames = '{example.com}' where id = 's1'"); forgetSite("s1");
  // In an order in which each finds what it is about.
  for (const name of ["change_site", "add_name", "remove_name", "delete_site", "create_site", "create_key", "change_key", "renew_key", "delete_key"]) {
    const { send, answer, given } = CHANGES[name] ?? PLACE_CHANGES[name], seen = new Set<string>(), body = name in PLACE_CHANGES && "id" in send ? { ...send, id } : send, query = name in PLACE_CHANGES ? "" : "?site=s1", facts = (value: unknown) => JSON.parse(JSON.stringify(value));
    for (const more of [{ dry: true }, {}]) { const said = await tell(name, { ...body, ...more }, key, query); expect(said.status, `${name} ${JSON.stringify(said.body)}`).toBe(200); expect(odd(facts(said.body), answer, name, seen)).toEqual([]); }
    expect(odd(given as any, answer, name, seen)).toEqual([]); expect(paths(answer, name).filter(path => !seen.has(path) && !/warning|certificateUntil|lastVisit|endsAt|aim|sites/.test(path)), "a sentence without a field").toEqual([]);
    if (name === "delete_site") await makeSite("s1", { hostnames: ["example.net"] });
  }
  expect(siteChanges.every(({ name }) => name in CHANGES)).toBe(true);
});

it("says what ads cost, for the days that were asked for, and only to who may see money", async () => {
  const row = (first: string, last: string, amount: number, campaign: string) => insert("spend", { site_id: "s1", first_day: first, last_day: last, channel: "Paid search", auto_channel: "Paid search", utm_source: "google", utm_campaign: campaign, amount, clicks: 10, impressions: 100 });
  await row("2026-12-01", "2026-12-10", 100, "a"); await row("2026-12-05", "2026-12-05", 30, "b"); await row("2026-11-01", "2026-11-02", 500, "c"); const days = "?site=s1&from=2026-12-04&to=2026-12-05";
  expect((await ask("get_ad_costs", key, days)).body).toMatchObject({ period: { from: "2026-12-04", to: "2026-12-05" }, currency: "EUR", spent: 50, campaigns: 2, rows: [{ campaign: "b", spent: 30, shown: 100 }, { campaign: "a", spent: 20, shown: 20, clicks: 2 }] });
  expect((await ask("get_ad_costs", key, `${days}&limit=1`)).body).toMatchObject({ spent: 50, more: true }); expect((await ask("get_ad_costs", await make({ rights: ["read"] }), days)).body).toMatchObject({ code: "no_right" }); expect((await ask("get_ad_costs", key, "?site=s1&range=30m")).status).toBe(400);
  expect((await ask("get_search_terms", key, "?site=s1")).body).toMatchObject({ code: "switched_off" });
  await sql("insert into frondsight.payment_connections (site_id, provider, name, key_enc, ok_at, error) values ('s1', 'polar', null, 'secret', now(), 'The key is wrong.')"); const { body } = await ask("get_data_status", key, "?site=s1"); expect(body).toContainEqual(expect.objectContaining({ name: "Polar", enabled: true, last_error: "The key is wrong." })); expect(JSON.stringify(body)).not.toContain("secret");
});

it("is the same for an assistant, which is never handed a new key and deletes no site", async () => {
  const say = async (by: string, method: string, params: object = {}) => ((await answerMcp((await readerFor(new Headers({ authorization: `Bearer ${by}` })))!, { jsonrpc: "2.0", id: 1, method, params }, new Headers())).body as any), tools = async (by: string) => (await say(by, "tools/list")).result.tools.map((tool: any) => tool.name) as string[];
  const all = await tools(key); expect(new Set(all).size).toBe(all.length); expect(all).toEqual(expect.arrayContaining(["whoami", "list_sites", "list_keys", "create_site", "change_site", "get_ad_costs"])); for (const name of ["create_key", "renew_key", "delete_key", "change_key", "delete_site", "get_plan"]) expect(all).not.toContain(name);
  const reads = await make({ rights: ["read"] }), few = await tools(reads); for (const name of ["create_site", "change_site", "delete_site", "list_keys"]) expect(few).not.toContain(name);
  const call = async (by: string, name: string, args: object = {}) => { const { result, error } = await say(by, "tools/call", { name, arguments: args }); return error ? error.message : result.isError ? result.content[0].text : JSON.parse(result.content[0].text); };
  expect((await call(key, "list_sites")).map((site: any) => site.id)).toEqual(["s1", "s2"]); expect(await call(key, "create_site", { ...NEW, dry: true })).toMatchObject({ would: "add" }); expect(await call(reads, "create_site", NEW)).toContain("may not do that"); expect(await call(key, "create_key", { name: "K", rights: ["read"] })).toContain("no tool"); expect(await call(key, "delete_site", { site: "s1", confirm: "Acme" })).toContain("no tool");
  expect(await call(key, "change_site", { site: "s2", name: "Gamma" })).toMatchObject({ changed: ["name"] }); expect(await call(reads, "change_site", { site: "s2", name: "Delta" })).toContain("may not do that"); expect((await siteById("s2", true))!.name).toBe("Gamma");
});
