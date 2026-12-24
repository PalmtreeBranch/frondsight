import { form, signedIn, type Browser } from "./signed-in.ts";
import { sign } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GoogleDoor, numberOf, type Person } from "./google-door.ts";
import { hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { openMailbox, type Mailbox } from "./mailbox.ts";
import * as account from "../app/actions/account.ts";
import * as actions from "../app/actions/auth.ts";
import { giveOwnership } from "../app/actions/people.ts";
import { deleteWorkspace } from "../app/actions/workspace.ts";
import { GET as start } from "../app/api/google/signin/route.ts";
import { GET as callback } from "../app/api/google/signin/callback/route.ts";
import AccountPage from "../app/account/page.tsx";
import CodePage from "../app/login/code/page.tsx";
import GooglePage from "../app/login/google/page.tsx";
import LinkPage from "../app/login/link/page.tsx";
import LoginPage from "../app/login/page.tsx";
import SignupPage from "../app/signup/page.tsx";
import WelcomePage from "../app/welcome/page.tsx";
import { invite } from "../lib/accounts/invitations.ts";
import { takeAway, waysOf, whyStay } from "../lib/accounts/ways.ts";
import { prefsOf } from "../lib/auth/prefs.ts";
import type { Role } from "../lib/auth/roles.ts";
import { currentMember } from "../lib/auth/session.ts";
import { readTicket, ticket } from "../lib/auth/ticket.ts";
import { hashPassword } from "../lib/core/secret.ts";
import { tick } from "../lib/core/scheduler.ts";
import { proxy } from "../proxy.ts";

const PASSWORD = "correct horse battery", ID = "123-abc.apps.googleusercontent.com", SECRET = "made-up", HERE = "https://stats.example.com", holder = globalThis as unknown as Record<string, unknown>;
let box: Mailbox, door: GoogleDoor, off = () => {}, hashed = "";
/** A service, or an install of one's own (`HOSTED: undefined`), with or without mail and Google. */
const install = (over: Record<string, string | undefined> = {}) => { off(); off = hostedOn({ SMTP_URL: box.url, PUBLIC_URL: HERE, GOOGLE_CLIENT_ID: ID, GOOGLE_CLIENT_SECRET: SECRET, SIGNUP: "on", ...over }); };
beforeAll(async () => { [box, door, hashed] = await Promise.all([openMailbox(), GoogleDoor.open(), hashPassword(PASSWORD)]); door.clients.set(ID, { secret: SECRET, back: `${HERE}/api/google/signin/callback` }); });
beforeEach(async () => {
  install(); await reset(); box.letters.length = 0; delete holder.__frondsightGoogleKeys; holder.__frondsightOutside = { instead: door.instead, wait: async () => {} };
  Object.assign(door, { forge: undefined, problem: undefined, wait: 0 }); Object.assign(door.asked, { keys: 0, tokens: 0 });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); delete holder.__frondsightOutside; });
afterAll(async () => { off(); await Promise.all([box.close(), door.close()]); await stop(); });

const somebody = async (email = "jo@example.com", role: Role = "admin", workspace?: string | null, password = true) => { const made = await makeMember(email, role, workspace); if (password) await sql("update frondsight.members set password_hash = $2 where id = $1", [made.id, hashed]); else await sql("update frondsight.members set password_hash = null where id = $1", [made.id]); return made; };
const mailTo = (address: string) => box.letters.filter(letter => letter.to.includes(address)), last = (address: string) => mailTo(address).at(-1)!;
const digitsIn = (address: string) => /^(\d{6}) /.exec(last(address)?.headers.subject ?? "")?.[1] ?? "none", tokenIn = (address: string) => /[?&]token=([\w-]{43})(?![\w-])/.exec(last(address)?.text ?? "")?.[1] ?? "none";
/** Other digits than these, always another number of them. */
const wrong = (digits: string, n = 1) => String((Number(digits) + n) % 1_000_000).padStart(6, "0");
const who = (browser: Browser) => browser.run(async () => (await currentMember())?.email), text = (html: string) => html.replace(/<!--.*?-->/g, "").replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").replace(/ ([.,?])/g, "$1");
const show = async (browser: Browser, page: any, query: Record<string, string> = {}) => { const shown = await browser.show(page, {}, query); return typeof shown === "string" && shown.startsWith("<") ? text(shown) : shown; };
const byMail = (browser: Browser, email: string, more: Record<string, string> = {}) => browser.run(() => actions.signIn(null, form({ email, way: "link", ...more })));
const withDigits = (browser: Browser, digits: string) => browser.run(() => actions.signInWithCode(null, form({ digits }))), withLink = (browser: Browser, token: string) => browser.run(() => actions.signInByLink(null, form({ token })));
const refused = (error: string | RegExp) => ({ ok: false, error: typeof error === "string" ? error : expect.stringMatching(error) });
const count = async (table: string, where = "true", values: unknown[] = []) => (await sql<{ n: number }>(`select count(*) as n from frondsight.${table} where ${where}`, values))[0].n;

/** Somebody goes to Google, and is somebody there. Where Google sends them. */
async function away(browser: Browser, person: Person | "stop", query = ""): Promise<URL> { const answer = await browser.ask(start, `/api/google/signin${query}`); expect([answer.status, answer.headers.get("cache-control")]).toEqual([303, "no-store"]); return door.choose(answer.headers.get("location")!, person); }
/** They come back. Where we send them. */
const back = async (browser: Browser, address: URL) => { const answer = await browser.ask(callback, address.pathname + address.search); expect([answer.status, answer.headers.get("cache-control")]).toEqual([303, "no-store"]); return answer.headers.get("location")!; };
const withGoogle = async (browser: Browser, person: Person | "stop", query = "") => back(browser, await away(browser, person, query));
const gmail = (email: string, more: Partial<Person> = {}): Person => ({ sub: numberOf(email), email, ...more });

