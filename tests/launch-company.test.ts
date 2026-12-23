import { afterEach, beforeEach, expect, it } from "vitest";
import { tryCompany, vatProblem } from "../lib/launch/company.ts";
import { hostedOn } from "./helpers.ts";
import { openNames, type NameServer } from "./nameserver.ts";

let dns: NameServer, off = () => {};
beforeEach(async () => { dns = await openNames({ "example.com": { NS: ["ns.example.net"], MX: ["mx.example.net"] }, "ns.example.net": { A: ["127.0.0.1"] } }); });
afterEach(async () => { off(); await dns.close(); });
const look = (over: Record<string, string> = {}) => { off(); off = hostedOn(over); return tryCompany({ servers: [`127.0.0.1:${dns.port}`], port: dns.port }); };

it("knows how the VAT numbers of the countries look", () => {
  for (const fine of ["none", "SE556000000001", "se 556000-0000 01", "ATU12345678", "NL123456789B01", "IE1234567FA", "FRXX123456789", "CHE-123.456.789 MWST", "NO 123 456 789 MVA", "XY 12"]) expect(vatProblem(fine), fine).toBeUndefined();
  expect(vatProblem("556000-0000")).toBe('A VAT number starts with the two letters of its country, as in DE123456789. This one is "556000-0000".');
  expect(vatProblem("SE556000000002")).toBe('A VAT number that starts with SE looks like SE123456789001. This one is "SE556000000002".');
  expect(vatProblem("DE12345678")).toContain("looks like DE123456789"); expect(vatProblem("GR123456789")).toBe("A VAT number from Greece starts with EL: EL123456789");
});
it("says that everything about the company is there", async () => {
  expect(await look()).toEqual({ fine: true, text: ["The terms name Acme AB, and customers write to support@example.com."] });
});
it("names what is missing or wrong, and nothing about the other parts", async () => {
  const found = await look({ OPERATOR_NAME: "", OPERATOR_VAT: "123", SUPPORT_EMAIL: "help@example.org", SUBPROCESSORS: "Mailer Inc. | United States | Sends mails", SMTP_URL: "", BILLING_STRIPE_KEY: "" });
  expect(found.fine).toBe(false);
  expect(found.text).toEqual([expect.stringMatching(/^Set OPERATOR_NAME/), expect.stringMatching(/^SUBPROCESSORS needs a fourth part for Mailer Inc\. \(United States\)/), expect.stringMatching(/^A VAT number starts/), expect.stringMatching(/^No mail can reach help@example\.org\./)]);
  // So that only these are asked for again.
  expect(found.ask).toEqual(["OPERATOR_NAME", "SUBPROCESSORS", "OPERATOR_VAT", "SUPPORT_EMAIL"]);
});
