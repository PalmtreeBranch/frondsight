import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { from, hostedOn, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { DEAD } from "../lib/accounts/links.ts";
import { newPassword, resetPage } from "../lib/accounts/password.ts";
import { askToSignUp, signUp, welcomePage } from "../lib/accounts/signup.ts";
import { pool } from "../lib/core/db.ts";
import { siteById } from "../lib/core/sites.ts";
import { hasCustomers, isEmpty, ownWorkspace } from "../lib/launch/own.ts";
import { standing } from "../lib/workspace/standing.ts";
import { homeWorkspace } from "../lib/workspace/workspaces.ts";
import { operate } from "../scripts/operator.ts";

let off = () => {};
const service = (over: Record<string, string | undefined> = {}) => { off(); off = hostedOn(over); };
beforeEach(async () => { service(); await reset(); });
afterEach(() => vi.restoreAllMocks());
afterAll(async () => { off(); await stop(); });

/** What a command prints, or the sentence with which it refuses. */
const run = async (...args: string[]) => { const lines: string[] = []; expect(await operate(args, line => lines.push(line)), args[0]).toBe(true); return lines; };
const refused = async (...args: string[]) => { try { await operate(args, () => {}); } catch (error) { return (error as Error).message; } throw new Error(`${args.join(" ")} did not refuse`); };
const headers = from(), PASSWORD = "correct horse battery", COMPANY = { company: "Example Ltd", country: "Sweden", accepts: true };
const tokenOf = (lines: string[]) => new URL(lines.find(line => line.startsWith("https://"))!).searchParams.get("token")!;
const people = () => sql("select m.email, m.password_hash is not null as password, w.name, p.role from frondsight.members m left join frondsight.workspace_members p on p.member_id = m.id left join frondsight.workspaces w on w.id = p.workspace_id order by 1, 3");

describe("the account of whoever runs the service", () => {
  it("is made with one command, before anything else works, and its link leads to a password", async () => {
    // Not one of the settings that customers need is there yet.
    service({ SMTP_URL: undefined, MAIL_FROM: undefined, BILLING_STRIPE_KEY: undefined, BILLING_STRIPE_WEBHOOK_SECRET: undefined, OPERATOR_LAW: undefined });
    expect(await refused("account")).toBe("You have no account of your own here yet. This makes one: account you@example.com");
    expect(await isEmpty()).toBe(true);
    const lines = await run("account", " Jo@Example.com ");
    expect(lines).toEqual(["FrondSight is your own workspace. It has no limit and no end, and jo@example.com is its admin.", "Choose the password here. The link works once, for 1 hour:", expect.stringMatching(/^https:\/\/stats\.example\.com\/reset\?token=\S{43}$/), "Whoever opens it gets in as jo@example.com."]);
    expect(await people()).toEqual([{ email: "jo@example.com", password: false, name: "FrondSight", role: "admin" }]);
    expect(await refused("account")).toBe("jo@example.com has an account, and nobody has chosen a password for it yet. This prints a link for that: account jo@example.com");
    // Nobody can sign in, so the sign-in page still says how it is done.
    expect([await isEmpty(), await hasCustomers()]).toEqual([true, false]);
    expect(await resetPage(tokenOf(lines))).toEqual({ email: "jo@example.com", first: true, google: false });
    const signed = await newPassword({ token: tokenOf(lines), password: PASSWORD, headers });
    expect(signed.id).toBe((await sql("select id from frondsight.members"))[0].id);
    expect(await run("account")).toEqual(["jo@example.com can sign in to FrondSight, your own workspace."]); expect(await isEmpty()).toBe(false);
    await expect(newPassword({ token: tokenOf(lines), password: PASSWORD, headers })).rejects.toThrow(DEAD.reset);
  });
  it("has a workspace that belongs to it, without a trial, a limit or an agreement", async () => {
    await run("account", "jo@example.com");
    const own = (await ownWorkspace())!, [row] = await sql("select name, trial_ends_at, m.email as owner from frondsight.workspaces w left join frondsight.members m on m.id = w.owner_id");
    expect(row).toEqual({ name: "Acme AB", trial_ends_at: null, owner: "jo@example.com" });
    expect(await standing(own.id)).toMatchObject({ state: "open", reports: true }); expect(await sql("select 1 from frondsight.agreements")).toEqual([]);
  });
  it("prints a new link each time and makes nothing twice, also when two people type it at once", async () => {
    const both = await Promise.all([run("account", "jo@example.com"), run("account", "jo@example.com")]);
    expect(await people()).toEqual([{ email: "jo@example.com", password: false, name: "Acme AB", role: "admin" }]);
    expect(both.map(lines => lines[0]).sort()).toEqual(["Acme AB is your own workspace. It has no limit and no end, and jo@example.com is its admin.", "jo@example.com is an admin of Acme AB, your own workspace."]);
    await newPassword({ token: tokenOf(await run("account", "jo@example.com")), password: PASSWORD, headers });
    const again = await run("account", "jo@example.com");
    expect([again[1], again[3]]).toEqual(["For a new password here. The link works once, for 1 hour:", "Whoever opens it gets in as jo@example.com. Until then the password of before counts."]);
    expect(await resetPage(tokenOf(again))).toEqual({ email: "jo@example.com", first: false, google: false });
  });
  it("puts right an address that was typed wrong, as long as nobody has signed in with it", async () => {
    await run("account", "jo@exampel.example"); await run("own-site"); const wrong = tokenOf(await run("account", "jo@exampel.example")), { id } = (await ownWorkspace())!;
    expect((await run("account", "jo@example.com"))[0]).toBe("jo@example.com is now an admin of Acme AB, your own workspace, in place of jo@exampel.example, who never signed in.");
    // The other one is gone, and so is every way in for whoever that is. What was made meanwhile stays.
    expect(await people()).toEqual([{ email: "jo@example.com", password: false, name: "Acme AB", role: "admin" }]); expect(await resetPage(wrong)).toBeUndefined();
    expect(await sql("select w.id, m.email, (select count(*) from frondsight.sites) as sites from frondsight.workspaces w join frondsight.members m on m.id = w.owner_id")).toEqual([{ id, email: "jo@example.com", sites: 1 }]);
    // Somebody who is a customer as well keeps that account. And whoever says it twice wants both.
    await makeMember("kim@example.com", "viewer", await workspaceIn("active", { name: "Example Ltd" })); await sql("update frondsight.members set password_hash = null"); await sql("insert into frondsight.agreements (workspace_id, company, country, accepted_by, terms, dpa) select id, name, 'Sweden', 'x', 'x', 'x' from frondsight.workspaces where name = 'Example Ltd'");
    await run("account", "kim@example.com", "--yes"); expect(await people()).toHaveLength(3);
    expect((await run("account", "sam@example.com"))[0]).toBe("sam@example.com is now an admin of Acme AB, your own workspace, in place of jo@example.com and kim@example.com, who never signed in.");
    expect(await people()).toEqual([{ email: "kim@example.com", password: false, name: "Example Ltd", role: "viewer" }, { email: "sam@example.com", password: false, name: "Acme AB", role: "admin" }]);
  });
  it("lets a second person in only when it is said twice", async () => {
    await newPassword({ token: tokenOf(await run("account", "jo@example.com")), password: PASSWORD, headers });
    expect(await refused("account", "kim@example.com")).toBe("Acme AB is your own workspace already, and it belongs to jo@example.com. kim@example.com would read and change everything in it too. If that is right: account kim@example.com --yes");
    expect(await people()).toHaveLength(1);
    expect((await run("account", "kim@example.com", "--yes"))[0]).toBe("kim@example.com is now an admin of Acme AB, your own workspace.");
    expect(await people()).toEqual(["jo@example.com", "kim@example.com"].map(email => ({ email, password: email.startsWith("jo"), name: "Acme AB", role: "admin" })));
  });
  it("can be that of somebody who is a customer already, or who only reads along", async () => {
    const { workspace } = await makeMember("jo@example.com", "admin", await workspaceIn("trial", { name: "Example Ltd" }));
    await insert("agreements", { workspace_id: workspace, company: "Example Ltd", country: "Sweden", accepted_by: "jo@example.com", terms: "x", dpa: "x" });
    expect(await ownWorkspace()).toBeUndefined(); expect(await refused("account")).toMatch(/^You have no account of your own/);
    expect(await run("account", "jo@example.com")).toEqual(["Acme AB is your own workspace. It has no limit and no end, and jo@example.com is its admin.", "For a new password here. The link works once, for 1 hour:", expect.any(String), "Whoever opens it gets in as jo@example.com. Until then the password of before counts."]);
    // An admin sees every site, also one who was there for a single one before.
    await makeMember("kim@example.com", "viewer", (await ownWorkspace())!.id, ["shop"]);
    expect(await refused("account", "kim@example.com")).toContain("account kim@example.com --yes"); await run("account", "kim@example.com", "--yes");
    expect(await sql("select distinct only_sites from frondsight.workspace_members")).toEqual([{ only_sites: null }]);
    expect(await people()).toEqual([{ email: "jo@example.com", password: true, name: "Acme AB", role: "admin" }, { email: "jo@example.com", password: true, name: "Example Ltd", role: "admin" }, { email: "kim@example.com", password: true, name: "Acme AB", role: "admin" }]);
  });
  it("is the one of before, where an install of one's own became a service", async () => {
    off(); off = () => {}; await makeMember("jo@example.com"); const home = await homeWorkspace(); service();
    expect(await run("account")).toEqual(["jo@example.com can sign in to FrondSight, your own workspace."]); expect((await ownWorkspace())!.id).toBe(home);
    // A workspace where a check ran has nobody in it, and a closed one is gone.
    await sql("update frondsight.workspaces set closed_at = now()"); await insert("workspaces", { name: "Smoke test" }); expect(await ownWorkspace()).toBeUndefined();
  });
  it("gets a workspace with a name that can stand in a mail, whatever the company is called", async () => {
    for (const [name, is] of [["Example https://example.com", "FrondSight"], ["A".repeat(80), "A".repeat(60)], ["Acme A/S", "Acme A/S"]]) { await reset(); service({ OPERATOR_NAME: name }); await run("account", "jo@example.com"); expect((await ownWorkspace())!.name, name).toBe(is); }
  });
  it("needs an address that can be one, and the address of the service", async () => {
    expect(await refused("account", "jo")).toBe("Write a complete email address."); expect(await refused("account", "a@example.com", "b@example.com")).toBe("Write it like this: account [email]");
    service({ PUBLIC_URL: undefined }); expect(await refused("account", "jo@example.com")).toBe("Set PUBLIC_URL first, because the link begins with it."); expect(await people()).toEqual([]);
  });
});

describe("the site of the service itself", () => {
  it("is made once, in one's own workspace, for the address of the service", async () => {
    expect(await refused("own-site")).toBe("A site needs a workspace, and you have none of your own yet. First: account you@example.com");
    await run("account", "jo@example.com");
    const all = await Promise.all(Array.from({ length: 8 }, () => run("own-site"))), id = all[0][1].slice("OWN_SITE=".length), said = (word: string) => `${word} a site for the public pages of this service in your own workspace. It counts their visits once .env has this line, and after a start:`;
    expect(all.map(lines => lines[0]).sort()).toEqual([said("Made"), ...Array(7).fill(said("There is"))]); expect(new Set(all.map(lines => lines[1]))).toEqual(new Set([`OWN_SITE=${id}`]));
    expect(await sql("select id, name, hostnames, timezone, retention_months from frondsight.sites")).toEqual([{ id, name: "stats.example.com", hostnames: ["stats.example.com"], timezone: "UTC", retention_months: 24 }]);
    expect((await siteById(id))!.workspace_id).toBe((await ownWorkspace())!.id);
  });
  it("is not one that a customer has made for the same address", async () => {
    await makeSite("foreign", { hostnames: ["stats.example.com"] }); await run("account", "jo@example.com");
    expect((await run("own-site"))[1]).not.toBe("OWN_SITE=foreign");
    service({ PUBLIC_URL: "https://www.example.com" }); const site = (await run("own-site"))[1].slice("OWN_SITE=".length); expect((await siteById(site, true))!.hostnames).toEqual(["example.com"]);
  });
});

describe("the door", () => {
  const SHUT = /^Signing up is not open yet\. Try again later, or write to support@example\.com\.$/;
  it("keeps strangers out, and lets in whoever got a link by hand", async () => {
    service({ SIGNUP: "off" });
    expect(() => askToSignUp({ email: "new@example.com", headers }, () => {})).toThrow(SHUT);
    const lines = await run("invite", " New@example.com ");
    expect(lines).toEqual(["new@example.com can sign up with this link, also while strangers cannot. It works once, for 24 hours:", expect.stringMatching(/^https:\/\/stats\.example\.com\/welcome\?token=\S{43}$/), "Send it to that address and to nobody else."]);
    expect(await welcomePage(tokenOf(lines))).toMatchObject({ email: "new@example.com" }); expect(await hasCustomers()).toBe(false);
    await signUp({ token: tokenOf(lines), password: PASSWORD, ...COMPANY, headers });
    expect(await people()).toEqual([{ email: "new@example.com", password: true, name: "Example Ltd", role: "admin" }]);
    // Somebody is here now, so nothing is being set up any more. They are a customer, and not whoever runs it.
    expect([await hasCustomers(), await isEmpty(), await ownWorkspace()]).toEqual([true, false, undefined]);
    expect(await refused("invite", "new@example.com")).toBe("new@example.com has an account already. For a new password: link new@example.com");
  });
  it("opens nothing as long as a setting is missing", async () => {
    service({ OPERATOR_LAW: undefined }); expect(await refused("invite", "new@example.com")).toMatch(/^Nobody can sign up as long as something is missing: Set OPERATOR_LAW to /);
    expect(await sql("select 1 from frondsight.mail_links")).toEqual([]);
  });
  it("says neither of the two when the database does not answer", async () => {
    vi.spyOn(pool(), "query").mockImplementation(() => { throw new Error("away"); }); vi.spyOn(pool(), "connect").mockImplementation(() => { throw new Error("away"); });
    expect([await hasCustomers(), await isEmpty()]).toEqual([true, false]);
  });
});
