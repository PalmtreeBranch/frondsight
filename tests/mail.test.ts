import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, makeSite, reset, stop } from "./helpers.ts";
import { openMailbox, type Mailbox } from "./mailbox.ts";
import { notify } from "../lib/alerts/notify.ts";
import { mailProblem, mailReady, renderEmail, sendMail, type Mail } from "../lib/mail.ts";

const message: Mail = { subject: "Fler besök än förra veckan", intro: "What happened on Shop & Co.", lines: [{ text: "42 visits <b>", url: "https://stats.example.com/s1?a=1&b=2" }, { text: "3 sign-ups" }], footer: "Until next week.", link: { label: "Open", url: "https://stats.example.com/s1" }, why: "You get this because of a test." };
let box: Mailbox, off = () => {};
beforeAll(async () => { box = await openMailbox(); });
beforeEach(async () => { await reset(); box.letters.length = 0; box.refuse = () => false; });
afterEach(() => { off(); off = () => {}; vi.restoreAllMocks(); });
afterAll(async () => { await box.close(); await stop(); });
/** An install with a mail server and nothing else. */
const own = () => { off = hostedOn({ HOSTED: undefined, PUBLIC_URL: "https://stats.example.com", SMTP_URL: box.url, MAIL_FROM: "FrondSight <stats@example.com>" }); };
const service = (over: Record<string, string | undefined> = {}) => { off = hostedOn({ SMTP_URL: box.url, ...over }); };

describe("a message on an install of one's own", () => {
  beforeEach(own);
  it("reads as it always did, whatever is known about an operator", async () => {
    await sendMail("jo@example.com", message);
    const [letter] = box.letters;
    expect(letter).toMatchObject({ from: "stats@example.com", to: ["jo@example.com"], headers: { subject: message.subject, from: "FrondSight <stats@example.com>", to: "jo@example.com" } });
    expect(letter.headers).not.toHaveProperty("reply-to");
    expect(letter.text.trimEnd()).toBe("What happened on Shop & Co.\n\n- 42 visits <b> (https://stats.example.com/s1?a=1&b=2)\n- 3 sign-ups\n\nUntil next week.\n\nOpen: https://stats.example.com/s1");
    expect(letter.html.trimEnd()).toBe(`<div style="font-family:Inter,-apple-system,'Segoe UI',sans-serif;font-size:15px;line-height:1.5;color:#1a1a1a;max-width:560px">
<p style="font-size:18px;font-weight:500;margin:0 0 8px">Fler besök än förra veckan</p><p style="margin:0 0 16px;color:#555">What happened on Shop &amp; Co.</p>
<ul style="padding-left:18px;margin:0 0 16px"><li style="margin:0 0 6px"><a href="https://stats.example.com/s1?a=1&amp;b=2" style="color:#1a1a1a">42 visits &lt;b&gt;</a></li><li style="margin:0 0 6px">3 sign-ups</li></ul>
<p style="margin:0 0 16px;color:#555">Until next week.</p><p style="margin:0"><a href="https://stats.example.com/s1" style="color:#1a1a1a">Open</a></p></div>`);
  });
  it("goes to several people as one mail that names them all", async () => {
    await sendMail(["jo@example.com", "sam@example.com"], message);
    expect(box.letters.map(letter => [letter.to, letter.headers.to])).toEqual([[["jo@example.com", "sam@example.com"], "jo@example.com, sam@example.com"]]);
  });
  it("goes from alerts to the addresses of the site", async () => {
    const site = await makeSite("s1", { alert_emails: ["jo@example.com", "sam@example.com"] });
    expect(await notify(site, message)).toEqual({ sent: ["email"] });
    expect(box.letters.map(letter => letter.to)).toEqual([["jo@example.com", "sam@example.com"]]);
    box.refuse = () => true;
    await expect(notify(site, message)).rejects.toThrow(/^Email: /);
  });
});

describe("a message on a hosted install", () => {
  it("ends with why it came, who sends it and where to read about privacy, and answers go to a person", async () => {
    service();
    await sendMail("jo@example.com", message);
    const [{ headers, text, html }] = box.letters;
    expect(headers["reply-to"]).toBe("support@example.com");
    expect(text.trimEnd()).toMatch(/Open: https:\/\/stats\.example\.com\/s1\n\n--\nYou get this because of a test\. Acme AB, Example Street 1, 111 22 Stockholm, Sweden\nPrivacy: https:\/\/stats\.example\.com\/privacy$/);
    expect(html).toContain('You get this because of a test. Acme AB, Example Street 1, 111 22 Stockholm, Sweden <a href="https://stats.example.com/privacy"');
  });
  it("invents no operator while one is missing", () => {
    service({ OPERATOR_NAME: undefined, SUPPORT_EMAIL: undefined });
    expect(renderEmail(message).text).toMatch(/--\nYou get this because of a test\.\nPrivacy: \S+\/privacy$/);
    expect(renderEmail({ ...message, why: undefined }).text).toMatch(/\n\nPrivacy: \S+\/privacy$/);
  });
  it("tells people of an alert why they get it", async () => {
    service();
    await notify(await makeSite("s1", { alert_emails: ["jo@example.com"] }), message);
    expect(box.letters[0].text).toContain("because your address is on the list for messages about Test.");
  });
});

describe("the mail server", () => {
  beforeEach(own);
  it("is heard when it takes a message for nobody, and otherwise the others get theirs", async () => {
    box.refuse = address => address.startsWith("gone");
    await sendMail(["gone@example.com", "jo@example.com"], message);
    expect(box.letters.map(letter => letter.to)).toEqual([["jo@example.com"]]);
    await expect(sendMail("gone@example.com", message)).rejects.toThrow(/nobody here has that name|rejected/);
  });
  it("never sees two addresses where one was given", async () => {
    await sendMail("jo@example.com, sam@example.com", message).catch(() => {});
    await sendMail('"sam@example.com" <jo@example.com>', message).catch(() => {});
    expect(box.letters.flatMap(letter => letter.to)).not.toContain("sam@example.com");
    expect(box.letters.every(letter => letter.to.length === 1)).toBe(true);
  });
  it("gets one header for each line, whatever is in a name", async () => {
    await sendMail("jo@example.com", { ...message, subject: "Hello\r\nBcc: sam@example.com" });
    expect(box.letters[0].to).toEqual(["jo@example.com"]);
    expect(box.letters[0].headers).not.toHaveProperty("bcc");
  });
  it("is asked at the start whether it works, and nothing goes out without one", async () => {
    expect([mailReady(), await mailProblem()]).toEqual([true, undefined]);
    process.env.SMTP_URL = "smtp://127.0.0.1:1";
    expect(await mailProblem()).toMatch(/ECONNREFUSED/);
    await expect(sendMail("jo@example.com", message)).rejects.toThrow(/ECONNREFUSED/);
    delete process.env.SMTP_URL;
    expect(mailReady()).toBe(false);
    await expect(sendMail("jo@example.com", message)).rejects.toThrow("Email needs SMTP_URL and MAIL_FROM on the server.");
  });
});
