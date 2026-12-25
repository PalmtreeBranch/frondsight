import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { odd } from "./docs-fits.ts";
import { hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { openMailbox, type Mailbox } from "./mailbox.ts";
import { GET as changeList } from "../app/api/v1/changes/route.ts";
import { POST as change } from "../app/api/v1/changes/[name]/route.ts";
import { GET as report } from "../app/api/v1/reports/[name]/route.ts";
import { makeKey, type Hand, type Wanted } from "../lib/auth/making.ts";
import { readerFor } from "../lib/auth/oauth.ts";
import { FOR_ALL, forKeys, RIGHTS, type Right, type Role } from "../lib/auth/roles.ts";
import { forgetSite, siteById } from "../lib/core/sites.ts";
import { ANSWERS } from "../lib/docs/answers.ts";
import { CHANGES } from "../lib/docs/changing.ts";
import { PLACE_CHANGES, PLACES } from "../lib/docs/workspace.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { answerMcp } from "../lib/reports/mcp.ts";
import { giveProof, openShare } from "../lib/share/links.ts";
import { forgetStanding } from "../lib/workspace/standing.ts";

/** People, shared pages and who gets the mails, for a program. What the app does with them has its tests in people, roles and shares. */
const ALL = forKeys(Object.keys(RIGHTS) as Right[]), STRANGE = "00000000-0000-4000-8000-000000000000";
let box: Mailbox, off = () => {}, ws: string, ann: Hand, key: string;
const make = async (wanted: Partial<Wanted> = {}, by = ann, workspace = ws) => (await makeKey(by, workspace, { name: "HR sync", rights: ALL, sites: null, ...wanted })).key;
const init = (by: string, more: RequestInit = {}) => ({ ...more, headers: { authorization: `Bearer ${by}` } }), said = async (answer: Response) => ({ status: answer.status, body: await answer.json() as any });
const ask = async (name: string, by = key, query = "") => said(await report(new Request(`https://stats.example.com/api/v1/reports/${name}${query}`, init(by)), { params: Promise.resolve({ name }) }));
const tell = async (name: string, body: object, by = key, query = "") => said(await change(new Request(`https://stats.example.com/api/v1/changes/${name}${query}`, init(by, { method: "POST", body: JSON.stringify(body) })), { params: Promise.resolve({ name }) }));
const place = async (email: string) => (await sql("select p.role, p.only_sites as sites from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where m.email = $1 and p.workspace_id = $2", [email, ws]))[0];
const invited = () => sql("select email, role, only_sites as sites from frondsight.invitations order by email"), join = async (email: string, role: Role, only?: string[]) => (await makeMember(email, role, ws, only)).id;
const refused = (status: number, code: string) => ({ status, body: expect.objectContaining({ code, error: expect.any(String) }) });
const assistant = async (by: string, method: string, params: object = {}) => (await answerMcp((await readerFor(new Headers({ authorization: `Bearer ${by}` })))!, { jsonrpc: "2.0", id: 1, method, params }, new Headers())).body as any;

async function begin(service: boolean) {
  off(); off = service ? hostedOn({ SMTP_URL: box.url }) : () => {}; await reset(); box.letters.length = 0; box.refuse = () => false;
  ws = service ? await workspaceIn("active") : (await makeMember("ann@example.com")).workspace; const { id } = await makeMember("ann@example.com", "admin", service ? ws : null); ann = { person: id, role: "admin", sites: null };
  await sql("update frondsight.workspaces set owner_id = $2 where id = $1", [ws, id]);
  for (const id of ["s1", "s2"]) await makeSite(id, { name: id, workspace_id: ws, hostnames: [`${id}.example.com`] }); key = await make();
}
beforeAll(async () => { box = await openMailbox(); }); afterAll(async () => { off(); await box.close(); await stop(); });

describe("the people of a workspace on a service", () => {
  beforeEach(() => begin(true));

  it("are listed, invited, changed and removed, each with the answer that the reference describes", async () => {
    const fits = (name: string, body: unknown) => expect(odd(JSON.parse(JSON.stringify(body)), (PLACE_CHANGES[name] ?? PLACES[name]).answer, name, new Set())).toEqual([]);
    for (const [name, { given }] of Object.entries(PLACE_CHANGES)) fits(name, given); fits("list_people", PLACES.list_people.given);
    const wish = { email: " Ben@Example.com ", role: "viewer", sites: ["s1"] }, dry = await tell("invite_person", { ...wish, dry: true }); fits("invite_person", dry.body);
    expect(dry).toEqual({ status: 200, body: { dry: true, would: "invite", email: "ben@example.com", role: "viewer", sites: ["s1"] } }); expect(await invited()).toEqual([]); expect(box.letters).toEqual([]);
    const sent = await tell("invite_person", wish); expect(sent).toMatchObject({ status: 200, body: { email: "ben@example.com", role: "viewer", sites: ["s1"] } }); fits("invite_person", sent.body); expect(await invited()).toEqual([{ email: "ben@example.com", role: "viewer", sites: ["s1"] }]);
    expect(box.letters.map(({ to }) => to)).toEqual([["ben@example.com"]]); expect(box.letters[0].text).toContain("ann@example.com gave us your address to invite you, through a program with the key “HR sync”."); expect(box.letters[0].text).toContain("/join?token=");
    const kim = await join("kim@example.com", "viewer", ["s1", "s2"]), list = await ask("list_people"); fits("list_people", list.body);
    expect(list.body).toMatchObject({ people: [{ email: "ann@example.com", owner: true, sites: null, madeThisKey: true }, { id: kim, role: "viewer", owner: false, sites: ["s1", "s2"], madeThisKey: false }], invitations: [{ id: sent.body.id, email: "ben@example.com", role: "viewer", sites: ["s1"], by: "ann@example.com" }], room: { used: 3, of: 50 } });
    expect(JSON.stringify(list.body)).not.toMatch(/hash|token/);

    expect((await tell("change_person", { id: kim, role: "editor", dry: true })).body).toMatchObject({ dry: true, would: "change", role: "editor", sites: ["s1", "s2"] }); expect(await place("kim@example.com")).toEqual({ role: "viewer", sites: ["s1", "s2"] });
    const changed = await tell("change_person", { id: kim.toUpperCase(), role: "editor" }); fits("change_person", changed.body); expect(changed.body).toEqual({ id: kim, email: "kim@example.com", role: "editor", sites: ["s1", "s2"], ended: [], goesOn: [] });
    await tell("change_person", { id: kim, sites: ["s2"] }); expect(await place("kim@example.com")).toEqual({ role: "editor", sites: ["s2"] }); await tell("change_person", { id: kim, sites: null }); expect(await place("kim@example.com")).toEqual({ role: "editor", sites: null });
    for (const more of [{ dry: true }, {}]) { const gone = await tell("remove_person", { id: kim, ...more }); fits("remove_person", gone.body); expect(gone.body).toMatchObject({ removed: { id: kim, email: "kim@example.com" } }); expect(!!(await place("kim@example.com"))).toBe("dry" in more); }
    // They keep their account, because it can be in other workspaces.
    expect(await sql("select 1 from frondsight.members where id = $1", [kim])).toHaveLength(1); expect(await tell("remove_person", { id: kim })).toEqual(refused(404, "not_found"));
    for (const more of [{ dry: true }, {}]) { const back = await tell("withdraw_invitation", { id: sent.body.id, ...more }); fits("withdraw_invitation", back.body); expect(await invited()).toHaveLength("dry" in more ? 1 : 0); }
    expect(await tell("withdraw_invitation", { id: sent.body.id })).toEqual(refused(404, "not_found"));
  });

  it("are out at once with everything they made, or without it when a program says so", async () => {
    const theirs = async (email: string) => { const person = await join(email, "editor"), hand: Hand = { person, role: "editor", sites: null }; await insert("shares", { id: `link-of-${email.slice(0, 3)}-000000`, site_id: "s1", name: `Link ${email.slice(0, 3)}`, shows: ["web"], created_by: person }); return { person, key: await make({ name: "Nightly", rights: ["read"] }, hand) }; };
    const kim = await theirs("kim@example.com"), lee = await theirs("lee@example.com"), tried = (await tell("remove_person", { id: kim.person, dry: true })).body;
    expect(tried.ended.sort()).toEqual(["Key “Nightly”", "Link “Link kim”"]); expect((await ask("whoami", kim.key)).status).toBe(200);
    // The id of a link is its address, which shows numbers. A key for people need not see any.
    expect(JSON.stringify(tried)).not.toContain("link-of-");
    expect((await tell("remove_person", { id: kim.person })).body.ended.sort()).toEqual(tried.ended); expect((await ask("whoami", kim.key)).status).toBe(401); expect(await openShare("link-of-kim-000000")).toBeUndefined();
    expect((await tell("remove_person", { id: lee.person, keep: true })).body).toMatchObject({ ended: [], goesOn: expect.arrayContaining(["Key “Nightly”", "Link “Link lee”"]) }); expect((await ask("whoami", lee.key)).body.rights.map((one: any) => one.right)).toEqual(["read"]); expect(await openShare("link-of-lee-000000")).toMatchObject({ open: true });
  });

  it("cannot be turned against admins, the owner or whoever made the key", async () => {
    const lee = await join("lee@example.com", "admin"), before = await sql("select * from frondsight.workspace_members order by member_id");
    for (const id of [ann.person, lee]) for (const dry of [true, false]) { expect(await tell("change_person", { id, role: "viewer", dry })).toEqual(refused(403, "no_right")); expect(await tell("remove_person", { id, dry })).toEqual(refused(403, "no_right")); }
    const kim = await join("kim@example.com", "viewer"); for (const role of ["admin", "owner", "", null, 5, ["editor"]]) { expect(await tell("change_person", { id: kim, role })).toEqual(refused(400, "wrong_value")); expect(await tell("invite_person", { email: "new@example.com", role })).toEqual(refused(400, "wrong_value")); }
    expect(await sql("select * from frondsight.workspace_members where member_id <> $1 order by member_id", [kim])).toEqual(before); expect(await invited()).toEqual([]); expect(box.letters).toEqual([]);
  });

  it("are a matter for a key of every site with that right alone, and only while its maker is an admin", async () => {
    const other = await workspaceIn("active"), eve = await makeMember("eve@example.com", "admin", other), strange = await make({}, { person: eve.id, role: "admin", sites: null }, other), kim = await join("kim@example.com", "viewer"), open = (await tell("invite_person", { email: "ben@example.com", role: "viewer" })).body.id;
    const acts: [string, object][] = [["invite_person", { email: "x@example.com", role: "viewer" }], ["change_person", { id: kim, role: "editor" }], ["remove_person", { id: kim }], ["withdraw_invitation", { id: open }]], left = async () => [await place("kim@example.com"), (await invited()).map(({ email }) => email)];
    const lacks = await make({ rights: ALL.filter(right => right !== "people") }); expect(await ask("list_people", lacks)).toEqual(refused(403, "no_right")); for (const [name, body] of acts) expect(await tell(name, body, lacks), name).toEqual(refused(403, "no_right"));
    await expect(make({ rights: ["people"], sites: ["s1"] })).rejects.toThrow(); expect(FOR_ALL).toContain("people");
    // One that was put into the database for one site all the same.
    const some = await make(); await sql("update frondsight.api_keys set sites = '{s1}' where id = (select id from frondsight.api_keys where created_by = $1 order by created_at desc limit 1)", [ann.person]); expect(await ask("list_people", some)).toEqual(refused(403, "no_right")); for (const [name, body] of acts) expect(await tell(name, body, some), name).toEqual(refused(403, "no_right"));
    // Somebody of another workspace is answered like somebody who does not exist.
    for (const [name, body] of acts.slice(1)) expect(await tell(name, body, strange), name).toEqual(await tell(name, { ...body, id: STRANGE }, strange));
    expect(JSON.stringify((await ask("list_people", strange)).body)).not.toMatch(/kim|ann|ben/); expect(await tell("change_person", { id: kim, sites: null }, strange)).toEqual(refused(404, "not_found")); expect((await tell("change_person", { id: kim, sites: ["s9"] })).body).toMatchObject({ field: "sites", known: ["s1", "s2"] });
    expect(await left()).toEqual([{ role: "viewer", sites: null }, ["ben@example.com"]]);
    await join("lee@example.com", "admin"); await sql("update frondsight.workspaces set owner_id = null where id = $1", [ws]); await sql("update frondsight.workspace_members set role = 'editor' where member_id = $1 and workspace_id = $2", [ann.person, ws]);
    expect(await ask("list_people")).toEqual(refused(403, "no_right")); for (const [name, body] of acts) expect(await tell(name, body), name).toEqual(refused(403, "no_right")); expect(await left()).toEqual([{ role: "viewer", sites: null }, ["ben@example.com"]]);
  });

  it("stay as they are when a program sends odd lists of sites, and leave once however often it asks", async () => {
    const kim = await join("kim@example.com", "viewer", ["s1"]), lee = await join("lee@example.com", "viewer", ["s1", "s2"]);
    expect((await tell("change_person", { id: kim, sites: ["s2", "s2"] })).body.sites).toEqual(["s2"]); expect(await place("kim@example.com")).toEqual({ role: "viewer", sites: ["s2"] });
    // An empty list is a mistake in a script, and must not come to mean every site.
    for (const sites of [[], "s1", {}, [null], [5], ["s1", ""], ["\u0000"]]) { expect(await tell("change_person", { id: kim, sites }), JSON.stringify(sites)).toEqual({ status: 400, body: expect.objectContaining({ code: "wrong_value", field: "sites" }) }); expect(await tell("invite_person", { email: "new@example.com", role: "viewer", sites }), JSON.stringify(sites)).toEqual({ status: 400, body: expect.objectContaining({ code: "wrong_value", field: "sites" }) }); }
    expect(await place("kim@example.com")).toEqual({ role: "viewer", sites: ["s2"] }); expect(await invited()).toEqual([]);
    // A site that waits to be deleted is named nowhere, and whoever saw it sees it again when it comes back.
    await sql("update frondsight.sites set closed_at = now() where id = 's2'"); expect((await ask("list_people")).body.people.find(({ id }: { id: string }) => id === lee).sites).toEqual(["s1"]); expect((await tell("change_person", { id: lee, role: "editor" })).body.sites).toEqual(["s1"]); expect(await place("lee@example.com")).toEqual({ role: "editor", sites: ["s1", "s2"] });
    expect((await tell("change_person", { id: kim, sites: ["s2"] })).body).toMatchObject({ field: "sites", known: ["s1"] });
    expect((await Promise.all([1, 2, 3].map(() => tell("remove_person", { id: kim })))).map(({ status }) => status).sort()).toEqual([200, 404, 404]); expect(await place("kim@example.com")).toBeUndefined();
  });

  it("cannot be reached by a key that another key makes, and the refusal says which of the two lacks the right", async () => {
    const lacks = await make({ rights: ALL.filter(right => right !== "people") }), said = async (rights: Right[], by: string, sites: string[] | null = null) => (await tell("create_key", { name: "Up", rights, sites }, by)).body.error;
    expect(await said(["people"], lacks)).toBe("The key that does this may not do it itself, so it cannot give it to another: manage people. Give it that right first, under Settings, API and assistants."); expect(await said(["people"], key, ["s1"])).toBe("Only a key for all sites can do this: manage people.");
    const { status, body } = await tell("create_key", { name: "Down", rights: ["people"], sites: null }, key); expect(status).toBe(200); expect((await ask("list_people", body.key)).body.people).toMatchObject([{ email: "ann@example.com", madeThisKey: true }]);
  });

  it("get one mail for each invitation, whoever they are and however often a program asks", async () => {
    await makeMember("known@example.com", "admin", await workspaceIn("active")); const answers = [];
    for (const email of ["known@example.com", "new@example.com"]) for (const dry of [true, false]) { const { status, body } = await tell("invite_person", { email, role: "viewer", dry }); answers.push([status, Object.keys(body)]); }
    expect(answers[0]).toEqual(answers[2]); expect(answers[1]).toEqual(answers[3]);
    const twice = await Promise.all([1, 2].map(() => tell("invite_person", { email: "twice@example.com", role: "editor" }))); expect(twice.map(({ status }) => status).sort()).toEqual([200, 409]); expect(await tell("invite_person", { email: "twice@example.com", role: "editor" })).toEqual(refused(409, "taken"));
    await join("kim@example.com", "viewer"); expect(await tell("invite_person", { email: "kim@example.com", role: "viewer" })).toEqual(refused(409, "taken")); expect(box.letters.map(({ to }) => to[0])).toEqual(["known@example.com", "new@example.com", "twice@example.com"]);
    // Nothing that is no address reaches a mail server, and what is missing says which field it is.
    for (const email of ["x".repeat(10_000) + "@example.com", "a@example.com\r\nBcc: all@example.com", "a@example.com, b@example.com", 5, null, ["a@example.com"], {}]) expect((await tell("invite_person", { email, role: "viewer" })), String(email).slice(0, 40)).toEqual({ status: 400, body: expect.objectContaining({ code: "wrong_value", field: "email" }) });
    expect((await tell("invite_person", { role: "viewer" })).body).toMatchObject({ code: "missing", field: "email" }); expect(box.letters).toHaveLength(3);
    box.refuse = () => true; expect((await tell("invite_person", { email: "gone@example.com", role: "viewer" })).body).toMatchObject({ code: "wrong_value" }); expect((await invited()).map(({ email }) => email)).not.toContain("gone@example.com");
  });

  it("find no way around a full, a locked or a suspended workspace", async () => {
    const many = await Promise.all(Array.from({ length: 49 }, (_, i) => makeMember(`m${i}@example.com`, "viewer", ws))); for (const dry of [true, false]) expect(await tell("invite_person", { email: "one@example.com", role: "viewer", dry })).toEqual(refused(403, "full"));
    await sql("delete from frondsight.workspace_members where member_id = $1", [many[0].id]);
    for (let i = 0; i < 1_000 && limits.invite.allow(ws); i++); expect(await tell("invite_person", { email: "one@example.com", role: "viewer" })).toEqual(refused(403, "full")); expect(box.letters).toEqual([]);
    // Nobody has to pay to take somebody out.
    await sql("update frondsight.billing set status = 'canceled', period_end = $2 where workspace_id = $1", [ws, inDays(-20)]); await sql("update frondsight.workspaces set ended_at = $2 where id = $1", [ws, inDays(-10)]); forgetStanding(ws);
    expect(await tell("invite_person", { email: "one@example.com", role: "viewer" })).toEqual(refused(402, "locked")); expect((await ask("list_people")).status).toBe(200); expect((await tell("change_person", { id: many[1].id, role: "editor" })).status).toBe(200); expect((await tell("remove_person", { id: many[1].id })).status).toBe(200);
    await sql("update frondsight.workspaces set suspended_at = now(), suspended_for = 'Private note' where id = $1", [ws]); forgetStanding(ws);
    const shut = [await ask("list_people"), await tell("invite_person", { email: "one@example.com", role: "viewer" })]; for (const one of shut) expect(one).toEqual(refused(402, "locked")); expect(JSON.stringify(shut)).not.toContain("Private note");
  });

  it("are nothing that an assistant is offered, whatever its key may do", async () => {
    const kim = await join("kim@example.com", "viewer"), names = (await assistant(key, "tools/list")).result.tools.map(({ name }: { name: string }) => name);
    for (const [name, args] of Object.entries({ list_people: {}, invite_person: { email: "x@example.com", role: "viewer" }, change_person: { id: kim, role: "editor" }, remove_person: { id: kim }, withdraw_invitation: { id: STRANGE }, list_shares: { site: "s1" }, make_share: { site: "s1", name: "All", shows: ["web"] }, change_share: { site: "s1", id: "x", name: "All" }, end_share: { site: "s1", id: "x" }, get_delivery: { site: "s1" }, save_delivery: { site: "s1", to: [] } })) {
      expect(names).not.toContain(name); expect((await assistant(key, "tools/call", { name, arguments: args })).error, name).toMatchObject({ message: `There is no tool called "${name}".` });
    }
    expect(await place("kim@example.com")).toMatchObject({ role: "viewer" }); expect(box.letters).toEqual([]); expect(await sql("select 1 from frondsight.shares")).toEqual([]);
  });
});

describe("on an install of one's own", () => {
  beforeEach(() => begin(false));

  it("people are listed, changed and removed, and added in the app", async () => {
    const kim = await join("kim@example.com", "viewer"), names = (await said(await changeList(new Request("https://stats.example.com/api/v1/changes", init(key))))).body.map(({ name }: { name: string }) => name);
    expect(names).toEqual(expect.arrayContaining(["change_person", "remove_person"])); for (const [name, body] of [["invite_person", { email: "x@example.com", role: "viewer" }], ["withdraw_invitation", { id: STRANGE }]] as const) { expect(names).not.toContain(name); expect(await tell(name, body)).toEqual({ status: 404, body: { error: "Add people in Settings, Team.", code: "unknown_name" } }); }
    expect((await ask("list_people")).body).toMatchObject({ people: [{ email: "ann@example.com" }, { id: kim }], invitations: [], room: null });
    expect((await tell("change_person", { id: kim, role: "editor", sites: ["s1"] })).body).toMatchObject({ role: "editor", sites: ["s1"] });
    // Their account goes as well, and trying it takes nothing away.
    for (const [dry, left] of [[true, 1], [false, 0]] as const) { expect((await tell("remove_person", { id: kim, dry })).status).toBe(200); expect(await sql("select 1 from frondsight.members where id = $1", [kim])).toHaveLength(left); }
  });
  it("messages go to any address, as in the settings", async () => {
    expect((await tell("save_delivery", { to: ["Team@Example.org", "ann@example.com", "team@example.org"] }, key, "?site=s1")).body).toEqual({ to: ["team@example.org", "ann@example.com"] }); expect((await siteById("s1", true))!.alert_emails).toEqual(["team@example.org", "ann@example.com"]);
    expect((await tell("save_delivery", { to: Array.from({ length: 21 }, (_, i) => `a${i}@example.org`) }, key, "?site=s1"))).toEqual(refused(400, "wrong_value"));
  });
});

describe("shared pages and mails", () => {
  beforeEach(() => begin(true));
  const at = "?site=s1", fits = (name: string, body: unknown) => expect([body].flat().flatMap(one => odd(JSON.parse(JSON.stringify(one)), (CHANGES[name] ?? ANSWERS[name]).answer, name, new Set()))).toEqual([]);

  it("are made, changed, listed and ended, each with the answer that the reference describes", async () => {
    for (const name of ["make_share", "change_share", "end_share", "save_delivery"]) fits(name, CHANGES[name].given); for (const name of ["list_shares", "get_delivery"]) fits(name, ANSWERS[name].given);
    const wish = { name: "Investors", shows: ["web", "money"], password: "a-long-password", days: 90 }, dry = await tell("make_share", { ...wish, dry: true }, key, at); fits("make_share", dry.body); expect(dry.body).toMatchObject({ would: "add", password: true }); expect((await ask("list_shares", key, at)).body).toEqual([]);
    const { status, body } = await tell("make_share", wish, key, at); expect(status).toBe(200); fits("make_share", body); expect(body).toMatchObject({ address: `https://stats.example.com/share/${body.id}`, name: "Investors", shows: ["web", "money"], password: true }); expect(new Date(body.endsAt).getTime()).toBeGreaterThan(inDays(89).getTime());
    expect(await openShare(body.id)).toEqual({ open: false }); const proof = await giveProof(body.id, "a-long-password"); expect(await openShare(body.id, proof)).toMatchObject({ open: true, shows: ["web", "money"] });
    const list = await ask("list_shares", key, at); fits("list_shares", list.body); expect(list.body).toMatchObject([{ id: body.id, address: body.address, views: 0, ended: false }]); expect(JSON.stringify([list.body, body, dry.body])).not.toMatch(/a-long-password|\$|scrypt/);
    // What is not sent stays, and the address always does.
    for (const more of [{ dry: true }, {}]) { const changed = await tell("change_share", { id: body.id, name: "Board", ...more }, key, at); fits("change_share", changed.body); expect(changed.body).toMatchObject({ id: body.id, name: "Board", shows: ["web", "money"], password: true }); }
    expect(await openShare(body.id, proof)).toMatchObject({ open: true }); expect((await tell("change_share", { id: body.id, password: "another-password" }, key, at)).status).toBe(200); expect(await openShare(body.id, proof)).toEqual({ open: false });
    expect((await tell("change_share", { id: body.id, password: null, days: null, shows: ["live"] }, key, at)).body).toMatchObject({ endsAt: null, password: false, shows: ["live"] }); expect(await openShare(body.id)).toMatchObject({ open: true, shows: ["live"] });
    for (const more of [{ dry: true }, {}]) { const over = await tell("end_share", { id: body.id, ...more }, key, at); fits("end_share", over.body); expect(!!(await openShare(body.id))).toBe("dry" in more); } expect(await tell("end_share", { id: body.id }, key, at)).toEqual(refused(404, "not_found"));
  });

  it("are refused with the field that was wrong, and never made twice", async () => {
    const wish = { name: "Investors", shows: ["web"] };
    for (const [field, value] of [["name", " "], ["name", "x".repeat(61)], ["name", 5], ["shows", []], ["shows", "web"], ["shows", ["everything"]], ["shows", ["money"]], ["shows", ["web", "buyers"]], ["password", ""], ["password", "short"], ["password", "x".repeat(201)], ["password", 12345678], ["days", 31], ["days", "30"], ["days", "never"]] as const) for (const dry of [true, false]) expect(await tell("make_share", { ...wish, [field]: value, dry }, key, at), `${field} ${value}`).toEqual({ status: 400, body: expect.objectContaining({ code: "wrong_value", field }) });
    const both = await Promise.all([1, 2].map(() => tell("make_share", wish, key, at))); expect(both.map(({ status }) => status).sort()).toEqual([200, 409]); const { id } = both.find(({ status }) => status === 200)!.body; expect(both.find(({ status }) => status === 409)!.body).toMatchObject({ code: "taken", known: [{ id, name: "Investors" }] });
    // Of another site, a widget, and one that never was: all the same.
    await insert("shares", { id: "a-widget-of-this-site-1", site_id: "s1", kind: "widget", name: "Widget", shows: ["web"] }); for (const [name, body] of [["change_share", { name: "X" }], ["end_share", {}]] as const) for (const [one, query] of [[id, "?site=s2"], ["a-widget-of-this-site-1", at], ["nothing", at], [5, at]]) expect(await tell(name, { id: one, ...body }, key, query as string)).toEqual(refused(404, "not_found"));
    expect(await sql("select count(*)::int as n from frondsight.shares")).toEqual([{ n: 2 }]);
  });

  it("have a name in one line, which a script finds again however it is spaced", async () => {
    const { status, body } = await tell("make_share", { name: " Board\n\t of\u0000 May ", shows: ["web", "web"] }, key, at); expect(status).toBe(200); expect(body).toMatchObject({ name: "Board of May", shows: ["web"] }); expect((await ask("list_shares", key, at)).body).toMatchObject([{ name: "Board of May" }]);
    for (const dry of [true, false]) for (const name of ["Board of May", "Board  of\r\nMay"]) expect(await tell("make_share", { name, shows: ["web"], dry }, key, at), name).toEqual(refused(409, "taken"));
    for (const dry of [true, false]) { expect((await tell("change_share", { id: body.id, name: "Board\nof June", dry }, key, at)).body.name).toBe("Board of June"); expect(await tell("change_share", { id: body.id, name: "\n\u0000\t", dry }, key, at)).toEqual({ status: 400, body: expect.objectContaining({ field: "name" }) }); }
  });

  it("take the right to share, a site of the key, and a maker who may still do it", async () => {
    const reads = await make({ rights: ["read", "visits", "money", "manage"] }), one = await make({ rights: ["share"], sites: ["s2"] }), jo = await join("jo@example.com", "editor"), hers = await make({ rights: ["share"] }, { person: jo, role: "editor", sites: null });
    const { id } = (await tell("make_share", { name: "Mine", shows: ["web"] }, hers, at)).body; expect(await openShare(id)).toMatchObject({ open: true });
    const acts: [string, object][] = [["make_share", { name: "X", shows: ["web"] }], ["change_share", { id, name: "X" }], ["end_share", { id }], ["save_delivery", { to: [] }]];
    for (const name of ["list_shares", "get_delivery"]) { expect(await ask(name, reads, at)).toEqual(refused(403, "no_right")); expect((await ask(name, one, at)).status).toBe(404); expect((await ask(name, hers, at)).status).toBe(200); } for (const [name, body] of acts) { expect(await tell(name, body, reads, at), name).toEqual(refused(403, "no_right")); expect((await tell(name, body, one, at)).status, name).toBe(404); }
    await sql("update frondsight.workspace_members set role = 'viewer' where member_id = $1", [jo]); for (const [name, body] of acts) expect((await tell(name, body, hers, at)).status, name).toBeGreaterThanOrEqual(400); expect(await sql("select name from frondsight.shares")).toEqual([{ name: "Mine" }]);
  });

  it("go to people who may open the site and to nobody else", async () => {
    await join("jo@example.com", "viewer", ["s1"]); await join("far@example.com", "viewer", ["s2"]); expect((await ask("get_delivery", key, at)).body).toEqual({ to: [], others: ["ann@example.com", "jo@example.com"], week: false, month: false });
    for (const strange of ["far@example.com", "nobody@example.com"]) expect((await tell("save_delivery", { to: ["ann@example.com", strange] }, key, at)).body).toEqual({ code: "wrong_value", field: "to", error: `Nobody who may open this site has the address ${strange}. Invite them first.`, known: ["ann@example.com", "jo@example.com"] });
    const dry = await tell("save_delivery", { to: ["JO@example.com"], dry: true }, key, at); fits("save_delivery", dry.body); expect((await siteById("s1", true))!.alert_emails).toEqual([]); expect((await tell("save_delivery", { to: ["JO@example.com"] }, key, at)).body).toEqual({ to: ["jo@example.com"] });
    forgetSite("s1"); expect((await ask("get_delivery", key, at)).body).toMatchObject({ to: ["jo@example.com"], others: ["ann@example.com"] }); expect((await tell("save_weekly", { week: true }, key, at)).body).toMatchObject({ week: true }); expect((await ask("get_delivery", key, at)).body).toMatchObject({ week: true });
    for (const to of [null, "ann@example.com", [5], ["x"], [["ann@example.com"]]]) expect(await tell("save_delivery", { to }, key, at)).toEqual(refused(400, "wrong_value")); expect((await tell("save_delivery", { to: [] }, key, at)).body).toEqual({ to: [] });
  });
});
