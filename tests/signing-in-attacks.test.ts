import { form, signedIn, type Browser } from "./signed-in.ts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GoogleDoor, numberOf, type Person } from "./google-door.ts";
import { hostedOn, makeMember, reset, sql, stop } from "./helpers.ts";
import { openMailbox, type Mailbox } from "./mailbox.ts";
import * as account from "../app/actions/account.ts";
import * as actions from "../app/actions/auth.ts";
import { GET as start } from "../app/api/google/signin/route.ts";
import { GET as callback } from "../app/api/google/signin/callback/route.ts";
import ConfirmPage from "../app/confirm/page.tsx";
import { joinGoogle } from "../lib/accounts/signin.ts";
import { currentMember } from "../lib/auth/session.ts";
import { tx } from "../lib/core/db.ts";
import { hashPassword } from "../lib/core/secret.ts";

/** Whoever wants into an account that is not theirs, and whoever has lost the way into their own. `signing-in.test.ts` has what is meant to happen. */
const PASSWORD = "correct horse battery", ID = "123-abc.apps.googleusercontent.com", HERE = "https://stats.example.com", holder = globalThis as unknown as Record<string, unknown>;
let box: Mailbox, door: GoogleDoor, off = () => {}, hashed = "";
const install = (over: Record<string, string | undefined> = {}) => { off(); off = hostedOn({ SMTP_URL: box.url, PUBLIC_URL: HERE, GOOGLE_CLIENT_ID: ID, GOOGLE_CLIENT_SECRET: "made-up", SIGNUP: "on", ...over }); };
beforeAll(async () => { [box, door, hashed] = await Promise.all([openMailbox(), GoogleDoor.open(), hashPassword(PASSWORD)]); door.clients.set(ID, { secret: "made-up", back: `${HERE}/api/google/signin/callback` }); });
beforeEach(async () => { install(); await reset(); box.letters.length = 0; delete holder.__frondsightGoogleKeys; holder.__frondsightOutside = { instead: door.instead, wait: async () => {} }; });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); delete holder.__frondsightOutside; });
afterAll(async () => { off(); await Promise.all([box.close(), door.close()]); await stop(); });

const somebody = async (email = "jo@example.com", password = true) => { const made = await makeMember(email, "admin"); await sql("update frondsight.members set password_hash = $2 where id = $1", [made.id, password ? hashed : null]); return made; };
const last = (address: string) => box.letters.filter(letter => letter.to.includes(address)).at(-1), digitsIn = (address: string) => /^(\d{6}) /.exec(last(address)?.headers.subject ?? "")?.[1] ?? "none", tokenIn = (address: string) => /[?&]token=([\w-]{43})(?![\w-])/.exec(last(address)?.text ?? "")?.[1] ?? "none";
const who = (browser: Browser) => browser.run(async () => (await currentMember())?.email), from = (browser: Browser, address: string) => { browser.headers.set("x-forwarded-for", address); return browser; };
const text = async (browser: Browser, page: any, query: Record<string, string> = {}) => String(await browser.show(page, {}, query)).replace(/<!--.*?-->/g, "").replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").replace(/ ([.,?])/g, "$1");
const refused = (error: string | RegExp) => ({ ok: false, error: typeof error === "string" ? error : expect.stringMatching(error) });
const withPassword = (browser: Browser, email: string, password: string) => browser.run(() => actions.signIn(null, form({ email, password })));
const away = async (browser: Browser, query = "") => (await browser.ask(start, `/api/google/signin${query}`)).headers.get("location")!, back = async (browser: Browser, address: URL) => (await browser.ask(callback, address.pathname + address.search)).headers.get("location")!;
const withGoogle = async (browser: Browser, person: Person, query = "") => back(browser, door.choose(await away(browser, query), person)), gmail = (email: string, more: Partial<Person> = {}): Person => ({ sub: numberOf(email), email, ...more });

describe("a stranger", () => {
  it("cannot use up the tries of a browser that knows the account, whatever they type for an address", async () => {
    await somebody(); const here = await signedIn(); expect(await withPassword(here, "jo@example.com", PASSWORD)).toBe("/"); vi.useFakeTimers({ toFake: ["Date"] });
    for (let i = 0; i < 160; i++) await withPassword(from(await signedIn(), `203.0.113.${i % 80}`), ["jo@example.com", "known jo@example.com"][i % 2], "x".repeat(201));
    expect(await withPassword(from(await signedIn(), "198.51.100.7"), "jo@example.com", PASSWORD)).toEqual(refused("Too many tries. Wait a minute and try again.")); expect(await withPassword(here, "jo@example.com", PASSWORD)).toBe("/");
  });
});

