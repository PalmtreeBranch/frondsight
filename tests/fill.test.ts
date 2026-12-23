import { describe, expect, it } from "vitest";
import { asDiscord, asHtml, asJson, asSlack, asTeams, asText, checkWords, EXAMPLES, FIELDS, fill, fillLine, linesOf, noLink, type Field, type Values } from "../lib/alerts/fill.ts";

const error = (work: () => unknown) => { try { work(); } catch (thrown) { return (thrown as Error).message; } return "it worked"; };
const said = (words: string, values: Values = {}, locked = false) => asJson(fill(words, values, locked));
const NONE = "\u200c";

describe("words with fields", () => {
  it("are filled with what is known", () => {
    const values: Values = { account: "acct_7", amount: "EUR 49.00", plan: "Growth", link: "https://stats.example.com/s1/accounts/acct_7", properties: { seats: 12, yearly: true, "first page": "/pricing" } };
    expect(said("{{account}} paid {{ amount }} for {{plan}}.\n{{property:seats}} seats, yearly: {{property: yearly }}, {{property:first page}}\n{{link}}", values))
      .toBe("acct_7 paid EUR 49.00 for Growth.\n12 seats, yearly: yes, /pricing\nhttps://stats.example.com/s1/accounts/acct_7");
    expect(fillLine("{{account}}\n paid", values)).toBe("acct_7 paid");
    expect(said("No fields, { one } and 100 %")).toBe("No fields, { one } and 100 %");
    expect(fill("", values)).toEqual([]);
  });
  it("are filled once: what was filled in is not looked through again", () => {
    const values: Values = { campaign: "{{account}} {{link}}", source: "{{", content: "account}}", account: "acct_7", properties: { a: "{{property:b}}", b: "secret" } };
    expect(said("{{campaign}} | {{source}}{{content}} | {{property:a}}", values)).toBe("{{account}} {{link}} | {{account}} | {{property:b}}");
    // "$&" and "$1" mean something where texts are replaced.
    expect(said("x {{campaign}} y", { campaign: "$& $1 $` $'" })).toBe("x $& $1 $` $' y");
  });
  it("say so in words when something is not known, and begin a sentence with a capital", () => {
    for (const field of Object.keys(FIELDS) as Field[]) for (const value of [undefined, null, "", " \n ", NaN]) expect(said(`It was {{${field}}}, once.`, { [field]: value }), field).toBe(`It was ${FIELDS[field].none}, once.`);
    expect(said("{{account}} paid. {{amount}} came in\n{{country}}: {{city}}")).toBe("Somebody unknown paid. An unknown amount came in\nAn unknown country: an unknown city");
    expect(said("Seats: {{property:seats}}", { properties: { seats: { deep: 1 } } })).toBe("Seats: not given");
    // Properties are what somebody sent, not what every object has.
    for (const name of ["constructor", "__proto__", "toString"]) expect(said(`x {{property:${name}}}`, { properties: {} })).toBe("x not given");
    expect(said("{{nonsense}} {{account}}", { account: "a" })).toBe("{{nonsense}} a");
  });
  it("say little on a locked screen", () => {
    const values: Values = { event: "Payment", account: "acct_7", amount: "EUR 49.00", plan: "Growth", link: "https://stats.example.com/x", properties: { note: "for Anna" } };
    expect(said("{{account}} paid {{amount}} for {{plan}}, says {{account}}. {{property:note}} {{link}}", values, true)).toBe("Somebody paid EUR 49.00 for Growth, says somebody. Something FrondSight");
    expect(fillLine("{{event}}: {{account}}", values, true)).toBe("Payment: somebody");
  });
  it("are cut where they get too long, and never through a letter", () => {
    expect(said("{{campaign}}", { campaign: "\u{1f600}".repeat(500) })).toBe(`${"\u{1f600}".repeat(199)}…`);
    const long = said("{{campaign}} ".repeat(150), { campaign: "\u{1f600}".repeat(200) });
    expect([...long]).toHaveLength(4_000);
    expect(long.isWellFormed()).toBe(true);
    expect(said("{{campaign}}", { campaign: "\ud83d half\u202e\u0000" })).toBe("\ufffd half");
    expect([...fillLine("{{campaign}}{{campaign}}", { campaign: "x".repeat(200) })]).toHaveLength(200);
  });
  it("have an example of each field for a preview", () => {
    for (const field of Object.keys(FIELDS) as Field[]) expect(said(`{{${field}}}`, EXAMPLES), field).toBe(EXAMPLES[field]);
  });
});

