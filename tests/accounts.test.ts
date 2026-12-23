import { execFile } from "node:child_process";
import { readdirSync } from "node:fs";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { from, hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { openMailbox, type Letter, type Mailbox } from "./mailbox.ts";
import { everything, together, whileItWaits, wherever } from "./races.ts";
import { accountPage, deleteAccount as deleteNow, stopMessages } from "../lib/accounts/account.ts";
import { askForAddress, confirmAddress, confirmPage } from "../lib/accounts/address.ts";
import { COUNTRIES } from "../lib/accounts/countries.ts";
import { accept, invite } from "../lib/accounts/invitations.ts";
import { DEAD, resetLink } from "../lib/accounts/links.ts";
import { changedMail, mailFailed } from "../lib/accounts/mails.ts";
import { askForPassword, newPassword, resetPage } from "../lib/accounts/password.ts";
import { askToSignUp, beginsWith, newWorkspace, newWorkspacePage, signUp, welcomePage } from "../lib/accounts/signup.ts";
import { workspacesFor } from "../lib/auth/rights.ts";
import { pool } from "../lib/core/db.ts";
import { hashPassword, sha256, verifyPassword } from "../lib/core/secret.ts";
import { siteById } from "../lib/core/sites.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { renderEmail } from "../lib/mail.ts";
import { standing } from "../lib/workspace/standing.ts";
import { checkParty, NOT_OFFERED } from "../lib/workspace/workspaces.ts";

let box: Mailbox, off = () => {};
const waiting: (() => Promise<void>)[] = [];
/** What Next does with the work of `after`: it runs once the answer is out. */
const later = (work: () => Promise<void>) => { waiting.push(work); }, answered = async () => { for (const work of waiting.splice(0)) await work(); };
const deleteAccount = (id: string, password: string) => deleteNow(id, password, later);
const service = (over: Record<string, string | undefined> = {}) => { off(); off = hostedOn({ SMTP_URL: box.url, ...over }); };
let hashed = "";
beforeAll(async () => { box = await openMailbox(); hashed = await hashPassword(PASSWORD); });
beforeEach(async () => { service(); await reset(); box.letters.length = 0; box.refuse = () => false; waiting.length = 0; });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
afterAll(async () => { off(); await box.close(); await stop(); });

const headers = from(), PASSWORD = "correct horse battery", COMPANY = { company: "Acme AB", country: "Sweden", accepts: true };
const tokenIn = (letter: Letter | undefined) => /[?&]token=([\w-]{43})(?![\w-])/.exec(letter?.text ?? "")?.[1] ?? "";
const mailTo = (address: string) => box.letters.filter(letter => letter.to.includes(address));
/** The newest link that went to an address. */
const linkTo = (address: string) => tokenIn(mailTo(address).at(-1));
const signupLink = async (email: string) => { askToSignUp({ email, headers }, later); await answered(); return linkTo(email); };
/** Somebody who can type their password. */
const member = async (email = "jo@example.com", ...place: [role?: "admin" | "viewer", workspace?: string | null]) => { const made = await makeMember(email, ...place); await sql("update frondsight.members set password_hash = $2 where id = $1", [made.id, hashed]); return made; };
/** An app that somebody connected, for one site or for all of the workspace. */
const connection = async (person: { id: string; workspace: string }, site: string | null, name = "Some app") => { await sql("insert into frondsight.oauth_clients (id, name, redirect_uris) values ($1, $1, array['https://app.example.com/back']) on conflict do nothing", [name]); return insert("oauth_grants", { client_id: name, member_id: person.id, workspace_id: person.workspace, site_id: site, redirect_uri: "https://app.example.com/back", turn: 1, refresh_expires_at: inDays(30) }); };
const count = async (table: string, where = "true", values: unknown[] = []) => (await sql<{ n: number }>(`select count(*) as n from frondsight.${table} where ${where}`, values))[0].n;

describe("asking for a link to sign up", () => {
  it("answers the same for every address, and looks nothing up before the answer is out", async () => {
    await member("known@example.com");
    const asked = vi.spyOn(pool(), "query"), answers = ["known@example.com", " New@Example.com "].map(email => askToSignUp({ email, headers }, later));
    expect(answers).toEqual(["known@example.com", "new@example.com"]);
    expect([asked.mock.calls.length, box.letters.length, waiting.length]).toEqual([0, 0, 2]);
    await answered();
    expect(box.letters.map(letter => [letter.to, letter.headers.subject])).toEqual([[["known@example.com"], "You already have a FrondSight account"], [["new@example.com"], "Finish signing up for FrondSight"]]);
    expect(await sql("select kind, email, member_id, token_hash, extract(epoch from expires_at - created_at)::int / 3600 as hours from frondsight.mail_links")).toEqual([{ kind: "signup", email: "new@example.com", member_id: null, token_hash: sha256(linkTo("new@example.com")), hours: 24 }]);
  });
  it("sends nothing to an address that a script left, and does not say so", async () => {
    expect(askToSignUp({ email: "new@example.com", trap: "https://spam.example", headers }, later)).toBe("new@example.com");
    expect(waiting).toEqual([]);
  });
  it("writes to nobody more often than a few times a day, whoever asks and whether they have an account", async () => {
    await member("known@example.com");
    for (const email of ["known@example.com", "new@example.com"]) {
      for (let n = 0; n < 5; n++) askToSignUp({ email: n % 2 ? email : email.replace("@", `+${n}@`), headers: from(`10.0.0.${n}`) }, later);
      expect(() => askToSignUp({ email, headers: from("10.0.1.1") }, later)).toThrow(`Several mails to ${email} were asked for today. Look in the spam folder, try again tomorrow, or write to support@example.com.`);
      // That keeps nobody from a new password, which is counted on its own.
      for (let n = 0; n < 5; n++) expect(askForPassword({ email, headers: from(`10.0.2.${n}`) }, later)).toBe(email);
      expect(() => askForPassword({ email, headers: from("10.0.1.1") }, later)).toThrow(/^Several mails to/);
    }
  });
  it("takes a few from one address in a minute, together with those for a new password", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    for (let n = 0; n < 5; n++) { askToSignUp({ email: `n${n}@example.com`, headers }, later); askForPassword({ email: `n${n}@example.com`, headers }, later); }
    for (const ask of [askToSignUp, askForPassword]) expect(() => ask({ email: "new@example.com", headers }, later)).toThrow("Too many tries. Wait a minute and try again.");
    expect(askToSignUp({ email: "new@example.com", headers: from("5.6.7.8") }, later)).toBe("new@example.com");
  });
  it("is closed as long as a setting is missing, also for a link from before, and says so without the details", async () => {
    const CLOSED = /^Signing up is not open yet\. Try again later, or write to support@example\.com\.$/, jo = await member(), token = await signupLink("new@example.com"), before = await everything();
    service({ OPERATOR_LAW: undefined });
    expect(() => askToSignUp({ email: "new@example.com", headers }, later)).toThrow(CLOSED);
    await expect(signUp({ token, password: PASSWORD, ...COMPANY, headers })).rejects.toThrow(CLOSED);
    await expect(newWorkspace(jo.id, { ...COMPANY, headers })).rejects.toThrow(CLOSED);
    expect([waiting, await everything()]).toEqual([[], before]);
    service();
    await signUp({ token, password: PASSWORD, ...COMPANY, headers });
  });
  it("waits for everybody when far too many ask at once, and people with an account still get back in", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    for (let n = 0; n < 599; n++) limits.mailAll.allow("all");
    askToSignUp({ email: "a@example.com", headers }, later);
    expect(() => askToSignUp({ email: "b@example.com", headers: from("5.6.7.8") }, later)).toThrow("Many people are signing up right now. Try again in an hour, or write to support@example.com.");
    expect(askForPassword({ email: "b@example.com", headers }, later)).toBe("b@example.com");
  });
  it("tells the operator when a mail does not go out, and not whom it was for", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    box.refuse = () => true;
    askToSignUp({ email: "new@example.com", headers }, later); await answered();
    service({ SMTP_URL: "smtp://127.0.0.1:1" });
    askToSignUp({ email: "new@example.com", headers }, later); await answered();
    const notes = await sql("select key, text from frondsight.operator_notes order by key");
    expect(notes.map(note => note.key)).toEqual(["mail", "mail refused"]);
    expect(notes[0].text).toMatch(/^A mail could not be sent\. .*ECONNREFUSED/);
    expect(JSON.stringify(notes)).not.toMatch(/new@|example\.com/);
    // Real mail servers quote the address in their answer, each in its own way.
    for (const answer of ["550 5.1.1 <new+a@example.com>: Recipient address rejected: User unknown in virtual mailbox table", "550 5.1.10 RecipientNotFound; Recipient new@example.com not found by address lookup", "554 (new@example.com), see \"mailto:new@example.com\""]) {
      await mailFailed(Object.assign(new Error(`Can't send mail - all recipients were rejected: ${answer}`), { rejected: ["new@example.com"] }));
      const [note] = await sql("select text from frondsight.operator_notes where key = 'mail refused'");
      expect(note.text).toContain("(an address)"); expect(note.text).not.toMatch(/new|example\.com/);
    }
  });
});

