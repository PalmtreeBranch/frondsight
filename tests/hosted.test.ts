import { afterAll, afterEach, describe, expect, it } from "vitest";
import { hostedOn, stop } from "./helpers.ts";
import { checkEmail, mailKey } from "../lib/auth/rules.ts";
import { hosted } from "../lib/core/env.ts";
import { billingReady, billingSettings, hostedProblems, operator, outgoingIp, ownSite, signupOpen, supportEmail } from "../lib/operator.ts";

let off = () => {};
afterEach(() => { off(); off = () => {}; });
afterAll(stop);
/** A hosted install that lacks nothing but what `over` changes. */
const service = (over: Record<string, string | undefined> = {}) => { off(); off = hostedOn(over); };

describe("HOSTED", () => {
  it("is on or off, and a typing mistake counts as on", () => {
    const says = (word?: string) => { service({ HOSTED: word }); return hosted(); };
    for (const word of ["on", "true", "yes", "1", " On "]) expect(says(word), word).toBe(true);
    for (const word of [undefined, "", " ", "off", "false", "no", "0", "OFF"]) expect(says(word), word).toBe(false);
    for (const word of ["ture", "onn", "hosted"]) expect(says(word), word).toBe(true);
  });
});

describe("who runs the service", () => {
  it("is read as it was written, and none means that there is nothing to name", () => {
    service({ OPERATOR_NAME: " Acme AB ", OPERATOR_VAT: "None", DATA_REGION: "none", SUPPORT_EMAIL: "Help@Example.com", BACKUP_DAYS: "35", SUBPROCESSORS: "Example Hosting GmbH | Germany | Servers; Example Mail Inc. | United States | Email | EU-US Data Privacy Framework;" });
    expect(operator()).toEqual({
      name: "Acme AB", address: "Example Street 1, 111 22 Stockholm, Sweden", number: "556000-0000, Swedish Companies Registration Office", vat: undefined, law: "Sweden", email: "help@example.com", region: undefined, backupDays: 35,
      subprocessors: [{ name: "Example Hosting GmbH", country: "Germany", purpose: "Servers" }, { name: "Example Mail Inc.", country: "United States", purpose: "Email", basis: "EU-US Data Privacy Framework" }],
    });
    service({ SUBPROCESSORS: "none" }); expect(operator()?.subprocessors).toEqual([]);
  });
  it("is nobody as long as a part is missing or makes no sense", () => {
    for (const name of ["OPERATOR_NAME", "OPERATOR_ADDRESS", "OPERATOR_NUMBER", "OPERATOR_VAT", "OPERATOR_LAW", "SUPPORT_EMAIL", "DATA_REGION", "SUBPROCESSORS", "BACKUP_DAYS"]) {
      for (const value of [undefined, "", "  "]) { service({ [name]: value }); expect(operator(), name).toBeNull(); expect(hostedProblems(), name).toEqual([expect.stringContaining(`Set ${name} to `)]); expect(signupOpen()).toBe(false); }
    }
    for (const [name, value] of [["OPERATOR_NAME", "none"], ["OPERATOR_ADDRESS", "none"], ["OPERATOR_LAW", "none"], ["SUPPORT_EMAIL", "none"], ["SUPPORT_EMAIL", "a@example.com, b@example.com"], ["BACKUP_DAYS", "none"], ["BACKUP_DAYS", "five weeks"], ["BACKUP_DAYS", "-1"], ["SUBPROCESSORS", "Example Hosting GmbH"], ["SUBPROCESSORS", "A | B | C; D | E"], ["SUBPROCESSORS", "A | | C"]] as const) {
      service({ [name]: value }); expect(operator(), value).toBeNull(); expect(hostedProblems(), value).toEqual([expect.stringContaining(name)]);
    }
    // What customers write to is known all the same, so a page can still name it.
    service({ OPERATOR_NAME: undefined }); expect(supportEmail()).toBe("support@example.com");
  });
});

