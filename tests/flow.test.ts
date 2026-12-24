import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { Browser, form, signedIn } from "./signed-in.ts";
import { hostedOn, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { openMailbox, type Mailbox } from "./mailbox.ts";
import * as account from "../app/actions/account.ts";
import * as auth from "../app/actions/auth.ts";
import { saveDelivery } from "../app/actions/delivery.ts";
import { wantThisMail } from "../app/actions/mails.ts";
import * as people from "../app/actions/people.ts";
import { currentMember } from "../lib/auth/session.ts";
import { peopleOf } from "../lib/accounts/people.ts";
import { openInvitations } from "../lib/accounts/invitations.ts";
import { hashPassword } from "../lib/core/secret.ts";

let box: Mailbox, off = () => {};
const PASSWORD = "correct horse battery", refused = (error: string) => ({ ok: false, error });
beforeAll(async () => { box = await openMailbox(); });
beforeEach(async () => { off(); off = hostedOn({ SMTP_URL: box.url }); await reset(); box.letters.length = 0; });
afterAll(async () => { off(); await box.close(); await stop(); });
const token = (to: string) => /[?&]token=([\w-]{43})/.exec(box.letters.filter(letter => letter.to.includes(to)).at(-1)!.text)![1];
const who = (someone: Browser) => someone.run(async () => (await currentMember())?.email);

it("goes from signing up to deleting the account", async () => {
  const jo = await signedIn(), phone = await signedIn();
  expect(await jo.run(() => auth.askForSignup(null, form({ email: " Jo@example.com " })))).toEqual({ ok: true, email: "jo@example.com" });
  expect(await jo.run(() => auth.welcome(null, form({ token: token("jo@example.com"), password: "short", company: "Acme AB", country: "Sweden", accepts: "on" })))).toEqual(refused("Use at least 10 characters for the password."));
  expect(await jo.run(() => auth.welcome(null, form({ token: token("jo@example.com"), password: PASSWORD, company: "Acme AB", country: "Sweden" })))).toEqual(refused("Tick the box to accept the terms and the data processing agreement."));
  const to = await jo.run(() => auth.welcome(null, form({ token: token("jo@example.com"), password: PASSWORD, company: "Acme AB", country: "Sweden", accepts: "on" })));
  const [{ id: workspace }] = await sql("select id from frondsight.workspaces");
  expect([to, await who(jo)]).toEqual([`/new?workspace=${workspace}`, "jo@example.com"]);
  // Forgotten, and set anew on the phone: the first browser is signed out.
  await phone.run(() => auth.askForReset(null, form({ email: "jo@example.com" })));
  expect(await phone.run(() => auth.reset(null, form({ token: token("jo@example.com"), password: "another long password" })))).toBe("/");
  expect([await who(phone), await who(jo)]).toEqual(["jo@example.com", undefined]);
  // Somebody is invited, comes in, is made an admin.
  expect(await phone.run(() => people.invite(workspace, { email: "sam@example.com", role: "viewer", sites: null }))).toEqual({ ok: true, email: "sam@example.com", role: "viewer" });
  const sam = await signedIn();
  expect(await sam.run(() => auth.joinWorkspace(null, form({ token: token("sam@example.com"), password: PASSWORD })))).toBe(`/workspace/${workspace}`);
  expect(await who(sam)).toBe("sam@example.com");
  expect(await sam.run(() => people.invite(workspace, { email: "x@example.com", role: "viewer", sites: null }))).toEqual(refused("Only an admin can do this. Ask jo@example.com."));
  const [, second] = await peopleOf(workspace);
  expect(await phone.run(() => people.changeMember(workspace, second.id, { role: "admin", sites: null }, []))).toEqual({ ok: true, role: "admin", withdrawn: [], ended: [] });
  // The site writes to those who are ticked.
  await makeSite("s1", { workspace_id: workspace });
  const [first] = await peopleOf(workspace), ticked = form({ weekly_summary: "on" }); ticked.append("reader", first.id); ticked.append("reader", second.id);
  expect(await sam.run(() => saveDelivery("s1", ticked))).toEqual({ ok: true });
  expect(await sql("select alert_emails, weekly_summary from frondsight.sites")).toEqual([{ alert_emails: ["jo@example.com", "sam@example.com"], weekly_summary: true }]);
  // Another address.
  expect(await phone.run(() => account.changeAddress(form({ email: "new@example.com", current: PASSWORD })))).toEqual(refused("The current password is wrong."));
  expect(await phone.run(() => account.changeAddress(form({ email: "new@example.com", current: "another long password" })))).toEqual({ ok: true, email: "new@example.com" });
  expect(await sam.run(() => account.confirmNewAddress(token("new@example.com")))).toEqual(refused("Another account asked for this address. Sign in with that one, then open the link again."));
  expect(await phone.run(() => account.confirmNewAddress(token("new@example.com")))).toEqual({ ok: true, email: "new@example.com" });
  expect([await who(phone), (await sql("select alert_emails from frondsight.sites"))[0].alert_emails]).toEqual(["new@example.com", ["new@example.com", "sam@example.com"]]);
  // No more messages, one more workspace, out of the first one, and gone.
  expect(await phone.run(() => wantThisMail("s1", "alerts", false))).toEqual({ ok: true });
  expect(await phone.run(() => people.leaveWorkspace(workspace))).toEqual({ ok: true, workspace: "Acme AB" });
  const next = await phone.run(() => account.makeWorkspace(null, form({ company: "Second Ltd", country: "Ireland", accepts: "on" })));
  // The trial was used with the first one, and went along with the new address.
  expect(next).toMatch(/^\/workspace\/[0-9a-f-]{36}$/);
  expect(await phone.run(() => account.deleteAccount(null, form({ current: "another long password" })))).toEqual(refused("You are the only admin of “Second Ltd”. Make somebody else an admin there, or delete the workspace first."));
  await sql("update frondsight.workspaces set closed_at = now() where name = 'Second Ltd'");
  expect(await phone.run(() => account.deleteAccount(null, form({ current: "another long password" })))).toBe("/");
  expect([await who(phone), phone.cookies.size, (await sql("select email from frondsight.members")).map(row => row.email)]).toEqual([undefined, 0, ["sam@example.com"]]);
});
it("lets somebody with an account in with the link, from the list, or says no", async () => {
  const workspace = await workspaceIn("active", { name: "Acme" }), other = await workspaceIn("active", { name: "Other" }), boss = await signedIn(await makeMember("boss@example.com", "admin", workspace)), sam = await signedIn(await makeMember("sam@example.com", "admin", other)), nobody = await signedIn();
  await boss.run(() => people.invite(workspace, { email: "sam@example.com", role: "admin", sites: null }));
  const link = token("sam@example.com");
  expect(await nobody.run(() => auth.joinWorkspace(null, form({ token: link, password: PASSWORD })))).toEqual(refused("There is an account for sam@example.com already. Sign in with its password."));
  expect(await nobody.run(() => account.acceptInvitation({ token: link }))).toBe("/login");
  expect(await boss.run(() => account.acceptInvitation({ token: link }))).toEqual(refused("This invitation is for sam@example.com. Sign out, then open the link again."));
  // Signed out, and back at the link. It leads nowhere else.
  const guest = await signedIn(await makeMember("ann@example.com", "viewer", other));
  expect([await who(guest), await guest.run(() => auth.signOutTo(`/join?token=${link}`)), await who(guest)]).toEqual(["ann@example.com", `/join?token=${link}`, undefined]);
  for (const away of ["https://example.com/", "//example.com", "/\\example.com", "javascript:alert(1)", "", undefined]) expect(await guest.run(() => auth.signOutTo(away as string))).toBe("/login");
  expect(await sam.run(() => account.acceptInvitation({ token: link }))).toEqual({ ok: true, to: `/new?workspace=${workspace}` });
  await boss.run(() => people.invite(workspace, { email: "lena@example.com", role: "viewer", sites: null }));
  const [{ id }] = await openInvitations(workspace);
  expect(await sam.run(() => account.declineInvitation({ id }))).toEqual({ ok: true }); expect(await openInvitations(workspace)).toHaveLength(1);
  expect(await nobody.run(() => auth.declineWithLink({ token: token("lena@example.com") }))).toEqual({ ok: true }); expect(await openInvitations(workspace)).toEqual([]);
});
it("is not there on an install for one team, whatever is posted", async () => {
  const workspace = await workspaceIn("active"), boss = await signedIn(await makeMember("boss@example.com", "admin", workspace)); off(); off = () => {};
  const f = form({ email: "x@example.com", token: "x".repeat(43), password: PASSWORD, current: PASSWORD, company: "A", country: "B", accepts: "on" }), NO = refused("This install does not offer that.");
  for (const act of [() => auth.askForSignup(null, f), () => auth.askForReset(null, f), () => auth.welcome(null, f), () => auth.reset(null, f), () => auth.joinWorkspace(null, f), () => auth.declineWithLink({ token: "x".repeat(43) }), () => auth.signOutTo("/join"), () => account.changeAddress(f), () => account.confirmNewAddress("x"), () => account.acceptInvitation({ id: "x" }), () => account.declineInvitation({ id: "x" }),
    () => account.makeWorkspace(null, f), () => account.deleteAccount(null, f), () => people.invite(workspace, { email: "x@example.com", role: "viewer", sites: null }), () => people.resendInvitation(workspace, "x"), () => people.withdrawInvitation(workspace, "x"), () => people.renameWorkspace(workspace, "x"), () => people.leaveWorkspace(workspace)]) expect(await boss.run(act)).toEqual(NO);
});