describe("the link for signing up", () => {
  it("is not used up by looking at it, however often a mail program does", async () => {
    const token = await signupLink("new@example.com");
    for (let n = 0; n < 60; n++) expect(await welcomePage(token)).toEqual({ email: "new@example.com", taken: false, begins: "trial", invitations: [] });
    expect((await signUp({ token, password: PASSWORD, ...COMPANY, headers })).member.id).toBeTruthy();
    expect(await welcomePage(token)).toBeUndefined();
  });
  it("reads the same when it was used, is too old, or never was", async () => {
    const used = await signupLink("a@example.com"), old = await signupLink("b@example.com"), reset = await member("c@example.com").then(() => resetLink("c@example.com"));
    await signUp({ token: used, password: PASSWORD, ...COMPANY, headers });
    await sql("update frondsight.mail_links set expires_at = now() where email = 'b@example.com'");
    for (const token of [used, old, "x".repeat(43), "", undefined, ["a"], { token: 1 }, `${old}\0`, "ü".repeat(43), reset!.split("token=")[1]]) {
      expect(await welcomePage(token)).toBeUndefined();
      await expect(signUp({ token, password: PASSWORD, ...COMPANY, headers })).rejects.toThrow(DEAD.signup);
    }
  });
  it("makes the account, its workspace with a trial, and the agreement, and signs in", async () => {
    const token = await signupLink("jo@example.com"), { member: signed, workspace } = await signUp({ token, password: PASSWORD, ...COMPANY, headers });
    const [row] = await sql("select id, email, password_hash, session_epoch from frondsight.members");
    expect(row).toMatchObject({ email: "jo@example.com", ...signed });
    expect(await verifyPassword(PASSWORD, row.password_hash)).toBe(true);
    expect(await workspacesFor(signed.id)).toMatchObject([{ id: workspace, name: "Acme AB", role: "admin", sites: 0 }]);
    expect((await standing(workspace)).state).toBe("trial");
    expect(await sql("select workspace_id, company, country, accepted_by from frondsight.agreements")).toEqual([{ workspace_id: workspace, company: "Acme AB", country: "Sweden", accepted_by: "jo@example.com" }]);
  });
  it("is worth as much after a mistake in the form as before", async () => {
    const token = await signupLink("jo@example.com"), right = { token, password: PASSWORD, ...COMPANY, headers };
    for (const [wrong, sentence] of [
      [{ password: "short" }, "Use at least 10 characters for the password."], [{ password: undefined }, "Use at least 10 characters for the password."], [{ company: " " }, "Write the name of your company."], [{ country: undefined }, "Choose the country of your company."], [{ country: "Atlantis" }, "Choose the country of your company."], [{ country: "SE" }, "Choose the country of your company."],
      [{ accepts: false }, "Tick the box to accept the terms and the data processing agreement."], [{ accepts: "on" }, "Tick the box to accept the terms and the data processing agreement."],
    ] as const) await expect(signUp({ ...right, ...wrong })).rejects.toThrow(sentence);
    expect(await count("members")).toBe(0);
    await signUp(right);
  });
  it("offers every country once, by its name, and each can be chosen", () => {
    expect([COUNTRIES.length, new Set(COUNTRIES).size, COUNTRIES.filter(name => name.length < 4)]).toEqual([249, 249, []]);
    expect(COUNTRIES.indexOf("Åland Islands")).toBeLessThan(COUNTRIES.indexOf("Albania"));
    // The form takes some signs out of what is typed. A name with one of those would be refused for ever.
    expect(COUNTRIES.map(country => checkParty({ company: "Acme AB", country, acceptedBy: "jo@example.com" }).country)).toEqual(COUNTRIES);
  });
  it("lets one of two through who press at the same moment, with the same link or with two", async () => {
    const first = await signupLink("jo@example.com"), second = await signupLink("jo@example.com"), press = (token: string) => signUp({ token, password: PASSWORD, ...COMPANY, headers });
    expect((await together(press(first), press(first), press(second), press(second))).sort()).toEqual(["There is an account for jo@example.com already. Sign in with its password.", "There is an account for jo@example.com already. Sign in with its password.", "There is an account for jo@example.com already. Sign in with its password.", "done"]);
    expect([await count("members"), await count("workspaces"), await count("agreements"), await count("trials"), await count("mail_links")]).toEqual([1, 1, 1, 1, 0]);
  });
  it("leads to signing in when the address has an account by now, and changes nothing", async () => {
    const token = await signupLink("jo@example.com");
    await member("jo@example.com");
    const before = await everything();
    expect(await welcomePage(token)).toMatchObject({ email: "jo@example.com", taken: true });
    await expect(signUp({ token, password: "something else entirely", ...COMPANY, headers })).rejects.toThrow("There is an account for jo@example.com already. Sign in with its password.");
    expect(await everything()).toEqual(before);
  });
  it("counts whoever presses again and again, as every other link does", async () => {
    const jo = await member(), token = "x".repeat(43), forms: [press: (headers: Headers) => Promise<unknown>, sentence: string][] = [
      [headers => signUp({ token, password: PASSWORD, headers }), DEAD.signup], [headers => newPassword({ token, password: PASSWORD, headers }), DEAD.reset], [headers => confirmAddress(jo.id, { token, headers }, later), DEAD.email],
    ];
    // The clock stands still, or a slow computer would earn another try on the way.
    vi.useFakeTimers({ toFake: ["Date"] });
    for (const [n, [press, sentence]] of forms.entries()) {
      for (let tries = 0; tries < 40; tries++) await expect(press(from(`10.0.0.${n}`))).rejects.toThrow(sentence);
      await expect(press(from(`10.0.0.${n}`))).rejects.toThrow("Too many tries. Wait a minute and try again.");
    }
  });
});

