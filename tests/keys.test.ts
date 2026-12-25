import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { signedIn } from "./signed-in.ts";
import { hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import * as acts from "../app/actions/keys.ts";
import { POST as change } from "../app/api/v1/changes/[name]/route.ts";
import { POST as crawls } from "../app/api/v1/crawls/route.ts";
import { POST as erase } from "../app/api/v1/erase/route.ts";
import { POST as events } from "../app/api/v1/events/route.ts";
import { POST as identify } from "../app/api/v1/identify/route.ts";
import { POST as leads } from "../app/api/v1/leads/route.ts";
import { POST as notes } from "../app/api/v1/notes/route.ts";
import { GET as report } from "../app/api/v1/reports/[name]/route.ts";
import { POST as spend } from "../app/api/v1/spend/route.ts";
import { createKey, openKey, usesWritten } from "../lib/auth/keys.ts";
import { changeKey, dropOldKeys, listKeys, makeKey, renewKey, revokeKey, takeOver, type Hand, type Wanted } from "../lib/auth/making.ts";
import { readerFor } from "../lib/auth/oauth.ts";
import { forKeys, KEY_SETS, RIGHTS, setOf, withOthers, type Right, type Role } from "../lib/auth/roles.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { everyChange } from "../lib/reports/all.ts";
import { changes } from "../lib/reports/changes.ts";
import { answerMcp } from "../lib/reports/mcp.ts";
import { reports } from "../lib/reports/registry.ts";
import { wants } from "../lib/reports/rights.ts";
import { closeSite } from "../lib/workspace/close.ts";

const ALL = Object.keys(RIGHTS).filter(right => right !== "plan") as Right[], GONE = "This key no longer exists.";
const bearer = (key: string) => new Headers({ authorization: `Bearer ${key}` }), opens = async (key: string) => (await openKey(bearer(key)))?.rights;
const call = (key: string | null, body?: unknown, query = "") => new Request(`https://stats.example.com/api/v1/x${query}`, { method: body === undefined ? "GET" : "POST", headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json", "x-forwarded-for": `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.7` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const named = (name: string) => ({ params: Promise.resolve({ name }) }), ask = async (key: string, name: string, query = "") => { const answer = await report(call(key, undefined, query) as never, named(name) as never); return { status: answer.status, body: await answer.json() as any }; };
const why = (work: Promise<unknown>) => work.then(() => "went through", (error: Error) => error.message);
const past = (id: string, column = "expires_at") => sql(`update frondsight.api_keys set ${column} = now() where id = $1`, [id]);

let ws: string, ann: Hand, eve: Hand, vic: Hand;
const hand = async (email: string, role: Role, sites: string[] | null = null): Promise<Hand> => ({ person: (await makeMember(email, role, ws, sites ?? undefined)).id, role, sites });
const make = (by: Hand, wanted: Partial<Wanted> = {}) => makeKey(by, ws, { name: "Test", rights: ["read"], sites: ["s1"], ...wanted });
beforeEach(async () => { await reset(); const first = await makeMember("ann@example.com"); ws = first.workspace!; ann = { person: first.id, role: "admin", sites: null }; await makeSite("s1", { hostnames: ["one.example.com"] }); await makeSite("s2", { name: "Shop", hostnames: ["two.example.com"] }); await makeSite("s3", { name: "Blog" }); eve = await hand("eve@example.com", "editor", ["s1", "s2"]); vic = await hand("vic@example.com", "viewer"); });
afterAll(stop);

it("says over HTTP what bots looked for in vain, also those that only claim to be one", async () => {
  await sql(`insert into frondsight.crawls (site_id, hour, bot, path, status, proof, hits) values ('s1', date_trunc('hour', now()) - interval '3 hours', 'gptbot', '/llms.txt', 404, 'list', 5), ('s1', date_trunc('hour', now()) - interval '3 hours', 'gptbot', '/', 200, 'list', 7), ('s1', date_trunc('hour', now()) - interval '3 hours', 'ccbot', '/old', 404, 'failed', 2)`);
  const { key: k } = await make(ann), pages = async (query: string) => (await ask(k, "get_bot_pages", query)).body.pages.map(({ path, fetches }: { path: string; fetches: number }) => [path, fetches]);
  expect(await pages("?missing=true")).toEqual([["/llms.txt", 5]]); expect(await pages("?missing=true&unconfirmed=true")).toEqual([["/llms.txt", 5], ["/old", 2]]); expect(await pages("?missing=false")).toEqual([["/", 7], ["/llms.txt", 5]]);
  expect((await ask(k, "get_bots", "?per=day&unconfirmed=true")).body).toMatchObject({ totals: { fetches: 14 }, per: "day", settings: { off: [], proven: false } });
  const { status, body } = await ask(k, "get_bot_pages", "?missing=perhaps"); expect([status, body.field]).toEqual([400, "missing"]);
});

describe("what a right opens", () => {
  /** Every address that a program can send something to, with what it needs and something it takes. */
  const DOORS: [string, (request: Request) => Promise<Response>, Right, unknown][] = [
    ["events", r => events(r as never), "send", { events: [{ name: "order", accountId: "a1" }] }], ["identify", r => identify(r as never), "send", { accountId: "a1" }], ["leads", r => leads(r as never), "send", { id: "l1" }],
    ["crawls", r => crawls(r as never), "bots", { path: "/", userAgent: "GPTBot/1.2" }], ["notes", r => notes(r as never), "notes", { text: "Version 2" }], ["erase", r => erase(r as never), "erase", { userId: "nobody" }],
    ["spend", r => spend(r as never), "spend", { rows: [{ date: "2026-12-01", channel: "Email", source: "newsletter", amount: 5 }] }],
    ...changes.map((one): [string, (request: Request) => Promise<Response>, Right, unknown] => [one.name, r => change(r as never, named(one.name) as never), one.right, {}]),
  ];
  it("takes from a key what it was made for, and from no other", async () => {
    for (const [name, door, right, body] of DOORS) {
      const good = (await make(ann, { rights: [right], sites: right === "keys" ? null : ["s1"] })).key, other = (await make(ann, { rights: ALL.filter(one => !withOthers([one]).includes(right)), sites: null })).key; await sql("update frondsight.api_keys set sites = '{s1}' where sites is null and not 'keys' = any(rights)");
      expect([401, 403, 404], name).not.toContain((await door(call(good, body))).status);
      const no = await door(call(other, body, "?site=s1")); expect([no.status, ((await no.json()) as any).code], name).toEqual([403, "no_right"]); expect((await door(call(null, body))).status, name).toBe(401);
    }
  });
  it("shows whoever may read sums no customer, no money and no single visit, in any report", async () => {
    const today = new Date(); for (const [i, name] of ["signup", "order", "payment_received", "order"].entries()) await recordServerEvents((await sql("select * from frondsight.sites where id = 's1'"))[0] as never, [{ event: name, accountId: `secret-${i}`, userId: `secret-u${i}`, timestamp: today.toISOString(), ...(name === "payment_received" ? { revenue: 4321.5, currency: "USD" } : {}) }] as never);
    const sums = (await make(ann)).key, visits = (await make(ann, { rights: ["visits"] })).key, whole = (await make(ann, { rights: ["read", "visits", "money", "share"] })).key; let open = 0;
    for (const { name, input } of reports) {
      const query = `?${Object.entries({ event: "order", range: "7d" }).filter(([key]) => Object.hasOwn(input.properties, key)).map(([key, value]) => `${key}=${value}`).join("&")}`;
      const needed = wants(name), { status, body } = await ask(sums, name, query); expect((await ask(whole, name, query)).body.code, name).not.toBe("no_right");
      if (needed.length > 1) { expect([status, body.code], name).toEqual([403, "no_right"]); if (needed.includes("money")) expect((await ask(visits, name)).status, name).toBe(403); continue; }
      open++; expect(body.code, name).not.toBe("no_right"); if (status === 403) expect(body.code, name).toBe("switched_off"); expect(JSON.stringify(body), name).not.toMatch(/secret-|4321|"(revenue|payments|customers|recurring)":/);
    }
    expect(open).toBeGreaterThan(12);
    // A split, a filter and an event would tell it all the same.
    expect((await ask(sums, "get_breakdown", "?by=account:plan")).body.error).toMatch(/It needs the right "Read customers and money"|is not/); expect((await ask(sums, "get_event", "?event=payment_received")).body.error).toContain('It needs the right "Read customers and money".');
  });
  it("offers an assistant what it may use, and says that a change is one", async () => {
    const tools = async (key: string) => ((await answerMcp((await readerFor(bearer(key)))!, { jsonrpc: "2.0", id: 1, method: "tools/list" }, new Headers())).body as any).result.tools as any[], reads = await tools((await make(ann)).key), more = await tools((await make(ann, { rights: ["read", "manage", "notes"] })).key);
    expect(reads.map(tool => tool.name).sort()).toEqual([...reports.filter(({ name }) => wants(name).length === 1).map(({ name }) => name), ...reads.some(tool => tool.name === "list_sites") ? ["list_sites"] : [], "whoami"].sort()); expect(reads.every(tool => tool.annotations.readOnlyHint)).toBe(true);
    const added = more.filter(tool => !reads.some(({ name }) => name === tool.name)); expect(added.map(tool => tool.name).sort()).toEqual(everyChange().filter(({ right }) => right === "manage" || right === "notes").map(({ name }) => name).sort());
    for (const tool of added) expect(tool, tool.name).toMatchObject({ annotations: { readOnlyHint: false, destructiveHint: !!everyChange().find(({ name }) => name === tool.name)!.destroys }, inputSchema: { properties: { dry: { type: "boolean" } } } });
  });
  it("lets an assistant write a note, look first, and only hide what it takes away", async () => {
    const reader = (await readerFor(bearer((await make(ann, { rights: ["read", "notes"] })).key)))!, use = async (name: string, args: object, as = reader) => { const { result } = (await answerMcp(as, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, new Headers())).body as any; return result.isError ? result.content[0].text : JSON.parse(result.content[0].text); };
    expect(await use("add_note", { text: "Version 2", dry: true })).toEqual({ dry: true, would: "add" }); expect(await sql("select 1 from frondsight.notes")).toEqual([]);
    const { note, added } = await use("add_note", { text: "Version 2", kind: "release", day: "2026-12-01", key: "v2" }); expect([added, note.day, note.kind]).toEqual([true, "2026-12-01", "release"]); expect((await use("add_note", { text: "Version 2", key: "v2" })).added).toBe(false);
    expect((await use("list_notes", { from: "2026-12-01", to: "2026-12-02" })).notes).toMatchObject([{ id: note.id, text: "Version 2" }]); expect((await use("change_note", { id: note.id, text: "Version 2.0" })).note).toMatchObject({ text: "Version 2.0", kind: "release" });
    for (const id of [note.id + 1, "x", null]) expect(await use("delete_note", { id })).toMatch(/^No note has that id/);
    expect(await use("delete_note", { id: note.id }, { ...reader, by: { ...reader.by, kind: "app" } })).toMatchObject({ hidden: true }); expect(await sql("select hidden from frondsight.notes")).toEqual([{ hidden: true }]);
    expect(await use("delete_note", { id: note.id, dry: true })).toMatchObject({ dry: true }); await use("delete_note", { id: note.id }); expect((await use("list_notes", { from: "2026-12-01", to: "2026-12-02" })).notes).toEqual([]);
    expect(await use("add_note", { text: "x" }, (await readerFor(bearer((await make(ann)).key)))!)).not.toHaveProperty("note");
  });
});

describe("which site a key opens", () => {
  it("asks for one when there are several, and takes its id or its domain", async () => {
    const key = (await make(ann, { sites: ["s1", "s2"] })).key; expect(key).toMatch(/^fs_token_/);
    expect(await ask(key, "get_overview")).toMatchObject({ status: 400, body: { code: "which_site", known: [{ id: "s1" }, { id: "s2", name: "Shop" }] } });
    for (const site of ["s2", "two.example.com", "https://two.example.com/pricing"]) expect((await ask(key, "get_overview", `?site=${encodeURIComponent(site)}`)).status, site).toBe(200);
    // One that is there and not theirs reads like one that is not there.
    const [there, never] = [await ask(key, "get_overview", "?site=s3"), await ask(key, "get_overview", "?site=s9")]; expect(there.status).toBe(404); expect(JSON.stringify(there).replace("s3", "s9")).toBe(JSON.stringify(never));
  });
  it("needs no word for one, and refuses another", async () => { const key = (await make(ann)).key; expect(key).toMatch(/^fs_read_/); expect((await ask(key, "get_overview")).status).toBe(200); expect((await ask(key, "get_overview", "?site=s1")).status).toBe(200); expect((await ask(key, "get_overview", "?site=s2")).status).toBe(404); });
  it("grows with the workspace only when it was made for every site", async () => { const some = (await make(ann, { sites: ["s1", "s2", "s3"] })).key, all = (await make(ann, { sites: null })).key; await makeSite("s4"); expect((await ask(some, "get_overview", "?site=s4")).status).toBe(404); expect((await ask(all, "get_overview", "?site=s4")).status).toBe(200); });
  it("ends with the last site that it opened", async () => { const key = (await make(ann, { sites: ["s1", "s2"] })).key; await closeSite("s1"); expect((await ask(key, "get_overview")).status).toBe(200); expect((await ask(key, "get_overview", "?site=s1")).status).toBe(404); });
});

describe("making a key", () => {
  it("goes no further than whoever makes it", async () => {
    expect(await why(make(vic, { rights: ["read", "send"] }))).toBe("You may not do this yourself, so your key cannot either: send events. It is for an editor or an admin."); expect(await why(make(eve, { rights: ["erase"] }))).toMatch(/It is for an admin\.$/);
    expect(await why(make(eve, { sites: ["s1", "s3"] }))).toBe("Tick only sites that you can open yourself."); expect(await why(make(eve, { sites: null }))).toBe("Tick only sites that you can open yourself.");
    expect((await make(eve, { rights: ["send", "money"], sites: ["s1", "s2"] })).rights).toEqual(["read", "money", "send"]);
    for (const rights of [["plan"], ["root"], ["read", 7], [], "read", undefined, null] as never[]) expect(await why(make(ann, { rights }))).toMatch(/^No key can have a right called|^Tick at least one thing/);
    expect(await why(make(ann, { rights: ["keys"] }))).toBe("Only a key for all sites can do this: manage keys.");
    for (const sites of [[], "s1", undefined] as never[]) expect(await why(makeKey(ann, ws, { name: "x", rights: ["read"], sites }))).toBe("Tick at least one site."); for (const sites of [["s9"], ["s1", ""], [null]] as never[]) expect(await why(make(ann, { sites }))).toMatch(/^One of these sites no longer exists/);
    for (const name of ["", "  ", undefined, null] as never[]) expect(await why(makeKey(ann, ws, { name, rights: ["read"], sites: ["s1"] }))).toBe("Give the key a name."); expect(await why(make(ann, { name: "x".repeat(61) }))).toBe("A name can have up to 60 characters.");
    for (const ends of [0, -1, 1.5, NaN, "2020-01-01", "2026-02-31", "soon", {}, "9999-01-01"] as never[]) expect(await why(make(ann, { ends })), String(ends)).toMatch(/^Choose a day to come|^A key can end within/);
  });
  it("opens the site it was moved to, also when a backup brings the place from before back", async () => {
    const { key, id } = await make(ann); await changeKey(ann, ws, id, { sites: ["s2"] });
    // `scripts/removals.ts` puts the newer list of sites back, and leaves the rest of the row as it was in the backup.
    await sql("update frondsight.api_keys set site_id = 's1' where id = $1", [id]); expect((await openKey(bearer(key)))?.reach).toEqual(["s2"]);
  });
  it("stores no secret, and says once what it is", async () => { const { key } = await make(ann), stored = JSON.stringify(await sql("select * from frondsight.api_keys")); expect(stored).not.toContain(key); expect(stored).toContain(key.slice(0, 12)); expect(JSON.stringify(await listKeys(ann, ws))).not.toContain(key); });
  it("knows its ready sets by what they can do today", () => { for (const [name, { rights }] of Object.entries(KEY_SETS)) expect(setOf(forKeys(rights)), name).toBe(name); expect(withOthers(["export"])).toEqual(["read", "visits", "money", "export"]); });
  it("stops at its end, on the last day and not before", async () => {
    const soon = await make(ann, { ends: 30 }), day = inDays(3).toISOString().slice(0, 10), on = await make(ann, { ends: day }); expect(on.endsAt!.toISOString()).toBe(new Date(Date.parse(day) + 86_400_000).toISOString()); expect(await opens(soon.key)).toEqual(["read"]);
    await past(soon.id); expect(await opens(soon.key)).toBeUndefined(); expect((await ask(soon.key, "get_overview")).status).toBe(401); expect((await listKeys(ann, ws)).find(({ id }) => id === soon.id)).toMatchObject({ over: true });
    // A later day brings it back, until it has stood there for a month.
    await changeKey(ann, ws, soon.id, { ends: 5 }); expect(await opens(soon.key)).toEqual(["read"]); await sql("update frondsight.api_keys set expires_at = now() - interval '31 days' where id = $1", [soon.id]); await dropOldKeys(); expect((await listKeys(ann, ws)).map(({ id }) => id)).toEqual([on.id]);
  });
});

describe("a key and whoever made it", () => {
  it("does no more than they may do at that moment", async () => {
    const { key, id } = await make(eve, { rights: ["read", "send", "notes"] }), both = await make(eve, { sites: ["s1", "s2"] }); expect(await opens(key)).toEqual(["read", "notes", "send"]);
    await sql("update frondsight.workspace_members set role = 'viewer' where member_id = $1", [eve.person]); expect(await opens(key)).toEqual(["read"]); const no = await notes(call(key, { text: "x" }) as never); expect(no.status).toBe(403); expect(((await no.json()) as any).error).toMatch(/^Whoever made this key may no longer do this: write notes/);
    await sql("update frondsight.workspace_members set only_sites = '{s2}' where member_id = $1", [eve.person]); expect(await opens(key)).toBeUndefined(); expect((await ask(both.key, "get_overview", "?site=s1")).status).toBe(404); expect((await ask(both.key, "get_overview")).status).toBe(200);
    await sql("delete from frondsight.workspace_members where member_id = $1", [eve.person]); expect(await opens(both.key)).toBeUndefined(); expect((await listKeys(ann, ws)).find(one => one.id === id)).toMatchObject({ idle: true, email: null });
  });
  it("goes on without a maker as far as keys could before, and one for several sites opens nothing", async () => {
    const old = await createKey("s1", "Old", "write"), { key, id } = await make(eve, { sites: ["s1", "s2"], rights: ["read", "manage"] }), one = await make(eve, { rights: ["read", "manage"] }); await sql("update frondsight.api_keys set created_by = null");
    expect(await opens(old)).toEqual(["send", "bots", "spend", "notes", "erase"]); expect(await opens(key)).toBeUndefined(); expect(await opens(one.key)).toBeUndefined();
    expect(await why(takeOver(eve, ws, id))).toBe("Only an admin can do this."); await takeOver(ann, ws, id); expect(await opens(key)).toEqual(["read", "manage"]);
  });
  it("gets nothing more when somebody else takes it over", async () => {
    const { key, id } = await make(eve, { rights: ["read", "send"] }); await sql("update frondsight.workspace_members set role = 'viewer' where member_id = $1", [eve.person]); await takeOver(ann, ws, id);
    // Whoever had it still knows its secret, so what they lost does not come back through an admin.
    expect(await opens(key)).toEqual(["read"]); expect((await listKeys(ann, ws))[0]).toMatchObject({ person: ann.person, rights: ["read"] });
  });
});

describe("changing, renewing and ending a key", () => {
  it("keeps the secret, and the next request goes by what was saved", async () => {
    const { key, id } = await make(ann); await changeKey(ann, ws, id, { name: "Better", rights: ["send"], sites: ["s2"] }); expect(await opens(key)).toEqual(["send"]); expect((await ask(key, "get_overview")).status).toBe(403); expect((await listKeys(ann, ws, "s2"))[0]).toMatchObject({ name: "Better", prefix: key.slice(0, 16).slice(0, (await listKeys(ann, ws))[0].prefix.length) });
    await changeKey(ann, ws, id, { sites: ["s1", "s3"], rights: ["read"] }); expect((await ask(key, "get_overview", "?site=s3")).status).toBe(200); await changeKey(ann, ws, id, { sites: null }); expect((await openKey(bearer(key)))!.reach).toBeNull(); await changeKey(ann, ws, id, { sites: ["s3"] }); expect((await openKey(bearer(key)))!.reach).toEqual(["s3"]);
  });
  it("is bound by its maker when it is the key of somebody else", async () => {
    const { id } = await make(eve); expect(await why(changeKey(ann, ws, id, { rights: ["read", "erase"] }))).toBe("eve@example.com may not do this: erase one person. Take the key over first."); expect(await why(changeKey(ann, ws, id, { sites: ["s1", "s3"] }))).toBe("eve@example.com does not see every one of these sites. Take the key over first.");
    await changeKey(ann, ws, id, { rights: ["read", "notes"] }); expect(await why(changeKey(vic, ws, id, { name: "x" }))).toBe(GONE); expect(await why(revokeKey(vic, ws, id))).toBe(GONE); expect(await why(renewKey(vic, ws, id, "now"))).toBe(GONE);
  });
  it("lets the old secret go on for as long as was said, and never two of them", async () => {
    const { key, id } = await make(ann), second = await renewKey(ann, ws, id, "day"); expect(second.key.slice(0, 8)).toBe(key.slice(0, 8)); expect([await opens(key), await opens(second.key)]).toEqual([["read"], ["read"]]);
    const third = await renewKey(ann, ws, id, "week"); expect([await opens(key), await opens(second.key), await opens(third.key)]).toEqual([undefined, ["read"], ["read"]]); await past(id, "old_until"); expect(await opens(second.key)).toBeUndefined();
    const [a, b] = await Promise.all([renewKey(ann, ws, id, "now"), renewKey(ann, ws, id, "now")]); expect([await opens(third.key), ...await Promise.all([a, b].map(one => opens(one.key)))].filter(Boolean)).toHaveLength(1);
    for (const old of ["never", "", undefined, "toString"] as never[]) expect(await why(renewKey(ann, ws, id, old))).toMatch(/^Say how long/);
  });
  it("takes what was made with it along", async () => {
    const top = await make(ann, { sites: null, rights: ["read", "keys"] }), by: Hand = { ...ann, key: { id: top.id, rights: ["read", "keys"] } }, below = await make(by); expect((await listKeys(ann, ws)).find(({ id }) => id === top.id)!.below).toBe(1); expect((await revokeKey(ann, ws, top.id)).name).toBe("Test"); expect([await opens(top.key), await opens(below.key)]).toEqual([undefined, undefined]);
  });
  it("counts every use, also two in the same second", async () => { const { key, id } = await make(ann); await Promise.all([1, 2, 3].map(() => opens(key))); await opens(key); await usesWritten(); expect((await listKeys(ann, ws)).find(one => one.id === id)).toMatchObject({ uses: 4, used: expect.any(Date) }); });
});

describe("a key that makes keys", () => {
  it("makes and touches nothing beyond itself", async () => {
    const day = inDays(10).toISOString().slice(0, 10), top = await make(ann, { sites: null, rights: ["read", "keys"], ends: day }), by: Hand = { ...ann, key: { id: top.id, rights: ["read", "keys"] } }, strong = await make(ann, { rights: ["read", "money"], ends: 5 }), long = await make(ann);
    expect(await why(make(by, { rights: ["send"] }))).toMatch(/^The key that does this may not do it itself, so it cannot give it to another: send events\./); expect(await why(make(by))).toMatch(/^The key that does this ends on/); expect(await why(make(by, { ends: 11 }))).toMatch(/^The key that does this ends on/); const own = await make(by, { ends: 5 }); expect(own.key).toMatch(/^fs_read_/);
    // Itself, a stronger one and one that lasts longer read like keys that are not there.
    for (const id of [top.id, strong.id, long.id, "00000000-0000-4000-8000-000000000000", null]) for (const work of [() => changeKey(by, ws, id, { name: "x" }), () => renewKey(by, ws, id, "now"), () => revokeKey(by, ws, id)]) expect(await why(work())).toBe(GONE);
    expect(await why(changeKey(by, ws, own.id, { ends: null }))).toMatch(/^The key that does this ends on/); await renewKey(by, ws, own.id, "now"); await revokeKey(by, ws, own.id);
  });
  it("ends others, and gives no new secret and no more rights to what was not made with it", async () => {
    const rights = ["read", "keys"] as const, by = (id: string): Hand => ({ ...ann, key: { id, rights: [...rights] } }), top = await make(ann, { sites: null, rights: [...rights] }), other = await make(ann, { name: "Of the app" });
    for (const dry of [true, false]) { expect(await why(renewKey(by(top.id), ws, other.id, "week", dry))).toMatch(/^This key was not made with yours/); expect(await why(changeKey(by(top.id), ws, other.id, { rights: ["read"] }, dry))).toMatch(/^This key was not made with yours/); }
    expect(await opens(other.key)).toEqual(["read"]);
    // Whatever somebody could get out of a leaked key ends with it, also what was made with something that was made with it.
    const mid = await make(by(top.id), { sites: null, rights: [...rights] }), low = await make(by(mid.id)), again = await renewKey(by(top.id), ws, low.id, "week"); expect(await opens(again.key)).toEqual(["read"]); expect(await opens(low.key)).toEqual(["read"]);
    for (const work of [() => renewKey(by(mid.id), ws, top.id, "now"), () => changeKey(by(mid.id), ws, top.id, { name: "x" }), () => revokeKey(by(mid.id), ws, top.id)]) expect(await why(work())).toBe(GONE);
    await revokeKey(by(top.id), ws, other.id, true); expect(await opens(other.key)).toEqual(["read"]); await revokeKey(by(top.id), ws, other.id); expect(await opens(other.key)).toBeUndefined();
    await revokeKey(ann, ws, top.id); for (const one of [top, mid, low, again]) expect(await opens(one.key)).toBeUndefined();
  });
});

describe("who sees which key", () => {
  it("shows everybody their own, and an admin all, those that nobody knows first", async () => {
    await make(ann, { name: "Hers" }); await make(eve, { name: "Of Eve", sites: ["s1", "s2"] }); await createKey("s2", "Nobody's", "read"); await make(ann, { name: "Every", sites: null }); const list = async (who: Hand, site?: string) => (await listKeys(who, ws, site)).map(({ name }) => name);
    expect(await list(ann)).toEqual(["Nobody's", "Every", "Of Eve", "Hers"]); expect(await list(ann, "s1")).toEqual(["Every", "Of Eve", "Hers"]); expect(await list(ann, "s3")).toEqual(["Every"]); expect(await list(eve)).toEqual(["Of Eve"]); expect(await list(vic)).toEqual([]);
  });
});

describe("room for keys on a service", () => {
  let off = () => {}; afterEach(() => off());
  it("counts those that open several sites by themselves", async () => {
    off = hostedOn(); const id = await workspaceIn("trial"), jo = await makeMember("jo@example.com", "admin", id), me = await signedIn(jo); for (const site of ["t1", "t2"]) await makeSite(site, { workspace_id: id });
    for (let i = 0; i < 10; i++) await insert("api_keys", { workspace_id: id, name: `n${i}`, kind: "token", prefix: "x", hash: `h${i}`, created_by: jo.id, rights: ["read"] });
    expect(await me.run(() => acts.makeKey(id, { name: "x", rights: ["read"], sites: null }))).toEqual({ ok: false, error: "A workspace has room for 10 keys that open several sites. Remove what you no longer need." }); expect(await me.run(() => acts.makeKey(id, { name: "x", rights: ["read"], sites: ["t1"] }))).toEqual({ ok: true, key: expect.stringMatching(/^fs_read_/) });
    for (const junk of [null, undefined, 7, "x", []] as never[]) expect((await me.run(() => acts.makeKey(id, junk)) as any).ok).toBe(false);
  });
});
