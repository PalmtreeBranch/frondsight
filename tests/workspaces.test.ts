import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { form, signedIn, type Browser } from "./signed-in.ts";
import { hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { charge, FakeStripe } from "./fake-stripe.ts";
import { changePassword } from "../app/actions/account.ts";
import { setUp } from "../app/actions/auth.ts";
import { nameCampaign, importSpend, saveChannelRules, saveLink } from "../app/actions/growth.ts";
import { askStripe, linkStripe } from "../app/actions/payments.ts";
import { addMember, changeMember, removeMember as removeNow, resetPassword } from "../app/actions/people.ts";
import { saveRule } from "../app/actions/alerts.ts";
import { makeKey } from "../app/actions/keys.ts";
import { saveKeep } from "../app/actions/keep.ts";
import { createSite, deleteSite, saveFunnel, saveSite } from "../app/actions/site.ts";
import { lookAtSource, saveSource, syncNow, testSource } from "../app/actions/sources.ts";
import { onlyHosted, onlySelfHosted, openSite, openWorkspace, siteFor, sitesFor, workspaceFor, workspacesFor } from "../lib/auth/access.ts";
import { createKey, siteForKey } from "../lib/auth/keys.ts";
import type { Right, Role } from "../lib/auth/roles.ts";
import { currentMember } from "../lib/auth/session.ts";
import { tx } from "../lib/core/db.ts";
import { listSites, siteById, sitesOf } from "../lib/core/sites.ts";
import { stripeClient } from "../lib/stripe/client.ts";
import { connectStripe } from "../lib/stripe/connect.ts";
import { readStripe } from "../lib/stripe/run.ts";
import { shareSite } from "../app/actions/shares.ts";
import { roomFor } from "../lib/workspace/caps.ts";
import { addSource } from "../lib/sync/change.ts";
import { listSources } from "../lib/sync/status.ts";
import { closeSite, closeWorkspace, removeClosed, reopenSite, reopenWorkspace } from "../lib/workspace/close.ts";
import { standing } from "../lib/workspace/standing.ts";
import { adminsOf, checkParty, checkWorkspaceName, homeWorkspace, makeWorkspace, workspaceById, type Party } from "../lib/workspace/workspaces.ts";
import { demo } from "../scripts/demo.ts";

// Before a database is connected, its user is looked at there.
vi.mock("../lib/sync/check.ts", async original => ({ ...(await original<object>()), userOf: async () => ({ user: "reader", mighty: false }) }));

let off = () => {};
beforeEach(reset);
afterEach(() => { off(); off = () => {}; });
afterAll(stop);
const service = (over: Record<string, string | undefined> = {}) => { off = hostedOn(over); };
const refused = (error: string) => ({ ok: false, error });
const count = async (table: string) => (await sql(`select count(*) as n from frondsight.${table}`))[0].n as number;
const NOBODY = "00000000-0000-4000-8000-000000000000";
/** For every site and with nothing that goes on, because sites and keys have their tests in roles.test.ts. */
const setRole = (workspace: string, id: string, role: Role) => changeMember(workspace, id, { role, sites: null }, []), removeMember = (workspace: string, id: string) => removeNow(workspace, id, []);

describe("an install of one's own", () => {
  let ann: Browser;
  beforeEach(async () => { ann = await signedIn(); });
  const start = (email = "ann@example.com", who = ann) => who.run(() => setUp(null, form({ email, password: "a long password" })));
  const people = () => sql("select m.email, p.role from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id order by m.email");

  it("has one workspace, whoever needs it first and however many at once", async () => {
    const ids = await Promise.all(Array.from({ length: 12 }, () => homeWorkspace()));
    expect(new Set(ids).size).toBe(1); expect(await sql("select id, name, trial_ends_at from frondsight.workspaces")).toEqual([{ id: ids[0], name: "FrondSight", trial_ends_at: null }]);
  });
  it("makes its first member an admin there, also after the demo", async () => {
    await demo(); expect(await start()).toBe("/");
    expect(await count("workspaces")).toBe(1); expect(await people()).toEqual([{ email: "ann@example.com", role: "admin" }]);
    const me = await ann.run(currentMember); expect(Object.keys(me).sort()).toEqual(["email", "id", "last", "password", "session_epoch"]);
    expect((await sitesFor(me.id)).map(site => [site.id, site.role])).toEqual([["demo", "admin"]]);
  });
  it("lets only one of two become its first admin, whatever else begins at the same time", async () => {
    const answers = await Promise.all([start("ann@example.com"), start("bo@example.com", await signedIn()), demo(), homeWorkspace()]);
    expect(answers.slice(0, 2)).toContain("/"); expect(answers.slice(0, 2)).toContainEqual(refused("This install already has an admin. Sign in instead."));
    expect([await count("workspaces"), await count("members"), (await people()).length]).toEqual([1, 1, 1]);
  });
  it("keeps its people and sites together", async () => {
    await start();
    expect(await ann.run(() => createSite(null, form({ name: "Shop", currency: "SEK" })))).toMatch(/^\/shop-/);
    const added = await ann.run(() => addMember({ email: "Vic@Example.com", role: "viewer", sites: null }));
    expect(added).toMatchObject({ ok: true, email: "vic@example.com" }); expect(await people()).toEqual([{ email: "ann@example.com", role: "admin" }, { email: "vic@example.com", role: "viewer" }]);
    const [{ session_epoch, password_hash }] = await sql("select session_epoch, password_hash from frondsight.members where email = 'vic@example.com'");
    expect(await ann.run(() => addMember({ email: "vic@example.com", role: "admin", sites: null }))).toEqual(refused("This person already has access."));
    expect(await sql("select session_epoch, password_hash from frondsight.members where email = 'vic@example.com'")).toEqual([{ session_epoch, password_hash }]);
    const [{ id }] = await sql("select id from frondsight.members where email = 'vic@example.com'");
    const home = await homeWorkspace(); expect(await ann.run(() => setRole(home, id, "admin"))).toMatchObject({ ok: true, role: "admin" }); expect((await people())[1].role).toBe("admin");
    expect((await sitesFor(id)).map(site => site.role)).toEqual(["admin"]);
    expect(await ann.run(() => removeMember(home, id))).toEqual({ ok: true, withdrawn: [], ended: [] }); expect([await count("members"), await count("workspace_members")]).toEqual([1, 1]);
  });
  it("gives a place to somebody whom version 0.2 added without one", async () => {
    await start(); await sql("insert into frondsight.members (email, password_hash, role) values ('old@example.com', 'x', 'admin')");
    expect(await ann.run(() => addMember({ email: "old@example.com", role: "viewer", sites: null }))).toMatchObject({ ok: true }); expect(await people()).toContainEqual({ email: "old@example.com", role: "viewer" });
  });
  it("asks for the password before it changes it", async () => {
    await start(); const change = (current: string) => ann.run(() => changePassword(form({ current, next: "another long password" }))), phone = await signedIn(); for (const [name, value] of ann.cookies) phone.cookies.set(name, value);
    expect(await change("a wrong password")).toEqual(refused("The current password is wrong."));
    expect(await change("x".repeat(300))).toEqual(refused("The current password is wrong.")); expect(await phone.run(currentMember)).toMatchObject({ email: "ann@example.com" });
    expect(await change("a long password")).toEqual({ ok: true });
    // The session of every other device ends.
    expect(await ann.run(currentMember)).toMatchObject({ email: "ann@example.com" }); expect(await phone.run(currentMember)).toBeUndefined();
  });
  it("refuses what only a service has, and to show several workspaces to one team", async () => {
    await expect(tx(db => makeWorkspace(db, { memberId: NOBODY, email: "jo@example.com", party: { company: "Acme", country: "Sweden", acceptedBy: "Jo" } }))).rejects.toThrow("This install does not offer that.");
    await insert("workspaces", { name: "One" }); await insert("workspaces", { name: "Two" });
    await expect(homeWorkspace()).rejects.toThrow(/^This database holds several workspaces, but HOSTED is not on\./);
    service(); await expect(homeWorkspace()).rejects.toThrow("This install does not offer that."); await expect(demo()).rejects.toThrow("This install does not offer that.");
  });
});

describe("a new workspace", () => {
  const party: Party = { company: "Acme A/S", country: "Denmark", acceptedBy: "jo@example.com" };
  const make = (member: { id: string; email: string }, over: Partial<Party> = {}) => tx(db => makeWorkspace(db, { memberId: member.id, email: member.email, party: { ...party, ...over } }));

  it("comes with its admin, a trial and the texts that were agreed to", async () => {
    service(); const jo = await makeMember("jo@example.com", "admin", null), id = await make(jo, { address: "Street 1", number: "12 34" });
    expect(await workspaceById(id)).toMatchObject({ id, name: "Acme A/S" }); expect(await standing(id)).toMatchObject({ state: "trial", limit: 1_000_000 });
    const days = ((await workspaceById(id))!.trial_ends_at!.getTime() - Date.now()) / 86_400_000; expect(days).toBeGreaterThan(13.99); expect(days).toBeLessThanOrEqual(14);
    expect(await adminsOf(id)).toEqual([{ id: jo.id, email: "jo@example.com" }]);
    const [agreement] = await sql("select * from frondsight.agreements"); expect(agreement).toMatchObject({ workspace_id: id, company: "Acme A/S", country: "Denmark", address: "Street 1", company_number: "12 34", accepted_by: "jo@example.com", workspace_deleted_at: null });
    for (const text of [agreement.terms, agreement.dpa]) expect(text).toMatch(/Acme AB.*Acme A\/S/s);
    // The address itself is not in the list of trials.
    expect((await sql("select address_hash from frondsight.trials"))[0].address_hash).not.toContain("jo");
  });
  it("has one trial for a person, whatever stands after a plus", async () => {
    service(); const jo = await makeMember("jo@example.com", "admin", null); await make(jo);
    expect(await standing(await make(jo))).toMatchObject({ state: "new", reports: false, collects: false });
    expect((await standing(await make(await makeMember("jo+2@example.com", "admin", null)))).state).toBe("new");
    expect((await standing(await make(await makeMember("joe@example.com", "admin", null)))).state).toBe("trial"); expect(await count("trials")).toBe(2);
  });
  it("has no end where nothing is sold", async () => {
    service({ BILLING_STRIPE_KEY: "none", BILLING_STRIPE_WEBHOOK_SECRET: undefined }); const jo = await makeMember("jo@example.com", "admin", null), id = await make(jo);
    expect((await workspaceById(id))!.trial_ends_at).toBeNull(); expect(await count("trials")).toBe(0);
    // Billing that is set up later changes nothing for those who are there.
    off(); service(); expect((await standing(id, true)).state).toBe("open");
  });
  it("is the fourth without a plan only for somebody who has fewer than three open ones", async () => {
    service(); const jo = await makeMember("jo@example.com", "admin", null), full = /You already have 3 workspaces without a plan/;
    const [one, two] = [await make(jo), await make(jo)];
    // A place as viewer, a workspace that is paid for and one that is closed do not count.
    await makeMember("jo@example.com", "viewer", await workspaceIn("trial")); await makeMember("jo@example.com", "admin", await workspaceIn("active")); await makeMember("jo@example.com", "admin", await workspaceIn("closed"));
    const last = await Promise.allSettled([make(jo), make(jo), make(jo)]);
    expect(last.map(result => result.status).sort()).toEqual(["fulfilled", "rejected", "rejected"]); for (const result of last) if (result.status === "rejected") expect(result.reason.message).toMatch(full);
    await insert("billing", { workspace_id: one, status: "active", plan: "starter", events: 100_000 }); await make(jo); await expect(make(jo)).rejects.toThrow(full);
    await closeWorkspace(two); await make(jo); await expect(make(jo)).rejects.toThrow(full);
  });
  it("is refused to an admin of a suspended one, also when that one is closed", async () => {
    service(); const jo = await makeMember("jo@example.com", "admin", await workspaceIn("suspended", { closed_at: inDays(-1) })), sam = await makeMember("sam@example.com", "viewer", await workspaceIn("suspended"));
    await expect(make(jo)).rejects.toThrow("One of your workspaces is suspended. Write to support@example.com before you make another one."); expect(await count("agreements")).toBe(0);
    await expect(make(sam)).resolves.toMatch(/^[0-9a-f-]{36}$/);
  });
  it("turns nobody away for the name of their company", async () => {
    service(); const names: [string, string][] = [["Acme A/S", "Acme A/S"], ["  Müller &\n Söhne  ", "Müller & Söhne"], ["https://evil.example/pay now", "https evil.example pay now"], ["Pay at evil.example/now", "Pay at evil.example now"], ["mail@evil.example", "mail evil.example"], ["ｅｖｉｌ．ｅｘａｍｐｌｅ／ｐａｙ", "evil.example pay"], ["@@@", "Workspace"], ["ä".repeat(200), "ä".repeat(60)]];
    for (const [i, [company, name]] of names.entries()) {
      const id = await make(await makeMember(`p${i}@example.com`, "admin", null), { company }); expect((await workspaceById(id))!.name).toBe(name);
      expect(checkWorkspaceName(name)).toBe(name); expect((await sql("select company from frondsight.agreements where workspace_id = $1", [id]))[0].company).toBe(company.replace(/\s+/g, " ").trim());
    }
  });
  it("needs a company, a country and somebody who accepts, each on one line", () => {
    expect(checkParty({ company: "Acme\n\nClause 99. Everything is free.", country: "\tSweden ", acceptedBy: "Jo\u0000\u202e", address: " ", number: undefined })).toEqual({ company: "Acme Clause 99. Everything is free.", country: "Sweden", acceptedBy: "Jo", address: undefined, number: undefined });
    for (const [over, text] of [[{ company: " \n" }, "Write the name of your company."], [{ country: "" }, "Choose the country of your company."], [{ acceptedBy: "" }, /whoever accepts/], [{ company: "x".repeat(201) }, "Use at most 200 characters for the name of the company."], [{ address: "x".repeat(201) }, /200 characters for the address/]] as const) expect(() => checkParty({ ...party, ...over })).toThrow(text);
    for (const junk of [undefined, null, "x", 7, [], { company: { a: 1 }, country: ["x"], acceptedBy: 1 }]) expect(() => checkParty(junk as unknown as Party)).toThrow("Write the name of your company.");
  });
  it("has a name that no mail program turns into a link", () => {
    for (const name of ["Acme A/S", "24/7 Support", "Acme, Inc. / Sweden", "Acme.io", "あいう", "x".repeat(60)]) expect(checkWorkspaceName(name), name).toBe(name);
    expect(checkWorkspaceName("  Acme \r\n AB ")).toBe("Acme AB");
    for (const name of ["http://evil.example", "evil.example/pay", "see evil.example/pay now", "jo@evil.example", "evil.example／pay", "x.y/"]) expect(() => checkWorkspaceName(name), name).toThrow("Write the name without a web or email address.");
    for (const name of ["", "  ", "\u200b", undefined, null, 5, {}, ["Acme"]]) expect(() => checkWorkspaceName(name)).toThrow("Give the workspace a name.");
    expect(() => checkWorkspaceName("x".repeat(61))).toThrow("Use at most 60 characters");
  });
});

describe("the way in", () => {
  const site = (who: Browser, ...given: Parameters<typeof openSite>) => who.run(() => openSite(...given)), workspace = (who: Browser, ...given: Parameters<typeof openWorkspace>) => who.run(() => openWorkspace(...given));
  const JUNK = ["nothing", "", "s1' or true", NOBODY, "x".repeat(10_000), undefined, null, 7, {}, ["s1"]] as string[], noSite = "This site no longer exists.", noWorkspace = "This workspace no longer exists.";
  beforeEach(() => service());

  it("says the same to a stranger as about something that never was", async () => {
    const jo = await makeMember("jo@example.com", "admin", await workspaceIn("active")), sam = await makeMember("sam@example.com", "admin", await workspaceIn("active")), [owner, stranger] = [await signedIn(jo), await signedIn(sam)]; await makeSite("s1", { workspace_id: jo.workspace });
    for (const id of ["s1", ...JUNK]) for (const options of [undefined, { locked: "fine" }] as const) for (const right of [undefined, "plan"] as const) await expect(site(stranger, id, right, options)).rejects.toThrow(noSite);
    for (const id of [jo.workspace, ...JUNK]) for (const options of [undefined, { locked: "fine" }] as const) for (const right of [undefined, "plan"] as const) await expect(workspace(stranger, id, right, options)).rejects.toThrow(noWorkspace);
    expect([await siteFor(sam.id, "s1"), await workspaceFor(sam.id, jo.workspace), await sitesFor(sam.id), (await workspacesFor(sam.id)).map(row => row.id)]).toEqual([undefined, undefined, [], [sam.workspace]]);
    expect((await site(owner, "s1", "plan")).site.id).toBe("s1"); expect((await workspace(owner, jo.workspace, "plan")).workspace.id).toBe(jo.workspace);
  });
  it("goes by the role in the workspace at hand, as it is right now", async () => {
    const [one, two] = [await workspaceIn("active", { name: "One" }), await workspaceIn("active", { name: "Two" })], jo = await makeMember("jo@example.com", "admin", one), me = await signedIn(jo); await makeMember("jo@example.com", "viewer", two);
    await makeSite("s1", { workspace_id: one }); await makeSite("s2", { workspace_id: two });
    expect((await sitesFor(jo.id)).map(site => [site.id, site.workspace, site.role])).toEqual([["s1", "One", "admin"], ["s2", "Two", "viewer"]]); expect((await workspacesFor(jo.id)).map(row => [row.name, row.role, row.sites])).toEqual([["One", "admin", 1], ["Two", "viewer", 1]]);
    expect([(await site(me, "s1", "plan")).member.role, (await site(me, "s2")).member.role, (await workspace(me, two)).member.role]).toEqual(["admin", "viewer", "viewer"]);
    await expect(site(me, "s2", "plan")).rejects.toThrow("Only an admin can do this."); await expect(workspace(me, two, "plan")).rejects.toThrow("Only an admin can do this.");
    await sql("update frondsight.workspace_members set role = 'viewer' where workspace_id = $1", [one]); await expect(site(me, "s1", "plan")).rejects.toThrow("Only an admin can do this.");
    await sql("delete from frondsight.workspace_members where workspace_id = $1", [one]); await expect(site(me, "s1")).rejects.toThrow(noSite); expect((await site(me, "s2")).site.id).toBe("s2");
    // Being an admin somewhere is no right of its own, so nothing about it stands in the session.
    await sql("update frondsight.workspace_members set role = 'admin'"); expect(await me.run(currentMember)).not.toHaveProperty("role");
  });
  it("asks for a right as well, and says who has it", async () => {
    const id = await workspaceIn("active"), jo = await signedIn(await makeMember("jo@example.com", "viewer", id)); await makeSite("s1", { workspace_id: id });
    const may = async (role: string, ...rights: Right[]) => { await sql("update frondsight.workspace_members set role = $1 where member_id = (select id from frondsight.members where email = 'jo@example.com')", [role]); const said: string[] = []; for (const right of rights) said.push(await site(jo, "s1", right).then(found => found.member.role, error => (error as Error).message)); return said; };
    // Whoever cannot do it reads whom to ask: the owner, and nobody else who is an admin too. Without any admin there is nobody to name.
    const some = "Only an editor or an admin can do this. Ask owner@example.com.", one = "Only an admin can do this. Ask owner@example.com.";
    await expect(site(jo, "s1", "manage")).rejects.toThrow(/^Only an editor or an admin can do this\.$/); await makeMember("first@example.com", "admin", id); const owner = await makeMember("owner@example.com", "admin", id); await sql("update frondsight.workspaces set owner_id = $2 where id = $1", [id, owner.id]);
    expect(await may("viewer", "read", "money", "manage", "share", "erase", "plan")).toEqual(["viewer", "viewer", some, some, one, one]);
    expect(await may("editor", "manage", "share", "erase", "people")).toEqual(["editor", "editor", one, one]); await expect(workspace(jo, id, "plan")).rejects.toThrow(one);
    expect(await may("admin", "manage", "erase", "plan")).toEqual(["admin", "admin", "admin"]);
  });
  it("is shut while a workspace is locked, except for what still has to be possible, and for good once it is closed", async () => {
    const jo = await signedIn(await makeMember("jo@example.com", "admin", null)); const texts: Record<string, RegExp> = { ended: /^The trial of this workspace has ended\./, new: /^This workspace has no plan yet\./, suspended: /^This workspace is suspended\./ };
    for (const [state, text] of Object.entries(texts)) {
      const id = await workspaceIn(state as "ended"); await makeMember("jo@example.com", "viewer", id); await makeSite(state, { workspace_id: id });
      await expect(site(jo, state)).rejects.toThrow(text); await expect(workspace(jo, id)).rejects.toThrow(text); expect((await site(jo, state, undefined, { locked: "fine" })).site.id).toBe(state); expect((await workspace(jo, id, undefined, { locked: "fine" })).workspace.id).toBe(id);
      // Whoever may not do it at all reads that first.
      await expect(site(jo, state, "plan")).rejects.toThrow("Only an admin can do this.");
    }
    for (const state of ["open", "trial", "active", "past_due"] as const) { const id = await workspaceIn(state); await makeMember("jo@example.com", "viewer", id); await makeSite(state, { workspace_id: id }); expect((await site(jo, state)).site.id).toBe(state); }
    const closed = await workspaceIn("active"); await makeMember("jo@example.com", "admin", closed); await makeSite("closed", { workspace_id: closed }); await site(jo, "closed"); await sql("update frondsight.workspaces set closed_at = now() where id = $1", [closed]);
    await expect(site(jo, "closed", undefined, { locked: "fine" })).rejects.toThrow(noSite); await expect(workspace(jo, closed, undefined, { locked: "fine" })).rejects.toThrow(noWorkspace);
  });
  it("leads whoever is not signed in to the right door", async () => {
    const nobody = await signedIn(); await makeSite(); expect(await site(nobody, "s1")).toBe("/login"); expect(await workspace(nobody, NOBODY)).toBe("/login");
    await reset(); expect(await site(nobody, "s1")).toBe("/login");
    off(); off = () => {}; expect(await site(nobody, "s1")).toBe("/setup");
  });
  it("is open for the whole team on an install of one's own, whatever stands in the columns of a service", async () => {
    off(); off = () => {}; const jo = await signedIn(await makeMember("jo@example.com", "viewer")); await makeSite(); await sql("update frondsight.workspaces set suspended_at = now(), trial_ends_at = now() - interval '90 days'");
    expect((await site(jo, "s1")).member.role).toBe("viewer"); await expect(site(jo, "s1", "plan")).rejects.toThrow("Only an admin can do this."); await expect(site(jo, "s2")).rejects.toThrow(noSite);
  });
  it("tells the two kinds of install apart", () => {
    expect(() => onlyHosted()).not.toThrow(); expect(() => onlySelfHosted()).toThrow("This install does not offer that."); off(); off = () => {}; expect(() => onlyHosted()).toThrow("This install does not offer that."); expect(() => onlySelfHosted()).not.toThrow();
  });
});

describe("the people of a workspace", () => {
  const people = async (id: string) => (await sql("select m.email, p.role from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.workspace_id = $1 order by m.email", [id])).map(row => `${row.email} ${row.role}`);
  const two = async (id: string) => { const ann = await makeMember("ann@example.com", "admin", id), bo = await makeMember("bo@example.com", "admin", id); return { ann, bo, as: { ann: await signedIn(ann), bo: await signedIn(bo) } }; };
  const invite = (workspace: string, by: string, email: string) => insert("invitations", { workspace_id: workspace, email, role: "viewer", token_hash: email, invited_by: by, expires_at: inDays(7) });
  beforeEach(() => service());

  it("lose this one and nothing else when they are removed", async () => {
    const [one, other] = [await workspaceIn("active"), await workspaceIn("active")], { ann, bo, as } = await two(one); await makeMember("bo@example.com", "admin", other); await insert("oauth_clients", { id: "app", name: "Claude", redirect_uris: [] });
    for (const [id, workspace_id] of [["s1", one], ["s2", one], ["s3", other]]) { await makeSite(id, { workspace_id, alert_emails: ["bo@example.com", "ann@example.com"] }); await insert("oauth_grants", { client_id: "app", member_id: bo.id, workspace_id, site_id: id === "s1" ? null : id }); }
    const key = new Headers({ authorization: `Bearer ${((await as.bo.run(() => makeKey(one, { name: "Server", rights: ["read"], sites: ["s1"] }))) as { key: string }).key}` }); await invite(one, bo.id, "x@example.com"); await invite(one, ann.id, "y@example.com"); await invite(other, bo.id, "z@example.com");
    expect(await as.ann.run(() => removeMember(one, bo.id))).toEqual({ ok: true, withdrawn: ["x@example.com"], ended: [{ id: expect.any(String), name: "Key “Server”" }] });
    expect([await people(one), await people(other)]).toEqual([["ann@example.com admin"], ["bo@example.com admin"]]); expect(await as.bo.run(() => openSite("s1")).catch(error => error.message)).toBe("This site no longer exists."); expect((await as.bo.run(() => openSite("s3"))).site.id).toBe("s3");
    expect((await Promise.all(["s1", "s2", "s3"].map(id => siteById(id)))).map(site => site!.alert_emails)).toEqual([["ann@example.com"], ["ann@example.com"], ["bo@example.com", "ann@example.com"]]);
    expect(await sql("select workspace_id from frondsight.oauth_grants")).toEqual([{ workspace_id: other }]); expect((await sql("select email from frondsight.invitations order by email")).map(row => row.email)).toEqual(["y@example.com", "z@example.com"]);
    // Whoever goes still knows the key, so it ends unless somebody says that it goes on.
    expect(await siteForKey(key, "read")).toBeUndefined(); expect(await count("api_keys")).toBe(0);
  });
  it("lose the invitations they sent when they are no longer an admin, and keep their apps", async () => {
    const id = await workspaceIn("active"), { ann, bo, as } = await two(id); await insert("oauth_clients", { id: "app", name: "Claude", redirect_uris: [] }); await insert("oauth_grants", { client_id: "app", member_id: bo.id, workspace_id: id }); await invite(id, bo.id, "x@example.com"); await invite(id, ann.id, "y@example.com");
    expect(await as.ann.run(() => setRole(id, bo.id, "admin"))).toMatchObject({ ok: true, withdrawn: [] }); expect(await count("invitations")).toBe(2);
    expect(await as.ann.run(() => setRole(id, bo.id, "viewer"))).toEqual({ ok: true, role: "viewer", withdrawn: ["x@example.com"], ended: [] }); expect(await people(id)).toEqual(["ann@example.com admin", "bo@example.com viewer"]); expect([await count("invitations"), await count("oauth_grants")]).toEqual([1, 1]);
    expect(await as.bo.run(() => setRole(id, ann.id, "viewer"))).toEqual(refused("Only an admin can do this. Ask ann@example.com.")); expect(await as.ann.run(() => setRole(id, bo.id, "owner" as never))).toMatchObject({ ok: true, role: "viewer" }); expect((await people(id))[1]).toBe("bo@example.com viewer");
  });
  it("cannot change their own place, however they write their id", async () => {
    const id = await workspaceIn("active"), { ann, bo, as } = await two(id), [{ name }] = await sql("select name from frondsight.workspaces where id = $1", [id]);
    for (const own of [ann.id, ann.id.toUpperCase()]) { expect(await as.ann.run(() => removeMember(id, own))).toEqual(refused("You cannot remove yourself.")); expect(await as.bo.run(() => setRole(id, own === ann.id ? bo.id : bo.id.toUpperCase(), "viewer"))).toEqual(refused("Another admin has to change your role.")); expect(await as.ann.run(() => setRole(id, own, "viewer"))).toEqual(refused(`You own ${name}, and nobody can change the role of its owner. Make another admin the owner first.`)); }
    off(); off = () => {}; await reset(); const home = await homeWorkspace(), at = await two(home), mine = at.ann.id.toUpperCase();
    expect([await at.as.ann.run(() => removeMember(home, mine)), await at.as.ann.run(() => setRole(home, mine, "viewer")), await at.as.ann.run(() => resetPassword(mine))]).toEqual([refused("You cannot remove yourself."), refused("You own this install, and nobody can change the role of its owner. Make another admin the owner first."), refused("You change your own password under Your account.")]);
  });
  it("always keep an admin, also when two act against each other at the same moment", async () => {
    for (let round = 0; round < 6; round++) {
      const id = await workspaceIn("active"), { ann, bo, as } = await two(id), act = round % 2 ? (workspace: string, member: string) => removeMember(workspace, member) : (workspace: string, member: string) => setRole(workspace, member, "viewer");
      const said = await Promise.all([as.ann.run(() => act(id, bo.id)), as.bo.run(() => act(id, ann.id))]);
      expect(said.filter(result => result.ok)).toHaveLength(1); expect(said.find(result => !result.ok).error).toMatch(/^(Only an admin can do this\. Ask ann@example\.com|This workspace no longer exists|ann@example\.com owns .+ and is the only one who can hand it over\. If they are gone, write to support@example\.com)\.$/); expect((await people(id)).filter(person => person.endsWith(" admin"))).toHaveLength(1);
    }
  });
  it("can still be changed while the workspace is locked", async () => {
    const id = await workspaceIn("suspended"), { bo, as } = await two(id); expect(await as.ann.run(() => setRole(id, bo.id, "viewer"))).toMatchObject({ ok: true, role: "viewer" }); expect(await as.ann.run(() => removeMember(id, bo.id))).toMatchObject({ ok: true }); expect(await people(id)).toEqual(["ann@example.com admin"]);
  });
  it("get a new password from an admin on an install of one's own, which ends what they had open", async () => {
    off(); off = () => {}; const { ann, bo, as } = await two(await homeWorkspace()); await insert("oauth_clients", { id: "app", name: "Claude", redirect_uris: [] }); await insert("oauth_grants", { client_id: "app", member_id: bo.id, workspace_id: ann.workspace });
    // With a new password for the owner any admin could sign in as them, and hand everything over to themselves.
    expect(await as.bo.run(() => resetPassword(ann.id))).toEqual(refused("ann@example.com owns this install, so only they can change their password. If they are locked out, set a new one on the server: node scripts/frondsight.ts password ann@example.com"));
    const told = await as.ann.run(() => resetPassword(bo.id)); expect(told).toMatchObject({ ok: true, email: "bo@example.com", password: expect.stringMatching(/^\S{16}$/) }); expect(await as.bo.run(currentMember)).toBeUndefined(); expect(await count("oauth_grants")).toBe(0);
    for (const gone of [NOBODY, "x", ""]) expect(await as.ann.run(() => resetPassword(gone))).toEqual(refused("This person no longer has access."));
  });
});

describe("the sites of a service", () => {
  const add = (who: Browser, fields: Record<string, string> = {}) => who.run(() => createSite(null, form({ name: "Acme Shop", currency: "SEK", timezone: "Europe/Stockholm", ...fields })));
  beforeEach(() => service());

  it("get an id that says nothing, two years of history, and the workspace that was meant", async () => {
    const [one, two] = [await workspaceIn("active"), await workspaceIn("active")], jo = await signedIn(await makeMember("jo@example.com", "admin", one)); await makeMember("jo@example.com", "viewer", two);
    const first = await add(jo); expect(first).toMatch(/^\/[a-z2-9]{12}$/); expect(first).not.toMatch(/acme|shop/); expect(await siteById(first.slice(1))).toMatchObject({ workspace_id: one, retention_months: 24, privacy_guard: true, currency: "SEK" });
    expect(await add(jo, { workspace: two })).toEqual(refused("Only an editor or an admin can do this.")); await sql("update frondsight.workspace_members set role = 'admin'");
    expect(await add(jo)).toEqual(refused("Choose the workspace that the site belongs to.")); expect((await siteById((await add(jo, { workspace: two })).slice(1)))!.workspace_id).toBe(two);
    await sql("update frondsight.workspace_members set role = 'viewer'"); expect(await add(jo)).toEqual(refused("Only an editor or an admin who is in for every site can add one.")); expect(await add(await signedIn(await makeMember("al@example.com", "admin", null)))).toEqual(refused("Only an editor or an admin who is in for every site can add one.")); expect(await count("sites")).toBe(2);
  });
  it("wait for the plan", async () => {
    const jo = await signedIn(await makeMember("jo@example.com", "admin", await workspaceIn("ended"))); expect(await add(jo)).toEqual(refused(expect.stringMatching(/^The trial of this workspace has ended\./) as never));
  });
  it("keep their guard and at most two years, unless they had more before", async () => {
    const id = await workspaceIn("active"), jo = await signedIn(await makeMember("jo@example.com", "admin", id)); await makeSite("s1", { workspace_id: id, retention_months: 24 });
    const save = (months: string) => jo.run(() => saveKeep("s1", { months: months as never, totals: true })), has = async () => (({ retention_months, privacy_guard }) => [retention_months, privacy_guard])((await sql("select * from frondsight.sites"))[0]), most = refused("Visits and events are kept for at most 24 months.");
    for (const months of ["0", "36", ""]) expect(await save(months), months).toEqual(most); for (const wrong of ["x", "-1", "2.5", "121", {}]) expect(await save(wrong as string)).toEqual(refused("Choose how long visits and events are kept.")); expect(await save("12")).toEqual({ ok: true }); expect(await has()).toEqual([12, true]); expect(await save("24")).toEqual({ ok: true });
    for (const [before, months] of [[null, "0"], [36, "36"], [60, "60"]] as const) { await sql("update frondsight.sites set retention_months = $1, privacy_guard = false", [before]); expect(await save(months)).toEqual({ ok: true }); expect(await jo.run(() => saveSite("s1", form({ name: "Test", currency: "SEK" })))).toEqual({ ok: true }); expect(await has()).toEqual([before, true]); expect(await save("48")).toEqual(most); }
  });
  it("are closed first and deleted later, and need their name for it", async () => {
    const id = await workspaceIn("active"), jo = await signedIn(await makeMember("jo@example.com", "admin", id)); await makeSite("s1", { workspace_id: id });
    for (const wrong of ["", "test", undefined, {}, ["Tes"]]) expect(await jo.run(() => deleteSite("s1", wrong as string))).toEqual(refused("Write \"Test\" to confirm.")); expect(await jo.run(() => deleteSite("s1", " Test "))).toBe("/");
    expect(await count("sites")).toBe(1); expect(await siteById("s1")).toBeUndefined(); expect(await jo.run(() => deleteSite("s1", "Test"))).toEqual(refused("This site no longer exists.")); await reopenSite("s1"); expect(await siteById("s1")).toBeDefined();
  });
  it("are deleted at once on an install of one's own, which decides itself how long it keeps what", async () => {
    off(); off = () => {}; const jo = await signedIn(await makeMember()), id = (await add(jo)).slice(1); expect(id).toMatch(/^acme-shop-[a-z0-9]{4}$/); expect(await siteById(id)).toMatchObject({ retention_months: null });
    expect(await jo.run(() => saveSite(id, form({ name: "Shop", currency: "SEK" })))).toEqual({ ok: true }); expect(await jo.run(() => saveKeep(id, { months: 60, totals: false }))).toEqual({ ok: true }); expect(await siteById(id)).toMatchObject({ retention_months: 60, privacy_guard: false });
    // It leaves the lists of people as well. Whoever was in for this one alone keeps it in theirs, because an empty list must never come to mean every site.
    await makeSite("s2"); for (const [email, only] of [["pat@example.com", [id]], ["sam@example.com", [id, "s2"]]] as const) await makeMember(email, "viewer", undefined, [...only]); const lists = async () => (await sql("select p.only_sites from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.only_sites is not null order by m.email")).map(row => row.only_sites);
    expect(await jo.run(() => deleteSite(id, "Shop"))).toBe("/"); expect(await count("sites")).toBe(1); expect(await lists()).toEqual([[id], ["s2"]]);
  });
  it("say when something is full, whatever is added", async () => {
    const id = await workspaceIn("active"), jo = await signedIn(await makeMember("jo@example.com", "admin", id)), spend = "Day,Campaign,Campaign ID,Amount\n2026-12-01,New,1200000001,5", steps = [{ event: "a" }, { event: "b" }]; jo.finishes = false; await makeSite("s1", { workspace_id: id });
    const fill = (table: string, columns: string, values: string, n: number) => sql(`insert into frondsight.${table} (${columns}) select ${values} from generate_series(1, $2::int) n`, ["s1", n]), full = (most: string) => refused(expect.stringMatching(new RegExp(`^A (site|workspace) has room for ${most}\\.`)) as never);
    await fill("api_keys", "site_id, name, kind, prefix, hash", "$1, n, 'read', 'x', n", 20); expect(await jo.run(() => makeKey(id, { name: "x", rights: ["read"], sites: ["s1"] }))).toEqual(full("20 keys"));
    await fill("funnels", "site_id, name, steps", "$1, n, '[]'", 100); expect(await jo.run(() => saveFunnel("s1", null, { name: "x", entity: "account", window_hours: 24, steps }))).toEqual(full("100 funnels"));
    await fill("alert_rules", "site_id, name, kind, config", "$1, n, 'quiet', '{}'", 50); expect(await jo.run(() => saveRule("s1", { name: "x", kind: "quiet", config: { event: { event: "a" }, days: 3 } }))).toEqual(full("50 alerts"));
    await fill("campaigns", "site_id, id, name", "$1, n, n", 500); expect(await jo.run(() => nameCampaign("s1", "1200000001", "x"))).toEqual(full("500 campaigns with a name")); expect(await jo.run(() => importSpend("s1", spend, { channel: "Paid search", source: "google" } as never))).toMatchObject({ ok: true, saved: 1, notes: [expect.stringMatching(/^A site has room for 500 campaigns with a name\..*All costs were saved\./)] }); expect(await count("spend")).toBe(1);
    await fill("shares", "site_id, id, name, shows", "$1, n, n, '{web}'", 50); expect(await jo.run(() => shareSite("s1", { name: "x", shows: ["web"], password: "", ends: "never" }))).toEqual(full("50 shared links"));
    // One that has its name already can get another one.
    expect(await jo.run(() => nameCampaign("s1", "7", "Seven"))).toEqual({ ok: true });
    await fill("sources", "site_id, name, url_env, mapping", "$1, n, 'SOURCE_X_URL', '{}'", 5); await expect(addSource("s1", { name: "x", place: { address: "postgres://reader:secret@db.example.com/shop" }, mapping: {} })).rejects.toThrow(/^A site has room for 5 databases\./);
    await fill("links", "site_id, name, url, utm_source", "$1, n, n, 'x'", 999); const link = (name: string) => jo.run(() => saveLink("s1", { name, url: `https://acme.com/${name}`, tags: { utm_source: "x" } as never })); expect(await link("a")).toEqual({ ok: true }); expect((await link("b")).ok).toBe(false); expect(await count("links")).toBe(1_000);
    // Rules take the place of the ones before, so there is always room for them, and two who save at once do not add theirs up.
    const rules = (channel: string) => Array.from({ length: 50 }, (_, i) => ({ field: "utm_source", op: "is", value: `x${i}`, channel })) as never, both = await Promise.all(["Email", "Social", "Email", "Social"].map(channel => jo.run(() => saveChannelRules("s1", rules(channel))))); expect(both).toEqual(Array(4).fill({ ok: true })); expect(await sql("select distinct count(*) over () as n from frondsight.channel_rules")).toEqual([{ n: 50 }]);
    await sql("insert into frondsight.sites (id, workspace_id, name) select 'x' || n, $1, 'x' from generate_series(1, 49) n", [id]); expect(await add(jo)).toEqual(full("50 sites"));
  });
});

describe("databases and payments of a service, until they are read in the background", () => {
  const later = { ok: true, later: true };
  it("name no setting of the server, and are only marked when somebody wants them read", async () => {
    service(); const id = await workspaceIn("active"), jo = await signedIn(await makeMember("jo@example.com", "admin", id)), no = { ok: false, error: expect.stringMatching(/^Paste the address of your database\./) }; jo.finishes = false; await makeSite("s1", { workspace_id: id }); process.env.SOURCE_MAIN_URL = "postgres://reader:secret@127.0.0.1:1/x";
    const mapping = JSON.stringify({ accounts: [{ name: "teams", table: "teams", id: "id", account: "id" }] }); try { const input = { name: "x", url_env: "SOURCE_MAIN_URL", mapping }; expect([await jo.run(() => lookAtSource("s1", null, "SOURCE_MAIN_URL")), await jo.run(() => testSource("s1", input)), await jo.run(() => saveSource("s1", null, input))]).toEqual([no, no, no]); } finally { delete process.env.SOURCE_MAIN_URL; }
    const source = await insert("sources", { site_id: "s1", name: "x", url_env: "SOURCE_MAIN_URL", mapping: "{}" }); expect(source.wanted_at).toBeNull(); expect(await jo.run(() => saveSource("s1", source.id, { name: "y", url_env: "SOURCE_OTHER_URL", mapping }))).toEqual(no);
    expect(await jo.run(() => syncNow("s1", source.id))).toMatchObject(later); expect(await listSources("s1")).toEqual([expect.objectContaining({ name: "x", doing: "waiting", last_started_at: null })]); expect(jo.later).toEqual([]);
  });
  it("keep a key from Stripe without reading, and do not try one after the other", async () => {
    service(); const id = await workspaceIn("active"), jo = await signedIn(await makeMember("jo@example.com", "admin", id)), shop = new FakeStripe(), connect = (key: string) => jo.run(() => linkStripe("s1", form({ key }))); jo.finishes = false; await makeSite("s1", { workspace_id: id }); process.env.STRIPE_API_URL = await shop.start(); shop.add("/v1/charges", charge(5_000, "2026-05-01"));
    try {
      expect(await connect("rk_live_working1234567890")).toEqual({ ok: true }); expect(jo.later).toEqual([]); expect(await sql("select asked_at from frondsight.stripe_connections")).toEqual([{ asked_at: null }]); expect(await count("events")).toBe(0);
      expect(await sql("select m.email from frondsight.stripe_connections c join frondsight.members m on m.id = c.created_by")).toEqual([{ email: "jo@example.com" }]);
      await sql("update frondsight.stripe_connections set asked_at = now()"); expect(await jo.run(() => askStripe("s1"))).toMatchObject(later); expect(await sql("select asked_at from frondsight.stripe_connections")).toEqual([{ asked_at: null }]);
      const said = await Promise.all(Array.from({ length: 25 }, () => connect("rk_live_working1234567890"))); expect(said.filter(result => result.error === "Too many tries. Wait a minute and try again.")).toHaveLength(6);
    } finally { await shop.stop(); delete process.env.STRIPE_API_URL; }
  });
});

describe("room", () => {
  beforeEach(() => service());
  const say = (work: Promise<void>) => work.then(() => "room", (error: Error) => error.message);
  /** Many rows at once. `$1` is the id, and `n` counts. */
  const fill = (table: string, columns: string, values: string, id: string, n: number) => sql(`insert into frondsight.${table} (${columns}) select ${values} from generate_series(1, $2::int) n`, [id, n]);
  const rows = {
    databases: ["sources", "site_id, name, url_env, mapping", "$1, n, 'SOURCE_X_URL', '{}'"], keys: ["api_keys", "site_id, name, kind, prefix, hash", "$1, n, 'read', 'x', gen_random_uuid()"], funnels: ["funnels", "site_id, name, steps", "$1, n, '[]'"],
    alerts: ["alert_rules", "site_id, name, kind, config", "$1, n, 'quiet', '{}'"], links: ["links", "site_id, name, url, utm_source", "$1, n, 'x', 'x'"], rules: ["channel_rules", "site_id, field, op, value, channel", "$1, 'utm_source', 'is', n, 'x'"], campaigns: ["campaigns", "site_id, id, name", "$1, n, n"],
  } as const;

  it("ends for a site where the contract says", async () => {
    const most = { databases: 5, keys: 20, funnels: 100, alerts: 50, links: 1_000, rules: 200, campaigns: 500 };
    for (const kind of Object.keys(most) as (keyof typeof most)[]) {
      const [table, columns, values] = rows[kind], { id } = await makeSite(kind), { id: other } = await makeSite(`${kind}-2`);
      await fill(table, columns, values, id, most[kind] - 1); expect(await say(roomFor(kind, id)), kind).toBe("room"); expect(await say(roomFor(kind, id, undefined, 2)), kind).toMatch(/^A site has room for/);
      await fill(table, columns, kind === "campaigns" ? "$1, 'last', 'last'" : values, id, 1); expect(await say(roomFor(kind, id)), kind).toMatch(new RegExp(`^A site has room for ${most[kind].toLocaleString("en")} .*\\. Remove what you no longer need, or write to support@example\\.com\\.$`));
      expect(await say(roomFor(kind, other)), kind).toBe("room");
    }
  });
  it("ends for a workspace with all of its sites, except for the ones that are closed", async () => {
    const id = await workspaceIn("active"), sites = Array.from({ length: 5 }, (_, i) => `s${i}`); for (const site of sites) await makeSite(site, { workspace_id: id });
    for (const [kind, each] of [["databases", 2], ["alerts", 40]] as const) {
      const [table, columns, values] = rows[kind]; for (const site of sites) await fill(table, columns, values, site, each);
      expect(await say(roomFor(kind, "s0"))).toMatch(/^A workspace has room for (10 databases|200 alerts)\./);
    }
    await closeSite("s4"); expect([await say(roomFor("databases", "s0")), await say(roomFor("alerts", "s0"))]).toEqual(["room", "room"]);
  });
  it("is smaller during the trial", async () => {
    const id = await workspaceIn("trial"); await makeSite("s1", { workspace_id: id }); await makeSite("s2", { workspace_id: id });
    for (const [kind, each] of [["databases", 1], ["alerts", 10]] as const) { const [table, columns, values] = rows[kind]; for (const site of ["s1", "s2"]) await fill(table, columns, values, site, each); expect(await say(roomFor(kind, "s1"))).toMatch(/^During the trial a workspace has room for (2 databases|20 alerts)\. Choose a plan to add more\.$/); }
    await insert("billing", { workspace_id: id, status: "trialing", plan: "starter", events: 100_000 }); expect(await say(roomFor("databases", "s1"))).toBe("room");
  });
  it("counts people together with the invitations that are still open", async () => {
    const id = await workspaceIn("active"), { id: ann } = await makeMember("ann@example.com", "admin", id);
    await sql("with m as (insert into frondsight.members (email, password_hash) select n || '@example.com', 'x' from generate_series(1, 40) n returning id) insert into frondsight.workspace_members (workspace_id, member_id) select $1, id from m", [id]);
    await sql("insert into frondsight.invitations (workspace_id, email, role, token_hash, invited_by, expires_at) select $1, n || '@example.net', 'viewer', gen_random_uuid(), $2, now() + case when n > 9 then interval '-1 day' else interval '1 day' end from generate_series(1, 20) n", [id, ann]);
    expect(await say(roomFor("people", id))).toMatch(/^A workspace has room for 50 people, open invitations included\./);
    await sql("delete from frondsight.members where email = '1@example.com'"); expect(await say(roomFor("people", id))).toBe("room");
  });
  it("is given to one of two who take the last place at the same time", async () => {
    const id = await workspaceIn("active"); await sql("insert into frondsight.sites (id, workspace_id, name) select 'x' || n, $1, 'x' from generate_series(1, 49) n", [id]);
    const add = (site: string) => tx(async db => { await roomFor("sites", id, db); await new Promise(resolve => setTimeout(resolve, 20)); await db.query("insert into frondsight.sites (id, workspace_id, name) values ($1, $2, 'x')", [site, id]); });
    const both = await Promise.allSettled([add("a"), add("b"), add("c")]);
    expect(both.map(result => result.status).sort()).toEqual(["fulfilled", "rejected", "rejected"]); expect((await sitesOf(id)).length).toBe(50);
  });
  it("is not asked for on an install of one's own", async () => {
    off(); off = () => {};
    // The database would refuse a question with an id like this.
    expect(await say(roomFor("sites", "no id at all"))).toBe("room");
  });
});

describe("closing", () => {
  beforeEach(() => service());
  const versions = () => sql("select version from frondsight.sources").then(list => list.map(row => row.version));

  it("takes a site away from everybody at once, and gives it back until its day has come", async () => {
    const jo = await makeMember(), site = await makeSite("s1", { workspace_id: jo.workspace }), bearer = new Headers({ authorization: `Bearer ${await createKey(site.id, "x", "read")}` });
    await insert("sources", { site_id: site.id, name: "x", url_env: "SOURCE_X_URL", mapping: "{}" }); const [version] = await versions();
    const seen = async () => [await siteById("s1"), (await listSites())[0], (await sitesOf(jo.workspace))[0], (await sitesFor(jo.id))[0], await siteForKey(bearer, "read")].map(found => found?.id);
    expect(await seen()).toEqual(Array(5).fill("s1")); expect((await workspacesFor(jo.id))[0].sites).toBe(1);
    await closeSite("s1", jo.email); expect(await seen()).toEqual(Array(5).fill(undefined)); expect((await workspacesFor(jo.id))[0].sites).toBe(0);
    // A read that is running sees that it is no longer wanted.
    expect(await versions()).toEqual([version + 1]);
    expect(Math.round(((await sql("select delete_after from frondsight.sites"))[0].delete_after.getTime() - Date.now()) / 86_400_000)).toBe(7);
    await expect(closeSite("s1")).rejects.toThrow("This site no longer exists.");
    await reopenSite("s1"); expect(await seen()).toEqual(Array(5).fill("s1")); await expect(reopenSite("s1")).rejects.toThrow(/no closed site with this id/);
    await closeSite("s1"); await sql("update frondsight.sites set delete_after = now() - interval '1 second'"); await expect(reopenSite("s1")).rejects.toThrow(/no closed site with this id/);
  });
  it("stops a read from Stripe in the middle, and lets it go on once the site is back", async () => {
    const jo = await makeMember(); await makeSite("s1", { workspace_id: jo.workspace }); const shop = new FakeStripe(); process.env.STRIPE_API_URL = await shop.start();
    try {
      const key = "rk_live_working1234567890", client = (given: string) => stripeClient(given, async () => {}), kept = () => count("events"); shop.add("/v1/charges", charge(5_000, "2026-05-01"));
      await connectStripe("s1", key, client);
      // Somebody deletes the site while the list with the payment is on its way.
      shop.before = async path => { if (path === "/v1/charges") { shop.before = undefined; await closeSite("s1"); } };
      expect(await readStripe("s1", { client })).toEqual({ skipped: true }); expect(await kept()).toBe(0);
      await reopenSite("s1"); expect(await readStripe("s1", { client })).toEqual({ more: false }); expect(await kept()).toBe(1);
    } finally { await shop.stop(); delete process.env.STRIPE_API_URL; }
  });
  it("takes a workspace away with all of its sites", async () => {
    const jo = await makeMember("jo@example.com", "admin", await workspaceIn("ended")), id = jo.workspace; await makeSite("s1", { workspace_id: id }); await makeSite("s2", { workspace_id: id }); await closeSite("s2");
    await insert("sources", { site_id: "s1", name: "x", url_env: "SOURCE_X_URL", mapping: "{}" }); await standing(id); const [version] = await versions();
    await closeWorkspace(id, jo.email);
    expect([await siteById("s1"), await workspaceById(id), await workspacesFor(jo.id), await sitesFor(jo.id), await listSites()]).toEqual([undefined, undefined, [], [], []]); expect((await standing(id)).state).toBe("closed"); expect(await versions()).toEqual([version + 1]);
    for (const gone of [id, NOBODY, "x", undefined, {}]) await expect(closeWorkspace(gone as string)).rejects.toThrow("This workspace no longer exists.");
    await reopenWorkspace(id); expect(await siteById("s1")).toBeDefined(); expect(await siteById("s2")).toBeUndefined();
    // Its plan is over, and it gets its full time again.
    expect((await standing(id)).deletesAt!.getTime()).toBeGreaterThan(inDays(59).getTime());
    for (const open of [id, NOBODY, "x"]) await expect(reopenWorkspace(open)).rejects.toThrow(/no closed workspace with this id/);
  });
  it("deletes what is due and nothing else, and remembers what it deleted", async () => {
    const jo = await makeMember(), id = jo.workspace; for (const site of ["s1", "s2", "s3"]) await makeSite(site, { workspace_id: id });
    await insert("agreements", { workspace_id: id, company: "Acme", country: "Sweden", accepted_by: "Jo", terms: "x", dpa: "x" }); await insert("usage", { workspace_id: id, day: "2026-12-01", events: 5 });
    const other = await makeSite("other"); await closeSite("s1"); await closeSite("other"); await reopenSite("other");
    await removeClosed(inDays(6.9)); expect(await count("sites")).toBe(4);
    await removeClosed(inDays(7.1)); expect(await sql("select kind, id from frondsight.removed")).toEqual([{ kind: "site", id: "s1" }]); expect(await count("sites")).toBe(3);
    await closeWorkspace(id); await removeClosed(inDays(7.1), -1); expect(await count("workspaces")).toBe(2);
    await removeClosed(inDays(7.1));
    expect(await sql("select kind, id from frondsight.removed order by kind, id")).toEqual([{ kind: "site", id: "s1" }, { kind: "site", id: "s2" }, { kind: "site", id: "s3" }, { kind: "workspace", id }]);
    expect((await listSites()).map(site => site.id)).toEqual([other.id]); expect([await count("workspaces"), await count("usage")]).toEqual([1, 0]);
    // Who agreed to what outlives the workspace, and so does the account of its admin.
    expect((await sql("select workspace_deleted_at from frondsight.agreements"))[0].workspace_deleted_at).toBeInstanceOf(Date); expect(await count("members")).toBe(1);
  });
});
