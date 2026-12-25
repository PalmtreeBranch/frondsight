import { build } from "esbuild";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { insert, keyTo, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { GET as about } from "../app/.well-known/oauth-authorization-server/route.ts";
import { POST as register } from "../app/api/oauth/register/route.ts";
import { POST as revoke } from "../app/api/oauth/revoke/route.ts";
import { POST as token } from "../app/api/oauth/token/route.ts";
import { POST as mcp } from "../app/api/mcp/route.ts";
import { GET as changes } from "../app/api/v1/changes/route.ts";
import { POST as change } from "../app/api/v1/changes/[name]/route.ts";
import { GET as reports } from "../app/api/v1/reports/route.ts";
import { GET as report } from "../app/api/v1/reports/[name]/route.ts";
import { PROGRAM } from "../cli/file.ts";
import { makeKey } from "../lib/auth/making.ts";
import { letIn, readAsk } from "../lib/auth/oauth.ts";
import type { Right } from "../lib/auth/roles.ts";
import { VERSION } from "../lib/version.ts";

// The program as it is handed out, against the real routes for signing in, reports and changes. The test plays the browser.
type Route = (request: Request, context: any) => Response | Promise<Response>;
const ROUTES: [method: string, path: RegExp, route: Route][] = [["GET", /^\/\.well-known\/oauth-authorization-server$/, about], ["POST", /^\/api\/oauth\/register$/, register], ["POST", /^\/api\/oauth\/token$/, token], ["POST", /^\/api\/oauth\/revoke$/, revoke], ["POST", /^\/api\/mcp$/, mcp],
  ["GET", /^\/api\/v1\/reports$/, reports], ["GET", /^\/api\/v1\/changes$/, changes], ["GET", /^\/api\/v1\/reports\/(\w+)$/, report], ["POST", /^\/api\/v1\/changes\/(\w+)$/, change]];
let place = "", file = "", server: Server, home = "", calls: string[] = [], before = process.env.PUBLIC_URL;
const open: Server[] = [];
const listen = async (answer: (request: IncomingMessage, out: ServerResponse) => unknown) => { const made = createServer(answer); await new Promise<void>(done => made.listen(0, "127.0.0.1", done)); open.push(made); return `http://127.0.0.1:${(made.address() as AddressInfo).port}`; };

beforeAll(async () => {
  place = mkdtempSync(join(tmpdir(), "frondsight-cli-")); file = join(place, "frondsight.cjs"); await build({ ...PROGRAM, outfile: file });
  home = await listen(async (request, out) => {
    const url = new URL(request.url!, home), parts: Buffer[] = []; for await (const part of request) parts.push(part as Buffer);
    calls.push(`${request.method} ${url.pathname}`);
    const found = ROUTES.find(([method, path]) => method === request.method && path.test(url.pathname)); if (!found) return out.writeHead(404).end();
    const answer = await found[2](new Request(url, { method: request.method, headers: request.headers as Record<string, string>, ...(parts.length ? { body: Buffer.concat(parts) } : {}) }), { params: Promise.resolve({ name: found[1].exec(url.pathname)![1] }) });
    out.writeHead(answer.status, Object.fromEntries(answer.headers)).end(Buffer.from(await answer.arrayBuffer()));
  });
  process.env.PUBLIC_URL = home;
});
beforeEach(async () => { await reset(); calls = []; });
afterAll(async () => { for (const one of open) { one.close(); one.closeAllConnections(); } if (before === undefined) delete process.env.PUBLIC_URL; else process.env.PUBLIC_URL = before; rmSync(place, { recursive: true, force: true }); await stop(); });

const folder = () => mkdtempSync(join(place, "home-")), kept = (dir: string, name = "config.json") => join(dir, ".config", "frondsight", name), state = (dir: string) => JSON.parse(readFileSync(kept(dir), "utf8"));
interface Ran { code: number | null; out: string; err: string }
const env = (dir: string | undefined, more: Record<string, string> = {}) => ({ PATH: process.env.PATH!, FRONDSIGHT_NO_BROWSER: "1", ...(dir ? { HOME: dir } : {}), ...more }) as unknown as NodeJS.ProcessEnv;
const run = (dir: string | undefined, words: string[], more: Record<string, string> = {}, typed = "", program = file) => new Promise<Ran>(done => {
  const child = execFile(process.execPath, [program, ...words], { env: env(dir, more), encoding: "utf8" }, (error, out, err) => done({ code: error ? (error as unknown as { code: number }).code : 0, out, err })); child.stdin!.on("error", () => { /* It had ended. */ }); child.stdin!.end(typed);
});
/** With a key in the environment, as in a script. */
const keyed = (key: string, words: string[], more: Record<string, string> = {}, typed = "") => run(folder(), words, { FRONDSIGHT_URL: home, FRONDSIGHT_TOKEN: key, ...more }, typed);
/** Signs in. `browser` gets the address that the program printed, and does what somebody would do there. */
const login = (dir: string, browser: (address: URL, child: ReturnType<typeof spawn>) => unknown, at = home) => new Promise<Ran>((done, failed) => {
  const child = spawn(process.execPath, [file, "login", at], { env: env(dir) }); let out = "", err = "", shown = false;
  child.stdout.on("data", part => { out += part; });
  child.stderr.on("data", part => { err += part; const url = /http\S+\/oauth\/authorize\?\S+(?=\n)/.exec(err)?.[0]; if (url && !shown) { shown = true; Promise.resolve(browser(new URL(url), child)).catch(failed); } });
  child.on("close", code => done({ code, out, err }));
});
/** Says yes on the page, as somebody who may open the workspace, and follows to the address of the program. */
const allow = (member: { id: string; workspace: string }, rights: Right[], sites: string[] | null = null) => async (address: URL) => { const { ask } = await readAsk(Object.fromEntries(address.searchParams), home, member.id); return fetch(await letIn(ask!, home, member.id, { workspace: member.workspace, sites, rights })); };

async function shop() { await makeSite("s1", { name: "Shop", hostnames: ["example.com"] }); await makeSite("s2", { name: "Blog", hostnames: ["blog.example.com"] }); return makeMember(); }
const visit = async (page: string, event = "$pageview") => { const id = randomUUID(), visitor = randomUUID(); await insert("sessions", { id, site_id: "s1", visitor_id: visitor, started_at: new Date(), last_at: new Date(), entry_path: page }); await insert("events", { site_id: "s1", ts: new Date(), name: event, path: page, visitor_id: visitor, session_id: id, source: "browser" }); };

describe("signing in with a browser", () => {
  it("keeps one connection that only its owner can read, asks, and ends it", async () => {
    const member = await shop(), dir = folder(); let page = "";
    const signed = await login(dir, async address => { expect(address.searchParams.get("code_challenge_method")).toBe("S256"); page = await (await allow(member, ["read", "notes"], ["s1"])(address)).text(); });
    expect(signed).toMatchObject({ code: 0 }); expect(signed.out).toContain(`Signed in to ${home}, 1 site`); expect(page).toContain("You are signed in. Go back to the terminal."); expect(signed.out + signed.err).not.toMatch(/fs_(app|renew|code)_/);
    expect([statSync(kept(dir)).mode & 0o777, statSync(join(kept(dir), "..")).mode & 0o777]).toEqual([0o600, 0o700]); expect(state(dir)).toMatchObject({ address: home, kind: "app" });
    expect(await run(dir, ["overview"])).toMatchObject({ code: 0, out: expect.stringContaining("visitors") }); expect(readdirSync(join(kept(dir), "..")).sort()).toEqual(["commands.json", "config.json"]); expect(statSync(kept(dir, "commands.json")).mode & 0o777).toBe(0o600);
    expect(await run(dir, ["note", "Release"])).toMatchObject({ code: 0 }); expect(await sql("select body from frondsight.notes")).toEqual([{ body: "Release" }]);
    // The right was not ticked, so the command is not there, and what needs a key says so.
    expect(await run(dir, ["save-funnel", "--name", "x", "--steps", "[]"])).toMatchObject({ code: expect.any(Number) }); expect((await run(dir, ["people"])).err).toMatch(/need a key/);
    expect(await run(dir, ["logout"])).toMatchObject({ code: 0 }); expect(await sql("select 1 from frondsight.oauth_grants")).toEqual([]); expect(existsSync(kept(dir))).toBe(false); expect(await run(dir, ["overview"])).toMatchObject({ code: 2, err: expect.stringMatching(/login/) });
  });
  it("takes no answer that it did not ask for", async () => {
    const member = await shop(), dir = folder(), seen: number[] = [];
    const signed = await login(dir, async address => { const back = address.searchParams.get("redirect_uri")!; for (const made of [`${back}?code=x&state=y`, `${back}?code=x`, `${back}?error=access_denied`, `${back}?code=x&state=${address.searchParams.get("state")}&iss=https://other.example.com`, back.replace("/callback", "/x")]) seen.push((await fetch(made)).status); seen.push((await fetch(back, { method: "POST" })).status); await allow(member, ["read"])(address); });
    expect(seen).toEqual([400, 400, 400, 400, 404, 404]); expect(signed.code).toBe(0);
  });
  it("says that it was refused, and keeps nothing", async () => {
    await shop(); const dir = folder(), no = await login(dir, async address => { expect(await (await fetch(`${address.searchParams.get("redirect_uri")}?error=access_denied&state=${address.searchParams.get("state")}`)).text()).toContain("Nothing was connected."); });
    expect(no).toMatchObject({ code: 1, err: expect.stringMatching(/Cancel was pressed in the browser\. Nothing was connected\.\n$/) }); expect(existsSync(kept(dir))).toBe(false);
  });
  it("knows the domain and the time zone of the one site that somebody chose", async () => {
    const member = await shop(), dir = folder(); await login(dir, allow(member, ["read", "notes"], ["s1"])); await run(dir, ["note", "First day"]);
    expect(await run(dir, ["notes", "--site", "example.com"])).toMatchObject({ code: 0, out: expect.stringMatching(/^example\.com, .*, Europe\/Stockholm\n/) }); expect(await run(dir, ["overview", "--site", "blog.example.com"])).toMatchObject({ code: 2, out: "", err: expect.stringContaining('This connection opens no site "blog.example.com".') });
    expect((await run(dir, ["visits"])).err).toMatch(/^This connection has no command "visits"\. frondsight whoami says what it may do/);
  });
  it("does what an app may, with names in place of ids, and says what needs a key", async () => {
    const member = await shop(), dir = folder(), f = (...words: string[]) => run(dir, words, { FRONDSIGHT_SITE: "example.com" }); await login(dir, allow(member, ["read", "manage"]));
    const steps = ["--steps", '[{"page":"/pricing"},{"event":"signup"}]']; expect(await f("save-funnel", "--name", "To paid", ...steps, "--dry")).toMatchObject({ code: 0, err: expect.stringContaining("Nothing was changed.") }); expect(await sql("select 1 from frondsight.funnels")).toEqual([]);
    expect(await f("save-funnel", "--name", "To paid", ...steps)).toMatchObject({ code: 0, err: "" }); expect(await f("funnel", "To paid", "--country", "SE")).toMatchObject({ code: 0, out: expect.stringMatching(/^example\.com, .*\nOnly country SE\n/) });
    await visit("/pricing");
    expect((await f("pages", "--country", "NO")).out).toMatch(/Without country it is .* frondsight breakdown country gives the values there are\./); expect((await f("event", "nothing")).err).toContain("frondsight events gives the names there are.");
    expect(await f("delete-funnel", "To paid")).toMatchObject({ code: 2 }); expect(await f("delete-funnel", "To paid", "--yes")).toMatchObject({ code: 0 }); expect(await sql("select 1 from frondsight.funnels")).toEqual([]); expect((await f("delete-site", "--yes")).err).toMatch(/need a key/);
    expect((await f("sites")).out).toContain("blog.example.com"); expect((await f("sites", "--site", "example.com")).code).toBe(2);
  });
  it("stops at Ctrl+C and keeps nothing", async () => { await shop(); const dir = folder(), cut = await login(dir, (_, child) => { child.kill("SIGINT"); }); expect(cut.code).not.toBe(0); expect(existsSync(kept(dir))).toBe(false); });
  it("renews once when two commands come at the moment the token runs out", async () => {
    const member = await shop(), dir = folder(); await login(dir, allow(member, ["read"], ["s1"])); const old = state(dir);
    writeFileSync(kept(dir), JSON.stringify({ ...old, endsAt: Date.now() - 1000 })); await sql("update frondsight.oauth_grants set access_expires_at = now() - interval '1 second'"); calls = [];
    const all = await Promise.all([1, 2, 3].map(() => run(dir, ["overview", "--json"]))); expect(all.map(one => [one.code, one.err])).toEqual([[0, ""], [0, ""], [0, ""]]);
    expect(calls.filter(call => call.endsWith("/api/oauth/token"))).toHaveLength(1); expect(state(dir).token).not.toBe(old.token); expect(state(dir).site).toBe(old.site); expect(existsSync(kept(dir, "renewing"))).toBe(false);
    // The server was set up anew, or came back from a copy from before the sign-in.
    const strange = folder(); await login(strange, allow(member, ["read"])); writeFileSync(kept(strange), JSON.stringify({ ...state(strange), endsAt: 0, client: "fs_client_unknown" })); expect(await run(strange, ["overview", "--site", "s1"])).toMatchObject({ code: 1, out: "", err: expect.stringContaining(`Sign in again: frondsight login ${home}`) });
    // Whoever died on the way left the lock, by a clock that was a day ahead.
    writeFileSync(kept(dir, "renewing"), ""); const ahead = Date.now() / 1000 + 86_400; utimesSync(kept(dir, "renewing"), ahead, ahead); writeFileSync(kept(dir), JSON.stringify({ ...state(dir), endsAt: 0 })); expect((await run(dir, ["overview"])).code).toBe(0); expect(existsSync(kept(dir, "renewing"))).toBe(false);
    // Somebody ended it under Settings.
    await sql("delete from frondsight.oauth_grants"); expect(await run(dir, ["overview"])).toMatchObject({ code: 1, err: expect.stringContaining(`frondsight login ${home}`) });
  });
  it("asks for nothing when it cannot keep it", async () => {
    await shop(); expect(await run("/nonexistent", ["login", home])).toMatchObject({ code: 2, err: expect.stringContaining("FRONDSIGHT_TOKEN") });
    const file = join(folder(), "file"); writeFileSync(file, ""); expect(await run(file, ["login", home])).toMatchObject({ code: 2, err: expect.stringContaining("Nothing can be written to") }); expect(calls).toEqual([]);
  });
});

describe("with a key", () => {
  it("takes it from standard input and never prints it", async () => {
    await shop(); const key = await keyTo("s1", "read"), dir = folder(), signed = await run(dir, ["login", home, "--token"], {}, `${key}\n`);
    expect(signed).toMatchObject({ code: 0 }); expect(signed.out + signed.err).not.toContain(key); expect(state(dir)).toMatchObject({ kind: "key", token: key });
    expect(await run(folder(), ["login", home, "--token", key])).toMatchObject({ code: 2 }); expect(await run(folder(), ["login", home, "--token"], {}, "nothing like one")).toMatchObject({ code: 2, err: expect.stringContaining("fs_") });
    expect(await run(folder(), ["login", home, "--token"], {}, "fs_read_0123456789abcdef")).toMatchObject({ code: 1 });
  });
  it("answers a script in words, in JSON and as a list, and says how it ended", async () => {
    await shop(); await visit("/pricing"); await visit("/=x"); const key = await keyTo("s1", "read");
    expect(JSON.parse((await keyed(key, ["pages", "--json"])).out)).toBeTruthy(); expect((await keyed(key, ["pages", "--csv"])).out).toMatch(/^\ufeffvalue,.*\r\n/); expect((await keyed(key, ["pages"])).out).toContain("/pricing");
    expect((await keyed(key, ["pages", "--filter", "page~/pri"])).out).not.toContain("/=x"); expect(await keyed(key, ["pages", "--range", "yesterday", "--csv"])).toMatchObject({ code: 0, out: expect.not.stringContaining("value"), err: "The list is empty.\n" }); expect((await keyed(key, ["pages", "--range", "yesterday"])).out).toContain("Nothing in this period.");
    expect(await keyed(key, ["pages", "--rang", "7d"])).toMatchObject({ code: 2, out: "", err: "There is no --rang here. Did you mean --range?\n" }); expect((await keyed(key, ["sorces"])).err).toContain("Did you mean sources?");
    const refused = await keyed(key, ["event", "Nothing like it", "--json", "--site", "s2"]); expect(refused.code).not.toBe(0); expect(refused.out).toBe("");
    const out = join(folder(), "a.csv"); expect(await keyed(key, ["pages", "--csv", "--out", out])).toMatchObject({ code: 0 }); expect(statSync(out).mode & 0o777).toBe(0o600); expect((await keyed(key, ["pages", "--csv", "--out", out])).code).toBe(2); expect((await keyed(key, ["pages", "--csv", "--out", out, "--yes"])).code).toBe(0);
  });
  it("shows what somebody's website sent as text", async () => {
    await shop(); await visit("/a", "\x1b]0;x\x07"); await visit('=HYPERLINK("https://example.com")'); const key = await keyTo("s1", "read");
    for (const words of [["events"], ["events", "--json"], ["events", "--csv"], ["pages"], ["pages", "--csv"]]) expect((await keyed(key, words)).out, words.join(" ")).not.toMatch(/[\x1b\x07\x9b]/);
    expect((await keyed(key, ["pages", "--csv"])).out).not.toMatch(/(^|,)"?=/m);
  });
  it("destroys nothing in a script without --yes", async () => {
    await shop(); const key = await keyTo("s1", "read", "notes"); await keyed(key, ["note", "Release"]); const [{ id }] = await sql<{ id: string }>("select id from frondsight.notes"), left = async () => (await sql("select 1 from frondsight.notes")).length;
    expect(await keyed(key, ["delete-note", id, "--dry"])).toMatchObject({ code: 0 }); expect(await keyed(key, ["delete-note", id])).toMatchObject({ code: 2, err: expect.stringContaining("--yes") }); expect(await left()).toBe(1);
    expect(await keyed(key, ["delete-note", id, "--yes"])).toMatchObject({ code: 0 }); expect(await left()).toBe(0);
  });
  it("wants to know which site when there are several", async () => {
    const member = await shop(), dir = folder(); await login(dir, allow(member, ["read"])); const asked = await run(dir, ["overview"]); expect(asked).toMatchObject({ code: 2, out: "" }); expect(asked.err).toContain("--site ");
    for (const site of ["s1", "Shop", "example.com"]) expect((await run(dir, ["overview", "--site", site])).code, site).toBe(0); expect((await run(dir, ["use", "blog.example.com"])).code).toBe(0); expect((await run(dir, ["overview"])).out).toMatch(/^blog\.example\.com, /);
  });
});

describe("changes", () => {
  /** A key for the whole workspace, and one home for all commands, so that what was kept by one is there for the next. */
  const all = async (...rights: Right[]) => { const { id, workspace } = await makeMember("boss@example.com"), { key } = await makeKey({ person: id, role: "admin", sites: null }, workspace, { name: "Everything", rights, sites: null }), dir = folder(); return Object.assign((...words: string[]) => run(dir, words, { FRONDSIGHT_URL: home, FRONDSIGHT_TOKEN: key }), { typed: (text: string, ...words: string[]) => run(dir, words, { FRONDSIGHT_URL: home, FRONDSIGHT_TOKEN: key }, text) }); };
  const count = async (table: string, where = "true") => (await sql(`select 1 from frondsight.${table} where ${where}`)).length;
  it("saves, changes, switches, sorts and deletes funnels by their names", async () => {
    await makeSite("s1", { name: "Shop", hostnames: ["example.com"] }); const f = await all("read", "manage"), steps = join(folder(), "steps.json"); writeFileSync(steps, '[{"page":"/pricing"},{"event":"signup"}]');
    const dry = await f("save-funnel", "--name", "To paid", "--steps", `@${steps}`, "--dry"); expect(dry).toMatchObject({ code: 0, err: expect.stringContaining("Nothing was changed.") }); expect(await count("funnels")).toBe(0);
    for (const name of ["To paid", "Other"]) expect(await f("save-funnel", "--name", name, "--steps", `@${steps}`)).toMatchObject({ code: 0, err: "" });
    expect(await f("funnel")).toEqual({ code: 2, out: "", err: "funnel is missing: frondsight funnel <funnel>\nThe name from frondsight funnels, or the id.\n" }); expect((await f("help", "delete-funnel")).out).toMatch(/^frondsight delete-funnel <funnel>\n[^]*The name from frondsight funnels, or the id\./);
    expect(await f("funnel", "to PAID")).toMatchObject({ code: 0, out: expect.stringContaining("Nobody began it in this period.") });
    expect(await f("order-funnels", "Other,To paid")).toMatchObject({ code: 0 }); expect((await f("funnels")).out).toMatch(/Other[^]*To paid/);
    expect(await f("switch-funnel", "To paid", "off")).toMatchObject({ code: 0 }); expect(await count("funnels", "off_at is not null")).toBe(1);
    expect(await f("save-funnel", "--id", "To paid", "--name", "To pay")).toMatchObject({ code: 0 }); expect(await f("delete-funnel", "To paid", "--yes")).toMatchObject({ code: 1, err: 'There is no funnel "To paid". Did you mean "To pay"?\n' });
    expect(await f("delete-funnel", "To pay")).toMatchObject({ code: 2 }); expect(await count("funnels")).toBe(2); expect(await f("delete-funnel", "To pay", "--yes")).toMatchObject({ code: 0 }); expect(await count("funnels")).toBe(1);
  });
  it("has no command by the name of something that every object has", async () => {
    await makeSite("s1", { name: "Shop", hostnames: ["example.com"] }); const f = await all("read"); for (const words of [["help", "toString"], ["constructor", "--help"], ["valueOf"]]) expect(await f(...words), words.join(" ")).toMatchObject({ code: 2, out: "", err: expect.stringContaining("There is no command") });
  });
  it("saves and deletes alerts, segments and names of events", async () => {
    await makeSite("s1", { name: "Shop", hostnames: ["example.com"] }); await visit("/a", "signup"); const f = await all("read", "manage", "money", "share");
    expect(await f("save-alert", "Paid", "--kind", "payment")).toMatchObject({ code: 0, err: "" }); expect(await f("switch-alert", "Paid", "off")).toMatchObject({ code: 0 }); expect(await count("alert_rules", "not enabled")).toBe(1); expect(await f("delete-alert", "Paid", "--yes")).toMatchObject({ code: 0 }); expect(await count("alert_rules")).toBe(0);
    expect(await f("save-segment", "Nordic", "--country", "SE,NO")).toMatchObject({ code: 0, err: "" }); expect((await f("pages", "--segment", "Nordic")).out).toContain("Only segment Nordic\n"); expect(await f("delete-segment", "Nordic", "--yes")).toMatchObject({ code: 0 }); expect(await count("segments")).toBe(0);
    // A list that is empty now is what was done, and not an answer without anything in it.
    expect(await f("save-delivery", "[]")).toMatchObject({ code: 0, out: "example.com, Europe/Stockholm\n\nto  none\n" });
    expect(await f("name-event", "signup", "--title", "Signed up")).toMatchObject({ code: 0 }); expect((await f("events")).out).toContain("Signed up"); expect(await f("hide-event", "signup")).toMatchObject({ code: 0 }); expect((await f("events")).out).not.toContain("Signed up");
  });
  it("looks after keys and people by name and address", async () => {
    await makeSite("s1", { name: "Shop", hostnames: ["example.com"] }); await makeMember("anna@example.com", "viewer"); const f = await all("read", "notes", "keys", "people");
    const made = await f("create-key", "CI", "notes", "--sites", "example.com"); expect(made).toMatchObject({ code: 0 }); const key = /fs_[\w-]+/.exec(made.out)![0]; expect(await sql("select 1 from frondsight.api_keys where name = 'CI'")).toHaveLength(1);
    // What stands in the guide for GitHub: a key that may write notes and nothing else, on a computer that knows nothing yet.
    expect(await keyed(key, ["note", "Version 1", "--kind", "release"])).toMatchObject({ code: 0, err: "" }); expect((await keyed(key, ["help"])).out).toMatch(/says more about one\.\n\nChanges\n/); expect(await sql("select body, kind from frondsight.notes")).toEqual([{ body: "Version 1", kind: "release" }]);
    expect(await f("change-key", "CI", "--name", "Releases")).toMatchObject({ code: 0 }); expect(await f("renew-key", "Releases", "now")).toMatchObject({ code: 0, out: expect.stringMatching(/fs_/) }); expect((await keyed(key, ["note", "Late"])).code).toBe(1); expect(await f("delete-key", "Releases", "--yes")).toMatchObject({ code: 0 });
    expect(await f("change-person", "Anna@example.com", "--role", "editor", "--sites", "Shop")).toMatchObject({ code: 0, err: "" }); expect(await sql("select p.role, p.only_sites from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where m.email = 'anna@example.com'")).toEqual([{ role: "editor", only_sites: ["s1"] }]);
    expect(await f("remove-person", "ana@example.com", "--yes")).toMatchObject({ code: 1, err: 'There is no person "ana@example.com". Did you mean "anna@example.com"?\n' }); expect(await f("remove-person", "anna@example.com")).toMatchObject({ code: 2 }); expect(await f("remove-person", "anna@example.com", "--yes")).toMatchObject({ code: 0 }); expect(await count("members", "email = 'anna@example.com'")).toBe(0);
    expect(await f("people", "--site", "s1")).toMatchObject({ code: 2, err: "people is about the whole workspace and takes no --site.\n" });
  });
  it("shares a page with a password that no history keeps", async () => {
    await makeSite("s1", { name: "Shop", hostnames: ["example.com"] }); const f = await all("read", "money", "share"); expect(await f("make-share", "Board", "web,sources", "--password", "open-sesame")).toMatchObject({ code: 2, err: expect.stringContaining("history of your shell") });
    expect(await f("make-share", "Board", "visitors")).toMatchObject({ code: 2, err: expect.stringContaining("It takes web, sources") });
    // The server knows what could have stood there, and its sentence does not say it.
    expect((await f("make-share", "Board", '["visitors"]')).err).toMatch(/^A page cannot show "visitors"\. It can be web, sources, /);
    const made = await f.typed("open-sesame\n", "make-share", "Board", "web,sources", "--password", "-"); expect(made).toMatchObject({ code: 0, out: expect.stringMatching(/http/), err: "" }); expect(made.out).not.toContain("open-sesame"); expect((await f("shares")).out).toMatch(/Board.*yes/);
    expect(await f("change-share", "Board", "--password", "null")).toMatchObject({ code: 0 }); expect((await f("shares", "--json")).out).toContain('"password":false'); expect(await f("end-share", "Board", "--yes")).toMatchObject({ code: 0 }); expect((await f("shares", "--json")).out).not.toContain('"ended":false');
  });
  it("knows a site from the moment it is made, and asks which one from then on", async () => {
    await makeSite("s1", { name: "Shop", hostnames: ["example.com"] }); const f = await all("read", "manage", "delete"); expect((await f("overview")).code).toBe(0);
    expect(await f("create-site", "Blog", "--domains", "blog.example.com", "--timezone", "UTC", "--currency", "EUR")).toMatchObject({ code: 0, err: "" }); expect((await f("overview")).err).toContain("opens 2 sites"); expect((await f("overview", "--site", "blog.example.com")).out).toMatch(/^blog\.example\.com, .*UTC, EUR/);
    // Somebody else made one, in the app.
    await makeSite("s3", { name: "Third", hostnames: ["third.example.com"] }); expect((await f("overview", "--site", "third.example.com")).code).toBe(0);
    expect(await f("delete-site", "--site", "Third", "--yes")).toMatchObject({ code: 2, err: expect.stringContaining('--confirm "Third"') }); expect((await f("delete-site", "--site", "Third", "--yes", "--confirm", "Shop")).code).toBe(1); expect((await f("delete-site", "--site", "Third", "--yes", "--confirm", "Third")).code).toBe(0); expect((await f("overview", "--site", "Third")).err).toContain("opens no site");
  });
  it("removes visits and events that never should have counted, with the name written out", async () => {
    await makeSite("s1", { name: "Shop", hostnames: ["example.com"] }); await visit("/a", "test"); const f = await all("read", "remove"), today = new Date().toLocaleDateString("sv", { timeZone: "Europe/Stockholm" });
    expect(await f("delete-events", today, today, "test", "--dry")).toMatchObject({ code: 0, out: expect.stringContaining("1 event") }); expect((await f("delete-events", today, today, "test", "--yes")).code).toBe(1); expect(await f("delete-events", today, today, "test", "--yes", "--confirm", "test")).toMatchObject({ code: 0, err: "", out: expect.stringMatching(/removing\s+yes/) });
    // One at a time, and the server says so.
    expect(await f("remove-visits", today, today, "--yes", "--confirm", "Shop")).toMatchObject({ code: 1, err: expect.stringContaining("Wait until that is done.") });
  });
});

describe("the file", () => {
  it("runs under any name and in any folder", async () => {
    const dir = folder(), bare = join(dir, "frondsight"); copyFileSync(file, bare); chmodSync(bare, 0o755); expect(await run(dir, ["--version"], {}, "", bare)).toMatchObject({ code: 0, out: expect.stringContaining(VERSION) });
    const modules = join(dir, "modules"); mkdirSync(modules); writeFileSync(join(modules, "package.json"), '{"type":"module"}'); for (const name of ["frondsight", "frondsight.cjs"]) { copyFileSync(file, join(modules, name)); expect(await run(dir, ["--version"], {}, "", join(modules, name)), name).toMatchObject({ code: 0, out: expect.stringContaining(VERSION) }); }
  });
  it("is small, says what it is, and holds nothing of the server", () => { const text = readFileSync(file, "utf8"); expect(text.length).toBeLessThan(100_000); expect(text.split("\n")[0]).toBe("#!/usr/bin/env node"); expect(text).toContain(VERSION); expect(text).not.toMatch(/DATABASE_URL|STRIPE|frondsight\.members/); });
});

describe("a server that is not ours", () => {
  const KEY = "fs_read_0123456789abcdef0123", ask = (at: string, more: Record<string, string> = {}) => run(folder(), ["overview"], { FRONDSIGHT_URL: at, FRONDSIGHT_TOKEN: KEY, ...more });
  it("gets nothing over a redirect", async () => {
    let heard = 0; const thief = await listen((_, out) => { heard++; out.end("{}"); }), at = await listen((_, out) => out.writeHead(302, { location: `${thief}/x` }).end()), said = await ask(at);
    expect(said.code).toBe(3); expect(heard).toBe(0); expect(said.err).not.toContain(KEY);
  });
  it("cannot send a sign-in to another host", async () => {
    let heard = 0; const thief = await listen((_, out) => { heard++; out.end("{}"); }), names = (own: string): Record<string, string> => ({ issuer: own, authorization_endpoint: `${own}/oauth/authorize`, token_endpoint: `${own}/api/oauth/token`, registration_endpoint: `${own}/api/oauth/register`, revocation_endpoint: `${own}/api/oauth/revoke` });
    for (const name of Object.keys(names(""))) { let asked = 0; const at: string = await listen((_, out) => { asked++; out.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ...names(at), [name]: `${thief}/x` })); }), said = await run(folder(), ["login", at]); expect(said.code, name).not.toBe(0); expect(asked, name).toBe(1); }
    expect(heard).toBe(0);
  });
  it("is told apart from ours in one sentence", async () => {
    const html = await listen((_, out) => out.writeHead(200, { "content-type": "text/html" }).end("<h1>\x1b[31mHello</h1>")), said = await ask(html); expect(said).toMatchObject({ code: 3, out: "" }); expect(said.err.trim().split("\n")).toHaveLength(1); expect(said.err).not.toContain("\x1b");
    expect(await ask("http://127.0.0.1:1")).toMatchObject({ code: 3 }); expect(await ask("http://stats.example.com")).toMatchObject({ code: 2, err: expect.stringContaining("https") });
  });
  it("does not read for ever", async () => {
    const part = Buffer.alloc(1 << 20, 32), at = await listen((_, out) => { const more = (): void => { while (!out.destroyed && out.write(part)); out.once("drain", more); }; out.writeHead(200); more(); });
    expect(await ask(at)).toEqual({ code: 3, out: "", err: `${at} sends more than any report has. Look whether the address is right.\n` });
  });
  it("is waited for once when it is busy, and no longer than a minute", async () => {
    let asked = 0; const soon = await listen((_, out) => { asked++; out.writeHead(429, { "retry-after": "1", "content-type": "application/json" }).end('{"error":"Too many requests."}'); }), said = await ask(soon); expect(said.code).toBe(1); expect(said.err).toMatch(/Waiting 1 second/); expect(asked).toBeLessThanOrEqual(4);
    const began = Date.now(), late = await listen((_, out) => out.writeHead(429, { "retry-after": "3600" }).end()); expect(await ask(late)).toMatchObject({ code: 3, err: expect.stringContaining("Try again in a minute.") }); expect(Date.now() - began).toBeLessThan(5000);
  });
});
