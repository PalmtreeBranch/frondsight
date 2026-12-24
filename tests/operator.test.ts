import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { openMailbox, type Mailbox } from "./mailbox.ts";
import { HELP, operate } from "../scripts/operator.ts";
import { cancelPlan, closeCheckout } from "../lib/billing/billing.ts";
import { checkBilling, setUpBilling } from "../lib/billing/setup.ts";
import { sha256 } from "../lib/core/secret.ts";
import { date } from "../lib/format.ts";
import { closeSite, closeWorkspace } from "../lib/workspace/close.ts";
import { writeToAdmins } from "../lib/workspace/notices.ts";
import { standing } from "../lib/workspace/standing.ts";

// Written by others. Here they do what the contract says about them, as far as the commands can tell.
vi.mock("../lib/workspace/notices.ts", () => ({ writeToAdmins: vi.fn(async (workspace: string, kind: string, _facts?: Record<string, string>, period?: string) => { if (period) await insert("notices", { workspace_id: workspace, kind, period }); return true; }) }));
vi.mock("../lib/billing/billing.ts", async original => ({ ...(await original<object>()), closeCheckout: vi.fn(async () => {}), cancelPlan: vi.fn(async (workspace: string) => { await sql("update frondsight.billing set cancel_at = period_end where workspace_id = $1", [workspace]); }) }));
vi.mock("../lib/billing/setup.ts", () => ({ setUpBilling: vi.fn(async (say: (line: string) => void) => say("Made 3 products.")), checkBilling: vi.fn(async (say: (line: string) => void) => say("Everything fits.")) }));

const root = fileURLToPath(new URL("..", import.meta.url)), files = mkdtempSync(join(tmpdir(), "operator-")), NOBODY = "00000000-0000-4000-8000-000000000000";
let off = () => {}, box: Mailbox;
beforeAll(async () => { box = await openMailbox(); });
beforeEach(async () => { await reset(); off = hostedOn({ SMTP_URL: box.url }); box.letters.length = 0; });
afterEach(() => { off(); vi.clearAllMocks(); });
afterAll(async () => { rmSync(files, { recursive: true }); await box.close(); await stop(); });

/** Everything a command prints, line by line. */
async function run(...args: string[]): Promise<string[]> { const lines: string[] = []; expect(await operate(args, line => lines.push(line), line => lines.push(line)), args[0]).toBe(true); return lines; }
/** The sentence with which it refuses, and what it printed before that. */
async function refused(...args: string[]): Promise<string> { const lines: string[] = []; try { await operate(args, line => lines.push(line)); } catch (error) { return [...lines, (error as Error).message].join("\n"); } throw new Error(`${args.join(" ")} did not refuse: ${lines.join("\n")}`); }
const row = async (id: string) => (await sql("select * from frondsight.workspaces where id = $1", [id]))[0];
const day = (days: number) => date(inDays(days), "UTC");
/** The program itself, in plain Node, the way the image starts it. */
const program = (args: string[], env: Record<string, string | undefined> = {}, input = "") => {
  const { status, stdout, stderr } = spawnSync(process.execPath, ["scripts/frondsight.ts", ...args], { cwd: root, encoding: "utf8", input, env: { ...process.env, NODE_OPTIONS: "", ...env } });
  return { status, stdout, stderr };
};

const EVERY: string[][] = [["workspaces"], ["workspace", NOBODY], ["gift", NOBODY, "growth"], ["trial", NOBODY, "7"], ["lift", NOBODY], ["suspend", NOBODY, "spam"], ["resume", NOBODY], ["close", NOBODY], ["reopen", NOBODY], ["reopen-site", "s1"], ["admin", NOBODY, "jo@example.com"], ["owner", NOBODY, "jo@example.com"], ["link", "jo@example.com"], ["mail", "jo@example.com"], ["announce", "news.txt"], ["billing", "setup"], ["billing", "check"], ["removals", "export", "2026-12-20"], ["removals", "apply", "file.json"], ["account"], ["account", "jo@example.com"], ["own-site"], ["invite", "jo@example.com"]];