describe("a mail to sign in with", () => {
  it("holds a link and six digits, and what the browser reads is the same for an address without an account", async () => {
    await somebody("jo@example.com"); const [here, there] = [await signedIn(), await signedIn()];
    expect([await byMail(here, " Jo@Example.com "), await byMail(there, "nobody@example.com")]).toEqual(["/login/code", "/login/code"]);
    expect(box.letters.map(letter => letter.to)).toEqual([["jo@example.com"]]);
    const { headers, text: said } = last("jo@example.com"), digits = digitsIn("jo@example.com");
    expect(headers.subject).toBe(`${digits} signs you in to FrondSight`); expect(said).toContain(`${HERE}/login/link?token=${tokenIn("jo@example.com")}`); expect(said).toContain(`write ${digits} where you asked for this mail`); expect(said).toContain("nothing happens as long as you do nothing");
    const [mine, theirs] = [await show(here, CodePage), await show(there, CodePage)]; expect(mine).toContain("If jo@example.com has an account here, a mail with a link and six digits is on its way. Both work for 15 minutes."); expect(theirs).toBe(mine.replaceAll("jo@example.com", "nobody@example.com"));
    // Neither do the digits tell it, however often they are tried.
    for (let left = 4; left > 0; left--) expect([await withDigits(here, wrong(digits, left)), await withDigits(there, "123456")]).toEqual(Array(2).fill(refused(`That is not it. ${left} ${left === 1 ? "try" : "tries"} left.`)));
    expect([await withDigits(here, wrong(digits)), await withDigits(there, "123456")]).toEqual(Array(2).fill(refused("Too many tries. Use the link in the mail, or ask for a new one.")));
    // The address without an account is stored nowhere.
    expect(await sql("select kind, email, member_id is not null as mine from frondsight.mail_links order by email")).toEqual([{ kind: "signin", email: "", mine: false }, { kind: "signin", email: "jo@example.com", mine: true }]);
    expect(JSON.stringify(await sql("select about, browser_hash from frondsight.mail_links"))).not.toContain(digits);
  });
  it("looks nothing up before the answer is out", async () => {
    await somebody(); const here = await signedIn(); here.finishes = false;
    expect([await byMail(here, "jo@example.com"), box.letters.length, await count("mail_links"), here.later.length]).toEqual(["/login/code", 0, 0, 1]);
  });
  it("signs in with its digits, once, however they are written, and only in the browser that asked", async () => {
    const { id } = await somebody(); const here = await signedIn(), there = await signedIn(); await byMail(here, "jo@example.com"); const digits = digitsIn("jo@example.com");
    expect(await withDigits(there, digits)).toEqual(refused("These digits only work where you asked for them. Open the link in the mail instead."));
    // Another browser that has asked as well, and one with the cookie of a mail before.
    await byMail(there, "jo@example.com"); expect(digitsIn("jo@example.com")).not.toBe(digits); expect(await withDigits(there, digits)).toEqual(refused("That is not it. 4 tries left."));
    for (const typed of ["", "12345", "1234567", "12345a", "١٢٣٤٥٦"]) expect(await withDigits(here, typed)).toEqual(refused("Write the six digits from the mail."));
    expect([await withDigits(here, `${digits.slice(0, 3)} ${digits.slice(3)}.`), await who(here), await who(there)]).toEqual(["/", "jo@example.com", undefined]);
    // The other mail is void as well once somebody is in.
    expect(await count("mail_links")).toBe(0); expect(await withDigits(there, digitsIn("jo@example.com"))).toEqual(refused("These digits were used already, or they are too old. Ask for a new mail."));
    expect(await count("members", "id = $1 and not prefs ? 'came'", [id])).toBe(1);
  });
  it("counts two tries at the same moment as two, and refuses the right digits after five wrong ones", async () => {
    await somebody(); const here = await signedIn(); await byMail(here, "jo@example.com"); const digits = digitsIn("jo@example.com");
    const said = await Promise.all([1, 2, 3, 4, 5].map(n => withDigits(here, wrong(digits, n))));
    expect(said.map(result => result.error).sort()).toEqual(["That is not it. 1 try left.", "That is not it. 2 tries left.", "That is not it. 3 tries left.", "That is not it. 4 tries left.", "Too many tries. Use the link in the mail, or ask for a new one."]);
    expect(await withDigits(here, digits)).toEqual(refused("Too many tries. Use the link in the mail, or ask for a new one.")); expect(await who(here)).toBeUndefined();
    // Its link goes on, in any browser.
    expect([await withLink(here, tokenIn("jo@example.com")), await who(here)]).toEqual(["/", "jo@example.com"]);
  });
  it("signs in with its link in any browser, and only once somebody presses the button there", async () => {
    await somebody("jo@example.com", "admin", undefined, false); const here = await signedIn(), phone = await signedIn(); await byMail(here, "jo@example.com"); const token = tokenIn("jo@example.com");
    for (let n = 0; n < 3; n++) expect(await show(await signedIn(), LinkPage, { token })).toMatch(/Sign in to FrondSight It is for jo@example\.com\. Sign in/);
    expect([await withLink(phone, token), await who(phone), await who(here)]).toEqual(["/", "jo@example.com", undefined]);
    expect(await withLink(here, token)).toEqual(refused("This link was used already, or it is too old. If you are not signed in yet, ask for a new one."));
    expect(await show(here, LinkPage, { token })).toMatch(/This link no longer works.*Ask for a new one/); expect(await show(phone, LinkPage, { token })).toMatch(/This link no longer works.*Open FrondSight/);
    for (const other of ["", "nonsense", "x".repeat(43)]) expect(await show(here, LinkPage, { token: other })).toContain("This link no longer works");
    // Whoever runs the service can tell now that somebody has been here, who has no password.
    expect(await count("members", "prefs ? 'came'")).toBe(1);
  });
  it("lets one of two in who press at the same moment", async () => {
    await somebody(); const [here, phone] = [await signedIn(), await signedIn()]; await byMail(here, "jo@example.com"); const token = tokenIn("jo@example.com"), digits = digitsIn("jo@example.com");
    const said = await Promise.all([withLink(phone, token), withDigits(here, digits), withLink(phone, token)]);
    expect(said.filter(result => result === "/")).toHaveLength(1); expect(said.filter(result => /used already/.test(result.error))).toHaveLength(2);
  });
  it("is void after a quarter of an hour, once a newer one was asked for here, and when the address changed", async () => {
    const { id } = await somebody(), here = await signedIn(), there = await signedIn(); await byMail(here, "jo@example.com"); const first = tokenIn("jo@example.com"), digits = digitsIn("jo@example.com");
    expect(await sql("select extract(epoch from expires_at - created_at)::int as seconds from frondsight.mail_links")).toEqual([{ seconds: 900 }]);
    // Somebody else who knows the address cannot void what its owner waits for.
    await byMail(there, "jo@example.com"); expect(await show(here, LinkPage, { token: first })).toContain("It is for jo@example.com");
    expect(await here.run(() => actions.askAgain())).toEqual({ ok: true }); expect(await show(here, LinkPage, { token: first })).toContain("This link no longer works"); expect(await withDigits(here, digits)).toEqual(refused("That is not it. 4 tries left."));
    await sql("update frondsight.members set email = 'new@example.com' where id = $1", [id]); expect(await withLink(here, tokenIn("jo@example.com"))).toEqual(refused(/used already, or it is too old/)); expect(await withDigits(here, digitsIn("jo@example.com"))).toEqual(refused(/used already, or it is too old/));
    await byMail(here, "new@example.com"); await sql("update frondsight.mail_links set expires_at = now() - interval '1 second'");
    expect(await withLink(here, tokenIn("new@example.com"))).toEqual(refused(/used already, or it is too old/)); expect(await withDigits(here, digitsIn("new@example.com"))).toEqual(refused("These digits were used already, or they are too old. Ask for a new mail."));
    // The browser forgets as well that it asked.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 901_000 }); expect(await show(here, CodePage)).toBe("/login"); expect(await here.run(() => actions.askAgain())).toEqual(refused("This took too long. Begin once more."));
  });
  it("leads on to the page that somebody wanted, and to no other site", async () => {
    for (const [n, next, to] of [[1, "/acme/revenue?view=recurring", "/acme/revenue?view=recurring"], [2, "https://evil.example/", "/"], [3, "//evil.example/", "/"], [4, "/\\evil.example", "/"]] as const) {
      const email = `jo${n}@example.com`, here = await signedIn(), phone = await signedIn(); await somebody(email); await byMail(here, email, { next }); expect(await withLink(phone, tokenIn(email))).toBe(to);
      await byMail(here, email, { next }); expect(await withDigits(here, digitsIn(email))).toBe(to);
    }
  });
  it("says who is signed in already, and then signs in whoever it is for", async () => {
    await somebody("jo@example.com"); const kim = await somebody("kim@example.com"), browser = await signedIn(kim); await byMail(browser, "jo@example.com"); const token = tokenIn("jo@example.com");
    expect(await show(browser, LinkPage, { token })).toContain("kim@example.com"); expect([await withLink(browser, token), await who(browser)]).toEqual(["/", "jo@example.com"]);
  });
  it("goes to an address so often and no more, and strangers cannot use that up for a browser that knows the account", async () => {
    await somebody(); const mine = await signedIn(); await mine.run(() => actions.signIn(null, form({ email: "jo@example.com", password: PASSWORD }))); await mine.run(() => actions.signOut());
    // Each from another network, for the address alone counts.
    const from = async (n: number) => { const stranger = await signedIn(); stranger.headers.set("x-forwarded-for", `203.0.113.${n}`); return stranger; }, asked = async (email: string) => { const said: unknown[] = []; for (let n = 0; n < 7; n++) said.push(await byMail(await from(n), email)); return said; };
    const known = await asked("jo@example.com"), unknown = await asked("nobody@example.com"); expect(known.slice(0, 5)).toEqual(Array(5).fill("/login/code")); expect(known[6]).toEqual(refused(/^Several mails to jo@example\.com were asked for today\./));
    expect(JSON.parse(JSON.stringify(unknown).replaceAll("nobody@", "jo@"))).toEqual(known); expect(await byMail(mine, "jo@example.com")).toBe("/login/code");
  });
  it("is not there without mail, or without an address of our own", async () => {
    await somebody(); for (const without of [{ SMTP_URL: undefined }, { PUBLIC_URL: undefined, HOSTED: undefined }] as Record<string, string | undefined>[]) { install({ ...without, GOOGLE_CLIENT_ID: undefined }); const here = await signedIn(), shown = await show(here, LoginPage); expect(shown).not.toMatch(/link instead|Google/); expect(await byMail(here, "jo@example.com")).toEqual(refused(/^We cannot send mail right now\./)); }
  });
});

