/** Who may do what on which sites, wherever nobody opens a page: keys, connected apps, messages, and what becomes of the lists of sites. Pages, actions and routes stand in access.test.ts. */
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { chosenReaders, readers } from "../lib/alerts/notify.ts";
import { createKey, siteForKey } from "../lib/auth/keys.ts";
import { listApps, readerFor } from "../lib/auth/oauth.ts";
import { mayAddSite, outOfLists, ownerOf, readersOf, refusedText, siteFor, sitesFor, workspaceFor, workspacesFor, type Role } from "../lib/auth/rights.ts";
import { can, needs, RIGHTS, ROLES, rolesWith, type Right } from "../lib/auth/roles.ts";
import { tx } from "../lib/core/db.ts";
import { migrations } from "../lib/core/migrations.ts";
import { sha256 } from "../lib/core/secret.ts";
import { answerMcp } from "../lib/reports/mcp.ts";
import { closeSite, closeWorkspace, removeClosed } from "../lib/workspace/close.ts";

let off = () => {};
beforeEach(async () => { await reset(); off = hostedOn(); });
afterEach(() => { off(); off = () => {}; });
afterAll(stop);

/** A workspace with three sites, somebody who runs it, and a second workspace with a site of its own. */
async function acme(state: "active" | "trial" = "active") {
  const workspace = await workspaceIn(state, { name: "Acme" }), other = await workspaceIn("active", { name: "Other" });
  for (const id of ["one", "two", "three"]) await makeSite(id, { workspace_id: workspace, name: `Site ${id}` }); await makeSite("far", { workspace_id: other, name: "Far away" });
  return { workspace, other, ann: await makeMember("ann@example.com", "admin", workspace), bob: await makeMember("bob@example.com", "admin", other) };
}
const change = (workspace: string, member: { id: string }, role: Role, only: string[] | null = null) => sql("update frondsight.workspace_members set role = $3, only_sites = $4 where workspace_id = $1 and member_id = $2", [workspace, member.id, role, only]);
const holding = (key: string) => new Headers({ authorization: `Bearer ${key}` });
/** What a key opens: the id of its site, or nothing. */
const opens = async (key: string, kind: "read" | "write", right?: Right) => (await siteForKey(holding(key), kind, right))?.id;
/** An app that somebody let in, with the token it asks with. */
const app = async (member: { id: string }, workspace: string, site: string | null = null) => {
  await sql("insert into frondsight.oauth_clients (id, name, redirect_uris) values ('app', 'Claude', '{}') on conflict do nothing"); const token = `fs_app_${workspace}${member.id}${site ?? ""}`;
  await insert("oauth_grants", { client_id: "app", member_id: member.id, workspace_id: workspace, site_id: site, turn: 1, access_hash: sha256(token), access_expires_at: new Date(Date.now() + 3_600_000), refresh_expires_at: new Date(Date.now() + 86_400_000) }); return token;
};
const seen = async (token: string) => { const reader = await readerFor(holding(token)); return reader && { sites: reader.sites.map(site => site.id), every: reader.every, part: reader.part ?? false }; };

describe("the table of rights", () => {
  it("gives a viewer less than an editor, and an editor less than an admin", () => {
    const has = (role: Role) => (Object.keys(RIGHTS) as Right[]).filter(right => can(role, right));
    expect(has("viewer")).toEqual(["read", "visits", "money"]); expect(has("editor")).toEqual(["read", "visits", "money", "notes", "manage", "share", "send", "bots", "spend"]); expect(has("admin")).toEqual(Object.keys(RIGHTS));
    for (const right of ["people", "keys", "plan", "export", "erase", "delete"] as const) { expect(needs(right)).toBe("admin"); expect(rolesWith(right)).toEqual(["admin"]); }
    expect(rolesWith("manage")).toEqual(["editor", "admin"]); for (const { label, hint } of Object.values(ROLES)) expect(`${label} ${hint}`).toMatch(/^[A-Z].*\.$/);
  });
});