describe("an install of one's own", () => {
  const OWN = `Usage:
  migrate            Create or update the tables. The app also does this when it starts.
  demo               Add a site called Demo with six months of made-up data. Running it again replaces that site.
  password <email>   Set a new password for someone who is locked out.
  owner <email>      Hand this install over to somebody, when its owner is gone.
`;
  it("refuses every other command of the operator, and nothing is asked or changed", async () => {
    hostedOn({ HOSTED: undefined });
    const site = await makeSite();
    for (const args of EVERY.filter(([name]) => name !== "owner")) { await expect(operate(args), args.join(" ")).rejects.toThrow(/^"[a-z-]+" belongs to FrondSight as a service with many customers, where HOSTED is on\./); }
    expect(new Set(EVERY.map(([name]) => name))).toEqual(new Set([...HELP.matchAll(/^ {2}([a-z-]+) /gm)].map(match => match[1])));
    expect((await sql("select id, closed_at from frondsight.sites"))).toEqual([{ id: site.id, closed_at: null }]);
    // Also without any database.
    const { status, stdout, stderr } = program(["workspaces"], { HOSTED: undefined, DATABASE_URL: undefined });
    expect([status, stdout]).toEqual([1, ""]); expect(stderr).toMatch(/^"workspaces" belongs to .*HOSTED is on.*\n$/);
  });
  it("has the commands it always had, and hears of no others", async () => {
    hostedOn({ HOSTED: undefined });
    expect(program([], { DATABASE_URL: undefined })).toEqual({ status: 0, stdout: OWN, stderr: "" });
    for (const args of [["nonsense"], ["password"], ["constructor"]]) expect(program(args), args[0]).toEqual({ status: 1, stdout: OWN, stderr: "" });
    expect(program(["migrate"])).toEqual({ status: 0, stdout: "The database is up to date.\n", stderr: "" });
    await makeMember("jo@example.com");
    expect(program(["password", "Jo@Example.com"]).stdout).toMatch(/^New password for jo@example\.com: \S{12,}\n$/);
    expect(program(["password", "kim@example.com"])).toEqual({ status: 1, stdout: "", stderr: "Nobody signs in as kim@example.com.\n" });
  });
  it("can be handed over on the server, without the id of a workspace and without a mail", async () => {
    hostedOn({ HOSTED: undefined }); const ann = await makeMember("ann@example.com"), kim = await makeMember("kim@example.com", "admin"), eve = await makeMember("eve@example.com", "editor"), { workspace } = ann, owns = async () => (await row(workspace)).owner_id;
    await sql("update frondsight.workspace_members set only_sites = '{gone}' where member_id = $1", [eve.id]);
    expect(program(["owner", "Kim@Example.com"])).toEqual({ status: 0, stdout: "kim@example.com owns this install now. Before that it was ann@example.com, who stays an admin.\nNobody was told by mail. Tell the other admins yourself: ann@example.com.\n", stderr: "" }); expect(await owns()).toBe(kim.id);
    expect(await run("owner", workspace, "kim@example.com")).toEqual(["kim@example.com owns this install already."]); expect(await refused("owner", "sam@example.com")).toBe("Nobody signs in as sam@example.com. An admin has to add them first."); expect(await refused("owner")).toBe("Write it like this: owner <email>"); expect(await refused("owner", "kim")).toBe("Write a complete email address.");
    // Whoever is left alone with nobody who could make them an admin gets both at once, when it is said twice.
    expect(await refused("owner", "eve@example.com")).toBe("eve@example.com is no admin here, and the owner is one. As an admin they read and change everything. If that is right: owner eve@example.com --yes"); expect(await owns()).toBe(kim.id);
    expect(await run("owner", "eve@example.com", "--yes")).toEqual(["eve@example.com owns this install now. Before that it was kim@example.com, who stays an admin.", "Nobody was told by mail. Tell the other admins yourself: ann@example.com, kim@example.com."]);
    expect(await sql("select role, only_sites from frondsight.workspace_members where member_id = $1", [eve.id])).toEqual([{ role: "admin", only_sites: null }]); expect(writeToAdmins).not.toHaveBeenCalled();
    await sql("delete from frondsight.members where id = any($1)", [[ann.id, kim.id]]); await sql("update frondsight.workspaces set owner_id = null"); await sql("update frondsight.workspace_members set role = 'viewer'"); expect(await run("owner", "eve@example.com", "--yes")).toEqual(["eve@example.com owns this install now.", "Nobody was told by mail."]);
  });
});

describe("the commands of the operator", () => {
  it("run in plain Node, and stand in the help of a service", async () => {
    const id = await workspaceIn("trial", { name: "Acme" });
    const help = program([]); expect(help.status).toBe(0); expect(help.stdout).toContain("password <email>"); expect(help.stdout.endsWith(`\n\n${HELP}\n`)).toBe(true);
    expect(program(["nonsense"]).status).toBe(1);
    const list = program(["workspaces", "acme"]); expect(list.stderr).toBe(""); expect(list.status).toBe(0); expect(list.stdout).toContain(id);
    expect(program(["workspace", NOBODY])).toEqual({ status: 1, stdout: "", stderr: "There is no workspace with this id.\n" });
    expect(program(["workspaces"], { HOSTED: "onn" }).stderr).toContain("HOSTED is \"onn\"");
  });
  it("say how they are written when words are missing or too many", async () => {
    const id = await workspaceIn("trial");
    for (const args of [["workspace"], ["workspace", id, "x"], ["gift", id], ["gift", id, "growth", "3", "x"], ["trial", id], ["trial", id, "7", "days"], ["lift"], ["suspend", id], ["resume"], ["close"], ["reopen"], ["reopen-site"], ["admin", id], ["owner", id], ["owner", "jo@example.com"], ["link"], ["mail"], ["announce"], ["billing"], ["removals"], ["removals", "export"], ["announce", "a.txt", "--now"], ["account", "a@example.com", "b@example.com"], ["own-site", "x"], ["invite"]]) expect(await refused(...args), args.join(" ")).toMatch(new RegExp(`^Write it like this: ${args[0]} `));
    for (const args of [["billing", "start"], ["removals", "show", "x"]]) expect(await refused(...args)).toMatch(/^Write it like this: /);
    expect(await operate(["nonsense"])).toBe(false); expect(await operate(["toString"])).toBe(false);
  });
  it("want the id of a workspace that is there", async () => {
    const closed = await workspaceIn("closed", { name: "Beta" });
    await insert("removed", { kind: "workspace", id: "11111111-1111-4111-8111-111111111111", at: new Date("2026-03-04T12:00:00Z") });
    for (const [name, ...rest] of [["workspace"], ["gift", "growth"], ["trial", "7"], ["lift"], ["suspend", "spam"], ["resume"], ["close"], ["reopen"], ["admin", "jo@example.com"], ["owner", "jo@example.com"]]) {
      expect(await refused(name, "acme", ...rest), name).toBe("\"acme\" is not the id of a workspace. Look it up with: workspaces acme");
      expect(await refused(name, NOBODY, ...rest), name).toBe("There is no workspace with this id.");
      expect(await refused(name, "11111111-1111-4111-8111-111111111111", ...rest), name).toBe("This workspace was deleted on 4 Mar 2026.");
      if (!["workspace", "reopen"].includes(name)) expect(await refused(name, closed, ...rest), name).toBe(`Beta is closed since ${day(-1)}. To bring it back first: reopen ${closed}`);
    }
    expect((await row(closed)).closed_at).not.toBeNull();
  });
});

