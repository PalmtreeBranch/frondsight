/** Who may do what on which sites, wherever nobody opens a page: keys, connected apps, messages, and what becomes of the lists of sites. Pages, actions and routes stand in access.test.ts. */
import { readdirSync, readFileSync } from "node:fs";
import { join as path } from "node:path";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openMailbox, type Mailbox } from "./mailbox.ts";
import { everything, together, whileItWaits, wherever } from "./races.ts";
import { deleteAccount } from "../lib/accounts/account.ts";
import { accept, invite, inviteAgain, invitationsFor, join, joinPage, openInvitations } from "../lib/accounts/invitations.ts";
import { changePlace, leave, makeOwner, partingFrom, removePerson, wayIn } from "../lib/accounts/people.ts";
import { chosenReaders, readers } from "../lib/alerts/notify.ts";
import { createKey, siteForKey } from "../lib/auth/keys.ts";
import { listApps, readerFor } from "../lib/auth/oauth.ts";
import { orderSites, prefsOf } from "../lib/auth/prefs.ts";
import { mayAddSite, outOfLists, ownerOf, readersOf, refusedText, siteFor, sitesFor, workspaceFor, workspacesFor, type Role } from "../lib/auth/rights.ts";
import { can, hintOf, needs, RIGHTS, ROLES, rolesWith, type Right } from "../lib/auth/roles.ts";
import { pool, tx } from "../lib/core/db.ts";
import { migrations } from "../lib/core/migrations.ts";
import { encrypt, hashPassword, sha256 } from "../lib/core/secret.ts";
import { siteById } from "../lib/core/sites.ts";
import { addHook } from "../lib/hooks/hooks.ts";
import { addSource } from "../lib/notes/sources.ts";
import { answerMcp } from "../lib/reports/mcp.ts";
import { makeShare } from "../lib/share/links.ts";
import { makeWidgetFor } from "../lib/share/widget.ts";
import { asksAbout, lessOf, sitesNext, type Left } from "../lib/workspace/beyond.ts";
import { closeSite, closeWorkspace, removeClosed, reopenSite } from "../lib/workspace/close.ts";
import { leftIn } from "../lib/workspace/left.ts";
import { writeToAdmins } from "../lib/workspace/notices.ts";

