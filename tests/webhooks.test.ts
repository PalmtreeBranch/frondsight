import { createHmac } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as provider } from "../app/api/payments/[site]/[provider]/route.ts";
import { POST as stripe } from "../app/api/stripe/[site]/route.ts";
import { encrypt } from "../lib/core/secret.ts";
import { siteById } from "../lib/core/sites.ts";
import { hostedOn, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";

vi.mock("next/server", async actual => ({ ...await actual<object>(), after: () => {} }));

const SECRET = "whsec_".concat("shop1234567890");
let off = () => {};
beforeEach(reset);
afterEach(() => { vi.useRealTimers(); off(); off = () => {}; });
afterAll(stop);

/** Sends as Stripe does: signed, at a time, from an address. */
const post = (body: string, { site = "s1", secret = SECRET as string | null, ip = "192.0.2.1", ago = 0 } = {}) => {
  const time = Math.floor(Date.now() / 1000) - ago, signature = secret === null ? {} : { "stripe-signature": `t=${time},v1=${createHmac("sha256", secret).update(`${time}.${body}`).digest("hex")}` };
  return stripe(new Request(`http://localhost/api/stripe/${site}`, { method: "POST", body, headers: { ...signature, "x-forwarded-for": ip } as HeadersInit }), { params: Promise.resolve({ site }) });
};
const other = (name: string, body: string, site = "s1") => provider(new Request(`http://localhost/api/payments/${site}/${name}`, { method: "POST", body, headers: { "x-forwarded-for": "192.0.2.9" } }), { params: Promise.resolve({ site, provider: name }) });
const said = async (response: Response) => [response.status, response.headers.get("retry-after"), await response.json()];

for (const kind of ["on an install of one's own", "on the service"]) describe(`the address for messages of Stripe ${kind}`, () => {
  beforeEach(async () => {
    if (kind === "on the service") off = hostedOn();
    const workspace = await workspaceIn("active");
    await makeSite("s1", { workspace_id: workspace, stripe_secret_enc: encrypt(SECRET) }); await makeSite("s2", { workspace_id: workspace }); await siteById("s1", true);
  });
  const NO = [400, null, { error: "The signature does not match." }];

  it("says the same to everybody whose message is not signed, whether there is such a site or not", async () => {
    expect(await said(await post("{}"))).toEqual([200, null, { result: "ignored" }]);
    expect(await said(await post("{}", { secret: "whsec_guess" }))).toEqual(NO); expect(await said(await post("{}", { secret: null }))).toEqual(NO); expect(await said(await post("{}", { ago: 301 }))).toEqual(NO);
    // A site without a secret, one that nobody has, and names that are none.
    for (const site of ["s2", "nobody", "../s1", "", "x".repeat(5_000)]) expect(await said(await post("{}", { site }))).toEqual(NO);
  });
  it("takes no more than 1 MB from anybody, and says so before it looks at anything else", async () => {
    const large = "x".repeat(1_000_001), told = [413, null, { error: "A message can hold 1 MB at most." }]; for (const site of ["s1", "s2", "nobody"]) expect(await said(await post(large, { site }))).toEqual(told); expect(await said(await other("polar", large))).toEqual(told);
  });
  it("lets a flood of unsigned messages use up the tries of whoever sends them, and never what the shop may send", async () => {
    // Tries come back with time, so here none passes.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    for (let i = 0; i < 120; i++) expect((await post("{}", { secret: "whsec_guess", ip: "198.51.100.7", site: i % 2 ? "s1" : "nobody" })).status).toBe(400);
    expect(await said(await post("{}", { secret: "whsec_guess", ip: "198.51.100.7" }))).toEqual([429, "60", { error: "Too many tries with a wrong signature." }]); expect(await said(await post("{}", { secret: "whsec_guess", ip: "198.51.100.200" }))).toEqual(NO);
    // Stripe sends for every shop from the same few addresses, also for one that has pasted a wrong secret.
    let taken = 0; while ((await post("{}", { ip: "198.51.100.7" })).status === 200) taken++;
    expect(taken).toBeGreaterThan(1_100); expect(taken).toBeLessThanOrEqual(1_200); expect(await said(await post("{}"))).toEqual([429, "30", { error: "Too many requests." }]);
  });
  it("answers a mere trial of the address, and says nothing about the site by that", async () => {
    for (const site of ["s1", "nobody"]) expect(await said(await other("woocommerce", "webhook_id=12", site))).toEqual([200, null, { ok: true }]);
    for (const name of ["polar", "nobody", "constructor", "stripe"]) expect(await said(await other(name, "webhook_id=12"))).toEqual(NO);
    expect(await sql("select count(*)::int as n from frondsight.events")).toEqual([{ n: 0 }]);
  });
});