describe("somebody who is in for some sites", () => {
  it("meets these alone, and every other one answers like one that never was", async () => {
    const { workspace, other } = await acme(), sam = await makeMember("sam@example.com", "editor", workspace, ["one", "three"]);
    expect((await sitesFor(sam.id)).map(({ id, all }) => [id, all])).toEqual([["one", false], ["three", false]]); expect(await siteFor(sam.id, "one")).toMatchObject({ role: "editor", all: false }); for (const id of ["two", "far", "none"]) expect(await siteFor(sam.id, id)).toBeUndefined();
    expect(await workspaceFor(sam.id, workspace)).toMatchObject({ role: "editor", all: false }); expect(await workspacesFor(sam.id)).toMatchObject([{ id: workspace, sites: 2, all: false }]); expect(await workspaceFor(sam.id, other)).toBeUndefined();
    expect(mayAddSite({ role: "editor", all: false })).toBe(false); expect(mayAddSite({ role: "editor", all: true })).toBe(true); expect(mayAddSite({ role: "viewer", all: true })).toBe(false);
    // In another workspace the same person can be anything.
    await makeMember("sam@example.com", "viewer", other); expect((await sitesFor(sam.id)).map(({ id, role, all }) => [id, role, all])).toEqual([["one", "editor", false], ["three", "editor", false], ["far", "viewer", true]]);
  });
  it("gets nothing from an id of somebody else's site that stands in the list", async () => {
    const { workspace } = await acme(), sam = await makeMember("sam@example.com", "viewer", workspace, ["one", "far", "none"]);
    expect((await sitesFor(sam.id)).map(({ id }) => id)).toEqual(["one"]); expect(await siteFor(sam.id, "far")).toBeUndefined(); expect((await readersOf("far")).map(({ email }) => email)).toEqual(["bob@example.com"]);
  });
  it("cannot have an empty list, and an admin has none", async () => {
    const { workspace } = await acme(); await expect(makeMember("sam@example.com", "viewer", workspace, [])).rejects.toThrow(); await expect(makeMember("kim@example.com", "admin", workspace, ["one"])).rejects.toThrow();
  });
  it("is told whom to ask, and that is the owner alone", async () => {
    const { workspace, ann } = await acme(), kim = await makeMember("kim@example.com", "admin", workspace);
    expect(await ownerOf(workspace)).toMatchObject({ email: "ann@example.com" }); await sql("update frondsight.workspaces set owner_id = $2 where id = $1", [workspace, kim.id]); expect(await refusedText(workspace, "people")).toBe("Only an admin can do this. Ask kim@example.com."); expect(await refusedText(workspace, "manage")).toBe("Only an editor or an admin can do this. Ask kim@example.com.");
    // An owner who is no admin any more owns nothing.
    await change(workspace, kim, "viewer"); expect(await ownerOf(workspace)).toMatchObject({ id: ann.id });
  });
});

describe("a key", () => {
  it("does no more than whoever made it may do at this very moment", async () => {
    const { workspace } = await acme(), eve = await makeMember("eve@example.com", "editor", workspace), server = await createKey("one", "Server", "write", eve.id), report = await createKey("one", "Report", "read", eve.id);
    expect([await opens(server, "write"), await opens(server, "write", "spend"), await opens(report, "read")]).toEqual(["one", "one", "one"]);
    // An editor erases nobody, so no key of theirs does.
    expect(await opens(server, "write", "erase")).toBeUndefined(); await change(workspace, eve, "admin"); expect(await opens(server, "write", "erase")).toBe("one");
    // Nobody touches the key, and it is over with the role.
    await change(workspace, eve, "viewer"); expect([await opens(server, "write"), await opens(report, "read")]).toEqual([undefined, "one"]);
    await change(workspace, eve, "editor", ["two"]); expect([await opens(server, "write"), await opens(report, "read")]).toEqual([undefined, undefined]);
    await change(workspace, eve, "editor", ["two", "one"]); expect(await opens(server, "write")).toBe("one");
    await sql("delete from frondsight.workspace_members where member_id = $1", [eve.id]); expect([await opens(server, "write"), await opens(report, "read")]).toEqual([undefined, undefined]);
  });
  it("goes on when nobody knows who made it", async () => {
    await acme(); const old = await createKey("one", "Old", "write"); expect([await opens(old, "write"), await opens(old, "write", "erase")]).toEqual(["one", "one"]);
  });
});