describe("the page to sign in on", () => {
  it("offers what there is, and marks the way that was used last in this browser", async () => {
    await somebody(); const here = await signedIn(); const shown = await show(here, LoginPage, { next: "/acme" }); expect(shown).toMatch(/Sign in With the email address of your account\..*Continue with Google or Email Password.*Sign in Email me a link instead Lost your password\?/); expect(shown).not.toContain("Last used");
    expect(await here.show(LoginPage, {}, { next: "/acme" })).toContain('href="/api/google/signin?next=%2Facme"');
    const around = async () => text((await here.show(LoginPage)).replace(/<span[^>]*id="([^"]+)"[^>]*>(?:(?!<\/span>).)*Last used/g, "[last]")), leave = () => here.run(() => actions.signOut());
    await here.run(() => actions.signIn(null, form({ email: "jo@example.com", password: PASSWORD }))); await leave(); expect(await show(here, LoginPage)).toMatch(/Password[^?]*Sign in Last used Email me a link instead/);
    await byMail(here, "jo@example.com"); await withDigits(here, digitsIn("jo@example.com")); await leave(); expect(await show(here, LoginPage)).toMatch(/Email me a link instead Last used/); expect(await around()).not.toMatch(/Sign in Last used/);
    const { id } = (await sql("select id from frondsight.members"))[0]; await sql("insert into frondsight.member_logins (provider, subject, member_id) values ('google', $1, $2)", [numberOf("jo@example.com"), id]);
    expect(await withGoogle(here, gmail("jo@example.com"))).toBe("/"); await leave(); expect(await show(here, LoginPage)).toMatch(/Continue with Google Last used or/);
  });
  it("lets nobody in without a password who has none, whatever they type", async () => {
    await somebody("jo@example.com", "admin", undefined, false); const here = await signedIn(); for (const password of ["", " ", "null", PASSWORD]) expect(await here.run(() => actions.signIn(null, form({ email: "jo@example.com", password })))).toEqual(refused("The email or password is wrong."));
  });
  it("is as it was on an install of one's own that sends no mail and has no Google", async () => {
    install({ HOSTED: undefined, SMTP_URL: undefined, GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined }); await somebody();
    expect(await show(await signedIn(), LoginPage)).toMatch(/Sign in Ask an admin of this install if you need access\. Email Password (Show password )?Sign in Lost your password\? An admin can give you a new one under Settings, Team\./);
    for (const [route, address] of [[start, "/api/google/signin"], [callback, "/api/google/signin/callback?code=x&state=y"]] as const) expect((await (await signedIn()).ask(route, address)).status).toBe(404);
  });
});