describe("workspaces", () => {
  it("shows each with its standing and use, the latest last, and finds them by what a customer writes", async () => {
    const [acme, beta, gamma] = [await workspaceIn("active", { name: "Acme" }, { customer_id: "cus_acme", subscription_id: "sub_acme" }), await workspaceIn("trial", { name: "Beta Shop" }), await workspaceIn("closed", { name: "Gamma" })];
    await insert("usage", { workspace_id: acme, day: new Date().toISOString().slice(0, 10), events: 12_345 });
    await makeSite("acme-shop", { workspace_id: acme, name: "Front page", hostnames: ["www.acme.example"] });
    const jo = await makeMember("jo@example.com", "admin", acme); await makeMember("jo@example.com", "viewer", beta); await makeMember("alone@example.com", "admin", null);
    await insert("invitations", { workspace_id: acme, email: "sam@example.com", role: "viewer", token_hash: "x", invited_by: jo.id, expires_at: inDays(3) });
    await insert("agreements", { workspace_id: beta, company: "Beta Holding AB", country: "Sweden", accepted_by: "jo@example.com", terms: "t", dpa: "d" });
    const all = await run("workspaces");
    expect(all).toEqual([
      "Id                                    Standing                Events this month  Name",
      `${acme}  active, 500,000 events  12,345 of 500,000  Acme`,
      `${beta}  trial                   0 of 1,000,000     Beta Shop`,
      `${gamma}  closed                  0                  Gamma`,
      "", "3 workspaces: 1 active, 1 trial, 1 closed.",
    ]);
    const found = async (...words: string[]) => (await run("workspaces", ...words)).map(line => line.split("  ")[0]).filter(id => /^[0-9a-f-]{36}$/.test(id));
    for (const text of ["acme", "ACME", acme, acme.toUpperCase(), "cus_acme", "sub_acme", "acme-shop", "front PAGE", "acme.example", "sam@"]) expect(await found(text), text).toEqual([acme]);
    expect(await found("Jo@Example.com")).toEqual([acme, beta]); expect(await found("beta", "holding")).toEqual([beta]);
    // A sign that means something in a search of the database is only a sign here.
    for (const text of ["%", "_cme", "acme%", "' or true --", "cus_"]) expect(await run("workspaces", text), text).toEqual([`No workspace fits "${text}".`]);
    expect(await run("workspaces", "alone@example.com")).toEqual(["No workspace fits \"alone@example.com\".", "alone@example.com has an account and is in no workspace."]);
    await reset(); expect(await run("workspaces")).toEqual(["There is no workspace yet."]);
  });
  it("prints what customers wrote without what would rewrite the screen, and never a password", async () => {
    const id = await workspaceIn("trial", { name: "Acme\u001b[2J\u001b[1;1H\r\nroot# \u202eevil" }), site = await makeSite("s1", { workspace_id: id, name: "Shop\u0007\u009b31m" });
    await insert("sources", { site_id: site.id, name: "Orders\u001b]0;x\u0007", address_enc: "secret-address", mapping: "{}", last_error: "could not reach postgres://reader:pass/w@rd@db.example.com:5432/shop\u001b[31m" });
    const text = [...await run("workspaces"), ...await run("workspace", id), ...await run("trial", id, "30"), await refused("resume", id)].join("\n");
    expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e]/); expect(text).not.toContain("pass/w@rd"); expect(text).not.toContain("secret-address");
    expect(text).toContain("could not reach postgres://db.example.com:5432/shop"); expect(text).toContain("Acme [2J [1;1H root#");
  });
});

