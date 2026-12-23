import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { signedIn } from "./signed-in.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { openMailbox, type Mailbox } from "./mailbox.ts";
import { setPassword } from "../lib/auth/password.ts";
import { legalTexts } from "../lib/legal/texts.ts";
import { askDownload, deleteWorkspace, erasePerson, readAgreement, removeSite, saveDetails } from "../app/actions/workspace.ts";
import { GET } from "../app/api/app/[site]/download/route.ts";

let box: Mailbox, off = () => {};
beforeAll(async () => { box = await openMailbox(); });
beforeEach(async () => { await reset(); box.letters.length = 0; off = hostedOn({ SMTP_URL: box.url }); vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { off(); vi.restoreAllMocks(); });
afterAll(async () => { await box.close(); await stop(); });

const people = async (state: "active" | "ended" = "active") => {
  const id = await workspaceIn(state); await makeSite("s1", { workspace_id: id, name: "Shop" }); await makeSite("s2", { workspace_id: id, name: "Blog" });
  const member = async (email: string, role: "admin" | "viewer", workspace: string) => { const made = await makeMember(email, role, workspace); await setPassword(made.id, "right horse battery"); return signedIn((await sql("select * from frondsight.members where id = $1", [made.id]))[0] as never); };
  return { id, ann: await member("ann@example.com", "admin", id), vic: await member("vic@example.com", "viewer", id), eve: await member("eve@example.com", "admin", await workspaceIn("active")), nobody: await signedIn() };
};
const no = (error: string) => ({ ok: false, error }), ONLY = no("Only an admin can do this."), GONE = no("This workspace no longer exists."), NO_SITE = no("This site no longer exists.");
const file = (table: string, more = "") => `/api/app/s1/download?table=${table}${more}`, said = async (answer: Response) => [answer.status, answer.headers.get("content-type")?.startsWith("application/json") ? (await answer.json()).error : await answer.text()];

for (const state of ["active", "ended"] as const) it(`hands out files to admins, and to nobody else (${state})`, async () => {
  const { ann, vic, eve, nobody } = await people(state); await sql("insert into frondsight.events (site_id, ts, name, source) select 's1', now() - n * interval '1 minute', 'pageview', 'browser' from generate_series(1, 7000) n");
  const answer = await ann.ask(GET, file("events"), { site: "s1" }); expect(answer.status).toBe(200); expect(answer.headers.get("content-disposition")).toMatch(/^attachment; filename="shop-events-\d{4}-\d\d-\d\d\.jsonl"$/); expect(answer.headers.get("cache-control")).toBe("no-store");
  // While the first one runs, the second is told to wait, on the page and at the address.
  const second = await ann.ask(GET, file("links"), { site: "s1" }); expect(second.headers.get("retry-after")).toBe("10"); expect(await said(second)).toEqual([503, "Another file of this workspace is being downloaded right now. Try again in a few minutes."]);
  expect(await ann.run(() => askDownload("s2", "links"))).toEqual(no("Another file of this workspace is being downloaded right now. Try again in a few minutes."));
  expect((await answer.text()).trim().split("\n")).toHaveLength(7000);
  expect(await ann.run(() => askDownload("s2", "links"))).toEqual({ ok: true });
  expect(await ann.run(() => askDownload("s2", "everything", "2027-01-01", ""))).toEqual({ ok: true }); const all = await ann.ask(GET, "/api/app/s2/download?table=everything&from=2027-01-01&to=2027-01-31", { site: "s2" });
  expect([all.status, all.headers.get("content-type"), all.headers.get("content-disposition")]).toEqual([200, "application/zip", 'attachment; filename="blog-2027-01-01-to-2027-01-31.zip"']); expect(Buffer.from(await all.bytes()).toString("latin1", 0, 2)).toBe("PK");
  expect(await said(await vic.ask(GET, file("events"), { site: "s1" }))).toEqual([403, "Only an admin can do this."]); expect(await said(await nobody.ask(GET, file("events"), { site: "s1" }))).toEqual([401, "Sign in again."]);
  const unknown = await said(await eve.ask(GET, "/api/app/nope/download?table=events", { site: "nope" })); expect(await said(await eve.ask(GET, file("events"), { site: "s1" }))).toEqual(unknown); expect(unknown).toEqual([404, "This site no longer exists."]);
  for (const [table, more, error] of [["secrets", "", "There is no such file."], ["", "", "There is no such file."], ["events", "&from=yesterday", "Write the days like 2027-03-31."], ["events", "&from=2027-01-02&to=2027-01-01", "The last day is before the first one. Choose them the other way round."]]) {
    expect(await said(await ann.ask(GET, file(table, more), { site: "s1" }))).toEqual([400, error]);
    const [, from, to] = /from=([^&]+)(?:&to=(.+))?/.exec(more) ?? []; expect(await ann.run(() => askDownload("s1", table, from, to))).toEqual(no(error));
  }
  expect(await vic.run(() => askDownload("s1", "events"))).toEqual(ONLY); expect(await eve.run(() => askDownload("s1", "events"))).toEqual(await eve.run(() => askDownload("nope", "events")));
});
it("deletes a site whose name was written, also while the workspace is locked, and stays where it is", async () => {
  const { ann, vic, eve } = await people("ended"), open = async () => (await sql("select id from frondsight.sites where closed_at is null order by id")).map(({ id }) => id);
  expect(await vic.run(() => removeSite("s1", "Shop"))).toEqual(ONLY); expect(await eve.run(() => removeSite("s1", "Shop"))).toEqual(NO_SITE); for (const typed of ["", "shop", "Blog", null]) expect(await ann.run(() => removeSite("s1", typed as string))).toEqual(no('Write "Shop" to confirm.')); expect(await open()).toEqual(["s1", "s2"]);
  expect(await ann.run(() => removeSite("s1", " Shop "))).toEqual({ ok: true }); expect(await open()).toEqual(["s2"]); expect(box.letters.map(letter => letter.to[0])).toEqual(["ann@example.com"]);
  expect(await ann.run(() => removeSite("s1", "Shop"))).toEqual(NO_SITE); expect(await said(await ann.ask(GET, file("events"), { site: "s1" }))).toEqual([404, "This site no longer exists."]);
});
it("deletes a workspace for an admin who knows the password and its name, also while it is locked", async () => {
  const { id, ann, vic, eve } = await people("ended"), open = async () => (await sql("select closed_at from frondsight.workspaces where id = $1", [id]))[0].closed_at === null, words = "right horse battery";
  expect(await vic.run(() => deleteWorkspace(id, "Acme", words))).toEqual(ONLY); expect(await eve.run(() => deleteWorkspace(id, "Acme", words))).toEqual(GONE);
  expect(await ann.run(() => deleteWorkspace(id, "Acne", words))).toEqual(no('Write "Acme" to confirm.')); expect(await ann.run(() => deleteWorkspace(id, "Acme", "wrong"))).toEqual(no("The current password is wrong.")); expect(await open()).toBe(true);
  // Somebody who clicks twice, or has the page open twice.
  const both = await Promise.all([1, 2].map(() => ann.run(() => deleteWorkspace(id, "Acme", words)))); expect(both).toContainEqual({ ok: true }); expect(both.filter(one => one.ok)).toHaveLength(1);
  expect(await open()).toBe(false); expect(box.letters.map(letter => [letter.to[0], letter.headers.subject])).toEqual([["ann@example.com", 'The workspace "Acme" was deleted']]); expect(await ann.run(() => deleteWorkspace(id, "Acme", words))).toEqual(GONE);
});
it("erases one customer or one person, and says when there is none", async () => {
  const { ann, vic, eve } = await people("ended"); await sql("update frondsight.sites set account_noun = 'venue' where id = 's1'"); await insert("accounts", { site_id: "s1", id: "c1" }); for (const id of ["u1", "u2"]) await insert("users", { site_id: "s1", id, account_id: "c1" }); await insert("events", { site_id: "s1", ts: new Date(), name: "x", source: "server", user_id: "u1", account_id: "c1" });
  expect(await eve.run(() => erasePerson("s1", "user", "u1"))).toEqual(NO_SITE); expect(await vic.run(() => erasePerson("s1", "user", "u1"))).toEqual(ONLY);
  expect(await ann.run(() => erasePerson("s1", "user", "nobody"))).toEqual(no('There is no person with the id "nobody" on Shop. Write it the way your app sends it.')); expect(await ann.run(() => erasePerson("s1", "account", "u1"))).toEqual(no('There is no venue with the id "u1" on Shop. Write it the way your app sends it.'));
  for (const id of ["", "  ", null, "x".repeat(150)]) expect(await ann.run(() => erasePerson("s1", "user", id as string))).toEqual(no("Write the id, the way your app sends it."));
  expect(await sql("select 1 from frondsight.erased")).toEqual([]); expect(await ann.run(() => erasePerson("s1", "user", " u1\u200b"))).toEqual({ ok: true, events: 1 }); expect(await ann.run(() => erasePerson("s1", "account", "c1"))).toEqual({ ok: true, events: 0 }); expect(await sql("select id from frondsight.users")).toEqual([]);
});
it("completes the details of the company, and shows what was accepted", async () => {
  const { id, ann, vic, eve } = await people("ended"), given = { company: "Acme AB", country: "Sweden", address: "Street 1", number: "" }, list = () => sql("select id, company, address, company_number, accepted_by from frondsight.agreements order by accepted_at");
  expect(await vic.run(() => saveDetails(id, given))).toEqual(ONLY); expect(await eve.run(() => saveDetails(id, given))).toEqual(GONE); for (const wrong of [{ ...given, company: " " }, null, 7, "x"]) expect(await ann.run(() => saveDetails(id, wrong as never))).toEqual(no("Write the name of your company."));
  expect(await ann.run(() => saveDetails(id, given))).toEqual({ ok: true }); const [first] = await list(); expect(first).toMatchObject({ company: "Acme AB", address: "Street 1", company_number: null, accepted_by: "ann@example.com" });
  expect(await ann.run(() => saveDetails(id, { ...given, number: "5560000000" }))).toEqual({ ok: true }); const [, second] = await list(), read = (who: typeof ann, of: string, agreement: string) => who.run(() => readAgreement(of, agreement));
  const was = legalTexts({ company: "Acme AB", country: "Sweden", address: "Street 1", acceptedBy: "ann@example.com" }); expect(await read(ann, id, first.id)).toEqual({ ok: true, ...was }); expect(await read(ann, id, second.id)).toMatchObject({ ok: true, terms: expect.stringContaining("5560000000") });
  const { workspace_id: other } = (await sql("select workspace_id from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where m.email = 'eve@example.com'"))[0];
  expect(await read(vic, id, first.id)).toEqual(ONLY); expect(await read(eve, id, first.id)).toEqual(GONE); for (const wrong of [first.id, id, "x", null]) expect(await read(eve, other, wrong as string)).toEqual(no("There is no such agreement."));
});
it("offers none of it on an install that somebody runs for themselves", async () => {
  const { id, ann, nobody } = await people(); off(); off = hostedOn({ HOSTED: undefined });
  expect(await said(await ann.ask(GET, file("events"), { site: "s1" }))).toEqual([404, "There is no such file."]);
  for (const work of [() => askDownload("s1", "events"), () => erasePerson("s1", "user", "u"), () => removeSite("s1", "Shop"), () => deleteWorkspace(id, "Acme", "x"), () => saveDetails(id, {} as never), () => readAgreement(id, id)]) for (const who of [ann, nobody]) expect(await who.run(work)).toEqual(no("This install does not offer that."));
});