describe("the check before words are saved", () => {
  const subject = (words: unknown) => error(() => checkWords(words, "subject")), text = (words: unknown) => error(() => checkWords(words, "text"));
  it("lets the words through that can be filled", () => {
    expect(checkWords(" {{account}} paid\r\n{{amount}}\u202e ", "text")).toBe("{{account}} paid\n{{amount}}");
    // A subject with a line break could bring lines of its own into the head of a mail.
    expect(checkWords("Paid\r\nBcc: eve@example.com\u2028x", "subject")).toBe("Paid Bcc: eve@example.com x");
    expect([checkWords(undefined, "text"), checkWords(null, "subject"), checkWords("  ", "text")]).toEqual(["", "", ""]);
    for (const good of ["{{property:seats}}", "{{property:first page}}", "a { b } c", "{}", "{x}"]) expect(checkWords(good, "text")).toBe(good);
  });
  it("names each field that does not exist, and the one that was meant", () => {
    expect(text("{{acount}} paid")).toBe("There is no field {{acount}}. Did you mean {{account}}?");
    expect(text("{{Account}}")).toBe("There is no field {{Account}}. Did you mean {{account}}?");
    expect(text("{{utm_campaign}}")).toBe("There is no field {{utm_campaign}}. Did you mean {{campaign}}?");
    expect(text("{{first visit}}")).toBe("There is no field {{first visit}}. Did you mean {{first_visit}}?");
    expect(text("{{weather}}")).toBe("There is no field {{weather}}. Choose from the list of fields.");
    expect(text("{{property:}}")).toContain("There is no field {{property:}}");
    expect(text("{{a}} {{b}} {{a}}")).toBe("There are no fields {{a}} and {{b}}. Choose from the list of fields.");
    expect(text("{{1}}{{2}}{{3}}{{4}}{{5}}{{6}}{{7}}")).toBe("There are no fields {{1}}, {{2}}, {{3}}, {{4}}, {{5}}, and 2 more. Choose from the list of fields.");
    expect(text("{{constructor}}")).toContain("There is no field");
  });
  it("says why there is no name and no address of a person", () => {
    for (const name of ["email", "name", "first_name", "Email", "phone"]) expect(text(`Hello {{${name}}}`)).toBe(`FrondSight does not know names, email addresses or phone numbers, so there is no field {{${name}}}. Use {{account}}, the id from your own system.`);
  });
  it("finds braces that would stay in the message", () => {
    expect(text("{account} paid")).toBe("Write {{account}} with two braces on each side.");
    for (const wrong of ["{{account}", "{{}}", "{{account", "account}}", "{{{account}}}", `{{${"x".repeat(200)}}}`]) expect(text(wrong), wrong).toContain("races");
  });
  it("counts letters the way people do", () => {
    expect(subject("\u{1f600}".repeat(150))).toBe("it worked");
    expect(subject("x".repeat(151))).toBe("The subject can have 150 letters, and this one has 151.");
    expect(text("x".repeat(2_001))).toBe("The text can have 2,000 letters, and this one has 2,001.");
    for (const wrong of [7, {}, [], true]) expect(text(wrong)).toBe("The text has to be text.");
  });
  it("is quick with whatever somebody pastes", () => {
    const started = performance.now();
    for (const piece of ["{", "}", "{{", "{{a", "{{a}}", "\n", " ", "{{ ", "x.", "@a.b", "\n\n{{account}}"]) {
      const words = piece.repeat(Math.floor(2_000 / piece.length));
      error(() => checkWords(words, "text")); error(() => checkWords(piece.repeat(200_000), "text"));
      const parts = fill(words, { account: "1.a@".repeat(50) });
      for (const write of [asText, asHtml, asSlack, asDiscord, asTeams, linesOf]) write(parts);
    }
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

/** What Discord makes of a text: a backslash before a sign makes it a letter, and any other of these signs means something. */
function readDiscord(text: string) {
  const links: string[] = [], signs: string[] = [];
  const seen = text.replace(/\\([^\p{L}\p{N}\s])|\[((?:\\.|[^\]\\])*)\]\(<([^>]*)>\)|^[^\S\n]*(?:[-+]|\d+\.)(?=\s)|[*_~`|<>#@[\]]|https?:/gmu, (all, letter, label, url) => { if (letter) return letter; if (url) { links.push(url); return label.replace(/\\(.)/g, "$1"); } signs.push(all); return all; });
  return { seen: seen.replaceAll(NONE, ""), links, signs };
}

describe("what a stranger wrote stays text", () => {
  const nasty = ["*bold* _it_ ~no~ `code` ||spoiler||", "<!channel> <!here> <@U123> <#C1> <https://evil.example|click>", "@everyone @here <@&1> <@1> <t:1> <:x:1>", "[click](https://evil.example)", "https://evil.example/x", "www.evil.example", "evil.example", "<img src=x onerror=\"alert('1')\">", "</p><script>alert(1)</script>",
    "# big", "> quote", ">>> all", "- one", "+ one", "1. one", "-# small", "{{DATE(2026-12-23,SHORT)}}", "&lt;b&gt; &amp;", "eve@evil.example", "\\*bold\\*", "a\\", "``` x"];
  it("in Discord", () => {
    for (const campaign of nasty) for (const words of ["{{campaign}}", "Came by {{campaign}} today", "One\n{{campaign}}\n{{link}}"]) {
      const { seen, links, signs } = readDiscord(asDiscord(fill(words, { campaign, link: "https://stats.example.com/s1" })));
      expect(signs, campaign).toEqual([]);
      expect(seen).toContain(campaign);
      expect(links).toEqual(words.includes("link") ? ["https://stats.example.com/s1"] : []);
    }
    // And the reader above would have seen it.
    expect(readDiscord("*x* <@1>\n- one").signs).toEqual(["*", "*", "<", "@", ">", "- ".trim()]);
  });
  it("in Slack, where pieces are named and nothing is guessed", () => {
    for (const campaign of nasty) {
      const pieces = asSlack(fill("By {{campaign}}\n{{link}}", { campaign, link: "https://stats.example.com/s1" })) as { type: string; text: string; url?: string }[];
      expect(pieces.map(piece => piece.type)).toEqual(["text", "text", "text", "link"]);
      expect(pieces[1].text.replaceAll(NONE, "")).toBe(campaign);
      expect(pieces[3]).toEqual({ type: "link", url: "https://stats.example.com/s1", text: "Open it in FrondSight" });
    }
    expect(asSlack([{ text: "x" }], true)).toEqual([{ type: "text", text: "x", style: { bold: true } }]);
  });
  it("in Teams", () => {
    for (const campaign of nasty) {
      const runs = asTeams(fill("{{campaign}}{{link}}", { campaign, link: "https://stats.example.com/s1" }), true) as { type: string; text: string }[];
      expect(runs.map(run => run.type)).toEqual(["TextRun", "TextRun"]);
      expect(runs[0].text).not.toContain("{{");
      expect(runs[0].text.replaceAll(NONE, "")).toBe(campaign);
      expect(runs[1]).toMatchObject({ weight: "Bolder", selectAction: { type: "Action.OpenUrl", url: "https://stats.example.com/s1" } });
    }
  });
  it("in the page of a mail", () => {
    for (const campaign of nasty) {
      const html = asHtml(fill("By {{campaign}}\nnow {{link}}", { campaign, link: "https://stats.example.com/s1?a=1&b=2" }));
      expect(html.match(/<[^>]*>/g)).toEqual(["<br>", '<a href="https://stats.example.com/s1?a=1&amp;b=2" style="color:inherit">', "</a>"]);
      const seen = html.slice(3, html.indexOf("<br>")).replaceAll(NONE, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
      expect(seen).toBe(campaign);
    }
  });
  it("and no program finds an address in it", () => {
    const guess = /(?:https?:\/\/|www\.)[\w-]|[\w-]+\.[a-z]{2,}|[\w.-]+@[\w-]+\.\w/i;
    for (const campaign of ["https://evil.example/x", "www.evil.example", "evil.example", "see evil.example/a?b=1 now", "eve@evil.example", "1.evil.example"]) for (const write of [asText, asHtml]) expect(write(fill("By {{campaign}}.", { campaign })), campaign).not.toMatch(guess);
    // Also not when two fields stand side by side.
    expect(asText(fill("{{source}}{{campaign}}", { source: "evil", campaign: ".example" }))).not.toMatch(guess);
    expect(asText(fill("{{source}}{{campaign}}", { source: "evil.", campaign: "example" }))).not.toMatch(guess);
    // What cannot be one stays as it is, so it can be copied, and so do the words of the customer.
    for (const plain of ["acct_1024", "spring-sale", "EUR 1,049.00", "2.5", "/pricing", "a/b", "10:30"]) expect(noLink(plain)).toBe(plain);
    expect(asText(fill("Look at https://admin.example.com/{{account}}", { account: "acct_7" }))).toBe("Look at https://admin.example.com/acct_7");
  });
  it("in JSON it is exactly what it was", () => {
    for (const campaign of nasty) expect(asJson(fill("{{campaign}}", { campaign }))).toBe(campaign);
  });
});

it("a text falls into lines, each with its pieces", () => {
  expect(linesOf(fill("One {{account}}\n\ntwo", { account: "a" }))).toEqual([[{ text: "One " }, { text: "a", filled: true }], [], [{ text: "two" }]]);
  expect(linesOf([])).toEqual([[]]);
});