describe("workspace", () => {
  it("shows everything about one that helps to answer its people", async () => {
    const now = new Date(), month = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "long", year: "numeric" }).format(now);
    const id = await workspaceIn("active", { name: "Acme", created_at: inDays(-400) }, { customer_id: "cus_acme", subscription_id: "sub_acme", checked_at: new Date(+now - 7_200_000) });
    const jo = await makeMember("jo@example.com", "admin", id); await makeMember("kim@example.com", "viewer", id);
    await insert("invitations", { workspace_id: id, email: "sam@example.com", role: "viewer", token_hash: "hash-of-token", invited_by: jo.id, expires_at: inDays(3) });
    await insert("agreements", { workspace_id: id, company: "Acme AB", country: "Sweden", company_number: "SE1", accepted_by: "jo@example.com", terms: "t", dpa: "d" });
    await makeSite("shop", { workspace_id: id, name: "Shop" }); await makeSite("old", { workspace_id: id, name: "Old shop", closed_at: inDays(-1), delete_after: inDays(6) });
    await insert("events", { site_id: "shop", ts: new Date(+now - 300_000), name: "$pageview", source: "browser" });
    await insert("sources", { site_id: "shop", name: "Orders", address_enc: "x", mapping: "{}", last_error: "The database did not answer in time." });
    await insert("sources", { site_id: "shop", name: "People", address_enc: "x", mapping: "{}", last_ok_at: new Date(+now - 60_000) }); await insert("sources", { site_id: "shop", name: "Unused", address_enc: "x", mapping: "{}", enabled: false });
    await insert("stripe_connections", { site_id: "shop", key_enc: "x", key_end: "1234", heard_at: now });
    await insert("usage", { workspace_id: id, day: now.toISOString().slice(0, 10), events: 250_000, bytes: 3 * 1_048_576, refused: 12 });
    await insert("notices", { workspace_id: id, kind: "usage-80", period: "2026-11/500000", sent_at: inDays(-20) }); await insert("notices", { workspace_id: id, kind: "announcement", period: "f".repeat(64), sent_at: inDays(-2) });
    expect(await run("workspace", id)).toEqual([
      "Acme", id, "", `500,000 events a month. It renews on ${day(20)}.`, `Made on ${day(-400)}. Trial until ${day(-26)}. A launch made room on ${day(-39)}.`,
      `250,000 of 500,000 events in ${month} (50%), 3.0 MB. 12 were refused.`, `Agreement with Acme AB, Sweden, SE1. Accepted by jo@example.com on ${day(0)}.`, "Stripe: cus_acme, sub_acme, active. Asked 2 h ago.",
      "", "People", `  jo@example.com   owner   since ${day(0)}`, `  kim@example.com  viewer  since ${day(0)}`,
      "", "Invited", `  sam@example.com  viewer  until ${day(3)}  by jo@example.com`,
      "", "Sites", "  shop  Shop      last event 5 min ago", `  old   Old shop  closed since ${day(-1)}, deleted from ${day(6)} on`,
      "", "What they read", "  shop  Database Orders  error: The database did not answer in time.", "  shop  Database People  read 1 min ago", "  shop  Database Unused  switched off", "  shop  Stripe           not read yet",
      "", "Events by month", `  ${month}  250,000  12 refused`,
      "", "Messages to its admins", `  ${day(-2)}  announcement`, `  ${day(-20)}  usage-80      2026-11/500000`,
    ].map(line => (line === `  ${day(-2)}  announcement` ? `  ${day(-2).padEnd(day(-20).length)}  announcement` : line === `  ${day(-20)}  usage-80      2026-11/500000` ? `  ${day(-20).padEnd(day(-2).length)}  usage-80      2026-11/500000` : line)));
  });
  it("shows the names of their own as their page does, and finds them by such a name", async () => {
    const id = await workspaceIn("active", { name: "Acme" }), other = await workspaceIn("active", { name: "Beta" }); await makeSite("shop", { workspace_id: id, name: "Shop" }); await makeSite("else", { workspace_id: other, name: "Else" });
    expect(await run("workspace", id)).not.toContain("Names of their own");
    await insert("site_names", { site_id: "shop", name: "stats.acme.com", state: "good", good_until: inDays(14), certificate_until: inDays(80), checked_at: new Date(), created_at: inDays(-2) });
    await insert("site_names", { site_id: "shop", name: "visits.acme.com", error: "elsewhere", found: JSON.stringify({ to: "other.example.net" }) }); await insert("site_names", { site_id: "else", name: "stats.beta.com" });
    const said = (await run("workspace", id)).join("\n"); expect(said).toContain("Names of their own\n  shop  stats.acme.com   stats.acme.com is ready. Replace the tag");
    expect(said).toContain("  shop  visits.acme.com  visits.acme.com leads to other.example.net, and it has to lead to "); expect(said).not.toContain("beta");
    expect((await run("workspaces", "Stats.Acme")).filter(line => line.includes(id))).toHaveLength(1); expect((await run("workspaces", "stats.acme")).join("\n")).not.toContain(other);
    const undo = hostedOn({ SMTP_URL: box.url, OWN_DOMAIN_TARGET: "off" }); try { expect(await run("workspace", id)).not.toContain("Names of their own"); } finally { undo(); }
  });
  it("says in words how each kind stands", async () => {
    const says = async (...of: Parameters<typeof workspaceIn>) => (await run("workspace", await workspaceIn(...of)))[3];
    expect(await says("open")).toBe("Open without a plan, a limit or an end.");
    expect(await says("trial")).toBe(`In its trial until ${day(10)}.`);
    expect(await says("active", {}, { cancel_at: inDays(5) })).toBe(`500,000 events a month. It ends on ${day(5)}.`);
    expect(await says("active", {}, { plan: "made-by-hand", events: 5_000_000 })).toBe(`5,000,000 events a month. It renews on ${day(20)}.`);
    expect(await says("open", { gift_plan: "scale" })).toBe("1,000,000 events a month, as a gift. It has no end.");
    expect(await says("past_due")).toBe(`500,000 events a month. A payment is open. Without it, the plan counts as ended after ${day(11)}.`);
    expect(await says("new")).toBe(`Without a plan since ${day(-1)}, so nothing is taken in. It is deleted from ${day(59)} on.`);
    expect(await says("ended")).toBe(`Its trial ended on ${day(-3)}, so nobody can read its reports. Events are taken in until ${day(11)}, and it is deleted from ${day(57)} on.`);
    expect(await says("ended", { ended_at: inDays(-20) })).toBe(`Its trial ended on ${day(-20)}, so nobody can read its reports. No events have been taken in since ${day(-6)}, and it is deleted from ${day(40)} on.`);
    expect(await says("suspended")).toBe(`Suspended since ${day(-1)}: Test. Nobody can read its reports, and nothing is taken in.`);
    expect(await says("suspended", { trial_ends_at: inDays(-5), ended_at: inDays(-5) })).toMatch(new RegExp(`Its time goes on meanwhile, so it is deleted from ${day(55)} on\\.$`));
    expect(await says("closed")).toBe(`Closed since ${day(-1)}. For its people it no longer exists. Its data is deleted from ${day(6)} on.`);
    off(); off = hostedOn({ BILLING_STRIPE_KEY: "none" });
    expect(await says("trial")).toBe("Open without a limit, because this install has no plans.");
  });
});