describe("Google", () => {
  it("signs in whoever joined it, also when the address there is another one by now", async () => {
    const { id } = await somebody(); await sql("insert into frondsight.member_logins (provider, subject, member_id) values ('google', '1234567890', $1)", [id]); const here = await signedIn();
    expect([await withGoogle(here, { sub: "1234567890", email: "other@elsewhere.example", email_verified: false }, "?next=%2Facme%2Frevenue"), await who(here), box.letters.length]).toEqual(["/acme/revenue", "jo@example.com", 0]);
    for (const [next, to] of [["https://evil.example", "/"], ["//evil.example", "/"], ["%2F%5Cevil.example", "/"]]) expect(await withGoogle(await signedIn(), { sub: "1234567890", email: "jo@example.com" }, `?next=${next}`)).toBe(to);
  });
  it("asks for the password once when the address has an account, and joins it then", async () => {
    await somebody("jo@gmail.com"); const here = await signedIn(), person = gmail("jo@gmail.com");
    expect([await withGoogle(here, person, "?next=/acme"), await who(here), await count("member_logins")]).toEqual(["/login/google", undefined, 0]);
    expect(await show(here, GooglePage)).toMatch(/Is this your account\? jo@gmail\.com has an account here already\. Give its password once, and from then on Google signs you in too\. Current password|Password.*Sign in Email me six digits instead/);
    expect(await here.run(() => actions.signInAndJoin(null, form({ password: "wrong password" })))).toEqual(refused("That is not the password of this account.")); expect(await count("member_logins")).toBe(0);
    expect([await here.run(() => actions.signInAndJoin(null, form({ password: PASSWORD }))), await who(here)]).toEqual(["/acme", "jo@gmail.com"]);
    expect(last("jo@gmail.com").headers.subject).toBe("Google signs you in to FrondSight from now on"); expect(await withGoogle(await signedIn(), person)).toBe("/");
    // We keep the number, and nothing else that Google says.
    expect(await sql("select provider, subject from frondsight.member_logins")).toEqual([{ provider: "google", subject: person.sub }]);
  });
  it("takes six digits by mail instead, and that is the only question for whoever has no password", async () => {
    await somebody("jo@gmail.com", "admin", undefined, false); const here = await signedIn(), person = gmail("jo@gmail.com"); expect(await withGoogle(here, person, "?next=/acme")).toBe("/login/google");
    const shown = await show(here, GooglePage); expect(shown).toContain("Show once that it is yours, and from then on Google signs you in too."); expect(shown).toContain("Email me six digits"); expect(shown).not.toContain("Password");
    expect(await here.run(() => actions.signInAndJoin(null, form({ password: "" })))).toEqual(refused("That is not the password of this account."));
    expect(await here.run(() => actions.signInAndJoin(null, form({ way: "link" })))).toBe("/login/code"); expect(await withDigits(here, digitsIn("jo@gmail.com"))).toBe("/acme");
    expect(await count("member_logins")).toBe(1); expect(last("jo@gmail.com").headers.subject).toBe("Google signs you in to FrondSight from now on"); expect(await withGoogle(await signedIn(), person)).toBe("/");
  });
  it("joins nothing by the link of such a mail in another browser, because whoever reads the mail did not come from Google", async () => {
    await somebody("jo@gmail.com"); const [stranger, owner] = [await signedIn(), await signedIn()]; await withGoogle(stranger, gmail("jo@gmail.com")); await stranger.run(() => actions.signInAndJoin(null, form({ way: "link" }))); const token = tokenIn("jo@gmail.com");
    expect(await show(owner, LinkPage, { token })).not.toContain("Google"); expect(await show(stranger, LinkPage, { token })).toContain("From then on your Google account signs you in too.");
    expect([await withLink(owner, token), await who(owner), await count("member_logins")]).toEqual(["/", "jo@gmail.com", 0]);
  });
  it("makes an account for somebody new, without a password", async () => {
    const here = await signedIn(), person = gmail("new@gmail.com"), to = await withGoogle(here, person, "?site=https%3A%2F%2Fwww.Shop.example%2Fpage"); expect(to).toMatch(/^https:\/\/stats\.example\.com\/welcome\?token=[\w-]{43}$/); expect(box.letters).toHaveLength(0);
    const token = new URL(to).searchParams.get("token")!, shown = await show(here, WelcomePage, { token }); expect(shown).toContain("It is for new@gmail.com. Google signs you in, so there is no password to choose."); expect(shown).not.toMatch(/ Password /);
    expect(await here.run(() => actions.welcome(null, form({ token, company: "Shop AB", country: "Sweden", accepts: "on" })))).toMatch(/^\/new\?workspace=[\w-]+&site=shop\.example$/);
    expect(await who(here)).toBe("new@gmail.com"); expect(await sql("select m.password_hash, l.subject from frondsight.members m join frondsight.member_logins l on l.member_id = m.id")).toEqual([{ password_hash: null, subject: person.sub }]); expect(await withGoogle(await signedIn(), person)).toBe("/");
  });
  it("lets nobody new in while that is closed, but whoever was invited", async () => {
    install({ SIGNUP: "off" }); expect(await withGoogle(await signedIn(), gmail("new@gmail.com"))).toBe("/login?google=closed"); expect(await show(await signedIn(), LoginPage, { google: "closed" })).toContain("Nobody new can sign up here at the moment."); expect(await count("mail_links")).toBe(0);
    const workspace = await workspaceIn("active", { name: "Acme" }), boss = await somebody("boss@example.com", "admin", workspace); await invite(boss.id, workspace, { email: "new@gmail.com", role: "viewer", sites: null });
    const here = await signedIn(), to = await withGoogle(here, gmail("new@gmail.com")); expect(await show(here, WelcomePage, { token: new URL(to).searchParams.get("token")! })).toContain("Acme");
  });
  it("counts for an address only when Google runs its mailbox. Otherwise our own mail comes first, and nothing is said until then", async () => {
    await somebody("jo@company.example"); const workspace = await workspaceIn("active", { name: "Secret Name" }), boss = await somebody("boss@example.com", "admin", workspace); await invite(boss.id, workspace, { email: "new@company.example", role: "viewer", sites: null }); box.letters.length = 0;
    for (const more of [{}, { email_verified: false, hd: "company.example" }]) {
      const [known, unknown] = [await signedIn(), await signedIn()]; expect([await withGoogle(known, gmail("jo@company.example", more)), await withGoogle(unknown, gmail("new@company.example", more))]).toEqual(["/login/code", "/login/code"]);
      const [one, other] = [await show(known, CodePage), await show(unknown, CodePage)]; expect(one).toContain("Google does not vouch for jo@company.example, so we have written there, if you can sign in or sign up with it."); expect(other).toBe(one.replaceAll("jo@", "new@")); expect(other).not.toContain("Secret Name");
    }
    expect([last("jo@company.example").headers.subject, last("new@company.example").headers.subject]).toEqual([expect.stringMatching(/^\d{6} signs you in/), "Finish signing up for FrondSight"]);
    // A gmail address that Google has not checked is nothing special either, and one of a company that is a customer of Google is.
    expect(await withGoogle(await signedIn(), gmail("sam@gmail.com", { email_verified: false }))).toBe("/login/code"); expect(await withGoogle(await signedIn(), gmail("jo@company.example", { hd: "company.example" }))).toBe("/login/google");
    // Without mail there is no other way to find out.
    install({ SMTP_URL: undefined, HOSTED: undefined }); expect(await withGoogle(await signedIn(), gmail("jo@company.example"))).toBe("/login?google=unproven");
  });
  it("goes along with our own mail, to an account and to signing up, in the browser that came from Google", async () => {
    await somebody("jo@company.example"); const here = await signedIn(), phone = await signedIn(); await withGoogle(here, gmail("jo@company.example"), "?next=/acme"); expect([await withDigits(here, digitsIn("jo@company.example")), await count("member_logins")]).toEqual(["/acme", 1]);
    const other = await signedIn(); await withGoogle(other, gmail("new@company.example")); expect(last("new@company.example").text).toContain("From then on Google signs you in."); const token = tokenIn("new@company.example");
    expect(await show(phone, WelcomePage, { token })).toMatch(/Password.*At least 10 characters/); expect(await show(other, WelcomePage, { token })).toContain("Google signs you in, so there is no password to choose.");
    // On the phone it is an ordinary link, which wants a password and joins nothing.
    const fields = { token, company: "New AB", country: "Sweden", accepts: "on" }; expect(await phone.run(() => actions.welcome(null, form(fields)))).toEqual(refused(/password/i)); expect(await phone.run(() => actions.welcome(null, form({ ...fields, password: PASSWORD })))).toMatch(/^\/new\?/); expect(await count("member_logins")).toBe(1);
  });
  it("adds nobody to an install of one's own", async () => {
    install({ HOSTED: undefined }); await somebody("jo@gmail.com"); expect(await withGoogle(await signedIn(), gmail("new@gmail.com"))).toBe("/login?google=nobody"); expect(await show(await signedIn(), LoginPage, { google: "nobody" })).toContain("Nobody with the address of this Google account has an account here. Ask an admin to add you.");
    const here = await signedIn(); expect(await withGoogle(here, gmail("jo@gmail.com"))).toBe("/login/google"); expect([await here.run(() => actions.signInAndJoin(null, form({ password: PASSWORD }))), await who(here)]).toEqual(["/", "jo@gmail.com"]); expect(await count("members")).toBe(1);
  });
  it("believes nothing that Google did not sign for us, now, and in answer to this browser", async () => {
    const { id } = await somebody(); await sql("insert into frondsight.member_logins (provider, subject, member_id) values ('google', '42', $1)", [id]); const jo = { sub: "42", email: "jo@example.com" }, other = await GoogleDoor.open(), now = Date.now() / 1_000, encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const lies: NonNullable<GoogleDoor["forge"]>[] = [
      ({ claims }) => { claims.aud = "another-client"; }, ({ claims }) => { claims.aud = [ID]; }, ({ claims }) => { claims.iss = "https://accounts.google.com.evil.example"; }, ({ claims }) => { claims.exp = now - 120; }, ({ claims }) => { claims.exp = "soon"; }, ({ claims }) => { claims.iat = now + 3_600; },
      ({ claims }) => { claims.nonce = "another one"; }, ({ claims }) => { delete claims.nonce; }, ({ claims }) => { claims.sub = ""; }, ({ claims }) => { claims.sub = { a: 1 }; }, ({ claims }) => { claims.email = "no address"; }, ({ claims }) => { delete claims.email; },
      token => { token.key = other.keys[0].key; }, ({ head }) => { head.kid = "nobody knows it"; }, ({ head }) => { delete head.kid; }, ({ head, claims }) => `${encode({ ...head, alg: "none" })}.${encode(claims)}.`, ({ head, claims }) => `${encode(head)}.${encode(claims)}.`, ({ head, claims }) => `${encode(head)}.${encode(claims)}`,
      ({ head, claims, key }) => { const body = `${encode({ ...head, alg: "RS384" })}.${encode(claims)}`; return `${body}.${sign("RSA-SHA384", Buffer.from(body), key).toString("base64url")}`; }, ({ head, claims, key }) => { const body = `${encode(head)}.${encode(claims)}`; return `${encode(head)}.${encode({ ...claims, sub: "43" })}.${sign("RSA-SHA256", Buffer.from(body), key).toString("base64url")}`; },
      () => "", () => "a.b.c", () => "nonsense",
    ];
    for (const forge of lies) { const browser = await signedIn(); browser.headers.set("x-forwarded-for", `203.0.113.${lies.indexOf(forge)}`); const address = await away(browser, jo); door.forge = forge; expect([forge.toString(), await back(browser, address), await who(browser)]).toEqual([forge.toString(), "/login?google=strange", undefined]); }
    expect(await withGoogle(await signedIn(), jo)).toBe("/"); await other.close();
  });
  it("asks for the keys of today when a token names one that it does not know, and otherwise keeps them", async () => {
    const { id } = await somebody(); await sql("insert into frondsight.member_logins (provider, subject, member_id) values ('google', '42', $1)", [id]); const jo = { sub: "42", email: "jo@example.com" }, come = async () => withGoogle(await signedIn(), jo);
    expect([await come(), await come(), door.asked.keys]).toEqual(["/", "/", 1]); door.turn(); expect([await come(), await come(), door.asked.keys]).toEqual(["/", "/", 2]);
    // No longer than a day, whatever Google says, and not at all without one of them.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 86_400_000 }); door.forge = ({ claims }) => { claims.exp = Date.now() / 1_000 + 60; }; expect([await come(), door.asked.keys]).toEqual(["/", 3]);
  });
  it("takes nobody in who did not start here, twice, or somewhere else", async () => {
    const { id } = await somebody(); await sql("insert into frondsight.member_logins (provider, subject, member_id) values ('google', '42', $1)", [id]); const jo = { sub: "42", email: "jo@example.com" }, here = await signedIn();
    // The way back of a stranger, given to somebody as a link, would sign them in to the account of the stranger.
    const mine = await away(here, jo), victim = await signedIn(); expect([await back(victim, mine), await who(victim)]).toEqual(["/login?google=strange", undefined]);
    // Neither does it help that the victim is on the way to Google at the same time.
    await away(victim, jo); expect([await back(victim, mine), await who(victim), door.asked.tokens]).toEqual(["/login?google=strange", undefined, 0]);
    expect(await back(here, mine)).toBe("/"); expect(await back(here, mine)).toBe("/login?google=strange");
    for (const query of ["", "?code=x", "?state=y", "?code=x&state=", `?${new URLSearchParams({ code: "x".repeat(3_000), state: mine.searchParams.get("state")! })}`]) expect(await back(await signedIn(), new URL(`${HERE}/api/google/signin/callback${query}`))).toBe("/login?google=strange");
    // Too long on the way.
    const late = await signedIn(), slow = await away(late, jo); vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 601_000 }); expect(await back(late, slow)).toBe("/login?google=strange");
  });
  it("says it when somebody stops there, when Google is silent, and when it does not know us", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {}); vi.spyOn(console, "error").mockImplementation(() => {}); const here = await signedIn(), jo = gmail("jo@gmail.com"), said = async (to: string) => show(here, LoginPage, Object.fromEntries(new URL(to, HERE).searchParams));
    expect(await withGoogle(here, "stop", "?next=/acme")).toBe("/login?next=%2Facme&google=stopped"); expect(await said("/login?google=stopped")).toContain("You stopped at Google. Nothing has changed."); expect(await said("/login?google=%3Cb%3Eany+words%3C%2Fb%3E")).not.toContain("any words");
    door.problem = [500, { error: "internal_failure" }]; expect(await withGoogle(here, jo)).toBe("/login?google=silent"); door.problem = [200, {}]; expect(await withGoogle(here, jo)).toBe("/login?google=strange");
    // Whoever runs the service has made a mistake, or Google has closed the project. A customer can do nothing about that.
    door.problem = [401, { error: "invalid_client" }]; expect(await withGoogle(here, jo)).toBe("/login?google=silent"); expect(last("support@example.com")?.text ?? JSON.stringify(warned.mock.calls)).toContain("invalid_client");
    install({ HOSTED: undefined }); await somebody(); expect(await withGoogle(here, jo)).toBe("/login?google=install"); expect(await said("/login?google=install")).toContain("GOOGLE_CLIENT_ID");
    door.problem = undefined; holder.__frondsightOutside = { instead: () => "http://127.0.0.1:9", wait: async () => {} }; expect(await back(here, await (async () => { holder.__frondsightOutside = { instead: door.instead }; const to = await away(here, jo); holder.__frondsightOutside = { instead: () => "http://127.0.0.1:9", wait: async () => {} }; return to; })())).toBe("/login?google=silent");
  });
  it("stands first where somebody signs up, and takes their website along", async () => {
    const here = await signedIn(), html = await here.show(SignupPage, {}, { site: "https://www.shop.example/prices" }); expect(html).toContain('href="/api/google/signin?next=%2Fnew%3Fsite%3Dshop.example&amp;site=shop.example"'); expect(text(html)).toMatch(/Continue with Google or .*Email/); expect(html).toContain('<input type="hidden" name="site" value="shop.example"/>');
    expect(await here.show(SignupPage, {}, { site: "<script>" })).not.toContain("&lt;script"); await here.run(() => actions.askForSignup(null, form({ email: "new@example.com", site: "shop.example", topic: "" })));
    expect(await sql("select about->>'site' as site from frondsight.mail_links")).toEqual([{ site: "shop.example" }]); install({ GOOGLE_CLIENT_SECRET: undefined }); expect(await here.show(SignupPage)).not.toContain("Google");
  });
});

