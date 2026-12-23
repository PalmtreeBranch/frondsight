import { createServer, type AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { from, hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { openMailbox, type Mailbox } from "./mailbox.ts";
import { everything, inBetween, together, wherever, whileItWaits } from "./races.ts";
import * as account from "../lib/accounts/account.ts";
import { askForAddress, confirmAddress } from "../lib/accounts/address.ts";
import { accept, decline, invitationsFor, invite as inviteTo, inviteAgain, join, joinPage, openInvitations, withdraw } from "../lib/accounts/invitations.ts";
import { DEAD } from "../lib/accounts/links.ts";
import { changePlace, leave as leaveNow, peopleOf, removePerson, rename, wayIn } from "../lib/accounts/people.ts";
import { askToSignUp, newWorkspacePage, signUp, welcomePage } from "../lib/accounts/signup.ts";
import { chosenReaders, notify, nowhere, readers } from "../lib/alerts/notify.ts";
import { setStop, stopLink, stopOf } from "../lib/alerts/stops.ts";
import { workspacesFor, type Role } from "../lib/auth/rights.ts";
import { pool, tx } from "../lib/core/db.ts";
import { encrypt, hashPassword, sha256, verifyPassword } from "../lib/core/secret.ts";
import { siteById } from "../lib/core/sites.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { homeWorkspace, NOT_OFFERED } from "../lib/workspace/workspaces.ts";

let box: Mailbox, off = () => {}, hashed = "";
const waiting: (() => Promise<void>)[] = [], later = (work: () => Promise<void>) => { waiting.push(work); }, answered = async () => { for (const work of waiting.splice(0)) await work(); };
const service = (over: Record<string, string | undefined> = {}) => { off(); off = hostedOn({ SMTP_URL: box.url, ...over }); };
beforeAll(async () => { box = await openMailbox(); hashed = await hashPassword(PASSWORD); });
beforeEach(async () => { service(); await reset(); box.letters.length = 0; box.refuse = () => false; waiting.length = 0; });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
afterAll(async () => { off(); await box.close(); await stop(); });

const headers = from(), PASSWORD = "correct horse battery", COMPANY = { company: "Acme AB", country: "Sweden", accepts: true };
const GONE = "This workspace no longer exists.", ADMINS = "Only an admin can do this. Ask boss@example.com.", STRANGE = "00000000-0000-4000-8000-000000000000", OWNS = "boss@example.com owns Acme and is the only one who can hand it over. If they are gone, write to support@example.com.";
/** For every site and with nothing that goes on, because sites and keys have their tests in roles.test.ts. */
const invite = (by: string, where: string, given: { email: string; role: Role }) => inviteTo(by, where, { ...given, sites: null }), changeRole = (by: string, where: string, id: string, role: Role) => changePlace(by, where, id, { role, sites: null });
const { accountPage } = account, leave = (me: string, where: string) => leaveNow(me, where, later), deleteAccount = (me: string, password: string) => account.deleteAccount(me, password, later);
/** The newest link that went to an address. */
const linkTo = (address: string) => /[?&]token=([\w-]{43})(?![\w-])/.exec(box.letters.filter(letter => letter.to.includes(address)).at(-1)?.text ?? "")?.[1] ?? "";
/** A workspace with its admin, who can type their password. */
const team = async (state: Parameters<typeof workspaceIn>[0] = "active", name = "Acme", email = "boss@example.com") => { const workspace = await workspaceIn(state, { name }); return { workspace, boss: await person(email, "admin", workspace) }; };
const person = async (email: string, role: Role = "viewer", workspace: string | null = null) => { const made = await makeMember(email, role, workspace); await sql("update frondsight.members set password_hash = $2 where id = $1", [made.id, hashed]); return made; };
const asked = async (boss: { id: string }, workspace: string, email = "new@example.com", role: Role = "viewer") => { await invite(boss.id, workspace, { email, role }); return linkTo(email); };
/** An app that somebody connected, for one site or for all of the workspace. */
const connection = async (who: { id: string }, workspace: string, site: string | null = null) => { await sql("insert into frondsight.oauth_clients (id, name, redirect_uris) values ('app', 'Some app', array['https://app.example.com/back']) on conflict do nothing"); return insert("oauth_grants", { client_id: "app", member_id: who.id, workspace_id: workspace, site_id: site, redirect_uri: "https://app.example.com/back", turn: 1, refresh_expires_at: inDays(30) }); };
const roles = async (workspace: string) => Object.fromEntries((await peopleOf(workspace)).map(({ email, role }) => [email.split("@")[0], role]));

describe("an invitation", () => {
  it("goes to the address and to nobody else, and what comes back does not hold the link", async () => {
    const { workspace, boss } = await team("active", "Acme Nordic");
    expect(await invite(boss.id, workspace, { email: " New@Example.com ", role: "admin" })).toEqual({ email: "new@example.com", role: "admin" });
    const token = linkTo("new@example.com"), [open, ...more] = await openInvitations(workspace);
    expect(box.letters.map(letter => letter.to)).toEqual([["new@example.com"]]);
    expect([open, more]).toMatchObject([{ email: "new@example.com", role: "admin", by: "boss@example.com" }, []]);
    expect((open.expires_at.getTime() - open.created_at.getTime()) / 86_400_000).toBeCloseTo(7, 5);
    expect(await sql("select token_hash, invited_by from frondsight.invitations")).toEqual([{ token_hash: sha256(token), invited_by: boss.id }]);
    expect(JSON.stringify(open)).not.toContain(token); expect(JSON.stringify(open)).not.toContain(sha256(token));
  });
  it("says who invites into what and what to do, and what a customer typed in it is nothing but text", async () => {
    const { workspace, boss } = await team("active", `Pay” now, "Acme" <b>AB</b> evil.example 0800 123.456 ❤️`), shown = "Pay' now, 'Acme' <b>AB</b> evil.example 0800 123.456 ❤️";
    await asked(boss, workspace, "new@example.com", "admin"); await asked(boss, workspace, "sam@example.com", "viewer");
    const [admin, viewer] = box.letters, seen = (text: string) => text.replaceAll("\u200c", ""), [body, foot] = seen(admin.text).split("\n--\n");
    expect([admin.headers.subject, admin.headers.from, admin.headers["reply-to"]]).toEqual(["You are invited to a workspace on FrondSight", "FrondSight <stats@example.com>", "support@example.com"]);
    // The quotation marks around the name are the only ones, so the name cannot go on as a sentence of ours.
    expect(body.startsWith(`boss@example.com invites you to every site of “${shown}” on FrondSight, which shows how people use a website or an app.`)).toBe(true);
    expect(body).toContain("- The link works once, for 7 days, and only for this address."); expect(body).toContain("- If you did not expect this, do nothing. You are not in until you accept.");
    expect(foot).toContain("You get this because boss@example.com gave us your address to invite you. It is deleted at once when you decline, and after 7 days without an answer.");
    expect([admin, viewer].map(letter => /- (As an? .+)/.exec(letter.text)![1])).toEqual(["As an admin you see every report of them and change everything, with people, keys, the plan and the data.", "As a viewer you see every report of them and change nothing."]);
    for (const { text, html } of [admin, viewer]) {
      expect(html).toContain("&lt;b&gt;"); expect(html).not.toContain("<b>");
      // No mail program finds an address or a number in it. The only links are ours.
      expect(text + html).not.toMatch(/evil\.example|123\.456/);
      expect([...text.matchAll(/https?:\/\/[^\s)]+/g), ...html.matchAll(/(?<=href=")[^"]*/g)].map(link => link[0].replace(/[\w-]{43}$/, "...")).sort()).toEqual(["https://stats.example.com/join?token=...", "https://stats.example.com/join?token=...", "https://stats.example.com/privacy", "https://stats.example.com/privacy"]);
    }
  });
  it("looks the same to the admin whether there is an account or not, with the same mail and the same work", async () => {
    const { workspace, boss } = await team(), work = vi.spyOn(pool(), "query"), seen: unknown[] = [];
    await person("known@example.com", "admin", await workspaceIn("active"));
    for (const email of ["known@example.com", "new@example.com"]) {
      work.mockClear(); const { role } = await invite(boss.id, workspace, { email, role: "viewer" }), letter = box.letters.at(-1)!;
      seen.push([role, work.mock.calls.length, letter.headers.subject, letter.text.replace(/token=\S+/, ""), letter.html.replace(/token=[\w-]+/, "")]);
    }
    expect(seen[0]).toEqual(seen[1]);
    expect((await openInvitations(workspace)).map(({ email, role, by }) => ({ email, role, by }))).toEqual([{ email: "known@example.com", role: "viewer", by: "boss@example.com" }, { email: "new@example.com", role: "viewer", by: "boss@example.com" }]);
  });
  it("lets somebody new set a password, and takes the workspace and the role from what was stored", async () => {
    const { workspace, boss } = await team("trial", "Acme Nordic"), token = await asked(boss, workspace, "new@example.com", "admin");
    for (let n = 0; n < 45; n++) expect(await joinPage(token)).toMatchObject({ email: "new@example.com", workspace: "Acme Nordic", role: "admin", by: "boss@example.com", step: "password" });
    await expect(join({ token, password: "short", headers })).rejects.toThrow("Use at least 10 characters");
    const { member, workspace: into } = await join({ token, password: PASSWORD, headers }), [row] = await sql("select email, password_hash, session_epoch from frondsight.members where id = $1", [member.id]);
    expect([into, row.email, row.session_epoch, await verifyPassword(PASSWORD, row.password_hash)]).toEqual([workspace, "new@example.com", member.session_epoch, true]);
    expect(await roles(workspace)).toEqual({ boss: "admin", new: "admin" });
    expect(await openInvitations(workspace)).toEqual([]);
    // Their own trial is still there.
    expect(await newWorkspacePage(member.id)).toMatchObject({ begins: "trial", alone: false });
    expect(await joinPage(token)).toBeUndefined();
    await expect(join({ token, password: PASSWORD, headers })).rejects.toThrow(DEAD.invitation);
  });
  it("never signs in to an account that is there, and never changes its password", async () => {
    const { workspace, boss } = await team(), sam = await person("sam@example.com"), lena = await person("lena@example.com"), token = await asked(boss, workspace, "sam@example.com");
    expect((await joinPage(token))!.step).toBe("sign-in");
    const before = await everything();
    await expect(join({ token, password: "a password of mine", headers })).rejects.toThrow("There is an account for sam@example.com already. Sign in with its password.");
    expect((await joinPage(token, lena.id))!.step).toBe("sign-out");
    await expect(accept(lena.id, { token })).rejects.toThrow("This invitation is for sam@example.com. Sign out, then open the link again.");
    expect(await everything()).toEqual(before);
    expect((await joinPage(token, sam.id))!.step).toBe("accept");
    expect(await accept(sam.id, { token })).toEqual({ workspace, opens: null });
    expect(await roles(workspace)).toEqual({ boss: "admin", sam: "viewer" });
    await expect(accept(sam.id, { token })).rejects.toThrow(DEAD.invitation);
  });
  it("is refused for somebody who is inside, and says nothing about people who are not", async () => {
    const { workspace, boss } = await team(), other = await team("active", "Other", "sam@example.com");
    await person("lena@example.com", "viewer", workspace);
    await expect(invite(boss.id, workspace, { email: "lena@example.com", role: "admin" })).rejects.toThrow("lena@example.com is in this workspace already. Change their role or their sites in the list of people.");
    await expect(invite(boss.id, workspace, { email: "boss@example.com", role: "admin" })).rejects.toThrow("boss@example.com is in this workspace already.");
    expect(box.letters).toEqual([]);
    await invite(boss.id, workspace, { email: other.boss.email, role: "viewer" });
    expect(await roles(workspace)).toEqual({ boss: "admin", lena: "viewer" });
  });
  it("leaves the role of somebody who came in another way", async () => {
    const { workspace, boss } = await team(), token = await asked(boss, workspace, "sam@example.com", "viewer"), sam = await person("sam@example.com", "admin", workspace);
    expect(await accept(sam.id, { token })).toEqual({ workspace, opens: null });
    expect([await roles(workspace), await openInvitations(workspace)]).toEqual([{ boss: "admin", sam: "admin" }, []]);
  });
  it("counts as it was sent last, when somebody is asked twice with different roles", async () => {
    const { workspace, boss } = await team(), lena = await person("lena@example.com", "admin", workspace), first = await asked(boss, workspace, "new@example.com", "admin"), second = await asked(lena, workspace, "new@example.com", "viewer");
    expect(await joinPage(first)).toBeUndefined();
    expect(await joinPage(second)).toMatchObject({ role: "viewer", by: "lena@example.com" });
    expect(await openInvitations(workspace)).toHaveLength(1);
    await expect(join({ token: first, password: PASSWORD, headers })).rejects.toThrow(DEAD.invitation);
    await join({ token: second, password: PASSWORD, headers });
    expect((await roles(workspace)).new).toBe("viewer");
  });
  it("opens nothing again for somebody who was taken out, until they are asked anew", async () => {
    const { workspace, boss } = await team(), sam = await person("sam@example.com"), old = await asked(boss, workspace, "sam@example.com");
    await accept(sam.id, { token: old }); await removePerson(boss.id, workspace, sam.id);
    await expect(accept(sam.id, { token: old })).rejects.toThrow(DEAD.invitation);
    expect((await accountPage(sam.id)).workspaces).toEqual([]);
    await accept(sam.id, { token: await asked(boss, workspace, "sam@example.com") });
    expect(await roles(workspace)).toEqual({ boss: "admin", sam: "viewer" });
  });
  it("waits for somebody who signs up on their own instead, and is the other way in", async () => {
    const { workspace, boss } = await team(), signupFor = async (email: string) => { askToSignUp({ email, headers }, later); await answered(); return linkTo(email); };
    await asked(boss, workspace, "new@example.com", "admin"); await asked(boss, workspace, "lena@example.com");
    const token = await signupFor("new@example.com"), page = (await welcomePage(token))!;
    expect(page.invitations).toMatchObject([{ workspace: "Acme", role: "admin", by: "boss@example.com" }]);
    // That of somebody else, or one that never was, opens nothing and costs nothing.
    const [other] = await invitationsFor("lena@example.com");
    for (const invitation of [other.id, STRANGE, "x"]) await expect(signUp({ token, password: PASSWORD, invitation, headers })).rejects.toThrow(DEAD.invitation);
    // A form without that field is the one for a company.
    for (const invitation of [undefined, null, ""]) await expect(signUp({ token, password: PASSWORD, invitation, headers })).rejects.toThrow("Write the name of your company.");
    const made = await signUp({ token, password: PASSWORD, invitation: page.invitations[0].id, headers });
    expect([made.workspace, await roles(workspace), (await sql("select 1 from frondsight.trials")).length]).toEqual([workspace, { boss: "admin", new: "admin" }, 0]);
    // With a company of their own, the invitation is still there.
    const lena = await signUp({ token: await signupFor("lena@example.com"), password: PASSWORD, ...COMPANY, headers });
    expect((await accountPage(lena.member.id)).invitations).toMatchObject([{ id: other.id, workspace: "Acme" }]);
    expect((await newWorkspacePage(lena.member.id)).invitations).toHaveLength(1);
    await accept(lena.member.id, { id: other.id });
    expect((await workspacesFor(lena.member.id)).map(place => [place.name, place.role])).toEqual([["Acme", "viewer"], ["Acme AB", "admin"]]);
  });
  it("is for the address it went to, not for the person who had that address once", async () => {
    const { workspace, boss } = await team(), sam = await person("sam@example.com"), token = await asked(boss, workspace, "sam@example.com");
    await askForAddress(sam.id, { email: "next@example.com", password: PASSWORD }, later); await answered(); await confirmAddress(sam.id, { token: linkTo("next@example.com"), headers }, later);
    expect((await accountPage(sam.id)).invitations).toEqual([]);
    expect([(await joinPage(token))!.step, (await joinPage(token, sam.id))!.step]).toEqual(["password", "sign-out"]);
  });
  it("leads nobody into a workspace that is closed or suspended, and counts again once that is over", async () => {
    const { workspace, boss } = await team(), sam = await person("sam@example.com"), token = await asked(boss, workspace, "sam@example.com"), [{ id }] = await invitationsFor("sam@example.com");
    for (const shut of ["closed_at", "suspended_at"]) {
      await sql(`update frondsight.workspaces set ${shut} = now() where id = $1`, [workspace]);
      expect([await joinPage(token), await joinPage(token, sam.id), await invitationsFor("sam@example.com")]).toEqual([undefined, undefined, []]);
      for (const which of [{ token }, { id }]) await expect(accept(sam.id, which)).rejects.toThrow(DEAD.invitation);
      await sql(`update frondsight.workspaces set ${shut} = null where id = $1`, [workspace]);
    }
    expect(await accept(sam.id, { id })).toEqual({ workspace, opens: null });
  });
  it("is too old after seven days", async () => {
    const { workspace, boss } = await team(), sam = await person("sam@example.com"), token = await asked(boss, workspace, "sam@example.com"), [{ id }] = await invitationsFor("sam@example.com");
    await sql("update frondsight.invitations set expires_at = now()");
    expect([await joinPage(token), await openInvitations(workspace), await invitationsFor("sam@example.com")]).toEqual([undefined, [], []]);
    for (const which of [{ token }, { id }, { id: "junk" }, { id: { a: 1 } }]) await expect(accept(sam.id, which)).rejects.toThrow(DEAD.invitation);
    // Asking again makes it new.
    await accept(sam.id, { token: await asked(boss, workspace, "sam@example.com") });
  });
  it("can be declined with its link, by whoever is signed in, and with a link for signing up", async () => {
    const { workspace, boss } = await team(), sam = await person("sam@example.com"), lena = await person("lena@example.com");
    for (const email of ["new@example.com", "sam@example.com", "third@example.com"]) await asked(boss, workspace, email);
    const mine = async (email: string) => (await invitationsFor(email))[0]?.id;
    const before = await everything(), id = await mine("sam@example.com"), third = await mine("third@example.com"), dead = "x".repeat(43);
    // Somebody else's, or no id at all, changes nothing and says nothing.
    for (const [me, which] of [[lena.id, { id }], [STRANGE, { id }], [undefined, { id }], [sam.id, { id: STRANGE }], [sam.id, { id: undefined }], [sam.id, { id: "junk" }], [sam.id, { id: { a: 1 } }], [sam.id, { id: third }], [sam.id, { id, signup: dead }]] as const) await decline(me, which);
    // Nor does it help to send along who one would like to be.
    const forged = { id, memberId: sam.id, email: "sam@example.com" }; await decline(lena.id, forged); await expect(accept(lena.id, forged)).rejects.toThrow(DEAD.invitation);
    for (const token of [dead, "x", undefined]) await expect(decline(sam.id, { token })).rejects.toThrow(DEAD.invitation);
    expect(await everything()).toEqual(before);
    await decline(undefined, { token: linkTo("new@example.com") });
    await decline(sam.id, { id, signup: "" });
    askToSignUp({ email: "third@example.com", headers }, later); await answered();
    // The page of the link is about that address, whoever is signed in there.
    await decline(sam.id, { signup: linkTo("third@example.com"), id: third });
    expect(await openInvitations(workspace)).toEqual([]);
    expect(await sql("select 1 from frondsight.members where email not in ('boss@example.com', 'sam@example.com', 'lena@example.com')")).toEqual([]);
  });
});

describe("an invitation that is sent again", () => {
  it("is not declined with the link before, and whoever tries reads that it is still there", async () => {
    const { workspace, boss } = await team(), old = await asked(boss, workspace), [{ id }] = await openInvitations(workspace);
    expect(await joinPage(old)).toBeDefined();
    await inviteAgain(boss.id, workspace, id);
    // The page with the old link stood open all the while.
    await expect(decline(undefined, { token: old })).rejects.toThrow(DEAD.invitation);
    expect(await openInvitations(workspace)).toHaveLength(1);
    await decline(undefined, { token: linkTo("new@example.com") });
    expect(await openInvitations(workspace)).toEqual([]);
  });
  it("keeps the role that another admin gave it while the mail was on its way", async () => {
    const { workspace, boss } = await team(), jo = await person("jo@example.com", "admin", workspace); await asked(jo, workspace, "new@example.com", "admin");
    const [{ id }] = await openInvitations(workspace);
    expect(await inBetween(() => inviteAgain(jo.id, workspace, id), () => invite(boss.id, workspace, { email: "new@example.com", role: "viewer" }))).toBe("done");
    expect(await openInvitations(workspace)).toMatchObject([{ id, role: "viewer", by: "jo@example.com" }]);
    // The link that works is in the mail that came last, and the page behind it says what counts.
    expect(await joinPage(linkTo("new@example.com"))).toMatchObject({ role: "viewer", by: "jo@example.com", step: "password" });
  });
  it("does not come back for somebody who declines or deletes their account at that moment", async () => {
    const { workspace, boss } = await team(); await asked(boss, workspace); const [{ id }] = await openInvitations(workspace);
    expect(await whileItWaits(() => inviteAgain(boss.id, workspace, id), `frondsight.invitations where id = '${id}'`, `delete from frondsight.invitations where id = '${id}'`)).toBe("This invitation was answered or withdrawn in the meantime.");
    expect(await openInvitations(workspace)).toEqual([]);
  });
});

describe("sending an invitation", () => {
  it("is refused in a workspace without a plan and in a suspended one, where the rest goes on working", async () => {
    const LOCKED = { ended: "The trial of this workspace has ended. Its reports open as soon as an admin chooses a plan.", new: "This workspace has no plan yet. Its reports open as soon as an admin chooses a plan.", suspended: "This workspace is suspended. Write to support@example.com to sort it out." };
    for (const [state, sentence] of Object.entries(LOCKED)) {
      const { workspace, boss } = await team(state as "ended", "Acme", `${state}@example.com`), lena = await person(`lena.${state}@example.com`, "admin", workspace), sam = await person(`sam.${state}@example.com`, "viewer", workspace);
      const row = { workspace_id: workspace, role: "viewer", invited_by: boss.id, expires_at: inDays(3) }, open = [await insert("invitations", { ...row, email: "a@example.com", token_hash: `${state}a` }), await insert("invitations", { ...row, email: "b@example.com", token_hash: `${state}b` })];
      await expect(invite(boss.id, workspace, { email: "new@example.com", role: "viewer" })).rejects.toThrow(sentence);
      await expect(inviteAgain(boss.id, workspace, open[0].id)).rejects.toThrow(sentence);
      expect(await withdraw(boss.id, workspace, open[0].id)).toEqual({ email: "a@example.com" });
      expect(await changeRole(boss.id, workspace, lena.id, "viewer")).toEqual({ role: "viewer", withdrawn: [], ended: [] });
      await removePerson(boss.id, workspace, sam.id); await leave(lena.id, workspace);
      expect(await rename(boss.id, workspace, "Acme Nordic")).toEqual({ name: "Acme Nordic" });
      expect(Object.keys(await roles(workspace))).toEqual([state]);
    }
    expect(box.letters).toEqual([]);
  });
  it("still lets somebody in after the plan has ended", async () => {
    const { workspace, boss } = await team("trial"), token = await asked(boss, workspace);
    await sql("update frondsight.workspaces set trial_ends_at = now() - interval '1 day'");
    expect((await join({ token, password: PASSWORD, headers })).workspace).toBe(workspace);
  });
  it("changes nothing when the mail server is down or turns the address away, and says which of the two it was", async () => {
    const { workspace, boss } = await team(), said = vi.spyOn(console, "warn").mockImplementation(() => {}), first = await asked(boss, workspace), before = await everything(), press = () => invite(boss.id, workspace, { email: "new@example.com", role: "admin" });
    const same = async () => { const { operator_notes: _, ...now } = await everything(), { operator_notes: __, ...then } = before; expect(now).toEqual(then); };
    box.refuse = () => true;
    await expect(press()).rejects.toThrow("The mail to new@example.com was turned away. Look whether the address is right, or write to support@example.com.");
    await same();
    service({ SMTP_URL: "smtp://127.0.0.1:1" });
    await expect(press()).rejects.toThrow("The mail could not be sent. Try again in a few minutes, or write to support@example.com.");
    await same();
    // Both are told, and neither with the address. One that is turned away does not hide that the server is down.
    expect(await sql("select key from frondsight.operator_notes order by key")).toEqual([{ key: "mail" }, { key: "mail refused" }]);
    expect(said.mock.calls.flat().join("\n") + (await everything()).operator_notes.join("\n")).not.toMatch(/new@/);
    service({ SMTP_URL: undefined });
    await expect(press()).rejects.toThrow("We cannot send mail right now. Try again later, or write to support@example.com.");
    service(); box.refuse = () => false;
    await join({ token: first, password: PASSWORD, headers });
    expect((await roles(workspace)).new).toBe("viewer");
  });
  it("again makes a new link with seven new days, from whoever pressed, and keeps the role", async () => {
    const { workspace, boss } = await team(), lena = await person("lena@example.com", "admin", workspace), old = await asked(boss, workspace, "new@example.com", "admin"), [{ id }] = await openInvitations(workspace);
    await sql("update frondsight.invitations set created_at = now() - interval '6 days', expires_at = now() + interval '1 day'");
    expect(await inviteAgain(lena.id, workspace, id)).toEqual({ email: "new@example.com" });
    const [open, ...more] = await openInvitations(workspace);
    expect([open, more]).toMatchObject([{ id, role: "admin", by: "lena@example.com" }, []]);
    expect((open.expires_at.getTime() - Date.now()) / 86_400_000).toBeGreaterThan(6.9);
    expect([await joinPage(old), (await joinPage(linkTo("new@example.com")))!.by]).toEqual([undefined, "lena@example.com"]);
    for (const none of [STRANGE, "x", ""]) await expect(inviteAgain(lena.id, workspace, none)).rejects.toThrow("This invitation was answered or withdrawn in the meantime.");
  });
  it("stores nothing when things have changed while the mail was on its way", async () => {
    const { workspace, boss } = await team(), lena = await person("lena@example.com", "admin", workspace), send = (email = "new@example.com") => () => invite(lena.id, workspace, { email, role: "admin" });
    await asked(lena, workspace, "old@example.com"); const [{ id }] = await openInvitations(workspace);
    expect(await inBetween(() => inviteAgain(boss.id, workspace, id), () => withdraw(boss.id, workspace, id))).toBe("This invitation was answered or withdrawn in the meantime.");
    expect(await inBetween(send("sam@example.com"), () => person("sam@example.com", "viewer", workspace))).toBe("sam@example.com is in this workspace already. Change their role or their sites in the list of people.");
    expect(await inBetween(send(), () => changeRole(boss.id, workspace, lena.id, "viewer"))).toBe(ADMINS);
    await changeRole(boss.id, workspace, lena.id, "admin");
    expect(await inBetween(send("third@example.com"), () => removePerson(boss.id, workspace, lena.id))).toBe(GONE);
    expect(await openInvitations(workspace)).toEqual([]);
    // The mails are out by then, and their links open nothing.
    for (const address of ["new@example.com", "third@example.com"]) expect(await joinPage(linkTo(address))).toBeUndefined();
  });
  it("stops at fifty people, where those who are asked count too", async () => {
    const { workspace, boss } = await team(), FULL = /^A workspace has room for 50 people, open invitations included\. Remove what you no longer need, or write to support@example\.com\.$/;
    for (let n = 0; n < 47; n++) await person(`n${n}@example.com`, "viewer", workspace);
    const token = await asked(boss, workspace, "a@example.com"); await asked(boss, workspace, "b@example.com");
    await expect(invite(boss.id, workspace, { email: "c@example.com", role: "viewer" })).rejects.toThrow(FULL);
    // Whoever is asked already can be asked again, and come in.
    const [first] = await openInvitations(workspace); await inviteAgain(boss.id, workspace, first.id); await invite(boss.id, workspace, { email: "b@example.com", role: "admin" });
    expect(await joinPage(token)).toBeUndefined();
    await join({ token: linkTo("a@example.com"), password: PASSWORD, headers });
    await expect(invite(boss.id, workspace, { email: "c@example.com", role: "viewer" })).rejects.toThrow(FULL);
    await sql("update frondsight.invitations set expires_at = now()");
    await invite(boss.id, workspace, { email: "c@example.com", role: "viewer" });
    // One that has run out holds no place any more.
    await expect(invite(boss.id, workspace, { email: "b@example.com", role: "viewer" })).rejects.toThrow(FULL);
  });
  it("is counted by workspace, with fewer in a trial, and by address over all workspaces", async () => {
    const trial = await team("trial"), paid = await team("active", "Other", "other@example.com"), MANY = "This workspace has sent as many invitations as it can in a day. Try again tomorrow, or write to support@example.com.";
    for (let n = 0; n < 10; n++) await invite(trial.boss.id, trial.workspace, { email: `n${n}@example.com`, role: "viewer" });
    await expect(invite(trial.boss.id, trial.workspace, { email: "new@example.com", role: "viewer" })).rejects.toThrow(MANY);
    // The mail that was not sent is not counted against the address.
    for (let n = 0; n < 5; n++) await invite(paid.boss.id, paid.workspace, { email: `new+${n}@example.com`, role: "viewer" });
    await expect(invite(paid.boss.id, paid.workspace, { email: "new@example.com", role: "viewer" })).rejects.toThrow("Several mails to new@example.com were asked for today. Look in the spam folder, try again tomorrow, or write to support@example.com.");
    limits.invite.allow(paid.workspace, 44);
    await expect(invite(paid.boss.id, paid.workspace, { email: "third@example.com", role: "viewer" })).rejects.toThrow(MANY);
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.now() + 86_400_000);
    await invite(trial.boss.id, trial.workspace, { email: "new@example.com", role: "viewer" }); await invite(paid.boss.id, paid.workspace, { email: "third@example.com", role: "viewer" });
  });
  it("is answered once, whoever is faster: two tabs, two links, or an admin who takes it back", async () => {
    const { workspace, boss } = await team(), sam = await person("sam@example.com"), one = await asked(boss, workspace, "new@example.com");
    expect((await together(join({ token: one, password: PASSWORD, headers }), join({ token: one, password: PASSWORD, headers }))).sort()).toEqual(["There is an account for new@example.com already. Sign in with its password.", "done"]);
    const two = await asked(boss, workspace, "sam@example.com"), [{ id }] = await invitationsFor("sam@example.com");
    expect((await together(accept(sam.id, { token: two }), accept(sam.id, { id }))).sort()).toEqual([DEAD.invitation, "done"]);
    await removePerson(boss.id, workspace, sam.id);
    const token = await asked(boss, workspace, "sam@example.com"), [open] = await openInvitations(workspace), answers = await together(accept(sam.id, { token }), withdraw(boss.id, workspace, open.id));
    expect(answers).toEqual((await roles(workspace)).sam ? ["done", "This invitation was answered or withdrawn in the meantime."] : [DEAD.invitation, "done"]);
    expect(await openInvitations(workspace)).toEqual([]);
  });
  it("is not touched while an admin changes something, so one that is sent again at that moment is not answered with the old link", async () => {
    const { workspace, boss } = await team(), sam = await person("sam@example.com"), token = await asked(boss, workspace, "sam@example.com");
    expect(await whileItWaits(() => accept(sam.id, { token }), `frondsight.workspaces where id = '${workspace}'`, "select 1 from frondsight.invitations for update nowait; update frondsight.invitations set token_hash = 'newer'")).toBe(DEAD.invitation);
  });
  it("still leads into the workspace while signing up is closed for strangers", async () => {
    const { workspace, boss } = await team(), token = await asked(boss, workspace);
    service({ OPERATOR_LAW: undefined });
    expect((await join({ token, password: PASSWORD, headers })).workspace).toBe(workspace);
  });
  it("counts whoever tries one link after the other", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const press = () => join({ token: "x".repeat(43), password: PASSWORD, headers });
    for (let n = 0; n < 40; n++) await expect(press()).rejects.toThrow(DEAD.invitation);
    await expect(press()).rejects.toThrow("Too many tries. Wait a minute and try again.");
  });
});

