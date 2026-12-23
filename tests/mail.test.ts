import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { openMailbox, type Mailbox } from "./mailbox.ts";
import { notify } from "../lib/alerts/notify.ts";
import { mailProblem, mailReady, renderEmail, sendMail, type Mail } from "../lib/mail.ts";
import { printable, tellOperator } from "../lib/operator-notes.ts";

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
    // One for each, because the link that stops them is for one address.
    expect(box.letters.map(letter => letter.to)).toEqual([["jo@example.com"], ["sam@example.com"]]);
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
  it("keeps the paragraphs of a long text, and nothing in it becomes a tag", () => {
    const { text, html } = renderEmail({ ...message, intro: "The first.\n\nThe <b>second</b>." });
    expect(text).toContain("The first.\n\nThe <b>second</b>."); expect(html).toContain("The first.<br><br>The &lt;b&gt;second&lt;/b&gt;.");
  });
  it("tells people of an alert why they get it", async () => {
    service();
    const { workspace } = await makeMember("jo@example.com");
    await notify(await makeSite("s1", { workspace_id: workspace, name: "Shop", alert_emails: ["jo@example.com"] }), message);
    expect(box.letters[0].text).toContain("because your address is on the list for messages about Shop.");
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

describe("a note for the operator", () => {
  const notes = () => sql("select key, text, sent_at from frondsight.operator_notes order by key");
  it("stands in the log once, and is kept until it was sent", async () => {
    service(); const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    await tellOperator("disk", "The disk is 70 % full."); await tellOperator("disk", "The disk is 70 % full.");
    expect(log.mock.calls).toEqual([["[frondsight] for the operator: The disk is 70 % full."]]);
    await sql("update frondsight.operator_notes set sent_at = now()");
    await tellOperator("disk", "The disk is 70 % full."); expect((await notes())[0].sent_at).not.toBeNull();
    // Something new under the same key is said again.
    await tellOperator("disk", "The disk is 85 % full.");
    expect([log.mock.calls.length, await notes()]).toEqual([2, [{ key: "disk", text: "The disk is 85 % full.", sent_at: null }]]);
  });
  it("cannot rewrite the screen of whoever reads it, and stops nobody when it cannot be stored", async () => {
    expect(printable("\u001b[2J  a\r\nb\u202ec\u2028d\u0000 ")).toBe("[2J  a b c d");
    service(); const log = vi.spyOn(console, "warn").mockImplementation(() => {}), lost = vi.spyOn(console, "error").mockImplementation(() => {});
    await tellOperator("name", "Acme\u001b[31m\nnext"); expect(log.mock.calls[0][0]).toBe("[frondsight] for the operator: Acme [31m next");
    await sql("alter table frondsight.operator_notes rename to notes_away");
    try { await tellOperator("x", "Nowhere to go."); } finally { await sql("alter table frondsight.notes_away rename to operator_notes"); }
    expect(lost.mock.calls[0][0]).toMatch(/^\[frondsight\] for the operator: Nowhere to go\. \(not stored: /);
  });
  it("leaves no trace in the database of an install of one's own", async () => {
    own(); vi.spyOn(console, "warn").mockImplementation(() => {});
    await tellOperator("disk", "The disk is 70 % full."); expect(await notes()).toEqual([]);
  });
});