describe("how somebody signs in, in their account", () => {
  const account_ = async (browser: Browser, query: Record<string, string> = {}) => /How you sign in(.*?)(?:Workspaces|Your sites|Alerts and summaries|Every morning)/.exec(await show(browser, AccountPage, query))?.[1] ?? "";
  it("shows each way, and what can be done with it", async () => {
    const workspace = await workspaceIn("active"), jo = await somebody("jo@example.com", "admin", workspace), browser = await signedIn(jo); await makeSite("s1", { workspace_id: workspace });
    expect(await account_(browser)).toMatch(/Each of these gets you in by itself\. Password You have one\. Change Take away Google No Google account signs you in\. Join one Link by mail Always possible, at jo@example\.com\. Every device .* Sign out everywhere/);
    await sql("insert into frondsight.member_logins (provider, subject, member_id, created_at) values ('google', '42', $1, '2026-12-01')", [jo.id]); await sql("update frondsight.members set password_hash = null"); expect(await account_(browser)).toMatch(/Password You have none\. Set one Google A Google account signs you in since 1 Dec 2026\. Take away Link by mail/);
    install({ GOOGLE_CLIENT_ID: undefined }); expect(await account_(browser)).toMatch(/A Google account was joined on 1 Dec 2026, but nobody can sign in with Google here at the moment\. Take away/); await sql("delete from frondsight.member_logins"); expect(await account_(browser)).not.toContain("Google");
  });
  it("stands on an install of one's own too, with nothing that an admin does there", async () => {
    install({ HOSTED: undefined, SMTP_URL: undefined, GOOGLE_CLIENT_ID: undefined }); await makeSite("s1"); const vic = await somebody("vic@example.com", "viewer"), browser = await signedIn(vic), shown = await show(browser, AccountPage);
    expect(shown).toMatch(/Your account vic@example\.com How you sign in Password You have one\. This install sends no mail, so nothing else could show that it is you, and it stays\. Change Every device/); expect(shown).toContain("Your sites"); expect(shown).not.toMatch(/Take away|Google|Link by mail|New address|Workspaces|Connected apps|Delete your account/);
    expect(await browser.run(() => account.dropPassword(form({ current: PASSWORD })))).toEqual(refused("This install sends no mail, so nothing else could show that it is you, and it stays."));
    expect(await browser.run(() => account.changePassword(form({ current: PASSWORD, next: "another long password" })))).toEqual({ ok: true }); expect(await who(browser)).toBe("vic@example.com");
  });
  it("takes the password away and sets it anew, each time after a proof, and signs everybody else out", async () => {
    const jo = await somebody(), here = await signedIn(jo), phone = await signedIn(jo); expect(await here.run(() => account.dropPassword(form({ current: "wrong" })))).toEqual(refused("The current password is wrong."));
    expect(await here.run(() => account.dropPassword(form({ current: PASSWORD })))).toEqual({ ok: true }); expect([await who(here), await who(phone), await count("members", "password_hash is null")]).toEqual(["jo@example.com", undefined, 1]);
    const next = "another long password"; expect(await here.run(() => account.changePassword(form({ current: "", next })))).toEqual(refused("Have a code sent to you first, and write its six digits here.")); expect(await here.run(() => account.changePassword(form({ current: PASSWORD, next })))).toEqual(refused("Write the six digits from the mail."));
    expect(await here.run(() => account.askForCode("password"))).toEqual({ ok: true, email: "jo@example.com" }); const digits = digitsIn("jo@example.com"); expect(last("jo@example.com").headers.subject).toBe(`${digits} is your code for FrondSight`); expect(last("jo@example.com").text).toContain("You are about to change your password.");
    expect(await here.run(() => account.changePassword(form({ current: wrong(digits), next })))).toEqual(refused("That is not it. 4 tries left.")); expect(await here.run(() => account.changePassword(form({ current: digits, next })))).toEqual({ ok: true });
    expect(await (await signedIn()).run(() => actions.signIn(null, form({ email: "jo@example.com", password: next })))).toBe("/");
  });
  it("takes digits by mail from somebody who does not know their password any more, too", async () => {
    install({ HOSTED: undefined, GOOGLE_CLIENT_ID: undefined }); await makeSite("s1"); const vic = await somebody("vic@example.com", "viewer"), here = await signedIn(), next = "another long password"; await byMail(here, "vic@example.com"); expect(await withLink(here, tokenIn("vic@example.com"))).toBe("/"); expect(await account_(here)).toMatch(/Password You have one\. Change Take away/);
    expect(await here.run(() => account.changePassword(form({ current: "123456", next })))).toEqual(refused("These digits were used already, or they are too old. Ask for a new mail.")); await here.run(() => account.askForCode("password")); const digits = digitsIn("vic@example.com");
    expect(await here.run(() => account.changePassword(form({ current: wrong(digits), next })))).toEqual(refused("That is not it. 4 tries left.")); expect(await here.run(() => account.changePassword(form({ current: "not my password", next })))).toEqual(refused("The current password is wrong."));
    expect(await here.run(() => account.changePassword(form({ current: `${digits.slice(0, 3)} ${digits.slice(3)}`, next })))).toEqual({ ok: true }); expect(await (await signedIn()).run(() => actions.signIn(null, form({ email: "vic@example.com", password: next })))).toBe("/");
    // A password that looks like digits with spaces is a password all the same.
    await sql("update frondsight.members set password_hash = $2 where id = $1", [vic.id, await hashPassword("1 2 3 4 5 6")]); const there = await signedIn(vic); await sql("update frondsight.members set session_epoch = $2 where id = $1", [vic.id, vic.session_epoch]); expect(await there.run(() => account.changePassword(form({ current: "1 2 3 4 5 6", next })))).toEqual({ ok: true });
  });
  it("takes the digits for one step only for that one, once, and only from the person they were sent to", async () => {
    const workspace = await workspaceIn("active", { name: "Acme" }), jo = await somebody("jo@example.com", "admin", workspace, false), kim = await somebody("kim@example.com", "admin", workspace, false), here = await signedIn(jo), there = await signedIn(kim);
    await sql("update frondsight.workspaces set owner_id = $2 where id = $1", [workspace, jo.id]); await here.run(() => account.askForCode("address")); const digits = digitsIn("jo@example.com");
    const everything = [() => account.deleteAccount(null, form({ current: digits })), () => deleteWorkspace(workspace, "Acme", digits), () => giveOwnership(workspace, kim.id, digits), () => account.changePassword(form({ current: digits, next: "another long password" })), () => account.startGoogle(form({ current: digits })), () => account.dropGoogle(form({ current: digits }))];
    for (const step of everything) expect(await here.run(step as () => Promise<unknown>)).toEqual(refused(/^(These digits were used already, or they are too old\. Ask for a new mail\.|Jo@example\.com.*|You are the only.*)$/i));
    expect(await there.run(() => account.changeAddress(form({ email: "new@example.com", current: digits })))).toEqual(refused("These digits were used already, or they are too old. Ask for a new mail."));
    for (const step of ["", "nonsense", "constructor", 7]) expect(await here.run(() => account.askForCode(step as string))).toEqual(refused("Open the page again, and try once more."));
    // Those that sign somebody in are for nothing else, and the other way round.
    const browser = await signedIn(); await byMail(browser, "jo@example.com"); expect(await here.run(() => account.changeAddress(form({ email: "new@example.com", current: digitsIn("jo@example.com") })))).toEqual(refused("That is not it. 4 tries left.")); expect(await withDigits(browser, digits)).toEqual(refused("That is not it. 4 tries left."));
    expect(await here.run(() => account.changeAddress(form({ email: "new@example.com", current: digits })))).toEqual({ ok: true, email: "new@example.com" }); expect(await here.run(() => account.changeAddress(form({ email: "new@example.com", current: digits })))).toEqual(refused("These digits were used already, or they are too old. Ask for a new mail."));
  });
  it("lets somebody without a password hand a workspace over, delete it, and delete the account", async () => {
    const workspace = await workspaceIn("trial", { name: "Acme" }), jo = await somebody("jo@example.com", "admin", workspace, false), kim = await somebody("kim@example.com", "admin", workspace), here = await signedIn(jo), code = async (step: string) => { await here.run(() => account.askForCode(step)); return digitsIn("jo@example.com"); };
    await sql("update frondsight.workspaces set owner_id = $2 where id = $1", [workspace, jo.id]); expect(await here.run(async () => giveOwnership(workspace, kim.id, await code("owner")))).toMatchObject({ ok: true, email: "kim@example.com" });
    vi.spyOn(console, "error").mockImplementation(() => {}); expect(await here.run(async () => deleteWorkspace(workspace, "Acme", await code("close")))).toMatchObject({ ok: true });
    expect(await here.run(async () => account.deleteAccount(null, form({ current: await code("delete") })))).toBe("/"); expect([await count("members", "email = 'jo@example.com'"), [...here.cookies.keys()]]).toEqual([0, []]);
  });
  it("joins a Google account after a proof, tells its owner by mail, and never one that opens another account", async () => {
    const jo = await somebody(), kim = await somebody("kim@example.com"), here = await signedIn(jo), join = async (browser: Browser, person: Person) => { const asked = await browser.run(() => account.startGoogle(form({ current: PASSWORD }))) as { to: string }; return back(browser, door.choose(asked.to, person)); };
    expect(await here.run(() => account.startGoogle(form({ current: "wrong" })))).toEqual(refused("The current password is wrong."));
    // The address there can be any other, because they have shown who they are.
    expect(await join(here, gmail("private@gmail.com"))).toBe("/account?google=joined"); expect(await show(here, AccountPage, { google: "joined" })).toContain("Your Google account signs you in here from now on."); expect(last("jo@example.com").text).toContain("private@gmail.com"); expect(mailTo("private@gmail.com")).toHaveLength(0);
    const theirs = await signedIn(kim); expect(await join(theirs, gmail("private@gmail.com"))).toBe("/account?google=other"); expect(await show(theirs, AccountPage, { google: "other" })).toContain("This Google account opens another account here already.");
    // Another one takes the place of the first.
    expect(await join(here, gmail("other@gmail.com"))).toBe("/account?google=joined"); expect(await sql("select subject from frondsight.member_logins")).toEqual([{ subject: numberOf("other@gmail.com") }]); expect(await withGoogle(await signedIn(), gmail("private@gmail.com"))).toMatch(/\/welcome\?token=/);
    // Somebody else has signed in here since they left, or nobody is any more.
    for (const [since, to] of [[() => actions.signIn(null, form({ email: "kim@example.com", password: PASSWORD })), "/login?google=strange"], [() => actions.signOut(), "/account?google=strange"]] as const) {
      const browser = await signedIn(jo), asked = await browser.run(() => account.startGoogle(form({ current: PASSWORD }))) as { to: string }; await browser.run(since as () => Promise<unknown>);
      expect([await back(browser, door.choose(asked.to, gmail("third@gmail.com"))), await count("member_logins", "subject = $1", [numberOf("third@gmail.com")])]).toEqual([to, 0]);
    }
    expect(await here.run(() => account.dropGoogle(form({ current: PASSWORD })))).toEqual({ ok: true }); expect(await count("member_logins")).toBe(0);
  });
  it("never takes the last way in away, also when both go at the same moment", async () => {
    install({ SMTP_URL: undefined, HOSTED: undefined }); const jo = await somebody(); await sql("insert into frondsight.member_logins (provider, subject, member_id) values ('google', '42', $1)", [jo.id]);
    const both = await Promise.all((["password", "google"] as const).map(what => takeAway(jo.id, what).then(() => "gone", error => error.message))); expect(both.sort()).toEqual(["This install sends no mail, so nothing else could show that it is you, and it stays.", "gone"]);
    expect(whyStay({ password: false, google: new Date(), link: false }, "google")).toBe("This is your only way in, so it stays."); expect(await waysOf(jo.id)).toEqual({ password: true, google: null, link: false });
  });
  it("signs out everywhere: every browser, connected app, device and mail, and no key", async () => {
    const workspace = await workspaceIn("active"), jo = await somebody("jo@example.com", "admin", workspace), here = await signedIn(jo), phone = await signedIn(jo); await makeSite("s1", { workspace_id: workspace });
    await insert("oauth_clients", { id: "app", name: "App", redirect_uris: ["https://app.example.com/back"] }); await sql("insert into frondsight.oauth_grants (client_id, member_id, workspace_id, redirect_uri, challenge, code_hash, code_until) values ('app', $1, $2, 'https://app.example.com/back', 'x', 'y', now() + interval '1 minute')", [jo.id, workspace]).catch(() => {});
    await insert("api_keys", { id: "k1", site_id: "s1", name: "Server", kind: "write", key_hash: "x", created_by: jo.id }).catch(() => {}); const keys = await count("api_keys"); await byMail(await signedIn(), "jo@example.com");
    expect(await here.run(() => account.signOutEverywhere())).toBe("/login"); expect([await who(here), await who(phone), await count("oauth_grants"), await count("mail_links"), await count("api_keys")]).toEqual([undefined, undefined, 0, 0, keys]);
  });
  it("takes a joined Google account away with a new address, and says before a new password that there is one", async () => {
    const jo = await somebody(), here = await signedIn(jo), google = () => sql("insert into frondsight.member_logins (provider, subject, member_id) values ('google', '42', $1)", [jo.id]); await google();
    const Reset = (await import("../app/reset/page.tsx")).default; await here.run(() => actions.askForReset(null, form({ email: "jo@example.com" }))); const token = tokenIn("jo@example.com"); expect(await show(here, Reset, { token })).toContain("Google no longer signs in here"); expect(await here.run(() => actions.reset(null, form({ token, password: "another long password", alone: "on" })))).toBe("/"); expect(await count("member_logins")).toBe(0); await google();
    await here.run(() => account.changeAddress(form({ email: "new@example.com", current: "another long password" }))); expect(await here.run(() => account.confirmNewAddress(tokenIn("new@example.com")))).toMatchObject({ ok: true }); expect(await count("member_logins")).toBe(0);
  });
});

