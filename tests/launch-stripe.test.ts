import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tryStripe } from "../lib/launch/stripe.ts";
import { FakeBilling } from "./fake-billing.ts";

let stripe: FakeBilling;
beforeEach(async () => { stripe = new FakeBilling(); vi.stubEnv("HOSTED", "on"); vi.stubEnv("BILLING_STRIPE_ADDRESS", await stripe.start()); });
afterEach(async () => { vi.unstubAllEnvs(); await stripe.stop(); });
const KEY = "51AcmeAcmeAcme", look = async (key: string) => { vi.stubEnv("BILLING_STRIPE_KEY", key); stripe.key = key; const found = await tryStripe(), said = found.text.join("\n"); if (key.length > 4) { expect(said).not.toContain(key); expect(said).not.toContain(KEY); } return { ...found, said }; };

it("says whose key it is, and whether money moves with it", async () => {
  expect(await look(`sk_test_${KEY}`)).toMatchObject({ fine: true, test: true, said: 'The key belongs to the account "Acme" and may do everything it has to.\nIt is a key for tests, so nobody pays with real money.' });
  expect(await look(`rk_live_${KEY}`)).toMatchObject({ fine: true, test: false, said: expect.stringContaining("people pay with real money") });
  // Nothing was made or changed by asking.
  for (const map of [stripe.customers, stripe.products, stripe.prices, stripe.sessions, stripe.endpoints, stripe.portals]) expect(map.size).toBe(0);
  stripe.denied.add("accounts_kyc_basic_read");
  expect((await look(`rk_test_${KEY}`)).said).toMatch(/^The key may do everything it has to\. Whose account it is, Stripe does not tell this key\./);
  expect(await look("none")).toMatchObject({ fine: true, said: "There is no key for Stripe. So the service has no plans, and nobody has a limit." });
});
it("names the rights that a key lacks, as Stripe calls them", async () => {
  stripe.denied.add("webhook_write").add("checkout_session_write");
  expect(await look(`rk_test_${KEY}`)).toMatchObject({ fine: false, said: "The key in BILLING_STRIPE_KEY may not do everything it has to. Set this in Stripe, on the page of the key: Checkout Sessions to Write, Webhook Endpoints to Write." });
});
it("does not take a wrong one", async () => {
  expect((await look(`pk_live_${KEY}`)).said).toMatch(/^This is the key that starts with pk_/);
  expect((await look(`whsec_${KEY}`)).said).toMatch(/^This is the signing secret of an endpoint/);
  expect((await look(`sk_live_${KEY} x`)).said).toMatch(/^A key of Stripe starts with/);
  vi.stubEnv("BILLING_STRIPE_KEY", `sk_test_${KEY}`); stripe.key = "another";
  const { fine, text } = await tryStripe(); expect(fine).toBe(false); expect(text).toEqual(["Stripe does not know the key in BILLING_STRIPE_KEY. Was it deleted or replaced there?"]);
});
it("never repeats the key, whatever Stripe says", async () => {
  const odd = createServer(({ headers }, response) => { response.writeHead(402, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: `Nothing goes with ${headers.authorization}.` } })); });
  await new Promise<void>(resolve => odd.listen(0, "127.0.0.1", resolve)); vi.stubEnv("BILLING_STRIPE_ADDRESS", `http://127.0.0.1:${(odd.address() as AddressInfo).port}`);
  try { expect(await look(`sk_test_${KEY}`)).toMatchObject({ fine: false, said: expect.stringMatching(/ was refused with 402: Nothing goes with Bearer the key\.$/) }); } finally { odd.closeAllConnections(); odd.close(); }
});
it("says when Stripe takes no payments for the account yet, or does not answer", async () => {
  stripe.account.charges_enabled = false;
  expect(await look(`sk_live_${KEY}`)).toMatchObject({ fine: false, said: expect.stringContaining("Stripe takes no payments for this account yet") });
  expect((await look(`sk_test_${KEY}`)).fine).toBe(true);
  vi.stubEnv("BILLING_STRIPE_ADDRESS", "http://127.0.0.1:1");
  expect((await look(`sk_test_${KEY}`)).said).toMatch(/^Stripe does not answer\. Does this server reach the internet\?/);
});