describe("an update from a version without editors and owners", () => {
  it("lets every key go on, and gives each workspace an owner who is an admin there", async () => {
    const { workspace, other, ann, bob } = await acme(), vic = await makeMember("vic@example.com", "viewer", workspace), gone = await makeMember("gone@example.com", "admin", other), kim = await makeMember("kim@example.com", "admin", workspace), keys: Record<string, string> = {};
    for (const [name, who] of Object.entries({ ann, vic, gone })) for (const kind of ["read", "write"] as const) keys[`${name} ${kind}`] = await createKey("one", `${name} ${kind}`, kind, who.id);
    // Ann made the workspace. Vic owned the other one and was lowered there. Nobody is written down for a third one, which has no admin either.
    await sql("update frondsight.workspaces set owner_id = $2 where id = $1", [other, vic.id]); const empty = await workspaceIn("active", { name: "Empty" });
    expect([await opens(keys["vic write"], "write"), await opens(keys["gone read"], "read"), await opens(keys["gone write"], "write")]).toEqual([undefined, undefined, undefined]);
    for (const update of migrations.find(({ id }) => id === "015_roles")!.sql.match(/^update [^;]+;/gm)!) await sql(update);
    // Whoever still has a place that allows it stays written down, so the key ends with it.
    expect(await sql("select k.name, m.email from frondsight.api_keys k left join frondsight.members m on m.id = k.created_by order by k.name")).toEqual([{ name: "ann read", email: "ann@example.com" }, { name: "ann write", email: "ann@example.com" }, { name: "gone read", email: null }, { name: "gone write", email: null }, { name: "vic read", email: "vic@example.com" }, { name: "vic write", email: null }]);
    for (const [name, key] of Object.entries(keys)) expect(await opens(key, name.endsWith("read") ? "read" : "write"), name).toBe("one"); expect(await opens(keys["vic write"], "write", "erase")).toBe("one");
    expect(Object.fromEntries((await sql("select id, owner_id from frondsight.workspaces")).map(row => [row.id, row.owner_id]))).toEqual({ [workspace]: ann.id, [other]: bob.id, [empty]: null }); expect(kim.id).not.toBe(ann.id);
  });
});

describe("a connected app", () => {
  it("reads those sites that whoever connected it may open, and says so", async () => {
    const { workspace } = await acme(), sam = await makeMember("sam@example.com", "viewer", workspace, ["one", "three"]), all = await app(sam, workspace), single = await app(sam, workspace, "three");
    expect(await seen(all)).toEqual({ sites: ["one", "three"], every: true, part: true }); expect(await seen(single)).toEqual({ sites: ["three"], every: false, part: false });
    const reader = (await readerFor(holding(all)))!, ask = async (method: string, params: object) => ((await answerMcp(reader, { jsonrpc: "2.0", id: 1, method, params }, new Headers())).body as any).result;
    expect((await ask("initialize", { protocolVersion: "2025-06-18" })).instructions).toContain("those sites that whoever connected this may open"); const listed = JSON.stringify(await ask("tools/call", { name: "list_sites", arguments: {} })); expect(listed).toContain("Site three"); expect(listed).not.toContain("Site two");
    expect(JSON.stringify(await ask("tools/call", { name: "get_overview", arguments: { site: "two" } }))).not.toContain("Site two");
    // One of the two is taken from them: the app for it reads nothing, and the other one what is left.
    await change(workspace, sam, "viewer", ["one"]); expect(await seen(single)).toBeUndefined(); expect(await seen(all)).toEqual({ sites: ["one"], every: true, part: true }); expect((await listApps("three")).length).toBe(0); expect((await listApps("one")).length).toBe(1);
    await change(workspace, sam, "viewer"); expect(await seen(all)).toEqual({ sites: ["one", "two", "three"], every: true, part: false });
  });
});