describe("the trial", () => {
  const begin = async (email: string) => { const said = await beginsWith(email), { member: { id }, workspace } = await signUp({ token: await signupLink(email), password: PASSWORD, ...COMPANY, headers }); return { id, said, is: (await standing(workspace, true)).state }; };
  it("is there once for a person, and the page says before what will be", async () => {
    const jo = await begin("jo@example.com");
    expect([jo.said, jo.is]).toEqual(["trial", "trial"]);
    expect(await newWorkspacePage(jo.id)).toEqual({ begins: "plan", invitations: [], alone: false });
    const { workspace } = await newWorkspace(jo.id, { ...COMPANY, company: "Another", headers });
    expect((await standing(workspace)).state).toBe("new");
    // The same mailbox under another name.
    expect(await begin("jo+more@example.com")).toMatchObject({ said: "plan", is: "new" });
  });
  it("is no matter where nothing is sold", async () => {
    service({ BILLING_STRIPE_KEY: "none" });
    expect(await begin("jo@example.com")).toMatchObject({ said: "free", is: "open" });
  });
  it("does not come back with another address", async () => {
    const { id } = await begin("jo@example.com");
    await askForAddress(id, { email: "new@example.com", password: PASSWORD }, later); await answered();
    await confirmAddress(id, { token: linkTo("new@example.com"), headers }, later);
    expect(await newWorkspacePage(id)).toMatchObject({ begins: "plan" });
  });
});

describe("one more workspace", () => {
  it("is made for somebody who is signed in, with the agreement of its own", async () => {
    const jo = await member("jo@example.com", "viewer", null);
    expect(await newWorkspacePage(jo.id)).toEqual({ begins: "trial", invitations: [], alone: true });
    await expect(newWorkspace(jo.id, { ...COMPANY, accepts: undefined, headers })).rejects.toThrow("Tick the box");
    const { workspace } = await newWorkspace(jo.id, { ...COMPANY, headers });
    expect(await workspacesFor(jo.id)).toMatchObject([{ id: workspace, role: "admin", name: "Acme AB" }]);
    expect(await sql("select accepted_by from frondsight.agreements")).toEqual([{ accepted_by: "jo@example.com" }]);
    expect(await newWorkspacePage(jo.id)).toMatchObject({ alone: false });
  });
  it("is refused after a few from the same network, and while signing up is closed", async () => {
    for (let n = 0; n < 5; n++) await newWorkspace((await member(`n${n}@example.com`, "viewer", null)).id, { ...COMPANY, headers });
    const { id } = await member("jo@example.com", "viewer", null);
    await expect(newWorkspace(id, { ...COMPANY, headers })).rejects.toThrow("Several workspaces were made from your network today. Try again tomorrow, or write to support@example.com.");
    service({ BACKUP_DAYS: undefined });
    await expect(newWorkspace(id, { ...COMPANY, headers: from("5.6.7.8") })).rejects.toThrow("Signing up is not open yet.");
    expect(await count("workspaces")).toBe(5);
  });
});