describe("gift, trial and lift", () => {
  it("give a plan for nothing, with and without an end, and take it back", async () => {
    const id = await workspaceIn("ended", { name: "Acme" });
    expect((await standing(id, true)).reports).toBe(false);
    const until = new Date(); until.setUTCMonth(until.getUTCMonth() + 3);
    const said = await run("gift", id, "500000", "3"), stored = await row(id);
    expect(said[0]).toBe(`Acme (${id})`); expect(said[1]).toMatch(/^500,000 events a month, as a gift\. It ends on /); expect(said).toHaveLength(2);
    expect(Math.abs(+stored.gift_until - +until)).toBeLessThan(4 * 86_400_000); expect([stored.gift_plan, stored.ended_at]).toEqual(["growth", null]);
    // Not remembered from before: the reports are open at once in this process, and within ten seconds in the others.
    expect((await standing(id)).reports).toBe(true);
    expect(await run("gift", id, "scale")).toEqual([`Acme (${id})`, "1,000,000 events a month, as a gift. It has no end."]);
    expect((await run("gift", id, "off"))[1]).toBe(`Its plan ended on ${day(0)}, so nobody can read its reports. Events are taken in until ${day(14)}, and it is deleted from ${day(60)} on.`);
    // The plan stays written down, or somebody who never had a trial would count as new, where nothing is taken in.
    expect((await row(id)).gift_plan).toBe("scale");
    expect(await refused("gift", id, "off")).toBe("Acme has no gift that still runs.");
    expect(await refused("gift", id, "gold")).toBe("There is no plan with \"gold\" events. Write 100000, 500000, 1000000, 2000000, 5000000, 10000000, or off to end a gift.");
    expect(await refused("gift", id, "300,000")).toMatch(/^There is no plan with 300,000 events\. Write 100000, /);
    // By its events, however they are written, and also one that nobody can buy yet.
    for (const events of ["2000000", "2,000,000", "2_000_000", "m2"]) { expect((await run("gift", id, events))[1], events).toBe("2,000,000 events a month, as a gift. It has no end."); expect((await row(id)).gift_plan).toBe("m2"); }
    for (const months of ["0", "-1", "1.5", "121", "x", "1e1"]) expect(await refused("gift", id, "growth", months), months).toBe("Write a whole number of months from 1 to 120.");
  });
  it("say that a plan is paid all the same, and that there are no plans yet", async () => {
    const id = await workspaceIn("active", { name: "Acme" });
    expect((await run("gift", id, "scale")).at(-1)).toMatch(/^The plan it pays for goes on besides, and the larger of the two counts\./);
    off(); off = hostedOn({ BILLING_STRIPE_KEY: "none" });
    expect((await run("gift", id, "scale")).at(-1)).toBe("This install has no plans yet. The gift counts from the day it has.");
  });
  it("make a trial longer and never shorter", async () => {
    const id = await workspaceIn("ended", { name: "Acme" });
    expect(await run("trial", id, "7")).toEqual([`Acme (${id})`, `In its trial until ${day(7)}.`]); expect((await row(id)).ended_at).toBeNull();
    expect(await run("trial", id, "3")).toEqual([`Acme (${id})`, `In its trial until ${day(7)}.`, "Its trial already lasts longer than that, so it stays as it was."]);
    expect(await run("trial", id, "30")).toEqual([`Acme (${id})`, `In its trial until ${day(30)}.`]);
    // One that was made before there were plans.
    expect(await run("trial", await workspaceIn("open"), "14")).toEqual([expect.any(String), `In its trial until ${day(14)}.`, "It had no end before. From now on it needs a plan when the trial is over."]);
    for (const days of ["0", "366", "a week"]) expect(await refused("trial", id, days)).toBe("Write a whole number of days from 1 to 365.");
  });
  it("lift the ceiling until the end of this month in UTC", async () => {
    const id = await workspaceIn("active", { name: "Acme" }), next = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1));
    expect((await run("lift", id)).at(-1)).toBe(`Until ${date(+next - 1, "UTC")} it can take in up to 5,000,000 events a month. What was turned away before stays lost.`);
    expect((await row(id)).lifted_until).toEqual(next); expect((await standing(id)).ceiling).toBe(5_000_000);
    expect(await refused("lift", await workspaceIn("open", { name: "Beta" }))).toBe("Beta has no limit that could be lifted. Open without a plan, a limit or an end.");
  });
});