describe("the people of a workspace", () => {
  it("are nobody's business outside of it, whichever id is given", async () => {
    const { workspace, boss } = await team(), sam = await person("sam@example.com", "viewer", workspace), other = await team("active", "Other", "other@example.com"), closed = await team("closed", "Closed", "closed@example.com");
    const token = await asked(boss, workspace, "new@example.com"), [{ id }] = await openInvitations(workspace), before = await everything();
    box.letters.length = 0;
    // The password is right, so only the place can be what is missing.
    const each = (me: string, where: string): (() => Promise<unknown>)[] => [
      () => invite(me, where, { email: "x@example.com", role: "admin" }), () => inviteAgain(me, where, id), () => withdraw(me, where, id), () => changeRole(me, where, sam.id, "admin"), () => removePerson(me, where, sam.id), () => rename(me, where, "Mine"),
    ];
    for (const [me, where, sentence] of [
      [other.boss.id, workspace, GONE], [STRANGE, workspace, GONE], [boss.id, STRANGE, GONE], [boss.id, "x", GONE], [boss.id, "", GONE], [closed.boss.id, closed.workspace, GONE], [sam.id, workspace, ADMINS],
    ]) for (const press of [...each(me, where), ...(sentence === GONE ? [() => leave(me, where)] : [])]) expect(await press().catch(error => error.message)).toBe(sentence);
    // An admin of one workspace gets nowhere with ids out of another one, and reads the same as for ids that never were.
    for (const which of [id, STRANGE, "x"]) {
      await expect(inviteAgain(other.boss.id, other.workspace, which)).rejects.toThrow("This invitation was answered or withdrawn in the meantime.");
      await expect(withdraw(other.boss.id, other.workspace, which)).rejects.toThrow("This invitation was answered or withdrawn in the meantime.");
    }
    for (const which of [sam.id, STRANGE, "x"]) {
      expect(await changeRole(other.boss.id, other.workspace, which, "admin")).toEqual({ role: null, withdrawn: [], ended: [] });
      expect(await removePerson(other.boss.id, other.workspace, which)).toEqual({ withdrawn: [], ended: [] });
    }
    expect([await everything(), box.letters]).toEqual([before, []]);
    expect(await joinPage(token)).toBeDefined();
  });
  it("are led to the first site when they come in, to adding one, or to what the workspace says about itself", async () => {
    const { workspace, boss } = await team(), lena = await person("lena@example.com", "viewer", workspace), other = await workspaceIn("active", { name: "Other" });
    await insert("workspace_members", { workspace_id: other, member_id: lena.id, role: "admin" }); await makeSite("theirs", { workspace_id: other, created_at: inDays(-9) });
    expect([await wayIn(boss.id, workspace), await wayIn(lena.id, workspace), await wayIn(lena.id, other)]).toEqual([`/new?workspace=${workspace}`, `/workspace/${workspace}`, "/theirs"]);
    await makeSite("later", { workspace_id: workspace, created_at: inDays(-1) }); await makeSite("first", { workspace_id: workspace, created_at: inDays(-2) }); await makeSite("gone", { workspace_id: workspace, created_at: inDays(-3), closed_at: new Date() });
    expect([await wayIn(boss.id, workspace), await wayIn(lena.id, workspace), await wayIn(boss.id, workspace.toUpperCase())]).toEqual(["/first", "/first", "/first"]);
    // Nothing to read there, and nothing for whoever is not inside.
    for (const state of ["ended", "new", "suspended"] as const) { const locked = await workspaceIn(state), sam = await person(`sam@${state}.example`, "admin", locked); await makeSite(`in-${state}`, { workspace_id: locked }); expect(await wayIn(sam.id, locked)).toBe(`/workspace/${locked}`); }
    for (const id of [other, STRANGE, "x", await workspaceIn("closed")]) expect(await wayIn(boss.id, id)).toBe("/");
  });
  it("change their roles, though nobody their own, and invitations end with the role that sent them", async () => {
    const { workspace, boss } = await team(), lena = await person("lena@example.com", "admin", workspace);
    await asked(boss, workspace, "a@example.com"); await asked(lena, workspace, "b@example.com"); await asked(lena, workspace, "c@example.com");
    await expect(changeRole(lena.id, workspace, lena.id, "viewer")).rejects.toThrow("Another admin has to change your role.");
    await expect(changeRole(lena.id, workspace.toUpperCase(), lena.id.toUpperCase(), "viewer")).rejects.toThrow("Another admin has to change your role.");
    expect(await changeRole(boss.id, workspace, lena.id, "admin")).toEqual({ role: "admin", withdrawn: [], ended: [] });
    const { withdrawn } = await changeRole(boss.id, workspace, lena.id, "viewer");
    expect(withdrawn.sort()).toEqual(["b@example.com", "c@example.com"]);
    expect([(await openInvitations(workspace)).map(open => open.email), await roles(workspace)]).toEqual([["a@example.com"], { boss: "admin", lena: "viewer" }]);
    // Anything that is no role is the smallest one.
    expect(await changeRole(boss.id, workspace, lena.id, "owner" as Role)).toEqual({ role: "viewer", withdrawn: [], ended: [] });
  });
  it("lose what they had there when they are removed or leave, with the keys they made, and keep their account", async () => {
    for (const how of ["removed", "left"]) {
      await reset();
      const { workspace, boss } = await team(), lena = await person("lena@example.com", "admin", workspace), other = await workspaceIn("active", { name: "Other" }); await person("lena@example.com", "admin", other);
      for (const [id, place] of [["s1", workspace], ["s2", workspace], ["s3", other]]) await makeSite(id, { workspace_id: place, alert_emails: id === "s2" ? ["lena@example.com"] : ["lena@example.com", "boss@example.com"] });
      await connection(lena, workspace, "s1"); await connection(lena, workspace); await connection(lena, other); await connection(boss, workspace);
      for (const [name, site, by] of [["Theirs", "s1", lena.id], ["Elsewhere", "s3", lena.id], ["Ours", "s1", boss.id]]) await insert("api_keys", { site_id: site, name, kind: "write", prefix: "fs_w", hash: name, created_by: by });
      await asked(lena, workspace, "b@example.com"); await asked(boss, workspace, "c@example.com"); await asked(lena, other, "d@example.com");
      // Asked in once more by somebody else, which would be a way back.
      await insert("invitations", { workspace_id: workspace, email: "lena@example.com", role: "admin", token_hash: "x", invited_by: boss.id, expires_at: inDays(3) });
      await siteById("s1");
      if (how === "removed") expect((await removePerson(boss.id, workspace, lena.id)).withdrawn.sort()).toEqual(["b@example.com", "lena@example.com"]);
      else expect(await leave(lena.id, workspace)).toEqual({ workspace: "Acme" });
      expect([await roles(workspace), (await openInvitations(workspace)).map(open => open.email), (await openInvitations(other)).map(open => open.email)]).toEqual([{ boss: "admin" }, ["c@example.com"], ["d@example.com"]]);
      // Asked without `fresh`: a list that was remembered from before would write to somebody who has left.
      expect([(await siteById("s1"))!.alert_emails, (await siteById("s2"))!.alert_emails, (await siteById("s3"))!.alert_emails]).toEqual([["boss@example.com"], [], ["lena@example.com", "boss@example.com"]]);
      expect(await sql("select member_id, workspace_id from frondsight.oauth_grants order by created_at")).toEqual([{ member_id: lena.id, workspace_id: other }, { member_id: boss.id, workspace_id: workspace }]);
      expect(await sql("select name, created_by from frondsight.api_keys order by name")).toEqual([{ name: "Elsewhere", created_by: lena.id }, { name: "Ours", created_by: boss.id }]);
      expect((await accountPage(lena.id)).workspaces).toMatchObject([{ name: "Other", role: "admin" }]);
      // Once more is no error for whoever removes, and one for whoever leaves.
      if (how === "removed") expect(await removePerson(boss.id, workspace, lena.id)).toEqual({ withdrawn: [], ended: [] });
      else await expect(leave(lena.id, workspace)).rejects.toThrow(GONE);
    }
  });
  it("always have an admin among them", async () => {
    const ONLY = "You are the only admin of “Acme”. Make somebody else an admin there, or delete the workspace first.";
    const { workspace, boss } = await team(), lena = await person("lena@example.com", "viewer", workspace);
    await expect(removePerson(boss.id, workspace, boss.id)).rejects.toThrow("You cannot remove yourself.");
    for (const way of [() => leave(boss.id, workspace), () => deleteAccount(boss.id, PASSWORD)]) await expect(way()).rejects.toThrow(ONLY);
    expect((await accountPage(boss.id)).workspaces).toMatchObject([{ only_admin: true }]); expect((await accountPage(lena.id)).workspaces).toMatchObject([{ only_admin: false }]);
    await changeRole(boss.id, workspace, lena.id, "admin"); await leave(boss.id, workspace);
    expect(await roles(workspace)).toEqual({ lena: "admin" });
    expect(await accountPage(boss.id)).toMatchObject({ workspaces: [], alone: { until: null } });
    await expect(leave(lena.id, workspace)).rejects.toThrow(ONLY);
  });
  it("still have one when two admins press at the same moment", async () => {
    const ONLY = "You are the only admin of “Acme”. Make somebody else an admin there, or delete the workspace first.";
    // Boss is a. Whoever is in the longest owns it, so whoever wants to change that place is refused, however fast they are.
    const pairs: [press: (a: string, b: string, workspace: string) => Promise<unknown>[], ...outcomes: string[][]][] = [
      [(a, b, where) => [changeRole(a, where, b, "viewer"), changeRole(b, where, a, "viewer")], ["done", ADMINS], ["done", OWNS]],
      [(a, b, where) => [removePerson(a, where, b), removePerson(b, where, a)], ["done", GONE], ["done", OWNS]],
      [(a, b, where) => [leave(a, where), leave(b, where)], ["done", ONLY], [ONLY, "done"]],
      [(a, b, where) => [leave(a, where), removePerson(b, where, a)], ["done", "done"], ["done", OWNS]],
      [(a, b, where) => [leave(a, where), changeRole(a, where, b, "viewer")], ["done", GONE], [ONLY, "done"]],
      [(a, b, where) => [leave(a, where), deleteAccount(b, PASSWORD)], ["done", ONLY], [ONLY, "done"]],
      [(a, b, where) => [removePerson(a, where, b), deleteAccount(b, PASSWORD)], ["done", "done"]],
    ];
    for (const [press, ...outcomes] of pairs) {
      await reset();
      const { workspace, boss } = await team(), lena = await person("lena@example.com", "admin", workspace);
      expect(outcomes).toContainEqual(await together(...press(boss.id, lena.id, workspace)));
      expect(Object.values(await roles(workspace))).toContain("admin");
    }
  });
  it("are changed by one of two admins who press at the same moment, when neither of them is the owner", async () => {
    const both: [press: (a: string, b: string, workspace: string) => Promise<unknown>[], other: string, left: string[]][] = [
      [(a, b, where) => [changeRole(a, where, b, "viewer"), changeRole(b, where, a, "viewer")], ADMINS, ["admin", "admin", "viewer"]],
      [(a, b, where) => [removePerson(a, where, b), removePerson(b, where, a)], GONE, ["admin", "admin"]],
      [(a, b, where) => [removePerson(a, where, b), changeRole(b, where, a, "viewer")], "", []],
    ];
    for (const [press, other, left] of both) {
      await reset();
      const { workspace } = await team(), lena = await person("lena@example.com", "admin", workspace), sam = await person("sam@example.com", "admin", workspace), answers = await together(...press(lena.id, sam.id, workspace)), after = Object.values(await roles(workspace)).sort();
      if (other) expect([[...answers].sort(), after]).toEqual([[other, "done"].sort(), left]);
      else expect([[["done", GONE], ["admin", "admin"]], [[ADMINS, "done"], ["admin", "admin", "viewer"]]]).toContainEqual([answers, after]);
    }
  });
  it("can be in several workspaces, and two who do something in all of them wait in line", async () => {
    const one = await workspaceIn("active", { name: "One" }), two = await workspaceIn("active", { name: "Two" }), a = await person("a@example.com", "admin", one), b = await person("b@example.com", "admin", one), c = await person("c@example.com", "admin", one);
    for (const email of ["b@example.com", "a@example.com", "c@example.com"]) await makeMember(email, "admin", two);
    await makeSite("s1", { workspace_id: one, alert_emails: ["a@example.com", "b@example.com", "c@example.com"] }); await makeSite("s2", { workspace_id: two, alert_emails: ["c@example.com", "b@example.com", "a@example.com"] });
    await askForAddress(c.id, { email: "next@example.com", password: PASSWORD }, later); await answered();
    expect(await together(deleteAccount(a.id, PASSWORD), deleteAccount(b.id, PASSWORD), confirmAddress(c.id, { token: linkTo("next@example.com"), headers }, later))).toEqual(["done", "done", "done"]);
    expect([await roles(one), await roles(two), (await siteById("s1"))!.alert_emails, (await siteById("s2"))!.alert_emails]).toEqual([{ next: "admin" }, { next: "admin" }, ["next@example.com"], ["next@example.com"]]);
  });
  it("hold all their workspaces in the order of the ids, as everybody else does", async () => {
    // The second one is younger and was stored first, so no other order looks like this one by chance.
    const second = await workspaceIn("active", { id: "00000000-0000-4000-8000-000000000002", created_at: inDays(-1) }), first = await workspaceIn("active", { id: "00000000-0000-4000-8000-000000000001", created_at: inDays(-2) });
    const sam = await person("sam@example.com", "viewer", second); await makeMember("sam@example.com", "viewer", first);
    expect(await whileItWaits(() => deleteAccount(sam.id, PASSWORD), `frondsight.workspaces where id = '${first}'`, `select 1 from frondsight.workspaces where id = '${second}' for no key update nowait`)).toBe("done");
  });
  it("give their workspace another name, which has to be fit for a mail to strangers", async () => {
    const { workspace, boss } = await team();
    expect(await rename(boss.id, workspace, "  Acme A/S ")).toEqual({ name: "Acme A/S" });
    for (const name of ["", "a".repeat(61), "See https://evil.example", "a@evil.example", "evil.example/pay", undefined]) await expect(rename(boss.id, workspace, name)).rejects.toThrow();
    expect((await workspacesFor(boss.id))[0].name).toBe("Acme A/S");
  });
  it("are left as they were, wherever in the middle the database goes away", async () => {
    const { workspace, boss } = await team(), lena = await person("lena@example.com", "admin", workspace), sam = await person("sam@example.com"), breaks: number[] = [], survives = async (work: () => Promise<unknown>) => { breaks.push(await wherever(work)); };
    await makeSite("s1", { workspace_id: workspace, alert_emails: ["lena@example.com"] });
    const token = await asked(lena, workspace, "new@example.com"), mine = await asked(boss, workspace, "sam@example.com");
    await survives(() => join({ token, password: PASSWORD, headers })); await survives(() => accept(sam.id, { token: mine }));
    await asked(lena, workspace, "third@example.com");
    await survives(() => changeRole(boss.id, workspace, lena.id, "viewer")); await survives(() => removePerson(boss.id, workspace, lena.id)); await survives(() => leave(sam.id, workspace));
    expect([breaks.every(n => n > 5), await roles(workspace)]).toEqual([true, { boss: "admin", new: "viewer" }]);
  });
});