describe("a new password", () => {
  const resetFor = async (email: string) => { askForPassword({ email, headers }, later); await answered(); return linkTo(email); };
  it("is asked for with the same answer whether there is an account, and only somebody with one gets a mail", async () => {
    await member("known@example.com");
    const asked = vi.spyOn(pool(), "query");
    expect(["Known@example.com", "new@example.com"].map(email => askForPassword({ email, headers }, later))).toEqual(["known@example.com", "new@example.com"]);
    expect([asked.mock.calls.length, box.letters.length, waiting.length]).toEqual([0, 0, 2]);
    await answered();
    expect(box.letters.map(letter => [letter.to, letter.headers.subject])).toEqual([[["known@example.com"], "Set a new password for FrondSight"]]);
    expect(await sql("select kind, extract(epoch from expires_at - created_at)::int / 60 as minutes from frondsight.mail_links")).toEqual([{ kind: "reset", minutes: 60 }]);
  });
  it("signs in, and ends every other session, connection and link", async () => {
    const jo = await member(), site = await makeSite("s1", { workspace_id: jo.workspace }), first = await resetFor("jo@example.com"), second = await resetFor("jo@example.com");
    await connection(jo, site.id);
    await askForAddress(jo.id, { email: "new@example.com", password: PASSWORD }, later); await answered();
    expect(await resetPage(first)).toEqual({ email: "jo@example.com" });
    expect(await newPassword({ token: first, password: "another long password", headers })).toEqual({ id: jo.id, session_epoch: jo.session_epoch + 1 });
    const [row] = await sql("select password_hash from frondsight.members");
    expect([await verifyPassword("another long password", row.password_hash), await verifyPassword(PASSWORD, row.password_hash)]).toEqual([true, false]);
    expect([await count("mail_links"), await count("oauth_grants")]).toEqual([0, 0]);
    for (const token of [first, second]) await expect(newPassword({ token, password: "a third long password", headers })).rejects.toThrow(DEAD.reset);
    expect(await confirmPage(linkTo("new@example.com"), jo.id)).toBeUndefined();
  });
  it("is still possible after one that was too short, and for one of two who press at the same moment", async () => {
    const jo = await member(), first = await resetFor("jo@example.com"), second = await resetFor("jo@example.com"), press = (token: string, password: string) => newPassword({ token, password, headers });
    await expect(press(first, "short")).rejects.toThrow("Use at least 10 characters");
    expect((await together(press(first, "the first of the three"), press(first, "the second of the three"), press(second, "with the other link"))).sort()).toEqual([DEAD.reset, DEAD.reset, "done"]);
    expect(await sql("select session_epoch from frondsight.members")).toEqual([{ session_epoch: jo.session_epoch + 1 }]);
  });
  it("cannot be set with a link that went to an address the account no longer has", async () => {
    const jo = await member(), token = await resetFor("jo@example.com");
    // On its way while the address changed, so nothing had voided it yet.
    await sql("update frondsight.members set email = 'new@example.com' where id = $1", [jo.id]);
    expect(await resetPage(token)).toBeUndefined();
    await expect(newPassword({ token, password: "another long password", headers })).rejects.toThrow(DEAD.reset);
  });
  it("can be set with the link of the operator, and not with one that is for something else", async () => {
    const jo = await member(), token = (await resetLink(" Jo@example.com "))!.split("https://stats.example.com/reset?token=")[1];
    for (const other of [await signupLink("new@example.com"), await askForAddress(jo.id, { email: "other@example.com", password: PASSWORD }, later).then(answered).then(() => linkTo("other@example.com"))]) await expect(newPassword({ token: other, password: PASSWORD, headers })).rejects.toThrow(DEAD.reset);
    expect(await newPassword({ token, password: "another long password", headers })).toMatchObject({ id: jo.id });
  });
  it("is refused to everybody alike while no mail can go out", () => {
    service({ SMTP_URL: undefined });
    expect(() => askForPassword({ email: "jo@example.com", headers }, later)).toThrow("We cannot send mail right now. Try again later, or write to support@example.com.");
  });
});