describe("suspend and resume", () => {
  it("lock first, then cancel the plan, and tell the admins why", async () => {
    const id = await workspaceIn("active", { name: "Acme" }); await makeMember("jo@example.com", "admin", id);
    vi.mocked(cancelPlan).mockImplementationOnce(async workspace => { expect((await row(workspace)).suspended_at).not.toBeNull(); expect(writeToAdmins).not.toHaveBeenCalled(); await sql("update frondsight.billing set cancel_at = period_end where workspace_id = $1", [workspace]); });
    expect(await run("suspend", id, "Sends", "mail", "that", "nobody", "asked", "for.")).toEqual([
      `Acme (${id})`, `Suspended since ${day(0)}: Sends mail that nobody asked for. Nobody can read its reports, and nothing is taken in.`, "Sign-ins stay, and so does the data. It counts everywhere within ten seconds.",
      `Its plan is cancelled and ends on ${day(20)}. Nothing is paid back by itself.`, "A mail went to its admins: jo@example.com.",
    ]);
    expect(cancelPlan).toHaveBeenCalledExactlyOnceWith(id); expect(vi.mocked(writeToAdmins).mock.calls).toEqual([[id, "suspended", { reason: "Sends mail that nobody asked for." }]]);
    expect(await standing(id)).toMatchObject({ state: "suspended", reports: false, collects: false });
    // Once more changes the reason, and nobody reads it twice.
    const since = (await row(id)).suspended_at; await run("suspend", id, "Spam"); expect([(await row(id)).suspended_at, (await row(id)).suspended_for]).toEqual([since, "Spam"]); expect(writeToAdmins).toHaveBeenCalledTimes(1);

    expect(await run("resume", id)).toEqual([`Acme (${id})`, `500,000 events a month. It ends on ${day(20)}.`, `Its plan was cancelled and ends on ${day(20)}, unless an admin of the workspace keeps it.`, "A mail went to its admins: jo@example.com."]);
    expect(vi.mocked(writeToAdmins).mock.lastCall).toEqual([id, "resumed", {}]); expect(await row(id)).toMatchObject({ suspended_at: null, suspended_for: null }); expect((await standing(id)).reports).toBe(true);
    expect(await refused("resume", id)).toBe("Acme is not suspended.");
  });
  it("stay locked when Stripe does not answer, and say what is left to do", async () => {
    const id = await workspaceIn("active", { name: "Acme" }); await makeMember("jo@example.com", "admin", id);
    vi.mocked(cancelPlan).mockRejectedValueOnce(new Error("Stripe did not answer."));
    const text = await refused("suspend", id, "Spam");
    expect(text).toContain("A mail went to its admins"); expect(text).not.toContain("is cancelled"); expect(text).toMatch(/Its plan could not be cancelled, so it is still paid for: Stripe did not answer\. Run the command again, or cancel the plan at Stripe\.$/);
    expect((await row(id)).suspended_at).not.toBeNull();
    expect((await run("suspend", id, "Spam")).join()).toContain(`Its plan is cancelled and ends on ${day(20)}`); expect(cancelPlan).toHaveBeenCalledTimes(2); expect(writeToAdmins).toHaveBeenCalledTimes(1);
  });
  it("name the admins whom no mail reached", async () => {
    const id = await workspaceIn("trial", { name: "Acme" });
    vi.mocked(writeToAdmins).mockResolvedValue(false);
    expect((await run("suspend", id, "Spam")).at(-1)).toBe("It has no admin who could be told.");
    await makeMember("jo@example.com", "admin", id); await makeMember("kim@example.com", "viewer", id);
    expect((await run("resume", id)).at(-1)).toBe("Its admins could not be told by mail. Write to them yourself: jo@example.com.");
    vi.mocked(writeToAdmins).mockReset().mockImplementation(async (workspace, kind, _facts, period) => { if (period) await insert("notices", { workspace_id: workspace, kind, period }); return true; });
  });
});