describe("messages about a site", () => {
  const message = { subject: "Fewer visits than usual", intro: "What happened on the site.", lines: [{ text: "42 visits" }] };
  /** A workspace with a few people, and a site whose messages go to all of them. */
  const watched = async (names: string[], extra: Record<string, unknown> = {}) => { const { workspace, boss } = await team(); for (const name of names) await person(`${name}@example.com`, "viewer", workspace); return { workspace, boss, site: await makeSite("s1", { workspace_id: workspace, name: "Shop", alert_emails: ["boss", ...names].map(name => `${name}@example.com`), ...extra }) }; };
  it("go to those who were chosen among the people of the workspace, and to each alone", async () => {
    const { workspace, boss, site } = await watched(["lena", "sam"], { name: "evil.example" }), out = await person("out@example.com", "admin", await workspaceIn("active", { name: "Other" })), [, lena, sam] = await peopleOf(workspace);
    // Whoever is not inside cannot be chosen, whatever the form sends.
    const chosen = await tx(db => chosenReaders(db, site, [lena.id, boss.id.toUpperCase(), out.id, STRANGE, "out@example.com", "x\0", null]));
    expect(chosen).toEqual(["boss@example.com", "lena@example.com"]);
    // Even one who got on the list some other way gets nothing.
    const list = { ...site, alert_emails: [...chosen, "out@example.com", "stranger@example.com"] };
    expect(await readers(list)).toEqual([{ id: boss.id, email: "boss@example.com", on: true }, { id: lena.id, email: "lena@example.com", on: true }, { id: sam.id, email: "sam@example.com", on: false }]);
    expect(await notify(list, message)).toEqual({ sent: ["email"] });
    expect(box.letters.map(letter => [letter.to, letter.headers.to]).sort()).toEqual(chosen.map(address => [[address], address]));
    for (const { to, headers: named, text, html } of box.letters) {
      expect(JSON.stringify([named, text, html])).not.toContain(chosen.find(address => address !== to[0]));
      expect(text).toContain("42 visits"); expect(text).toContain("You can take it off in your account (https://stats.example.com/account).");
      // The name of a site is what a customer typed: text, and no link.
      expect(text.replaceAll("\u200c", "")).toContain("You get this because your address is on the list for messages about evil.example."); expect(text + html).not.toContain("evil.example");
    }
  });
  it("stop for somebody who leaves while the list is being saved", async () => {
    const { workspace, boss, site } = await watched(["lena", "sam"]), [, lena, sam] = await peopleOf(workspace), row = `frondsight.workspaces where id = '${workspace}'`, list = async () => (await siteById("s1", true))!.alert_emails;
    const save = () => tx(async db => db.query("update frondsight.sites set alert_emails = $2 where id = $1", [site.id, await chosenReaders(db, site, [boss.id, lena.id, sam.id])]));
    // Lena is first. Whoever saves the list waits until she is out, and no longer finds her.
    expect(await whileItWaits(save, row, `delete from frondsight.workspace_members where member_id = '${lena.id}'`)).toBe("done");
    expect(await list()).toEqual(["boss@example.com", "sam@example.com"]);
    // The list is first. Sam waits until it is saved, and takes himself off.
    await sql("update frondsight.sites set alert_emails = '{}'");
    expect(await whileItWaits(() => deleteAccount(sam.id, PASSWORD), row, "update frondsight.sites set alert_emails = array['boss@example.com', 'sam@example.com']")).toBe("done");
    expect(await list()).toEqual(["boss@example.com"]);
  });
  it("reach the others when one address is turned away, and count as sent when one of them was reached", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { site } = await watched(["a", "b", "c", "d", "e", "f"]);
    box.refuse = address => /^[a-e]@/.test(address);
    expect(await notify(site, message)).toEqual({ sent: ["email"] });
    expect(box.letters.map(letter => letter.to[0]).sort()).toEqual(["boss@example.com", "f@example.com"]);
    box.refuse = () => true;
    await expect(notify(site, message)).rejects.toThrow(/^The mail could not be sent$/);
    expect(await sql("select key from frondsight.operator_notes")).toEqual([{ key: "mail refused" }]);
  });
  it("do not wait for a mail server once for everybody, and still go to Slack", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let tried = 0;
    const dead = createServer(socket => { tried++; socket.destroy(); }), { site } = await watched([..."abcdefghijk"]);
    await new Promise<void>(resolve => dead.listen(0, "127.0.0.1", resolve));
    try {
      service({ SMTP_URL: `smtp://127.0.0.1:${(dead.address() as AddressInfo).port}` });
      await expect(notify(site, message)).rejects.toThrow(/^The mail could not be sent$/);
      expect(tried).toBe(5);
      const slack = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok")), both = { ...site, slack_webhook_enc: encrypt("https://hooks.slack.com/services/a/b/c") };
      expect(await notify(both, message)).toEqual({ sent: ["Slack"] });
      slack.mockResolvedValue(new Response("no", { status: 404 }));
      await expect(notify(both, message)).rejects.toThrow(/^Slack answered 404; The mail could not be sent$/);
    } finally { dead.close(); }
  });
  it("are counted by whoever gets them, for all sites of a workspace together", async () => {
    const { workspace, site } = await watched(["lena"]), second = await makeSite("s2", { workspace_id: workspace, alert_emails: ["boss@example.com"] });
    limits.alertMail.allow(workspace, 499);
    await expect(notify(site, message)).rejects.toThrow(/^This workspace has sent as many messages by mail as it can in a day$/);
    expect(box.letters).toEqual([]);
    expect(await notify(second, message)).toEqual({ sent: ["email"] });
    await expect(notify(second, message)).rejects.toThrow("as many messages by mail");
  });
  it("say what is missing in words for a customer, who has no server to look after", async () => {
    const { site } = await watched([]), all = (over: object) => ({ ...site, ...over });
    await expect(notify(all({ alert_emails: [] }), message)).rejects.toThrow(/^No Slack webhook is set up, and nobody is chosen to get these messages by mail\.$/);
    await expect(notify(all({ alert_emails: ["gone@example.com"] }), message)).rejects.toThrow(/^Nobody who was chosen for these messages is in this workspace any more\. Choose somebody else in the settings of the site\.$/);
    service({ SMTP_URL: undefined });
    await expect(notify(site, message)).rejects.toThrow(/^Mail cannot be sent right now\. Try again later, or write to support@example\.com\.$/);
    const unreadable = all({ alert_emails: [], slack_webhook_enc: Buffer.from("not ours") });
    expect(nowhere(unreadable as never)).toBe("The saved Slack webhook cannot be read any more. Paste it again.");
  });
});