describe("another address", () => {
  const ask = async (id: string, email: string) => { const answer = await askForAddress(id, { email, password: PASSWORD }, later); await answered(); return answer; };
  it("is asked for with the password of today, never the one that is there already", async () => {
    const jo = await member();
    await expect(askForAddress(jo.id, { email: "new@example.com", password: "not my password" }, later)).rejects.toThrow("The current password is wrong.");
    await expect(askForAddress(jo.id, { email: " JO@example.com", password: PASSWORD }, later)).rejects.toThrow("This is your address already.");
    await expect(askForAddress(jo.id, { email: "new", password: PASSWORD }, later)).rejects.toThrow("Write a complete email address.");
    expect(waiting).toEqual([]);
  });
  it("gets the same answer with the same work when somebody else has it, who hears of it", async () => {
    const jo = await member(), sam = await member("sam@example.com"), before = await everything(), asked = vi.spyOn(pool(), "query"), work: number[] = [];
    for (const email of ["sam@example.com", "new@example.com"]) { asked.mockClear(); expect(await askForAddress(jo.id, { email, password: PASSWORD }, later)).toBe(email); work.push(asked.mock.calls.length); }
    expect([work[0], box.letters.length]).toEqual([work[1], 0]);
    await waiting.shift()!();
    expect(mailTo("sam@example.com").map(letter => letter.headers.subject)).toEqual(["This address already has a FrondSight account"]);
    expect(await everything()).toEqual(before);
    await answered();
    expect(mailTo("new@example.com").map(letter => letter.headers.subject)).toEqual(["Confirm your new address for FrondSight"]);
    expect(box.letters.every(letter => !/jo@/.test(letter.text + letter.html))).toBe(true);
    expect(sam.id).not.toBe(jo.id);
  });
  it("is confirmed only by whoever asked for it, and the page tells nobody else who that is", async () => {
    const jo = await member(), sam = await member("sam@example.com");
    await ask(jo.id, "new@example.com");
    const token = linkTo("new@example.com");
    expect([await confirmPage(token), await confirmPage(token, sam.id), await confirmPage(token, jo.id)]).toEqual([{ email: "new@example.com", step: "sign-in" }, { email: "new@example.com", step: "sign-out" }, { email: "new@example.com", step: "confirm" }]);
    const before = await everything();
    await expect(confirmAddress(sam.id, { token, headers }, later)).rejects.toThrow("Another account asked for this address. Sign in with that one, then open the link again.");
    expect(await everything()).toEqual(before);
    expect(await confirmAddress(jo.id, { token, headers }, later)).toEqual({ email: "new@example.com" });
    await expect(confirmAddress(jo.id, { token, headers }, later)).rejects.toThrow(DEAD.email);
  });
  it("counts everywhere the old one did, and the old one is told", async () => {
    const jo = await member(), other = await workspaceIn("active"), closed = await workspaceIn("closed"), strange = await workspaceIn("active");
    for (const workspace of [other, closed]) await insert("workspace_members", { workspace_id: workspace, member_id: jo.id, role: "viewer" });
    await makeSite("s1", { workspace_id: jo.workspace, alert_emails: ["sam@example.com", "jo@example.com"] });
    await makeSite("s2", { workspace_id: other, alert_emails: ["new@example.com", "jo@example.com"] });
    await makeSite("s3", { workspace_id: closed, alert_emails: ["jo@example.com"] });
    await makeSite("s4", { workspace_id: strange, alert_emails: ["jo@example.com"] });
    const admin = await makeMember("boss@example.com", "admin", other), invited = (workspace_id: string, email: string) => insert("invitations", { workspace_id, email, role: "admin", token_hash: `${workspace_id}${email}`, invited_by: admin.id, expires_at: inDays(7) });
    await insert("workspace_members", { workspace_id: strange, member_id: admin.id, role: "admin" });
    await invited(other, "new@example.com"); await invited(strange, "new@example.com");
    const forOther = await signupLink("new@example.com");
    await ask(jo.id, "another@example.com"); await ask(jo.id, "new@example.com"); askForPassword({ email: "jo@example.com", headers }, later); await answered();
    await confirmAddress(jo.id, { token: linkTo("new@example.com"), headers }, later);
    expect(await sql("select id, alert_emails from frondsight.sites order by id")).toEqual([{ id: "s1", alert_emails: ["sam@example.com", "new@example.com"] }, { id: "s2", alert_emails: ["new@example.com"] }, { id: "s3", alert_emails: ["new@example.com"] }, { id: "s4", alert_emails: ["jo@example.com"] }]);
    // The running process has read the site before.
    expect((await siteById("s1"))!.alert_emails).toEqual(["sam@example.com", "new@example.com"]);
    expect(await count("mail_links", "member_id is not null")).toBe(0);
    // Inside already, so only the invitation to the other workspace is left.
    expect((await accountPage(jo.id)).invitations.map(asked => asked.by)).toEqual(["boss@example.com"]);
    expect(await count("invitations")).toBe(1);
    expect(await welcomePage(forOther)).toMatchObject({ taken: true });
    expect(box.letters.at(-1)!.headers.subject).not.toBe("The address of your FrondSight account has changed");
    await answered();
    expect(box.letters.at(-1)).toMatchObject({ to: ["jo@example.com"], headers: { subject: "The address of your FrondSight account has changed" } });
    expect(await sql("select email from frondsight.members where id = $1", [jo.id])).toEqual([{ email: "new@example.com" }]);
  });
  it("goes to one of two who asked for the same one, and to nobody who made an account with it meanwhile", async () => {
    const jo = await member(), sam = await member("sam@example.com"), confirm = (id: string, token: string) => confirmAddress(id, { token, headers }, later);
    await ask(jo.id, "new@example.com"); const forJo = linkTo("new@example.com");
    await ask(sam.id, "new@example.com"); const forSam = linkTo("new@example.com");
    const answers = await together(confirm(jo.id, forJo), confirm(sam.id, forSam), confirm(jo.id, forJo));
    expect(answers.filter(answer => answer === "done")).toHaveLength(1);
    expect(answers.filter(answer => answer !== "done").every(answer => answer === DEAD.email || answer.startsWith("There is another account with new@example.com already"))).toBe(true);
    expect(await count("members", "email = 'new@example.com'")).toBe(1);
    expect([await confirmPage(forJo, jo.id), await confirmPage(forSam, sam.id)]).toEqual([undefined, undefined]);
    const lena = await member("lena@example.com");
    await ask(lena.id, "third@example.com"); await member("third@example.com");
    const before = await everything();
    await expect(confirm(lena.id, linkTo("third@example.com"))).rejects.toThrow("There is another account with third@example.com already, so your address stays as it is. Sign in with that one, or delete it first.");
    expect(await everything()).toEqual(before);
  });
  it("keeps the invitation that waits for it when the old one is taken out of the workspace just then", async () => {
    const boss = await makeMember("boss@example.com"), jo = await member("jo@example.com", "viewer", boss.workspace);
    await insert("invitations", { workspace_id: boss.workspace, email: "new@example.com", role: "viewer", token_hash: "a", invited_by: boss.id, expires_at: inDays(7) });
    await ask(jo.id, "new@example.com");
    expect(await whileItWaits(() => confirmAddress(jo.id, { token: linkTo("new@example.com"), headers }, later), `frondsight.workspaces where id = '${boss.workspace}'`, `delete from frondsight.workspace_members where member_id = '${jo.id}'`)).toBe("done");
    expect((await accountPage(jo.id)).invitations).toHaveLength(1);
  });
  it("cannot be used to write to one stranger after the other, or to one again and again", async () => {
    const jo = await member(), sam = await member("sam@example.com");
    for (let n = 0; n < 5; n++) await askForAddress(jo.id, { email: `n${n}@example.com`, password: PASSWORD }, later);
    await expect(askForAddress(jo.id, { email: "n6@example.com", password: PASSWORD }, later)).rejects.toThrow("You asked for several addresses today. Try again tomorrow, or write to support@example.com.");
    for (let n = 0; n < 5; n++) askToSignUp({ email: "new@example.com", headers }, later);
    await expect(askForAddress(sam.id, { email: "new@example.com", password: PASSWORD }, later)).rejects.toThrow("Several mails to new@example.com were asked for today. Look in the spam folder, try again tomorrow, or write to support@example.com.");
  });
});

