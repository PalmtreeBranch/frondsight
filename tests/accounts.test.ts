import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { from, hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { openMailbox, type Letter, type Mailbox } from "./mailbox.ts";
import { accountPage, deleteAccount, stopMessages } from "../lib/accounts/account.ts";
import { askForAddress, confirmAddress, confirmPage } from "../lib/accounts/address.ts";
import { DEAD, resetLink } from "../lib/accounts/links.ts";
import { askForPassword, newPassword, resetPage } from "../lib/accounts/password.ts";
import { askToSignUp, beginsWith, newWorkspace, newWorkspacePage, signUp, welcomePage } from "../lib/accounts/signup.ts";
import { workspacesFor } from "../lib/auth/rights.ts";
import { pool } from "../lib/core/db.ts";
import { hashPassword, sha256, verifyPassword } from "../lib/core/secret.ts";
import { siteById } from "../lib/core/sites.ts";
import { standing } from "../lib/workspace/standing.ts";

let box: Mailbox, off = () => {};
const waiting: (() => Promise<void>)[] = [];
/** What Next does with the work of `after`: it runs once the answer is out. */
const later = (work: () => Promise<void>) => { waiting.push(work); }, answered = async () => { for (const work of waiting.splice(0)) await work(); };
const service = (over: Record<string, string | undefined> = {}) => { off(); off = hostedOn({ SMTP_URL: box.url, ...over }); };
beforeAll(async () => { box = await openMailbox(); });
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
const member = async (email = "jo@example.com", ...place: [role?: "admin" | "viewer", workspace?: string | null]) => { const made = await makeMember(email, ...place); await sql("update frondsight.members set password_hash = $2 where id = $1", [made.id, await hashPassword(PASSWORD)]); return made; };
const count = async (table: string, where = "true", values: unknown[] = []) => (await sql<{ n: number }>(`select count(*) as n from frondsight.${table} where ${where}`, values))[0].n;
/** Every row that one of these actions could change. */
const everything = async () => Object.fromEntries(await Promise.all(["members", "workspaces", "workspace_members", "invitations", "mail_links", "trials", "agreements", "removed", "sites", "api_keys", "oauth_grants"].map(async table => [table, (await sql(`select t.*::text as row from frondsight.${table} t order by 1`)).map(row => row.row)])));
/** The answers of several at the same moment, as text. */
const together = async (...calls: Promise<unknown>[]) => (await Promise.allSettled(calls)).map(result => (result.status === "fulfilled" ? "done" : (result.reason as Error).message));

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
      expect(() => askForPassword({ email, headers: from("10.0.1.1") }, later)).toThrow(/Several mails to/);
    }
  });
  it("takes a few from one address in a minute", () => {
    for (let n = 0; n < 10; n++) askToSignUp({ email: `n${n}@example.com`, headers }, later);
    expect(() => askToSignUp({ email: "new@example.com", headers }, later)).toThrow("Too many tries. Wait a minute and try again.");
    expect(askToSignUp({ email: "new@example.com", headers: from("5.6.7.8") }, later)).toBe("new@example.com");
  });
  it("is closed as long as a setting is missing, and says so without the details", () => {
    service({ OPERATOR_LAW: undefined });
    expect(() => askToSignUp({ email: "new@example.com", headers }, later)).toThrow(/^Signing up is not open yet\. Try again later, or write to support@example\.com\.$/);
    expect(waiting).toEqual([]);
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
      [{ password: "short" }, "Use at least 10 characters for the password."], [{ password: undefined }, "Use at least 10 characters for the password."], [{ company: " " }, "Write the name of your company."], [{ country: undefined }, "Choose the country of your company."],
      [{ accepts: false }, "Tick the box to accept the terms and the data processing agreement."], [{ accepts: "on" }, "Tick the box to accept the terms and the data processing agreement."],
    ] as const) await expect(signUp({ ...right, ...wrong })).rejects.toThrow(sentence);
    expect(await count("members")).toBe(0);
    await signUp(right);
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
  it("counts whoever presses again and again", async () => {
    for (let n = 0; n < 40; n++) await expect(signUp({ token: "x".repeat(43), password: PASSWORD, headers })).rejects.toThrow(DEAD.signup);
    await expect(signUp({ token: "x".repeat(43), password: PASSWORD, headers })).rejects.toThrow("Too many tries.");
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
    await sql("update frondsight.members set password_hash = $1", [await hashPassword(PASSWORD)]);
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