describe("an install for one team", () => {
  beforeEach(() => service({ HOSTED: undefined }));
  it("has nothing of what customers need among each other", async () => {
    const workspace = await homeWorkspace(), boss = await person("boss@example.com", "admin", workspace), row = await insert("invitations", { workspace_id: workspace, email: "new@example.com", role: "admin", token_hash: sha256("x".repeat(43)), invited_by: boss.id, expires_at: inDays(3) }), before = await everything(), token = "x".repeat(43);
    for (const press of [
      () => invite(boss.id, workspace, { email: "x@example.com", role: "viewer" }), () => inviteAgain(boss.id, workspace, row.id), () => withdraw(boss.id, workspace, row.id), () => join({ token, password: PASSWORD, headers }),
      () => accept(boss.id, { token }), () => accept(boss.id, { id: row.id }), () => decline(boss.id, { token }), () => leave(boss.id, workspace), () => rename(boss.id, workspace, "Mine"),
    ]) await expect(press()).rejects.toThrow(NOT_OFFERED);
    expect([await joinPage(token), await everything(), box.letters]).toEqual([undefined, before, []]);
  });
  it("changes roles and takes people out, and the account goes with the place", async () => {
    const workspace = await homeWorkspace(), boss = await person("boss@example.com", "admin", workspace), sam = await person("sam@example.com", "viewer", workspace);
    await makeSite("s1", { alert_emails: ["sam@example.com", "somebody@example.com"] });
    await expect(changeRole(boss.id, workspace, boss.id, "viewer")).rejects.toThrow("You own this install, and nobody can change the role of its owner. Make another admin the owner first.");
    await expect(removePerson(boss.id, workspace, boss.id)).rejects.toThrow(/^You cannot remove yourself\.$/);
    await changeRole(boss.id, workspace, sam.id, "admin"); expect(await roles(workspace)).toEqual({ boss: "admin", sam: "admin" });
    await removePerson(boss.id, workspace, sam.id); await removePerson(boss.id, workspace, sam.id);
    expect(await sql("select email from frondsight.members")).toEqual([{ email: "boss@example.com" }]);
    // The list of addresses is written by hand there, and can hold anybody. Somebody who was taken out still gets nothing more.
    expect((await siteById("s1"))!.alert_emails).toEqual(["somebody@example.com"]);
  });
  it("sends its messages to every address on the list, and says what the server lacks", async () => {
    const site = await makeSite("s1", { name: "Shop", alert_emails: ["jo@example.com", "team@example.com"] }), message = { subject: "Fewer visits", intro: "What happened.", lines: [] };
    limits.alertMail.allow(site.workspace_id, 500);
    expect(await notify(site, message)).toEqual({ sent: ["email"] });
    expect(box.letters.map(letter => [letter.to, letter.headers.to, letter.text.trimEnd()])).toEqual(["jo@example.com", "team@example.com"].map(address => [[address], address, `What happened.\n\n\n--\nStop these mails: ${stopLink("s1", "alerts", address)}`]));
    await setStop(stopOf("s1", "alerts", "team@example.com"), true); box.letters.length = 0;
    expect(await notify(site, message)).toEqual({ sent: ["email"] }); expect(box.letters.map(letter => letter.to)).toEqual([["jo@example.com"]]);
    await setStop(stopOf("s1", "alerts", "jo@example.com"), true); box.letters.length = 0;
    expect(await notify(site, message)).toEqual({ sent: [] }); expect(box.letters).toEqual([]);
    expect(await notify(site, message, "weekly")).toEqual({ sent: ["email"] }); await sql("delete from frondsight.mail_stops");
    box.refuse = () => true;
    await expect(notify(site, message)).rejects.toThrow(/^Email: .+/);
    service({ HOSTED: undefined, SMTP_URL: undefined });
    await expect(notify(site, message)).rejects.toThrow(/^Email needs SMTP_URL and MAIL_FROM on the server\.$/);
    await expect(notify({ ...site, alert_emails: [] }, message)).rejects.toThrow(/^No Slack webhook or email address is set up\.$/);
    expect(nowhere({ ...site, slack_webhook_enc: Buffer.from("not ours") } as never)).toBe("The saved Slack webhook cannot be read any more, because APP_SECRET is not the one it was saved with. Paste the webhook again.");
  });
});