describe("the account page", () => {
  it("shows what somebody is in, what comes to them, and nothing of anybody else", async () => {
    const jo = await member(), other = await workspaceIn("ended", { name: "Second" }), sam = await member("sam@example.com", "admin", other);
    await insert("workspace_members", { workspace_id: other, member_id: jo.id, role: "admin" });
    const gone = await workspaceIn("closed"); await insert("workspace_members", { workspace_id: gone, member_id: jo.id, role: "admin" });
    await makeSite("s1", { workspace_id: jo.workspace, name: "Shop", alert_emails: ["jo@example.com"] }); await makeSite("s2", { workspace_id: other, name: "Blog", alert_emails: ["sam@example.com"] });
    await makeSite("s3", { workspace_id: jo.workspace, name: "Old", alert_emails: ["jo@example.com"], closed_at: inDays(-1) });
    await connection(jo, "s1", "Mine"); await connection({ ...jo, workspace: other }, null, "All of it"); await connection(sam, "s2", "Not mine");
    // One that was never finished and one that has run out can read nothing.
    await connection(jo, "s1", "Never finished"); await connection(jo, "s1", "Run out");
    await sql("update frondsight.oauth_grants set turn = 0 where client_id = 'Never finished'"); await sql("update frondsight.oauth_grants set refresh_expires_at = now() where client_id = 'Run out'");
    const page = await accountPage(jo.id);
    expect(page).toMatchObject({ email: "jo@example.com", workspaces: [{ id: jo.workspace, role: "admin", only_admin: true }, { id: other, name: "Second", role: "admin", only_admin: false }], invitations: [], messages: [{ site_id: "s1", site: "Shop", workspace: "Acme" }], alone: null });
    expect(page.apps.map(app => [app.name, app.site, app.workspace]).sort()).toEqual([["All of it", null, "Second"], ["Mine", "Shop", "Acme"]]);
  });
  it("tells somebody who is in no workspace any more when the account goes", async () => {
    const jo = await member("jo@example.com", "viewer", null);
    expect((await accountPage(jo.id)).alone).toEqual({ until: null });
    await sql("update frondsight.members set alone_since = now() - interval '10 days'");
    expect(((await accountPage(jo.id)).alone!.until!.getTime() - Date.now()) / 86_400_000).toBeCloseTo(80, 2);
    // A workspace that somebody deleted is none, also as long as the operator could still bring it back.
    const sam = await member("sam@example.com", "admin", await workspaceIn("closed"));
    expect([(await accountPage(sam.id)).alone, (await newWorkspacePage(sam.id)).alone]).toEqual([{ until: null }, true]);
  });
  it("takes somebody off the messages of a site they are in, and of no other", async () => {
    const jo = await member(), other = await workspaceIn("active");
    await makeSite("s1", { workspace_id: jo.workspace, alert_emails: ["jo@example.com", "sam@example.com"] }); await makeSite("s2", { workspace_id: other, alert_emails: ["jo@example.com"] });
    for (const site of ["s1", "s1", "s2", "nowhere", undefined, { a: 1 }]) await stopMessages(jo.id, site);
    expect([(await siteById("s1"))!.alert_emails, (await siteById("s2"))!.alert_emails]).toEqual([["sam@example.com"], ["jo@example.com"]]);
  });
  it("stops the messages to the address that counts, also when it becomes another one at that moment", async () => {
    const jo = await member(); await makeSite("s1", { workspace_id: jo.workspace, alert_emails: ["boss@example.com", "jo@example.com"] });
    // Another tab has just confirmed the new address, and holds what it changes.
    expect(await whileItWaits(() => stopMessages(jo.id, "s1"), `frondsight.members m, frondsight.sites s where m.id = '${jo.id}' and s.id = 's1'`, `update frondsight.members set email = 'new@example.com' where id = '${jo.id}'; update frondsight.sites set alert_emails = array_replace(alert_emails, 'jo@example.com', 'new@example.com')`)).toBe("done");
    expect((await sql("select alert_emails from frondsight.sites"))[0].alert_emails).toEqual(["boss@example.com"]);
  });
});

describe("deleting an account", () => {
  it("takes the password, and is refused as long as a workspace would lose its only admin", async () => {
    const jo = await member(), second = await workspaceIn("active", { name: "Second" }), third = await workspaceIn("suspended", { name: "Third" }), closed = await workspaceIn("closed", { name: "Closed" });
    for (const workspace of [second, third, closed]) await insert("workspace_members", { workspace_id: workspace, member_id: jo.id, role: "admin" });
    await makeMember("sam@example.com", "admin", jo.workspace); await makeMember("lena@example.com", "viewer", second);
    const before = await everything();
    await expect(deleteAccount(jo.id, "not my password")).rejects.toThrow("The current password is wrong.");
    await expect(deleteAccount(jo.id, PASSWORD)).rejects.toThrow("You are the only admin of “Second” and “Third”. Make somebody else an admin there, or delete the workspace first.");
    expect(await everything()).toEqual(before);
    await sql("update frondsight.workspace_members set role = 'admin' where workspace_id = $1", [second]); await makeMember("lena@example.com", "admin", third);
    await deleteAccount(jo.id, PASSWORD);
    expect(await count("members", "email = 'jo@example.com'")).toBe(0);
  });
  it("leaves the address nowhere but in the agreement, and says what a backup must not bring back", async () => {
    const { member: { id }, workspace } = await signUp({ token: await signupLink("jo@example.com"), password: PASSWORD, ...COMPANY, headers }), jo = { id, workspace };
    const sam = await makeMember("sam@example.com", "admin", workspace), elsewhere = await makeMember("lena@example.com"), site = await makeSite("s1", { workspace_id: workspace, alert_emails: ["jo@example.com", "sam@example.com"] });
    await connection(jo, "s1");
    const key = await insert("api_keys", { site_id: site.id, name: "Server", kind: "write", hash: "k", prefix: "fs_live_abc", created_by: id });
    await insert("invitations", { workspace_id: elsewhere.workspace, email: "jo@example.com", role: "viewer", token_hash: "a", invited_by: elsewhere.id, expires_at: inDays(7) }); await insert("invitations", { workspace_id: workspace, email: "new@example.com", role: "viewer", token_hash: "b", invited_by: id, expires_at: inDays(7) });
    await askForAddress(id, { email: "next@example.com", password: PASSWORD }, later); await answered(); await insert("mail_links", { kind: "signup", email: "jo@example.com", token_hash: "c", expires_at: inDays(1) });
    await deleteAccount(id, PASSWORD);
    const left = await everything();
    expect(Object.entries(left).filter(([, rows]) => rows.some(row => row.includes("jo@example.com"))).map(([table]) => table)).toEqual(["agreements"]);
    expect(await sql("select kind, id from frondsight.removed")).toEqual([{ kind: "member", id }]);
    expect([left.mail_links, left.invitations, left.oauth_grants]).toEqual([[], [], []]);
    expect((await siteById("s1"))!.alert_emails).toEqual(["sam@example.com"]);
    // Whoever goes knows the key, so it ends. The admins read which one it was.
    expect([await sql("select id from frondsight.api_keys"), key.id]).toEqual([[], expect.any(String)]);
    expect((await workspacesFor(sam.id)).map(place => place.id)).toEqual([workspace]);
    await expect(accountPage(id)).rejects.toThrow("Sign in again.");
  });
  it("lets one of the last two admins go when both press at the same moment", async () => {
    const jo = await member(), sam = await member("sam@example.com", "admin", jo.workspace);
    expect((await together(deleteAccount(jo.id, PASSWORD), deleteAccount(sam.id, PASSWORD))).sort()).toEqual(["You are the only admin of “Acme”. Make somebody else an admin there, or delete the workspace first.", "done"]);
    expect(await count("workspace_members", "role = 'admin'")).toBe(1);
  });
  it("makes everything wait that the same person does in another tab, which then says to sign in again", async () => {
    const token = "x".repeat(43), tabs: ((id: string, invitation: string) => Promise<unknown>)[] = [
      id => newWorkspace(id, { ...COMPANY, headers }), (id, invitation) => accept(id, { id: invitation }), id => accept(id, { token }),
      id => confirmAddress(id, { token: linkTo("new@example.com"), headers }, later), id => deleteAccount(id, PASSWORD),
    ];
    for (const press of tabs) {
      await reset();
      const boss = await makeMember("boss@example.com"), jo = await member("jo@example.com", "viewer", null), asked = await insert("invitations", { workspace_id: boss.workspace, email: "jo@example.com", role: "admin", token_hash: sha256(token), invited_by: boss.id, expires_at: inDays(7) });
      await askForAddress(jo.id, { email: "new@example.com", password: PASSWORD }, later); await answered();
      expect(await whileItWaits(() => press(jo.id, asked.id), `frondsight.members where id = '${jo.id}'`, `delete from frondsight.members where id = '${jo.id}'`)).toBe("Sign in again.");
      expect([await count("members"), await count("workspaces"), await count("workspace_members")]).toEqual([1, 1, 1]);
    }
  });
  it("never leaves a workspace behind that was made in another tab", async () => {
    const jo = await member("jo@example.com", "viewer", null), answers = await together(newWorkspace(jo.id, { ...COMPANY, headers }), deleteAccount(jo.id, PASSWORD));
    expect([["done", "You are the only admin of “Acme AB”. Make somebody else an admin there, or delete the workspace first."], ["Sign in again.", "done"]]).toContainEqual(answers);
    expect(await count("workspaces", "not exists (select 1 from frondsight.workspace_members p where p.workspace_id = workspaces.id)")).toBe(0);
  });
});

