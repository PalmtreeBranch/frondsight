import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { tryGoogle } from "../lib/launch/google.ts";
import { GoogleDoor } from "./google-door.ts";

const ID = "123-abc.apps.googleusercontent.com", SECRET = "GOCSPX-" + "made-up/secret", holder = globalThis as unknown as Record<string, unknown>;
let door: GoogleDoor;
beforeAll(async () => { door = await GoogleDoor.open(); door.clients.set(ID, { secret: SECRET, back: "https://stats.example.com/api/google/signin/callback" }); }); afterAll(() => door.close());
beforeEach(() => { for (const [name, value] of Object.entries({ HOSTED: "on", PUBLIC_URL: "https://stats.example.com", GOOGLE_CLIENT_ID: ID, GOOGLE_CLIENT_SECRET: SECRET, GOOGLE_SEARCH_CLIENT_ID: "" })) vi.stubEnv(name, value); door.problem = undefined; holder.__frondsightOutside = { instead: door.instead, wait: async () => {} }; });
afterEach(() => { vi.unstubAllEnvs(); delete holder.__frondsightOutside; });
const look = async (over: Record<string, string> = {}) => { for (const [name, value] of Object.entries(over)) vi.stubEnv(name, value); const found = await tryGoogle(), said = found.text.join("\n"); expect(said).not.toContain(SECRET); return { fine: found.fine, said }; };

it("says that Google knows the client, and what only somebody who signs in finds out", async () => {
  expect(await look()).toEqual({ fine: true, said: 'Google knows the client. Whether it lets people come back here shows only when somebody signs in. So open https://stats.example.com/login and press "Continue with Google". If Google says redirect_uri_mismatch there, this address is missing at the client, or it is a few minutes old: https://stats.example.com/api/google/signin/callback' });
  // Nobody was let in for it.
  expect(door.codes.size).toBe(0);
});
it("takes none at all for an answer, and half of it for a mistake", async () => {
  expect(await look({ GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: " " })).toEqual({ fine: true, said: expect.stringContaining("nobody signs in with a Google account") });
  expect(await look({ GOOGLE_CLIENT_ID: ID, GOOGLE_CLIENT_SECRET: "" })).toEqual({ fine: false, said: expect.stringContaining("the secret is missing") }); expect(await look({ GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: SECRET })).toEqual({ fine: false, said: expect.stringContaining("the id is missing") });
});
it("turns down what is no client for signing in, before Google is asked", async () => {
  const before = door.asked.tokens; expect(await look({ GOOGLE_CLIENT_ID: "123-abc" })).toEqual({ fine: false, said: 'A client ID of Google ends with .apps.googleusercontent.com. This one is "123-abc".' });
  expect(await look({ GOOGLE_CLIENT_ID: ID, GOOGLE_SEARCH_CLIENT_ID: ID })).toEqual({ fine: false, said: expect.stringMatching(/^This is the client for Search Console\./) }); expect(await look({ GOOGLE_SEARCH_CLIENT_ID: "", PUBLIC_URL: "" })).toEqual({ fine: false, said: expect.stringContaining("does not know its own address") }); expect(door.asked.tokens).toBe(before);
});
it("says when Google does not know it, says something else, or does not answer", async () => {
  expect(await look({ GOOGLE_CLIENT_SECRET: "another" })).toEqual({ fine: false, said: "Google does not know this ID with this secret (invalid_client). Google shows a secret only once, when it is made. If it is lost, add a second one there." });
  vi.stubEnv("GOOGLE_CLIENT_SECRET", SECRET); door.problem = [401, { error: "deleted_client" }]; expect((await look()).said).toContain("(deleted_client)"); door.problem = [502, "<html>"]; expect((await look()).said).toMatch(/^Google answered something that is not expected here \(an answer with 502\)/);
  door.problem = [400, { error: `never ${SECRET}` }]; expect((await look()).fine).toBe(false); door.problem = undefined; holder.__frondsightOutside = { instead: () => "http://127.0.0.1:9", wait: async () => {} }; expect(await look()).toEqual({ fine: false, said: "Google does not answer. Does this server reach the internet?" });
});