describe("what is missing before strangers can sign up", () => {
  it("is nothing on a complete install, and nothing on one's own", () => {
    service(); expect([hostedProblems(), signupOpen()]).toEqual([[], true]);
    service({ HOSTED: undefined }); expect([hostedProblems(), signupOpen(), operator(), supportEmail(), billingReady()]).toEqual([[], false, null, undefined, false]);
  });
  it("is said in one sentence for each setting", () => {
    const cases: [over: Record<string, string | undefined>, names: string][] = [
      [{ PUBLIC_URL: undefined }, "Set PUBLIC_URL"], [{ PUBLIC_URL: "http://stats.example.com" }, "PUBLIC_URL has to start with https://"], [{ PUBLIC_URL: "http://localhost.example.com" }, "https://"],
      [{ APP_SECRET: undefined }, "APP_SECRET"], [{ APP_SECRET: "too short" }, "APP_SECRET"], [{ SMTP_URL: undefined }, "SMTP_URL"], [{ MAIL_FROM: " " }, "MAIL_FROM"],
      [{ BILLING_STRIPE_KEY: undefined }, "BILLING_STRIPE_KEY"], [{ BILLING_STRIPE_KEY: "pk_live_x" }, "BILLING_STRIPE_KEY"], [{ BILLING_STRIPE_WEBHOOK_SECRET: undefined }, "BILLING_STRIPE_WEBHOOK_SECRET"], [{ BILLING_STRIPE_WEBHOOK_SECRET: "sk_test_x" }, "BILLING_STRIPE_WEBHOOK_SECRET"], [{ BILLING_TAX: "vat" }, "BILLING_TAX"],
    ];
    for (const [over, names] of cases) { service(over); expect(hostedProblems(), JSON.stringify(over)).toEqual([expect.stringContaining(names)]); }
    for (const url of ["http://localhost:3000", "http://127.0.0.1:4010", "http://shop.localhost", "https://stats.example.com/", "stats.example.com"]) { service({ PUBLIC_URL: url }); expect(hostedProblems(), url).toEqual([]); }
    service(Object.fromEntries(Object.keys(process.env).filter(name => /^(OPERATOR_|BILLING_)|^(SUPPORT_EMAIL|DATA_REGION|SUBPROCESSORS|BACKUP_DAYS|PUBLIC_URL|SMTP_URL|MAIL_FROM)$/.test(name)).map(name => [name, undefined])));
    expect(hostedProblems().map(text => /[A-Z]+_[A-Z_]+|SUBPROCESSORS/.exec(text)![0])).toEqual(["PUBLIC_URL", "SMTP_URL", "OPERATOR_NAME", "OPERATOR_ADDRESS", "OPERATOR_NUMBER", "OPERATOR_VAT", "OPERATOR_LAW", "SUPPORT_EMAIL", "DATA_REGION", "SUBPROCESSORS", "BACKUP_DAYS", "BILLING_STRIPE_KEY"]);
  });
  it("has plans with a key and its webhook, and none with the word none", () => {
    service(); expect(billingReady()).toBe(true); expect(billingSettings()).toEqual({ key: "sk_test_fake", webhookSecret: "whsec_fake", tax: "managed", address: "http://127.0.0.1:1" });
    service({ BILLING_STRIPE_KEY: "none", BILLING_STRIPE_WEBHOOK_SECRET: undefined, BILLING_STRIPE_ADDRESS: undefined, BILLING_TAX: "Off" }); expect([billingReady(), signupOpen()]).toEqual([false, true]); expect(billingSettings()).toEqual({ key: undefined, webhookSecret: undefined, tax: "off", address: "https://api.stripe.com" });
    service({ BILLING_STRIPE_WEBHOOK_SECRET: undefined }); expect(billingReady()).toBe(false);
    service({ OUTGOING_IP: "203.0.113.10", OWN_SITE: "none" }); expect([outgoingIp(), ownSite()]).toEqual(["203.0.113.10", undefined]);
  });
});

describe("addresses of people", () => {
  it("are one plain address, or refused", () => {
    for (const email of ["jo@example.com", " Jo+Test@Example.co.uk ", "o'hara@example.com", "jö@exämple.se", "a@b.c"]) expect(checkEmail(email)).toBe(email.trim().toLowerCase());
    for (const email of ["", "jo", "jo@example", "jo@@example.com", "a@example.com,b@example.com", "Jo <jo@example.com>", "jo@example.com\nBcc: x@example.com", "jo(x)@example.com", '"jo"@example.com', "jo@[127.0.0.1]", "jo@example.com.", "group:jo@example.com;", `${"x".repeat(200)}@example.com`, null, undefined, {}, ["a", "b"]]) expect(() => checkEmail(email), String(email)).toThrow("Write a complete email address.");
  });
  it("have one key for a mailbox, whatever stands after a plus", () => {
    expect(["Jo+a@Example.com", "jo+b+c@example.com", "jo@example.com", "joe@example.com", "+x@example.com"].map(mailKey)).toEqual(["jo@example.com", "jo@example.com", "jo@example.com", "joe@example.com", "@example.com"]);
  });
});