describe("a message about a site", () => {
  it("goes to nobody who may not open it when it is sent", async () => {
    const { workspace } = await acme(), sam = await makeMember("sam@example.com", "viewer", workspace, ["one"]), emails = async (id: string) => (await readersOf(id)).map(({ email }) => email);
    expect([await emails("one"), await emails("two")]).toEqual([["ann@example.com", "sam@example.com"], ["ann@example.com"]]);
    // Somebody who was on the list before is still written there, and gets nothing.
    expect((await readers({ id: "two", alert_emails: ["sam@example.com", "ann@example.com"] })).filter(({ on }) => on).map(({ email }) => email)).toEqual(["ann@example.com"]);
    expect(await tx(db => chosenReaders(db, { id: "two", workspace_id: workspace }, [sam.id]))).toEqual([]); expect(await tx(db => chosenReaders(db, { id: "one", workspace_id: workspace }, [sam.id.toUpperCase()]))).toEqual(["sam@example.com"]);
  });
});

describe("a site that is deleted", () => {
  const lists = async () => Object.fromEntries((await sql("select m.email, p.only_sites from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id")).map(row => [row.email.split("@")[0], row.only_sites]));
  it("leaves every list, and no list ever comes to mean every site", async () => {
    const { workspace, ann } = await acme(); await makeMember("sam@example.com", "viewer", workspace, ["one", "two"]); const pat = await makeMember("pat@example.com", "editor", workspace, ["one"]);
    for (const [email, only] of [["a@example.com", ["one"]], ["b@example.com", ["two", "one"]], ["c@example.com", null]] as const) await insert("invitations", { workspace_id: workspace, email, role: "viewer", token_hash: email, invited_by: ann.id, only_sites: only, expires_at: new Date(Date.now() + 86_400_000) });
    for (const [hash, only] of [["k1", ["one"]], ["k2", ["one", "three"]], ["k3", null]] as const) await insert("api_keys", { workspace_id: workspace, name: hash, kind: "token", prefix: hash, hash, sites: only, rights: ["read"], created_by: ann.id });
    await sql("insert into frondsight.oauth_clients (id, name, redirect_uris) values ('app', 'Claude', '{}')"); for (const only of [["one"], ["two", "one"], null]) await insert("oauth_grants", { client_id: "app", member_id: ann.id, workspace_id: workspace, sites: only, turn: 1 });
    // While it is only closed it can come back, so nothing is touched, and nobody sees it.
    await closeSite("one"); expect(await lists()).toMatchObject({ sam: ["one", "two"], pat: ["one"] }); expect(await sitesFor(pat.id)).toEqual([]);
    await sql("update frondsight.sites set delete_after = now() - interval '1 minute' where id = 'one'"); await removeClosed(new Date());
    expect(await lists()).toEqual({ ann: null, bob: null, sam: ["two"], pat: ["one"] }); expect(await sitesFor(pat.id)).toEqual([]); expect(await workspacesFor(pat.id)).toMatchObject([{ sites: 0, all: false }]);
    expect(await sql("select email, only_sites from frondsight.invitations order by email")).toEqual([{ email: "b@example.com", only_sites: ["two"] }, { email: "c@example.com", only_sites: null }]);
    expect(await sql("select name, sites from frondsight.api_keys order by name")).toEqual([{ name: "k2", sites: ["three"] }, { name: "k3", sites: null }]); expect((await sql("select sites from frondsight.oauth_grants order by sites nulls last")).map(row => row.sites)).toEqual([["two"], null]);
    // One that comes later under the same id would open for whoever still has it in their list. Ids are never used twice, and the list of a person can be changed.
    await tx(db => outOfLists(db, ["two", "three"])); expect(await lists()).toMatchObject({ sam: ["two"], pat: ["one"] });
  });
  it("goes with its workspace, whatever stands in the lists", async () => {
    const { workspace } = await acme("trial"); await makeMember("sam@example.com", "viewer", workspace, ["one", "two"]); await closeWorkspace(workspace);
    await sql("update frondsight.workspaces set delete_after = now() - interval '1 minute' where id = $1", [workspace]); await removeClosed(new Date()); expect(await lists()).toEqual({ bob: null }); expect((await sql("select id from frondsight.sites")).map(({ id }) => id)).toEqual(["far"]);
  });
});