describe("close, reopen and reopen-site", () => {
  it("delete as an admin would, and bring back what is not gone yet", async () => {
    const id = await workspaceIn("active", { name: "Acme" }); await makeMember("jo@example.com", "admin", id); await makeSite("shop", { workspace_id: id, name: "Shop" });
    expect(await run("close", id)).toEqual([`Acme (${id})`, `Closed since ${day(0)}. For its people it no longer exists. Its data is deleted from ${day(7)} on.`, `Until then you can bring it back: reopen ${id}`]);
    expect(closeCheckout).toHaveBeenCalledTimes(1); expect(cancelPlan).toHaveBeenCalledTimes(1); expect((await standing(id)).state).toBe("closed");
    expect(await run("reopen", id)).toEqual([`Acme (${id})`, `500,000 events a month. It ends on ${day(20)}.`, "A mail went to its admins: jo@example.com."]);
    expect(vi.mocked(writeToAdmins).mock.lastCall).toEqual([id, "resumed", {}]);
    expect(await refused("reopen", id)).toBe("Acme is not closed.");
    await closeSite("shop");
    expect(await run("reopen-site", "shop")).toEqual(["The site Shop (shop) of Acme is back. Nobody was told by mail."]);
    await closeSite("shop"); await closeWorkspace(id);
    expect((await run("reopen-site", "shop")).at(-1)).toBe(`Its workspace is still closed. To bring that back as well: reopen ${id}`);
    await sql("update frondsight.workspaces set delete_after = now() where id = $1", [id]);
    expect(await refused("reopen", id)).toMatch(/^There is no closed workspace with this id that can still be opened\./);
    expect(await refused("reopen-site", "nowhere")).toMatch(/^There is no closed site with this id/);
  });
});

describe("owner", () => {
  it("hands a workspace over to another of its admins, and tells them all", async () => {
    const id = await workspaceIn("active", { name: "Acme" }), jo = await makeMember("jo@example.com", "admin", id), kim = await makeMember("kim@example.com", "admin", id); await makeMember("eve@example.com", "editor", id); await makeMember("sam@example.com"); await sql("update frondsight.workspaces set owner_id = $2 where id = $1", [id, jo.id]);
    expect(await run("owner", id, "Kim@Example.com")).toEqual(["kim@example.com owns Acme now. Before that it was jo@example.com, who stays an admin.", "A mail went to its admins: jo@example.com, kim@example.com."]); expect((await row(id)).owner_id).toBe(kim.id);
    expect(writeToAdmins).toHaveBeenCalledExactlyOnceWith(id, "owner", { to: "kim@example.com", was: "jo@example.com" }); expect(await run("workspace", id)).toContain(`  kim@example.com  owner   since ${day(0)}`);
    // Whoever is no admin becomes one first, and that asks once more about a stranger.
    for (const email of ["eve@example.com", "sam@example.com"]) for (const more of [[], ["--yes"]]) expect(await refused("owner", id, email, ...more)).toBe(`${email} is no admin of Acme. First: admin ${id} ${email}`);
    expect(await refused("owner", id, "lena@example.com")).toBe("Nobody signs in as lena@example.com. They have to sign up first, or an admin of the workspace invites them."); expect(await run("owner", id, "kim@example.com")).toEqual(["kim@example.com owns Acme already."]); expect((await row(id)).owner_id).toBe(kim.id); expect(writeToAdmins).toHaveBeenCalledTimes(1);
  });
  it("writes down who owns one where nobody was written down before", async () => {
    const id = await workspaceIn("trial", { name: "Acme" }), jo = await makeMember("jo@example.com", "admin", id); expect((await row(id)).owner_id).toBeNull(); expect(await run("owner", id, "jo@example.com")).toEqual(["jo@example.com owns Acme already."]); expect((await row(id)).owner_id).toBe(jo.id);
    const none = await workspaceIn("trial", { name: "Beta" }); await makeMember("kim@example.com", "viewer", none); await run("admin", none, "kim@example.com"); expect(await run("owner", none, "kim@example.com")).toEqual(["kim@example.com owns Beta already."]);
  });
});

describe("admin and link", () => {
  it("make an admin of somebody who is inside, and of a stranger only when it is said twice", async () => {
    const id = await workspaceIn("trial", { name: "Acme" }); await makeMember("jo@example.com", "admin", id); await makeMember("kim@example.com", "viewer", id); const other = await makeMember("sam@example.com");
    const roles = async () => (await sql("select m.email, p.role from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.workspace_id = $1 order by 1", [id])).map(person => `${person.email} ${person.role}`);
    expect(await run("admin", id, "Kim@Example.com")).toEqual(["kim@example.com is now an admin of Acme. Nobody was told by mail.", "Admins besides: jo@example.com."]);
    expect(await run("admin", id, "kim@example.com")).toEqual(["kim@example.com is an admin of Acme already."]);
    expect(await refused("admin", id, "sam@example.com")).toBe(`sam@example.com has an account and is not in Acme. As an admin they read and change everything in it. If you know who that is: admin ${id} sam@example.com --yes`);
    expect(await roles()).toEqual(["jo@example.com admin", "kim@example.com admin"]);
    expect((await run("admin", id, "sam@example.com", "--yes"))[0]).toBe("sam@example.com is now an admin of Acme, and was not in it before. Nobody was told by mail.");
    expect(await roles()).toEqual(["jo@example.com admin", "kim@example.com admin", "sam@example.com admin"]);
    expect((await sql("select role from frondsight.workspace_members where workspace_id = $1", [other.workspace]))).toEqual([{ role: "admin" }]);
    expect(await refused("admin", id, "nobody@example.com", "--yes")).toMatch(/^Nobody signs in as nobody@example\.com\. They have to sign up first/); expect(await refused("admin", id, "nobody")).toBe("Write a complete email address.");
  });
  it("print a link for a new password that works", async () => {
    await makeMember("jo@example.com");
    const [first, url, last] = await run("link", " Jo@example.com ");
    expect(first).toBe("A new password for jo@example.com. The link works once, for 1 hour:"); expect(url).toMatch(/^https:\/\/stats\.example\.com\/reset\?token=\S{20,}$/); expect(last).toMatch(/^Send it to that address and to nobody else\./);
    expect((await sql("select kind, email, token_hash from frondsight.mail_links"))).toEqual([{ kind: "reset", email: "jo@example.com", token_hash: sha256(new URL(url).searchParams.get("token")!) }]);
    expect(await refused("link", "kim@example.com")).toBe("Nobody signs in as kim@example.com.");
    off(); off = hostedOn({ PUBLIC_URL: undefined }); expect(await refused("link", "jo@example.com")).toBe("Set PUBLIC_URL first, because the link begins with it.");
  });
});