describe("staying signed in", () => {
  const DAY = 86_400_000, ask = (cookie: string, headers: Record<string, string> = { "sec-fetch-mode": "navigate" }, method = "GET") => proxy(new NextRequest(`${HERE}/acme`, { method, headers: { cookie: `frondsight_session=${cookie}`, "x-forwarded-proto": "https", ...headers } })).cookies.get("frondsight_session");
  it("begins its thirty days anew once a day, for whoever opens a page", async () => {
    const jo = await somebody(), first = ticket(jo), now = Date.now(); expect(ask(first)).toBeUndefined(); vi.useFakeTimers({ toFake: ["Date"], now: now + DAY / 2 }); expect(ask(first)).toBeUndefined();
    vi.setSystemTime(now + 2 * DAY); const second = ask(first)!; expect(second).toMatchObject({ httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 30 * 86_400 }); expect(readTicket(second.value)).toEqual({ m: jo.id, e: jo.session_epoch, x: now + 32 * DAY }); expect(ask(second.value)).toBeUndefined();
    vi.setSystemTime(now + 29 * DAY); expect(ask(first)).toBeDefined(); vi.setSystemTime(now + 31 * DAY); expect(ask(first)).toBeUndefined(); expect(ask(second.value)).toBeDefined();
  });
  it("leaves alone what a page fetches by itself, what somebody sends, and what nobody signed", async () => {
    const old = ticket(await somebody()); vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * DAY });
    for (const headers of [{ "sec-fetch-mode": "cors", rsc: "1" }, { "sec-fetch-mode": "no-cors" }, { rsc: "1", accept: "text/html" }, { accept: "*/*" }] as Record<string, string>[]) expect(ask(old, headers)).toBeUndefined(); expect(ask(old, undefined, "POST")).toBeUndefined();
    // An older Safari says what it wants, and not why.
    expect(ask(old, { accept: "text/html,application/xhtml+xml" })).toBeDefined(); for (const forged of ["", "nonsense", `${old}x`, old.split(".")[0], `${Buffer.from('{"m":"x","e":0,"x":9999999999999}').toString("base64url")}.${old.split(".")[1]}`]) expect(ask(forged)).toBeUndefined();
  });
  it("brings nobody back who was signed out everywhere", async () => {
    const jo = await somebody(), here = await signedIn(jo), phone = await signedIn(jo); await here.run(() => account.signOutEverywhere()); vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * DAY });
    phone.cookies.set("frondsight_session", ask(phone.cookies.get("frondsight_session")!)!.value); expect(await who(phone)).toBeUndefined();
  });
});

it("deletes old mails also on an install of one's own", async () => {
  install({ HOSTED: undefined }); await makeSite("s1"); await somebody(); const here = await signedIn(); await byMail(here, "jo@example.com"); await sql("insert into frondsight.mail_links (kind, email, token_hash, expires_at) values ('signin', '', 'old', $1)", [inDays(-1)]);
  await sql("insert into frondsight.chores (id, next_at) select id, '2100-01-01' from unnest($1::text[]) id on conflict do nothing", [["bot-lists", "rates", "icons"]]); await tick(); expect(await sql("select token_hash = 'old' as old from frondsight.mail_links")).toEqual([{ old: false }]); expect(await prefsOf((await sql("select id from frondsight.members"))[0].id)).toBeDefined();
});
