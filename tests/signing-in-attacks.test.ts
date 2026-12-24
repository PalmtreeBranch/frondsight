import { form, signedIn, type Browser } from "./signed-in.ts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GoogleDoor, numberOf, type Person } from "./google-door.ts";
import { hostedOn, makeMember, reset, sql, stop } from "./helpers.ts";
import { openMailbox, type Mailbox } from "./mailbox.ts";
import * as account from "../app/actions/account.ts";
import * as actions from "../app/actions/auth.ts";
import { GET as start } from "../app/api/google/signin/route.ts";
import { GET as callback } from "../app/api/google/signin/callback/route.ts";
import { currentMember } from "../lib/auth/session.ts";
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