describe("the mails, as they arrive", () => {
  /** Every address a mail program would open, from the text and from the HTML part. */
  const links = (letter: Letter) => [[...letter.text.matchAll(/(https?:\/\/[^\s)]+)/g)], [...letter.html.matchAll(/href="([^"]*)"/g)]].map(found => found.map(match => match[1].replaceAll("&amp;", "&").replace(/token=[\w-]{43}$/, "token=...")).sort());
  it("say at once what they are and what to do, and end with why they came", async () => {
    const jo = await member();
    askToSignUp({ email: "new@example.com", headers }, later); askToSignUp({ email: "jo@example.com", headers }, later); askForPassword({ email: "jo@example.com", headers }, later); await answered();
    await member("sam@example.com"); await askForAddress(jo.id, { email: "sam@example.com", password: PASSWORD }, later); await askForAddress(jo.id, { email: "next@example.com", password: PASSWORD }, later); await answered();
    await confirmAddress(jo.id, { token: linkTo("next@example.com"), headers }, later); await answered();
    const home = "https://stats.example.com";
    const wanted: [to: string, subject: string, begins: string, links: string[], ends: string][] = [
      ["new@example.com", "Finish signing up for FrondSight", "Choose a password and name your company, and your workspace is ready.", [`${home}/welcome?token=...`], "If it was not you, do nothing: without the link nothing is set up, and the address is deleted after a day."],
      ["jo@example.com", "You already have a FrondSight account", "Somebody, most likely you, wanted to sign up with this address. It has an account already, so nothing was changed.", [`${home}/forgot`, `${home}/login`, `${home}/login?next=%2Fworkspace%2Fnew`], "If it was not you, you do not have to do anything."],
      ["jo@example.com", "Set a new password for FrondSight", "Somebody, most likely you, asked for a new password for this address.", [`${home}/reset?token=...`], "If it was not you, do nothing: your password stays as it is."],
      ["sam@example.com", "This address already has a FrondSight account", "Somebody, most likely you, wanted to move another account to this address.", [`${home}/login?next=%2Faccount`], "If it was not you, you do not have to do anything."],
      ["next@example.com", "Confirm your new address for FrondSight", "Somebody, most likely you, wants to use this address for their FrondSight account from now on.", [`${home}/confirm?token=...`], "If it was not you, do nothing: without the link nothing changes, and the address is deleted after a day."],
      ["jo@example.com", "The address of your FrondSight account has changed", "You sign in with next@example.com from now on. This address no longer opens your account.", [], "You get this because this was the address of your account until now."],
    ];
    expect(box.letters).toHaveLength(wanted.length);
    for (const [n, [to, subject, begins, leads, ends]] of wanted.entries()) {
      const letter = box.letters[n], [body, foot] = letter.text.split("\n--\n");
      expect([letter.to, letter.headers.to, letter.headers.subject, letter.headers["reply-to"]]).toEqual([[to], to, subject, "support@example.com"]);
      expect(body.startsWith(begins)).toBe(true);
      expect(foot).toMatch(/^You get this because /); expect(foot).toContain(ends);
      expect(foot.trimEnd().endsWith("Acme AB, Example Street 1, 111 22 Stockholm, Sweden\nPrivacy: https://stats.example.com/privacy")).toBe(true);
      const all = [...leads, `${home}/privacy`].sort(); expect(links(letter)).toEqual([all, all]);
      for (const part of [begins, ends]) expect(letter.html).toContain(part);
    }
    expect(box.letters.at(-1)!.text).toContain("If it was not you who changed it, write to support@example.com at once.");
  });
  it("show an address that somebody chose as nothing but text", () => {
    const odd = "www.evil.com/a\u202eb@xn--example.com", { text, html } = renderEmail(changedMail(odd));
    for (const part of [text, html]) expect(part).not.toMatch(/www\.e|evil\.com|com\/a|\u202e/);
    expect(text.replaceAll("\u200c", "")).toContain("You sign in with www.evil.com/ab@xn--example.com from now on.");
    // An ordinary one can be copied.
    expect(renderEmail(changedMail("jo.smith+work@bücher.example")).text).toContain("You sign in with jo.smith+work@bücher.example from now on.");
  });
});