describe("mail and announce", () => {
  it("send a test that says why it came", async () => {
    expect(await run("mail", "jo@example.com")).toEqual(["The mail server took a message for jo@example.com. Look at how it arrives: not among the spam, from the right sender, and an answer goes to support@example.com."]);
    expect(box.letters).toHaveLength(1); expect(box.letters[0]).toMatchObject({ to: ["jo@example.com"], headers: { subject: "A test from FrondSight", "reply-to": "support@example.com" } }); expect(box.letters[0].text).toContain("You get this because whoever runs the service is trying out its mail.");
    box.refuse = () => true; expect(await refused("mail", "jo@example.com")).toContain("nobody here has that name"); box.refuse = () => false;
    off(); off = hostedOn({ SMTP_URL: "smtp://reader:secret-word@127.0.0.1:1" }); expect(await refused("mail", "jo@example.com")).not.toContain("secret-word");
    off(); off = hostedOn({ SMTP_URL: undefined }); expect(await refused("mail", "jo@example.com")).toBe("Email needs SMTP_URL and MAIL_FROM on the server.");
  });
  it("show a text first, and send it once to every workspace that is open", async () => {
    const [acme, beta, gamma] = [await workspaceIn("trial", { name: "Acme" }), await workspaceIn("ended", { name: "Beta" }), await workspaceIn("suspended", { name: "Gamma" })]; await workspaceIn("closed");
    const file = join(files, "news.txt"), text = "We move to a new server on 12 January.\n\nNothing changes for you."; writeFileSync(file, `\n${text}\n`);
    expect(await run("announce", file)).toEqual(["We move to a new server on 12 January.", "", "Nothing changes for you.", "", `Nothing was sent. This goes to the admins of 2 workspaces. 1 suspended one is left out. To send it: the same command with --send`]);
    expect(writeToAdmins).not.toHaveBeenCalled();
    vi.mocked(writeToAdmins).mockResolvedValueOnce(false);
    const half = await refused("announce", file, "--send"); expect(half).toContain("Sent to the admins of 1 workspace."); expect(half).toMatch(new RegExp(`It reached nobody in 1 workspace: (Acme \\(${acme}\\)|Beta \\(${beta}\\))\\. Run the command again for those\\.`));
    expect(await run("announce", "--send", file)).toEqual(["Sent to the admins of 1 workspace. 1 got it before. 1 suspended one is left out."]);
    expect(await run("announce", file, "--send")).toEqual(["Sent to the admins of 0 workspaces. 2 got it before. 1 suspended one is left out."]);
    const calls = vi.mocked(writeToAdmins).mock.calls; expect(calls).toHaveLength(3); expect(new Set(calls.map(call => call[0]))).toEqual(new Set([acme, beta])); expect(calls[0].slice(1)).toEqual(["announcement", { text }, sha256(text)]); expect(calls.flat()).not.toContain(gamma);
    writeFileSync(file, " \n"); expect(await refused("announce", file)).toBe("The text is empty."); expect(await refused("announce", join(files, "nothing.txt"))).toContain("ENOENT");
  });
  it("send nothing while the mail server does not answer, and take the text from the way in", async () => {
    await workspaceIn("trial");
    const { stdout, stderr } = program(["announce", "-"], { SMTP_URL: "smtp://127.0.0.1:1" }, "Hello from the way in.\n"); expect(stderr).toBe(""); expect(stdout).toContain("Hello from the way in.\n\nNothing was sent.");
    expect(program(["announce", "-", "--send"], { SMTP_URL: "smtp://127.0.0.1:1" }, "Hello").stderr).toMatch(/^Nothing was sent\. The mail server does not answer as it should: /);
  });
});

describe("billing", () => {
  it("passes on what the other side says", async () => {
    expect(await run("billing", "setup")).toEqual(["Made 3 products."]); expect(await run("billing", "check")).toEqual(["Everything fits."]);
    expect(setUpBilling).toHaveBeenCalledTimes(1); expect(checkBilling).toHaveBeenCalledTimes(1);
  });
});