let off = () => {}, box: Mailbox, hashed = "";
const PASSWORD = "correct horse battery", waiting: (() => Promise<void>)[] = [], later = (work: () => Promise<void>) => { waiting.push(work); }, answered = async () => { for (const work of waiting.splice(0)) await work(); };
beforeAll(async () => { box = await openMailbox(); hashed = await hashPassword(PASSWORD); });
beforeEach(async () => { await reset(); off = hostedOn({ SMTP_URL: box.url }); box.letters.length = 0; waiting.length = 0; });
afterEach(() => { off(); off = () => {}; vi.useRealTimers(); });
afterAll(async () => { await box.close(); await stop(); });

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
    for (const right of ["people", "keys", "plan", "export", "erase", "remove", "delete"] as const) { expect(needs(right)).toBe("admin"); expect(rolesWith(right)).toEqual(["admin"]); }
    expect(rolesWith("manage")).toEqual(["editor", "admin"]); for (const { label, hint } of Object.values(ROLES)) expect(`${label} ${hint}`).toMatch(/^[A-Z].*\.$/);
    // There is no bill on an install of one's own, so nobody reads of one there.
    expect(hintOf("editor", true)).toContain("no bill"); expect(hintOf("editor", false)).toBe("Runs sites: funnels, alerts, notes, goals, links and connections. No people, and no deleting a site or what was counted there."); expect(hintOf("admin", false)).toBe("Does everything, with people, keys and the data."); expect(hintOf("viewer", false)).toBe(ROLES.viewer.hint);
  });
  it("is the only place that says what a role is good for", () => {
    // Whatever compares a role with a word forgets somebody as soon as there is one more role: `can` knows them all. These few ask who somebody is, and not what they may do.
    const who = ["lib/accounts/people.ts", "lib/accounts/words.ts", "lib/workspace/close.ts", "scripts/operator.ts"], root = path(import.meta.dirname, "..");
    const files = ["app", "components", "lib", "scripts"].flatMap(name => readdirSync(path(root, name), { recursive: true, encoding: "utf8" }).filter(file => /\.tsx?$/.test(file)).map(file => `${name}/${file}`));
    expect(files.filter(file => /\brole\s*[!=]==?\s*["'](admin|editor|viewer)["']/.test(readFileSync(path(root, file), "utf8"))).sort()).toEqual(who);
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

describe("the order of sites", () => {
  const ids = async (member: { id: string }) => (await sitesFor(member.id)).map(({ id }) => id);
  it("is one's own, and what came since stands at the end", async () => {
    const { workspace, other, ann } = await acme(), sam = await makeMember("sam@example.com", "viewer", workspace); await sql("insert into frondsight.workspace_members (workspace_id, member_id, role) values ($1, $2, 'viewer')", [other, ann.id]);
    expect(await ids(ann)).toEqual(["one", "two", "three", "far"]); await orderSites(ann.id, ["three", "far", "one"]); expect(await ids(ann)).toEqual(["three", "far", "one", "two"]); expect(await ids(sam)).toEqual(["one", "two", "three"]);
    await makeSite("four", { workspace_id: workspace }); expect(await ids(ann)).toEqual(["three", "far", "one", "two", "four"]); await closeSite("far"); expect(await ids(ann)).toEqual(["three", "one", "two", "four"]); await reopenSite("far"); expect(await ids(ann)).toEqual(["three", "far", "one", "two", "four"]);
  });
  it("holds only sites of theirs, each once, whatever was sent", async () => {
    const { workspace } = await acme(), sam = await makeMember("sam@example.com", "viewer", workspace, ["one", "three"]); await orderSites(sam.id, ["far", "three", "two", "three", "nowhere", 7, null, { id: "one" }]); expect(await prefsOf(sam.id)).toEqual({ order: ["three"] }); expect(await ids(sam)).toEqual(["three", "one"]);
    for (const none of ["one", null, undefined, {}, ["far"]]) { await orderSites(sam.id, none); expect(await prefsOf(sam.id)).toEqual({}); } expect(await ids(sam)).toEqual(["one", "three"]);
    for (const odd of ['"one"', "{}", "7", "null", "[]", "[null, 3, [\"three\"]]"]) { await sql("update frondsight.members set prefs = jsonb_build_object('order', $2::jsonb) where id = $1", [sam.id, odd]); expect(await ids(sam), odd).toEqual(["one", "three"]); }
  });
  it("says so when there is no room for it, and stays as it was", async () => {
    const { ann } = await acme(); await orderSites(ann.id, ["two"]); await sql("update frondsight.members set prefs = prefs || jsonb_build_object('much', repeat('x', 19990)) where id = $1", [ann.id]);
    await expect(orderSites(ann.id, ["three", "two", "one"])).rejects.toThrow("The order stays as it was. There is no room to keep one for so many sites."); expect(await ids(ann)).toEqual(["two", "one", "three"]);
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
  const update = async () => { for (const line of migrations.find(({ id }) => id === "017_roles")!.sql.match(/^update [^;]+;/gm)!) await sql(line); };
  it("lets every key go on, and gives each workspace an owner who is an admin there", async () => {
    const { workspace, other, ann, bob } = await acme(), vic = await makeMember("vic@example.com", "viewer", workspace), gone = await makeMember("gone@example.com", "admin", other), kim = await makeMember("kim@example.com", "admin", workspace), keys: Record<string, string> = {};
    for (const [name, who] of Object.entries({ ann, vic, gone })) for (const kind of ["read", "write"] as const) keys[`${name} ${kind}`] = await createKey("one", `${name} ${kind}`, kind, who.id);
    // Ann made the workspace. Vic owned the other one and was lowered there. Nobody is written down for a third one, which has no admin either.
    await sql("update frondsight.workspaces set owner_id = $2 where id = $1", [other, vic.id]); const empty = await workspaceIn("active", { name: "Empty" });
    expect([await opens(keys["vic write"], "write"), await opens(keys["gone read"], "read"), await opens(keys["gone write"], "write")]).toEqual([undefined, undefined, undefined]);
    await update();
    // Whoever still has a place that allows it stays written down, so the key ends with it.
    expect(await sql("select k.name, m.email from frondsight.api_keys k left join frondsight.members m on m.id = k.created_by order by k.name")).toEqual([{ name: "ann read", email: "ann@example.com" }, { name: "ann write", email: "ann@example.com" }, { name: "gone read", email: null }, { name: "gone write", email: null }, { name: "vic read", email: "vic@example.com" }, { name: "vic write", email: null }]);
    for (const [name, key] of Object.entries(keys)) expect(await opens(key, name.endsWith("read") ? "read" : "write"), name).toBe("one"); expect(await opens(keys["vic write"], "write", "erase")).toBe("one");
    expect(Object.fromEntries((await sql("select id, owner_id from frondsight.workspaces")).map(row => [row.id, row.owner_id]))).toEqual({ [workspace]: ann.id, [other]: bob.id, [empty]: null }); expect(kim.id).not.toBe(ann.id);
  });
  it("holds what a Google account shows at a site to the domains that the site has that day", async () => {
    await acme(); await sql("update frondsight.sites set hostnames = '{shop.acme.test,blog.acme.test}' where id = 'one'"); const settings = { property: "sc-domain:acme.test", doors: { api: true } };
    for (const service of ["google_search", "meta_ads"]) await insert("outside", { site_id: "one", service, kind: "key", secret_enc: "x", settings });
    await update(); expect(await sql("select service, settings from frondsight.outside order by service")).toEqual([{ service: "google_search", settings: { ...settings, hosts: ["shop.acme.test", "blog.acme.test"] } }, { service: "meta_ads", settings }]);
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
    await change(workspace, sam, "viewer", ["one"]); expect(await seen(single)).toBeUndefined(); expect(await seen(all)).toEqual({ sites: ["one"], every: true, part: true }); expect((await listApps({ site: "three" })).length).toBe(0); expect((await listApps({ site: "one" })).length).toBe(1);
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

/** Two keys for everything that has a maker, an address, a feed and a link of somebody in a workspace. */
async function made(workspace: string, by: { id: string }, sites = ["one", "two"]) {
  const ids: Record<string, string> = {};
  for (const site of sites) {
    for (const kind of ["write", "read"] as const) { ids[`${kind} ${site}`] = await createKey(site, `${kind} ${site}`, kind, by.id); }
    await insert("shares", { id: `link-${site}`, site_id: site, kind: "page", name: `Link ${site}`, shows: ["web"], created_by: by.id }); await insert("shares", { id: `widget-${site}`, site_id: site, kind: "widget", name: `Widget ${site}`, shows: ["web"], created_by: by.id });
    await insert("hooks", { site_id: site, name: `Hook ${site}`, url_enc: encrypt("https://hooks.example.com/secret/path"), secret_enc: encrypt("x"), created_by: by.id });
    await insert("note_sources", { site_id: site, kind: "github", settings: { name: "acme/shop" }, secret_enc: encrypt("x"), created_by: by.id });
  }
  return ids;
}
const theirs = async (workspace: string, who: { id: string }) => ((await leftIn(pool(), workspace)).get(who.id) ?? []).map(({ kind, name, about }) => `${kind}: ${name}, ${about}`);
/** What there is, with who made it. */
const stored = async () => Object.fromEntries((await sql(`select what, coalesce(split_part(m.email, '@', 1), 'nobody') as by from (select name as what, created_by from frondsight.api_keys union all select name, created_by from frondsight.shares union all select name, created_by from frondsight.hooks union all select 'Notes ' || site_id, created_by from frondsight.note_sources) t left join frondsight.members m on m.id = t.created_by order by what`)).map(row => [row.what, row.by]));
const idOf = async (what: string) => (await sql("select id::text from frondsight.api_keys where name = $1 union all select id from frondsight.shares where name = $1 union all select id::text from frondsight.hooks where name = $1", [what]))[0].id as string;
const place = async (workspace: string, who: { id: string }) => (await sql("select role, only_sites from frondsight.workspace_members where workspace_id = $1 and member_id = $2", [workspace, who.id]))[0];
const placed = async (email: string, role: Role, workspace: string, only: string[] | null = null) => { const one = await makeMember(email, role, workspace, only ?? undefined); await sql("update frondsight.members set password_hash = $2 where id = $1", [one.id, hashed]); return one; };

describe("what somebody made", () => {
  it("is listed with where it counts and when it was used last, and nothing of others or of nobody", async () => {
    const { workspace, ann, bob } = await acme(), sam = await placed("sam@example.com", "admin", workspace); await made(workspace, sam, ["one"]); await made(workspace, ann, ["two"]); await createKey("far", "Far", "write", bob.id); await createKey("one", "Old", "write");
    await sql("update frondsight.api_keys set last_used_at = now() - interval '3 days' where name = 'write one'"); await sql("update frondsight.shares set seen_at = now() - interval '1 day' where name = 'Link one'"); await sql("update frondsight.hooks set enabled = false where name = 'Hook one'");
    const all = await insert("api_keys", { workspace_id: workspace, name: "Nightly copy", kind: "token", prefix: "t", hash: "t1", rights: ["export"], created_by: sam.id }), part = await insert("api_keys", { workspace_id: workspace, name: "Part", kind: "token", prefix: "t", hash: "t2", rights: ["read"], sites: ["one", "two", "three"], made_with: all.id, created_by: sam.id });
    await insert("api_keys", { workspace_id: workspace, name: "Deeper", kind: "token", prefix: "t", hash: "t3", rights: ["read"], sites: ["one"], made_with: part.id, created_by: ann.id }); await insert("api_keys", { workspace_id: workspace, name: "Over", kind: "token", prefix: "t", hash: "t4", rights: ["read"], made_with: all.id, created_by: sam.id, expires_at: new Date(Date.now() - 1) });
    await insert("shares", { id: "over", site_id: "one", kind: "page", name: "Over", shows: ["web"], created_by: sam.id, expires_at: new Date(Date.now() - 1) }); await insert("note_sources", { site_id: "one", kind: "feed", settings: { url: "https://example.com/feed" }, created_by: sam.id });
    expect(await theirs(workspace, sam)).toEqual([
      "key: Key “write one”, Site one, last used 3 days ago", "key: Key “read one”, Site one, never used", "key: Key “Nightly copy”, every site, never used, with 2 keys made with it", "key: Key “Part”, 3 sites, never used, with 1 key made with it",
      "link: Link “Link one”, Site one, last opened yesterday", "widget: Widget “Widget one”, Site one, not seen yet", "address: Address “Hook one” at hooks.example.com, Site one, switched off", "notes: Notes from “acme/shop”, Site one, none yet",
    ]);
    // A site that is deleted can come back, and what is about it with it. Nobody can go there now.
    await closeSite("one"); expect((await theirs(workspace, sam))[0]).toBe("key: Key “write one”, Site one (deleted), last used 3 days ago"); expect(JSON.stringify(await everything())).not.toContain("hooks.example.com");
  });
  it("is found by the sites, without looking through what everybody else made", async () => {
    const { workspace, ann } = await acme(), plans: string[] = [];
    // Each question is asked for its plan first. The database only looks through a whole table here when it has no other way.
    await tx(async db => {
      await db.query("set local enable_seqscan = off");
      await leftIn({ query: async (text: string, values: unknown[]) => { plans.push((await db.query(`explain ${text}`, values)).rows.map(row => row["QUERY PLAN"]).join("\n")); return db.query(text, values); } } as never, workspace, ann.id);
    });
    expect(plans).toHaveLength(5); expect(plans.filter(plan => plan.includes("Seq Scan"))).toEqual([]);
  });
  const left = (over: Partial<Left>): Left => ({ id: "a", kind: "key", name: "Key “A”", about: "", href: null, sites: ["one"], rights: ["send"], madeWith: null, ...over });
  it("is not made while whoever makes it is taken out, or may no longer do that", async () => {
    const { workspace } = await acme(), sam = await placed("sam@example.com", "editor", workspace), one = (await siteById("one"))!, place = `where member_id = '${sam.id}'`;
    const makers: [string, () => Promise<unknown>][] = [["a link", () => makeShare("one", sam.id, { name: "Late", shows: ["web", "money"], password: "", ends: "never" })], ["a widget", () => makeWidgetFor("one", sam.id, "Late", { look: "live", figures: [], theme: "auto", accent: "" } as never, [])],
      ["an address", () => addHook("one", { id: sam.id, admin: false }, { address: "https://hooks.example.com/late" })], ["notes", () => addSource(one, "github", {}, { kind: "member", id: sam.id, name: sam.email })]];
    // The page said yes, and then somebody else was quicker. Nobody was asked about what comes after that, so it would go on without anybody.
    for (const [what, make] of makers) for (const [change, said] of [[`delete from frondsight.workspace_members ${place}`, "This site no longer exists."], [`update frondsight.workspace_members set only_sites = '{two}' ${place}`, "This site no longer exists."], [`update frondsight.workspace_members set role = 'viewer' ${place}`, "Only an editor or an admin can do this. Ask ann@example.com."]]) {
      expect(await whileItWaits(make, `frondsight.workspaces where id = '${workspace}'`, change), `${what}, ${change}`).toBe(said); expect(await stored(), what).toEqual({});
      await sql(`delete from frondsight.workspace_members ${place}`); await sql("insert into frondsight.workspace_members (workspace_id, member_id, role) values ($1, $2, 'editor')", [workspace, sam.id]);
    }
    // The other way round the one who takes them out finds it.
    for (const [, make] of makers) await make(); expect((await theirs(workspace, sam)).length).toBe(4);
  });
  it("comes into the question only where it goes on past the new place", () => {
    const all = [left({ id: "send" }), left({ id: "read", rights: ["read"] }), left({ id: "every", sites: null, rights: ["read"] }), left({ id: "two", sites: ["two"] }), left({ id: "below", madeWith: "send" }), left({ id: "link", kind: "link", rights: ["share"] }), left({ id: "wipe", rights: ["erase"] })];
    const ids = (...args: Parameters<typeof asksAbout> extends [unknown, ...infer rest] ? rest : never) => asksAbout(all, ...args).map(({ id }) => id), every = { role: "admin", sites: null } as const;
    expect(ids(every, null)).toEqual(["send", "read", "every", "two", "link", "wipe"]); expect(ids(every, every)).toEqual([]); expect(ids(every, { role: "editor", sites: null })).toEqual(["wipe"]);
    expect(ids(every, { role: "viewer", sites: null })).toEqual(["send", "two", "link", "wipe"]); expect(ids({ role: "editor", sites: null }, { role: "editor", sites: ["one"] })).toEqual(["two"]);
    // Nobody can be using a key that does nothing already. A link still shows its page, whatever its maker may do.
    expect(ids({ role: "viewer", sites: null }, null)).toEqual(["read", "every", "link"]); expect(ids({ role: "viewer", sites: null }, { role: "viewer", sites: ["one"] })).toEqual([]);
  });
  it("is named with what each key no longer does", () => {
    const all = [left({ name: "Key “Server”", sites: ["one"], rights: ["send", "erase"] }), left({ name: "Key “Copy”", sites: null, rights: ["read", "export"] }), left({ name: "Key “Same”", rights: ["read"] }), left({ name: "Link “L”", kind: "link", sites: ["one", "two"], rights: ["share"] })], called = (id: string) => ({ one: "Site one", two: "Site two" })[id];
    expect(lessOf(all, { role: "admin", sites: null }, { role: "editor", sites: ["one", "two"] }, called)).toEqual(["Key “Server” can no longer erase one person.", "Key “Copy” works only for Site one and Site two and can no longer take raw rows."]);
    expect(lessOf(all, { role: "admin", sites: null }, { role: "admin", sites: null }, called)).toEqual([]);
  });
  it("has a list of sites that keeps those which are deleted for now", () => { expect(sitesNext(["one", "gone"], ["two"], ["one", "two"])).toEqual(["two", "gone"]); expect(sitesNext(["one"], null, ["one"])).toBeNull(); expect(sitesNext(null, ["two", "one"], ["one", "two"])).toEqual(["one", "two"]); });
});

describe("changing the place of somebody else", () => {
  it("counts at once, and takes only sites of this workspace that are open", async () => {
    const { workspace, ann } = await acme(), sam = await placed("sam@example.com", "viewer", workspace), to = (role: unknown, sites: unknown) => changePlace(ann.id, workspace, sam.id, { role, sites });
    expect(await to("editor", ["three", "one", "one"])).toEqual({ role: "editor", withdrawn: [], ended: [] }); expect(await place(workspace, sam)).toEqual({ role: "editor", only_sites: ["one", "three"] }); expect((await sitesFor(sam.id)).map(({ id }) => id)).toEqual(["one", "three"]);
    const before = await everything(); for (const none of [[], undefined, "one", {}, 0]) await expect(to("viewer", none)).rejects.toThrow("Tick at least one site.");
    for (const strange of [["one", "far"], ["none"], [null], [{ id: "one" }], [["one"]], ["one", 1]]) await expect(to("viewer", strange), JSON.stringify(strange)).rejects.toThrow("One of these sites no longer exists. Load the page again."); expect(await everything()).toEqual(before);
    // Nobody can choose a site while it is deleted, so whoever was in for it by name still is when it comes back.
    await closeSite("three"); await expect(to("viewer", ["three"])).rejects.toThrow("no longer exists"); await to("viewer", ["two"]); expect((await place(workspace, sam)).only_sites).toEqual(["two", "three"]);
    // An admin is in for everything, whatever was ticked.
    await to("admin", ["one"]); expect(await place(workspace, sam)).toEqual({ role: "admin", only_sites: null }); await to("viewer", null); expect(await place(workspace, sam)).toEqual({ role: "viewer", only_sites: null });
  });
  it("ends what goes on past the new place, or gives it to whoever does this", async () => {
    const { workspace, ann } = await acme(), sam = await placed("sam@example.com", "editor", workspace), keys = await made(workspace, sam);
    const kept = [await idOf("write two"), await idOf("Link two"), "junk", null], { ended } = await changePlace(ann.id, workspace, sam.id, { role: "editor", sites: ["one"], keep: kept });
    expect(ended.map(({ name }) => name)).toEqual(["Key “read two”", "Widget “Widget two”", "Address “Hook two” at hooks.example.com", "Notes from “acme/shop”"]);
    expect(await stored()).toEqual({ "write one": "sam", "read one": "sam", "Link one": "sam", "Widget one": "sam", "Hook one": "sam", "Notes one": "sam", "write two": "ann", "Link two": "ann" });
    expect([await opens(keys["write two"], "write"), await opens(keys["read two"], "read"), await opens(keys["write one"], "write")]).toEqual(["two", undefined, "one"]);
    // It does no more than it did for whoever made it, although an admin has it now: an editor erases nobody.
    expect(await opens(keys["write two"], "write", "erase")).toBeUndefined(); expect(await opens(keys["write two"], "write", "notes")).toBe("two");
    // As a viewer they send nothing any more. What they read goes on.
    expect((await changePlace(ann.id, workspace, sam.id, { role: "viewer", sites: ["one"] })).ended.map(({ name }) => name)).toEqual(["Key “write one”", "Link “Link one”", "Widget “Widget one”", "Address “Hook one” at hooks.example.com", "Notes from “acme/shop”"]);
    expect(await stored()).toEqual({ "read one": "sam", "write two": "ann", "Link two": "ann" });
  });
  it("ends what was made while the question stood open", async () => {
    const { workspace, ann } = await acme(), sam = await placed("sam@example.com", "editor", workspace), key = await createKey("one", "Late", "write", sam.id);
    expect((await changePlace(ann.id, workspace, sam.id, { role: "viewer", sites: null, keep: [] })).ended).toEqual([{ id: expect.any(String), name: "Key “Late”" }]); expect(await opens(key, "write")).toBeUndefined();
  });
  it("lets a key of an admin that goes on do all it did, also with the keys that were made with it", async () => {
    const { workspace, ann } = await acme(), sam = await placed("sam@example.com", "admin", workspace), key = await createKey("one", "Server", "write", sam.id), above = await insert("api_keys", { workspace_id: workspace, name: "All", kind: "token", prefix: "t", hash: "t1", rights: ["read", "export"], created_by: sam.id });
    const below = await insert("api_keys", { workspace_id: workspace, name: "Below", kind: "token", prefix: "t", hash: "t2", rights: ["read"], sites: ["one", "two"], made_with: above.id, created_by: sam.id }); await insert("api_keys", { workspace_id: workspace, name: "Of Ann", kind: "token", prefix: "t", hash: "t3", rights: ["read"], made_with: below.id, created_by: ann.id });
    await removePerson(ann.id, workspace, sam.id, [await idOf("Server"), above.id]); expect(await opens(key, "write", "erase")).toBe("one");
    expect(await sql("select name, rights, sites from frondsight.api_keys where created_by = $1 order by name", [ann.id])).toEqual([{ name: "All", rights: ["read", "export"], sites: null }, { name: "Below", rights: ["read"], sites: ["one", "two"] }, { name: "Of Ann", rights: ["read"], sites: null }, { name: "Server", rights: null, sites: null }]);
  });
  it("keeps a key within the sites and the rights of whoever made it", async () => {
    const { workspace, ann } = await acme(), sam = await placed("sam@example.com", "editor", workspace, ["one", "two"]);
    await insert("api_keys", { workspace_id: workspace, name: "All", kind: "token", prefix: "t", hash: "t1", rights: ["read", "export"], created_by: sam.id }); await insert("api_keys", { workspace_id: workspace, name: "Some", kind: "token", prefix: "t", hash: "t2", rights: ["send"], sites: ["two", "three"], created_by: sam.id });
    // This one does nothing: only an admin takes raw rows. It is over without a question.
    await insert("api_keys", { workspace_id: workspace, name: "Rows", kind: "token", prefix: "t", hash: "t3", rights: ["export"], created_by: sam.id });
    await removePerson(ann.id, workspace, sam.id, [await idOf("All"), await idOf("Some"), await idOf("Rows")]);
    expect(await sql("select name, rights, sites from frondsight.api_keys order by name")).toEqual([{ name: "All", rights: ["read"], sites: ["one", "two"] }, { name: "Some", rights: ["send"], sites: ["two"] }]);
  });
  it("leaves nothing here in the name of whoever goes, and touches nothing that they made elsewhere", async () => {
    const { workspace, other, ann } = await acme(), sam = await placed("sam@example.com", "admin", workspace), link = (id: string, site: string, more = {}) => insert("shares", { id, site_id: site, kind: "page", name: id, shows: ["web"], created_by: sam.id, ...more }); await makeMember("sam@example.com", "editor", other);
    const far = await createKey("far", "Far", "write", sam.id); await insert("api_keys", { workspace_id: other, name: "All there", kind: "token", prefix: "t", hash: "t1", rights: ["read"], created_by: sam.id }); await link("far-link", "far"); await insert("note_sources", { site_id: "far", kind: "github", settings: { name: "far/shop" }, created_by: sam.id });
    // Nobody is asked about a link or a key that is over, nor about a feed.
    await link("over", "one", { expires_at: new Date(Date.now() - 1) }); await insert("note_sources", { site_id: "one", kind: "feed", settings: { url: "https://example.com/feed" }, created_by: sam.id }); await createKey("two", "Over", "write", sam.id); await sql("update frondsight.api_keys set expires_at = now() - interval '1 minute' where name = 'Over'");
    expect((await removePerson(ann.id, workspace, sam.id)).ended).toEqual([]); expect(await stored()).toEqual({ Far: "sam", "All there": "sam", "far-link": "sam", "Notes far": "sam", over: "ann", "Notes one": "ann" }); expect(await opens(far, "write")).toBe("far");
  });
  it("ends their messages about the sites that they lose, and no others", async () => {
    const { workspace, ann } = await acme(), sam = await placed("sam@example.com", "viewer", workspace), rule = (site: string, to: object) => insert("alert_rules", { site_id: site, name: "Quiet", kind: "quiet", config: {}, to_whom: to }), alerts = async () => (await sql("select site_id, to_whom from frondsight.alert_rules order by created_at, id")).map(row => [row.site_id, row.to_whom]);
    for (const id of ["one", "two"]) await sql("update frondsight.sites set alert_emails = '{sam@example.com,ann@example.com}' where id = $1", [id]); for (const id of ["one", "two"]) await siteById(id, true);
    await rule("one", { members: [sam.id] }); await rule("two", { members: [sam.id, ann.id], phones: [sam.id], slack: true }); await rule("two", { members: [sam.id] }); await rule("two", { hooks: ["x"] }); await rule("two", {});
    await changePlace(ann.id, workspace, sam.id, { role: "viewer", sites: ["one", "three"] });
    // An alert that was for them alone goes to nobody, and not to everybody. Asked without `fresh`, because a list that was remembered would write to them.
    expect(await alerts()).toEqual([["one", { members: [sam.id] }], ["two", { members: [ann.id], phones: [], slack: true }], ["two", { members: [] }], ["two", { hooks: ["x"] }], ["two", {}]]);
    expect([(await siteById("one"))!.alert_emails, (await siteById("two"))!.alert_emails]).toEqual([["sam@example.com", "ann@example.com"], ["ann@example.com"]]);
    await removePerson(ann.id, workspace, sam.id); expect((await alerts())[0]).toEqual(["one", { members: [] }]); expect((await siteById("one"))!.alert_emails).toEqual(["ann@example.com"]);
  });
  it("is left as it was, wherever in the middle the database goes away", async () => {
    const { workspace, ann } = await acme(), sam = await placed("sam@example.com", "admin", workspace); await made(workspace, sam); await sql("update frondsight.sites set alert_emails = '{sam@example.com}'"); await invite(ann.id, workspace, { email: "new@example.com", role: "viewer", sites: null });
    expect(await wherever(async () => changePlace(ann.id, workspace, sam.id, { role: "editor", sites: ["one"], keep: [await idOf("write two")] }))).toBeGreaterThan(10); await insert("oauth_clients", { id: "app", name: "Claude", redirect_uris: [] });
    expect(await wherever(async () => removePerson(ann.id, workspace, sam.id, [await idOf("write one")]))).toBeGreaterThan(10); expect(await stored()).toEqual({ "write one": "ann", "write two": "ann" });
    const kim = await placed("kim@example.com", "admin", workspace); await made(workspace, kim, ["three"]); expect(await wherever(() => leave(kim.id, workspace, later))).toBeGreaterThan(10);
  });
});

describe("somebody who leaves", () => {
  it("takes their keys along, gives the rest to the owner, and the admins read both", async () => {
    const { workspace, ann } = await acme(), kim = await placed("kim@example.com", "admin", workspace), sam = await placed("sam@example.com", "editor", workspace); await made(workspace, sam); await makeMember("vic@example.com", "viewer", workspace);
    expect(await partingFrom(sam.id, workspace)).toMatchObject({ keys: [{ name: "Key “write one”", about: "Site one, never used" }, { name: "Key “read one”" }, { name: "Key “write two”" }, { name: "Key “read two”" }], rest: 8, heir: { email: "ann@example.com", next: false } });
    expect(await leave(sam.id, workspace, later)).toEqual({ workspace: "Acme" }); expect(box.letters).toEqual([]); await answered();
    expect(await stored()).toEqual({ "Link one": "ann", "Widget one": "ann", "Hook one": "ann", "Notes one": "ann", "Link two": "ann", "Widget two": "ann", "Hook two": "ann", "Notes two": "ann" });
    expect(box.letters.map(letter => [letter.to, letter.headers.subject])).toEqual([[["ann@example.com"], 'sam@example.com has left "Acme"'], [["kim@example.com"], 'sam@example.com has left "Acme"']]);
    const { text } = box.letters[0]; expect(text).toContain("4 keys of theirs ended, so whatever used them is refused from now on."); expect(text).toContain("Key “write one”, Site one, never used. It ended."); expect(text).toContain("https://stats.example.com/one/settings?tab=api");
    expect(text).toContain("Link “Link one”, Site one, not opened yet. It goes on in the name of ann@example.com."); expect(text).toContain("https://stats.example.com/one/settings?tab=sharing"); expect(text).toContain("Address “Hook one” at hooks.example.com"); expect(text).not.toContain("secret/path"); expect(text).toContain(`https://stats.example.com/workspace/${workspace}?tab=people`);
    expect(kim.id).toBeDefined();
  });
  it("leaves the workspace to the admin who is in the longest when it was theirs, and does not find it theirs again", async () => {
    const { workspace, ann } = await acme(), kim = await placed("kim@example.com", "admin", workspace), lee = await placed("lee@example.com", "admin", workspace); await sql("update frondsight.workspaces set owner_id = $2 where id = $1", [workspace, kim.id]); await sql("update frondsight.workspace_members set created_at = now() - interval '1 day' where member_id = $1", [lee.id]);
    expect((await partingFrom(kim.id, workspace)).heir).toEqual({ email: "lee@example.com", next: true }); await insert("shares", { id: "l", site_id: "one", kind: "page", name: "Link", shows: ["web"], created_by: kim.id });
    await leave(kim.id, workspace, later); await answered(); expect((await sql("select owner_id from frondsight.workspaces where id = $1", [workspace]))[0].owner_id).toBe(lee.id); expect(await stored()).toEqual({ Link: "lee" }); expect(box.letters[0].text).toContain("lee@example.com owns the workspace now."); expect(box.letters).toHaveLength(2);
    await sql("insert into frondsight.workspace_members (workspace_id, member_id, role) values ($1, $2, 'admin')", [workspace, kim.id]); expect(await ownerOf(workspace)).toMatchObject({ id: lee.id }); expect(ann.id).not.toBe(lee.id);
  });
  it("does the same in every workspace with the account, also in one that is closed", async () => {
    const { workspace, other, ann, bob } = await acme("trial"), sam = await placed("sam@example.com", "admin", workspace); await insert("workspace_members", { workspace_id: other, member_id: sam.id, role: "editor" });
    const here = await createKey("one", "Here", "write", sam.id), there = await createKey("far", "There", "write", sam.id); await insert("shares", { id: "l", site_id: "far", kind: "page", name: "Link", shows: ["web"], created_by: sam.id }); await closeWorkspace(workspace); box.letters.length = 0;
    await deleteAccount(sam.id, PASSWORD, later); await answered(); expect(await stored()).toEqual({ Link: "bob" });
    // When the workspace comes back, no key of theirs comes along that would be a key of nobody.
    expect(await sql("select count(*) as n from frondsight.api_keys")).toEqual([{ n: 0 }]); expect([await opens(here, "write"), await opens(there, "write")]).toEqual([undefined, undefined]); expect(box.letters.map(letter => [letter.to[0], letter.headers.subject])).toEqual([["bob@example.com", 'sam@example.com has left "Other"']]); expect([ann.id, bob.id]).not.toContain(sam.id);
  });
});

describe("the owner", () => {
  const OWNS = "ann@example.com owns Acme and is the only one who can hand it over. If they are gone, write to support@example.com.", owner = async (workspace: string) => (await ownerOf(workspace))?.email;
  it("cannot be removed or changed by anybody, and hands the workspace over with their password", async () => {
    const { workspace, ann, bob } = await acme(), kim = await placed("kim@example.com", "admin", workspace), sam = await placed("sam@example.com", "editor", workspace); await sql("update frondsight.members set password_hash = $1", [hashed]); const before = await everything();
    for (const act of [() => removePerson(kim.id, workspace, ann.id), () => changePlace(kim.id, workspace, ann.id, { role: "viewer", sites: null }), () => makeOwner(kim.id, workspace, kim.id, PASSWORD, later)]) await expect(act()).rejects.toThrow(OWNS);
    await expect(makeOwner(ann.id, workspace, kim.id, "a wrong password", later)).rejects.toThrow("The current password is wrong."); await expect(makeOwner(ann.id, workspace, sam.id, PASSWORD, later)).rejects.toThrow("sam@example.com is no admin any more. Make them one first.");
    await expect(makeOwner(ann.id, workspace, bob.id, PASSWORD, later)).rejects.toThrow("This person no longer has access."); await expect(makeOwner(ann.id, workspace, ann.id, PASSWORD, later)).rejects.toThrow("You own Acme already."); await expect(makeOwner(sam.id, workspace, sam.id, PASSWORD, later)).rejects.toThrow("Only an admin can do this. Ask ann@example.com.");
    await expect(makeOwner(bob.id, workspace, kim.id, PASSWORD, later)).rejects.toThrow("This workspace no longer exists."); expect(await everything()).toEqual(before); expect(waiting).toEqual([]);
    expect(await makeOwner(ann.id, workspace, kim.id, PASSWORD, later)).toEqual({ email: "kim@example.com" }); await answered(); expect(await owner(workspace)).toBe("kim@example.com");
    expect(box.letters.map(letter => [letter.to[0], letter.headers.subject])).toEqual([["ann@example.com", 'kim@example.com owns "Acme" now'], ["kim@example.com", 'kim@example.com owns "Acme" now']]); expect(box.letters[0].text).toContain("ann@example.com handed the workspace over and stays an admin.");
    // The one before is an admin like the others now.
    await removePerson(kim.id, workspace, ann.id); expect(await place(workspace, ann)).toBeUndefined();
  });
  it("is told apart from somebody whom the operator made one", async () => {
    const { workspace } = await acme(); await makeMember("kim@example.com", "admin", workspace); expect(await writeToAdmins(workspace, "owner", { to: "kim@example.com", was: "ann@example.com" })).toBe(true); expect(box.letters.map(letter => letter.to[0])).toEqual(["ann@example.com", "kim@example.com"]);
    expect(box.letters[0].headers.subject).toBe('kim@example.com owns "Acme" now'); expect(box.letters[0].text).toContain("We changed that because we were asked to. Before that it was ann@example.com, who stays an admin."); expect(box.letters[0].text).toContain("If this is a mistake, write to support@example.com.");
  });
  it("is one of the admins after everything, whoever is faster", async () => {
    for (let round = 0; round < 4; round++) {
      await reset(); const { workspace, ann } = await acme(), kim = await placed("kim@example.com", "admin", workspace), lee = await placed("lee@example.com", "admin", workspace); await sql("update frondsight.members set password_hash = $1", [hashed]);
      const answers = await together(makeOwner(ann.id, workspace, kim.id, PASSWORD, later), changePlace(ann.id, workspace, kim.id, { role: "viewer", sites: null }), removePerson(lee.id, workspace, kim.id)), who = await owner(workspace), now = await place(workspace, kim);
      if (who === "kim@example.com") { expect(answers[0]).toBe("done"); expect(now.role).toBe("admin"); expect(answers.slice(1).every(answer => /^kim@example\.com owns Acme/.test(answer))).toBe(true); }
      else { expect(who).toBe("ann@example.com"); expect(answers[0]).toMatch(/is no admin any more|no longer has access/); }
    }
  });
});

describe("an invitation", () => {
  const link = (email: string) => /[?&]token=([\w-]{43})/.exec(box.letters.filter(letter => letter.to.includes(email)).at(-1)?.text ?? "")?.[1] ?? "", ask = (workspace: string, by: { id: string }, over: object = {}) => invite(by.id, workspace, { email: "new@example.com", role: "viewer", sites: ["one"], ...over });
  const first = async () => (await openInvitations((await sql("select id from frondsight.workspaces where name = 'Acme'"))[0].id))[0];
  it("opens the sites that were ticked, and says so in the mail and behind its link", async () => {
    const { workspace, ann } = await acme(); await ask(workspace, ann, { opens: "/one/goals?period=30d" }); let [{ headers, text }] = box.letters;
    expect(headers.subject).toBe("You are invited to a site on FrondSight"); expect(text).toContain("ann@example.com invites you to “Site one” in “Acme” on FrondSight"); expect(text).toContain("As a viewer you see every report of it and change nothing."); expect(text).not.toContain("/one/goals");
    expect(await joinPage(link("new@example.com"))).toMatchObject({ sites: ["Site one"], workspace: "Acme", role: "viewer" }); expect(await first()).toMatchObject({ sites: ["Site one"], opens: "/one/goals?period=30d" });
    const { member, workspace: into, opens: to } = await join({ token: link("new@example.com"), password: PASSWORD, headers: new Headers() }); expect([into, to]).toEqual([workspace, "/one/goals?period=30d"]); expect(await place(workspace, member)).toEqual({ role: "viewer", only_sites: ["one"] });
    expect(await wayIn(member.id, workspace, to)).toBe("/one/goals?period=30d"); expect(await wayIn(member.id, workspace, "/two")).toBe("/one"); await changePlace(ann.id, workspace, member.id, { role: "viewer", sites: ["two"] }); expect(await wayIn(member.id, workspace, to)).toBe("/two");
    await ask(workspace, ann, { email: "ed@example.com", role: "editor", sites: ["one", "two", "three"] }); [{ headers, text }] = box.letters.slice(-1); expect(headers.subject).toBe("You are invited to a workspace on FrondSight"); expect(text).toContain("invites you to 3 sites of “Acme” on FrondSight"); expect(text).toContain("As an editor you see every report of them and change settings, funnels, alerts, notes, links and connections. You cannot delete a site or what was counted there.");
    await ask(workspace, ann, { email: "ad@example.com", role: "admin", sites: ["one"] }); expect(box.letters.at(-1)!.text).toContain("invites you to every site of “Acme” on FrondSight");
  });
  it("leads nowhere but to a page of a site that it opens", async () => {
    const { workspace, ann } = await acme(), before = await everything();
    for (const opens of ["//evil.example.com", "/\\evil.example.com", "https://evil.example.com/one", "/one\\..\\two", "/two", "/far", "/none", "/", "one", "/one/../two", "/one/..//evil.example.com", "/%6Fne/../two", "javascript:alert(1)", `/one?x=${"a".repeat(2_000)}`, "/one\n", 7, { a: 1 }, ["/one"], true]) await expect(ask(workspace, ann, { opens }), String(opens).slice(0, 60)).rejects.toThrow("An invitation can only lead to a page of a site that it opens.");
    for (const sites of [[], undefined, ["far"], ["one", "far"], ["none"]]) await expect(ask(workspace, ann, { sites }), JSON.stringify(sites)).rejects.toThrow(/^(Tick at least one site|One of these sites no longer exists\. Load the page again)\.$/); expect([await everything(), box.letters]).toEqual([before, []]);
    for (const [opens, sites] of [["/one", ["one"]], ["/three/sources?period=7d&filter=a%2Fb", null], [null, null], ["", ["one"]]] as const) { await ask(workspace, ann, { opens, sites }); expect((await first()).opens).toBe(opens || null); }
  });
  it("gives the new role, sites and page when it is sent for the same address, and the ones it has when it is sent again", async () => {
    const { workspace, ann } = await acme(), kim = await placed("kim@example.com", "admin", workspace), sam = await placed("sam@example.com", "viewer", (await workspaceIn("active", { name: "Theirs" }))); await ask(workspace, ann, { email: "sam@example.com", opens: "/one/pages" }); await ask(workspace, kim, { email: "sam@example.com", role: "editor", sites: ["two", "one"] });
    expect(await openInvitations(workspace)).toMatchObject([{ role: "editor", sites: ["Site one", "Site two"], opens: null, by: "kim@example.com" }]); const [{ id }] = await openInvitations(workspace); await closeSite("one"); expect(await invitationsFor("sam@example.com")).toMatchObject([{ sites: ["Site two"], role: "editor", workspace: "Acme" }]);
    await inviteAgain(ann.id, workspace, id); expect(box.letters.at(-1)!.text).toContain("invites you to “Site two” in “Acme”"); await closeSite("two"); await expect(inviteAgain(ann.id, workspace, id)).rejects.toThrow("None of the sites of this invitation is left. Invite this address again, and choose others.");
    // Nobody comes in for nothing, and never for everything. When a site comes back, the invitation counts again, and both of its sites are theirs.
    await expect(accept(sam.id, { id })).rejects.toThrow("This invitation no longer works."); expect([await place(workspace, sam), await invitationsFor("sam@example.com")]).toEqual([undefined, []]);
    await reopenSite("two"); expect(await accept(sam.id, { id })).toEqual({ workspace, opens: null }); expect(await place(workspace, sam)).toEqual({ role: "editor", only_sites: ["one", "two"] }); expect((await sitesFor(sam.id)).map(({ id }) => id)).toEqual(["two"]);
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