describe("what can go wrong around it", () => {
  it("is all or nothing, wherever in the middle the database goes away", async () => {
    const breaks: number[] = [], survives = async (work: () => Promise<unknown>) => { breaks.push(await wherever(work)); };
    const token = await signupLink("jo@example.com");
    await survives(() => signUp({ token, password: PASSWORD, ...COMPANY, headers }));
    const [{ id }] = await sql("select id from frondsight.members"), [{ id: workspace }] = await sql("select id from frondsight.workspaces");
    await makeSite("s1", { workspace_id: workspace, alert_emails: ["jo@example.com"] }); await makeMember("sam@example.com", "admin", workspace);
    askForPassword({ email: "jo@example.com", headers }, later); await answered();
    await survives(() => newPassword({ token: linkTo("jo@example.com"), password: PASSWORD, headers }));
    await askForAddress(id, { email: "new@example.com", password: PASSWORD }, later); await answered();
    await survives(() => confirmAddress(id, { token: linkTo("new@example.com"), headers }, later));
    await survives(() => newWorkspace(id, { ...COMPANY, headers })); await sql("update frondsight.workspaces set closed_at = now() where id <> $1", [workspace]);
    await survives(() => deleteAccount(id, PASSWORD));
    // Each of them has several statements that could have been the last one.
    expect(breaks.every(n => n > 5)).toBe(true);
    expect([await count("members"), (await siteById("s1"))!.alert_emails]).toEqual([1, []]);
    // Whoever goes hands over what they made in each workspace. That is some fifty statements, and every try hashes the password again.
  }, 120_000);
  it("writes to the very address that it looks up, without the signs in it that nobody sees", async () => {
    const workspace = await workspaceIn("active"), boss = await member("boss@example.com", "admin", workspace), jo = await member();
    // The database leaves the zero byte out and finds Jo. The mail server might not read on after it, and the link for Jo's account would be with somebody else.
    for (const email of ["jo@example.co\0m", "\u202aJo\u200b@exam\u00adple.com\u202c "]) {
      expect([askToSignUp({ email, headers }, later), askForPassword({ email, headers }, later), (await invite(boss.id, workspace, { email, role: "viewer", sites: null })).email]).toEqual(["jo@example.com", "jo@example.com", "jo@example.com"]);
      await expect(askForAddress(jo.id, { email, password: PASSWORD }, later)).rejects.toThrow("This is your address already.");
    }
    expect(await askForAddress(jo.id, { email: "next@example.co\0m", password: PASSWORD }, later)).toBe("next@example.com");
    await answered();
    expect(box.letters.map(letter => [letter.to, letter.headers.to]).sort()).toEqual([...Array(6).fill([["jo@example.com"], "jo@example.com"]), [["next@example.com"], "next@example.com"]]);
    // A gap that somebody could see is a mistake to look at, and nothing to guess about.
    for (const email of ["jo@example.com\nx", "jo@example.co m", "jo\t@example.com"]) expect(() => askToSignUp({ email, headers }, later)).toThrow("Write a complete email address.");
  });
  it("never breaks what runs after the answer, and keeps the address out of the log", async () => {
    const said = ["warn", "error", "log"].map(way => vi.spyOn(console, way as "warn").mockImplementation(() => {}));
    askToSignUp({ email: "new@example.com", headers }, later); askForPassword({ email: "new@example.com", headers }, later);
    vi.spyOn(pool(), "query").mockImplementation(() => Promise.reject(new Error("Connection terminated unexpectedly")));
    await answered();
    vi.mocked(pool().query).mockRestore();
    expect(said.flatMap(spy => spy.mock.calls).flat().join("\n")).toMatch(/Connection terminated/);
    expect(said.flatMap(spy => spy.mock.calls).flat().join("\n")).not.toMatch(/new@/);
    expect(box.letters).toEqual([]);
  });
  it("is not there at all on an install for one team", async () => {
    const jo = await member(), token = await signupLink("new@example.com"), reset = (await resetLink("jo@example.com"))!.slice(-43);
    service({ HOSTED: undefined });
    const before = await everything(), given = { token, password: PASSWORD, ...COMPANY, headers };
    for (const refused of [
      () => askToSignUp({ email: "new@example.com", headers }, later), () => signUp(given), () => newWorkspacePage(jo.id), () => newWorkspace(jo.id, { ...COMPANY, headers }), () => askForPassword({ email: "jo@example.com", headers }, later), () => newPassword({ ...given, token: reset }),
      () => askForAddress(jo.id, { email: "next@example.com", password: PASSWORD }, later), () => confirmAddress(jo.id, { token, headers }, later), () => accountPage(jo.id), () => stopMessages(jo.id, "s1"), () => deleteAccount(jo.id, PASSWORD),
    ]) await expect((async () => refused())()).rejects.toThrow(NOT_OFFERED);
    expect([await welcomePage(token), await resetPage(reset), await confirmPage(token, jo.id), await resetLink("jo@example.com")]).toEqual([undefined, undefined, undefined, undefined]);
    expect([await everything(), waiting]).toEqual([before, []]);
  });
  it("loads in plain Node, where the scripts and the background work run", async () => {
    const files = [...readdirSync("lib/accounts").map(name => `accounts/${name}`), "alerts/notify.ts"];
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", `for (const file of ${JSON.stringify(files)}) await import(new URL("lib/" + file, "file://${process.cwd()}/").href); console.log("loaded")`], { env: { ...process.env, NODE_OPTIONS: "" } });
    expect(stdout.trim()).toBe("loaded");
    expect(files.length).toBeGreaterThan(7);
  });
});