describe("the way back to a page", () => {
  /** What a browser takes: 4,096 letters for the name and what stands in it. A longer cookie is dropped without a word. */
  const LONGEST = 4_096, long = (length: number) => `/acme/visits?filter=${"a".repeat(length - 20)}`;
  it("never costs somebody the way in, however long its address is", async () => {
    const { id } = await somebody(); await sql("insert into frondsight.member_logins (provider, subject, member_id) values ('google', '42', $1)", [id]);
    for (const length of [500, 2_000, 2_600, 3_000, 3_999]) {
      const here = await signedIn(), next = long(length), query = `?${new URLSearchParams({ next, site: "shop.example" })}`; from(here, `203.0.113.${length % 251}`);
      const fits = () => { for (const [name, value] of here.cookies) expect(name.length + value.length, `${name} for ${length}`).toBeLessThanOrEqual(LONGEST); };
      const address = await away(here, query); fits(); expect([next, ...(length > 2_000 ? ["/"] : [])]).toContain(await back(here, door.choose(address, { sub: "42", email: "jo@example.com" }))); expect(await who(here)).toBe("jo@example.com");
      // By mail the address stands in our own database, so it leads there whatever its length is.
      const there = from(await signedIn(), `203.0.114.${length % 251}`); expect(await there.run(() => actions.signIn(null, form({ email: "jo@example.com", way: "link", next })))).toMatch(/^\/login\/code$/); for (const [name, value] of there.cookies) expect(name.length + value.length).toBeLessThanOrEqual(LONGEST);
      expect(await there.run(() => actions.signInWithCode(null, form({ digits: digitsIn("jo@example.com") })))).toBe(next);
    }
  });
});

describe("taking a way in away", () => {
  it("leaves nobody on an install of their own with a mailbox that no mail reaches", async () => {
    // Nobody has ever written to this address. An admin made it up, or it was typed when the install was set up.
    install({ HOSTED: undefined, GOOGLE_CLIENT_ID: undefined }); const jo = await somebody(), here = await signedIn(jo), drop = (current: string) => here.run(() => account.dropPassword(form({ current }))), has = async () => (await sql("select password_hash is not null as has from frondsight.members"))[0].has;
    expect([await drop(PASSWORD), await drop(""), await has()]).toEqual([refused("Write the six digits from the mail."), refused("Have a code sent to you first, and write its six digits here."), true]);
    await here.run(() => account.askForCode("password")); expect(await drop(digitsIn("jo@example.com"))).toEqual({ ok: true }); expect([await has(), await who(here)]).toEqual([false, "jo@example.com"]);
    // Google lets them in as well, as long as this install offers it.
    install({ HOSTED: undefined }); await sql("update frondsight.members set password_hash = $1", [hashed]); await sql("insert into frondsight.member_logins (provider, subject, member_id) values ('google', '42', $1)", [jo.id]);
    install({ HOSTED: undefined, GOOGLE_CLIENT_ID: undefined }); expect(await drop(PASSWORD)).toEqual(refused("Write the six digits from the mail.")); install({ HOSTED: undefined }); expect(await drop(PASSWORD)).toEqual({ ok: true });
    // On a service a link has shown it long ago.
    install(); await sql("delete from frondsight.member_logins"); await sql("update frondsight.members set password_hash = $1", [hashed]); expect(await drop(PASSWORD)).toEqual({ ok: true });
  });
});

describe("a new address", () => {
  it("says before the button that the Google account of the old one stops, and only to whoever has one", async () => {
    const jo = await somebody(), here = await signedIn(jo), STOPS = "Your Google account stops signing you in, because it belongs to the address you have now. You can join one again under Your account.";
    expect(await here.run(() => account.changeAddress(form({ email: "new@example.com", current: PASSWORD })))).toMatchObject({ ok: true }); const token = tokenIn("new@example.com"); expect(await text(here, ConfirmPage, { token })).not.toContain("Google");
    await sql("insert into frondsight.member_logins (provider, subject, member_id) values ('google', '42', $1)", [jo.id]); expect(await text(here, ConfirmPage, { token })).toContain(STOPS); expect(await text(await signedIn(), ConfirmPage, { token })).not.toContain("Google");
    expect(await here.run(() => account.confirmNewAddress(token))).toMatchObject({ ok: true }); expect(await sql("select 1 from frondsight.member_logins")).toEqual([]);
  });
});

describe("a Google account", () => {
  it("is the only one that opens an account, also when two are joined at the same moment", async () => {
    const jo = await somebody(); let go = () => {}, there = () => {}; const joined = new Promise<void>(done => { there = done; }), held = new Promise<void>(done => { go = done; });
    const first = tx(async db => { await joinGoogle(db, jo.id, "42"); there(); await held; }); await joined; const second = tx(db => joinGoogle(db, jo.id, "43")); await new Promise(done => setTimeout(done, 200)); go(); await Promise.all([first, second]);
    expect(await sql("select subject from frondsight.member_logins")).toEqual([{ subject: "43" }]);
  });
  it("is what the mail speaks of when Google does not vouch for the address", async () => {
    const here = await signedIn(); expect(await withGoogle(here, gmail("new@company.example"))).toMatch(/^\/login\/code/); const said = last("new@company.example")!.text.replace(/\s+/g, " ");
    // Nobody wrote anything on our signup page, and in another browser Google does not come along.
    expect(said).toContain("wanted to sign up with a Google account that has this address"); expect(said).not.toContain("wrote this address on our signup page"); expect(said).toContain("Open the link in the browser where you chose your Google account, because in any other one you choose a password instead.");
  });
});
