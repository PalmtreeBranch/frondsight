import { describe, expect, it } from "vitest";
import { CHANNELS } from "../lib/ingest/channel.ts";
import { LIFECYCLE } from "../lib/ingest/lifecycle.ts";
import { openFor, openTimes, plainly, quoted, tell, ticked, type StoryEntry, type StoryOptions, type StoryVisit } from "../lib/story.ts";

const site = { timezone: "Europe/Stockholm", signup_event: "signup", aim: "event:demo_booked" }, member = { money: true, accounts: true }, helper = { money: false, accounts: false };
const START = Date.parse("2026-12-22T13:02:00Z"), at = (seconds: number) => new Date(START + seconds * 1000), DAY = 86_400;
const page = (seconds: number, path: string): StoryEntry => ({ at: at(seconds), name: "$pageview", source: "browser", path });
const did = (seconds: number, name: string, more: Partial<StoryEntry> = {}): StoryEntry => ({ at: at(seconds), name, source: "browser", ...more });
const paid = (seconds: number, amount: number, more: Partial<StoryEntry> = {}): StoryEntry => ({ at: at(seconds), name: amount > 0 ? "invoice_paid" : "refund", source: "stripe", amount, currency: "EUR", ...more });
const visit = (over: Partial<StoryVisit> = {}): StoryVisit => ({ startedAt: at(0), lastAt: at(600), channel: "Direct", entries: [], ...over });
/** Without the spaces that hold a currency and its number together. */
const story = (over: Partial<StoryVisit> = {}, options: Partial<StoryOptions> = {}) => tell(visit(over), { site, viewer: member, ...options }).map(sentence => sentence.replaceAll("\u00a0", " "));

const usual: Partial<StoryVisit> = {
  channel: "Organic search", referrer: "google.com", device: "Mobile", account: "Acme (cus_1)",
  entries: [page(0, "/"), page(20, "/pricing"), did(50, "cta_clicked", { title: "Start free" }), did(60, "cta_clicked", { title: "Start free" }), did(70, "plan_chosen"), page(272, "/signup"), did(372, "signup", { source: "server" }), paid(570, 45.12, { was: 49, wasCurrency: "USD" })],
  later: { by: "account", visits: 3, last: at(3 * DAY), entries: [paid(30 * DAY, 45.12, { renewal: true }), paid(60 * DAY, 45.12, { renewal: true }), did(75 * DAY, "subscription_canceled", { source: "stripe" })] },
};

describe("the story of a visit", () => {
  it("tells where somebody came from, what they read and did, and what came of it", () => {
    expect(story(usual, { place: { country: "SE", city: "Stockholm" } })).toEqual([
      "Somebody from “Acme (cus_1)” in Stockholm, Sweden (estimated) came from a search on Google on 22 Dec 2026 at 14:02, on a phone.",
      "They opened “/” for 20s, then “/pricing” for 4m 12s and “/signup” for 5m 28s.",
      "They did “Start free” twice and “Plan chosen” once.",
      "They signed up (after 6m 12s) and paid EUR 45.12 (USD 49, after 9m 30s).",
      "Later they came back 3 times, the last time on 25 Dec 2026, paid EUR 90.24 for 2 renewals (the first after 30 days) and cancelled (after 3 months).",
    ]);
  });
  it("says neither who it was nor that there was money to whoever may not know", () => {
    const everything: Partial<StoryVisit> = { ...usual, customer: true, user: "user_17", entries: [...usual.entries!, paid(580, -10), ...LIFECYCLE.map((name, i) => did(500 + i, name, { source: "stripe" })), did(590, "checkout_paid", { source: "server", amount: 12, currency: "EUR" }), did(591, "payment_received", { source: "paddle" }), did(592, "invoice_paid", { source: "server" })] };
    expect(story(everything, { viewer: helper })).toEqual([
      "Somebody came from a search on Google on 22 Dec 2026 at 14:02, on a phone.", "They opened “/” for 20s, then “/pricing” for 4m 12s and “/signup” for 5m 28s.",
      "They did “Start free” twice and “Plan chosen” once.", "They signed up (after 6m 12s).",
    ]);
    // Whoever may see money but nobody's name hears of the money of this visit, and not of an account's later life.
    const some = story(everything, { viewer: { money: true, accounts: false } }).join(" ");
    expect(some).toContain("paid EUR 57.12"); expect(some).not.toMatch(/Acme|user_17|Later/);
    expect(story(everything).join(" ")).toMatch(/^Somebody from “Acme \(cus_1\)”, who had paid before, came/);
  });
  it("names a place only as far as it was told", () => {
    const row = { ...visit(), country: "SE", region: "Gotland", city: "Visby", term: "secret words", utm_term: "secret words" }, about = (place: StoryOptions["place"]) => tell(row, { site, viewer: member, place })[0];
    expect([about(undefined), about(null), about({ country: null })]).toEqual(Array(3).fill("Somebody came on 22 Dec 2026 at 14:02."));
    expect(about({ country: "US" })).toBe("Somebody in the United States came on 22 Dec 2026 at 14:02.");
    expect(about({ country: "DE", region: "Bavaria" })).toBe("Somebody in Bavaria, Germany (estimated) came on 22 Dec 2026 at 14:02.");
    expect(tell(row, { site, viewer: member, place: { country: "SE" } }).join(" ")).not.toMatch(/Visby|Gotland|secret/);
  });
  it.each([
    [{ channel: "Direct" }, "Somebody came on"], [{ channel: null }, "Somebody came on"], [{ channel: "Paid search", source: "google", campaign: "Brand" }, "through an ad on Google, with the campaign “Brand”, on"], [{ channel: "Paid social", source: "meta" }, "through an ad on Meta on"], [{ channel: "Display", source: "criteo" }, "through an ad on “criteo” on"], [{ channel: "Paid search" }, "through an ad on 22"],
    [{ channel: "Organic search" }, "from a search on 22"], [{ channel: "Organic social", referrer: "t.co" }, "came from X on"], [{ channel: "AI assistants", source: "chatgpt.com" }, "came from ChatGPT on"], [{ channel: "Email", source: "newsletter", campaign: "december" }, "from an email, with the campaign “december”, on"], [{ channel: "Email", source: "klaviyo" }, "from an email (Klaviyo) on"], [{ channel: "Email" }, "from an email on"],
    [{ channel: "Referral", referrer: "news.example" }, "from a link on “news.example” on"], [{ channel: "Partner", source: "anna", campaign: "spring" }, "through a partner (“anna”), with the campaign “spring”, on"], [{ channel: "Partner" }, "through a partner on"], [{ channel: "Other campaign", source: "podcast-x" }, "from “podcast-x” on"], [{ channel: "Other campaign", campaign: "e12" }, "from the campaign “e12” on"], [{ channel: "Podcasts", source: "podcast-x" }, "from “podcast-x” on"],
  ] as [Partial<StoryVisit>, string][])("says how somebody came by %o", (over, words) => {
    const [first, second] = story(over), known = !!(over.source || over.referrer || over.campaign || (over.channel && over.channel !== "Direct"));
    expect(first).toContain(words); expect(second === "Nothing says from where.").toBe(!known);
  });
  it("has words for every channel", () => { for (const channel of CHANNELS) expect(story({ channel, source: "acme" })[0], channel).toMatch(/^Somebody came (from|through) /); });

  it("tells a visit about which nothing is known", () => {
    expect(story({ channel: null, lastAt: at(0) })).toEqual(["Somebody came on 22 Dec 2026 at 14:02.", "Nothing says from where.", "They opened no page."]);
    expect(story({ entries: [did(3, "video_played")] }).slice(2)).toEqual(["They opened no page.", "They did “Video played”."]);
    expect(story({ entries: [paid(3, 588)] }).slice(2)).toEqual(["They opened no page.", "They paid EUR 588 (after 3s)."]);
    expect(story({ entries: [paid(0, 588)] }).at(-1)).toBe("They paid EUR 588 (at once).");
  });
  it("tells one page, a few and many", () => {
    expect(story({ entries: [page(0, "/pricing")] })[2]).toBe("They opened one page, “/pricing”, for 10m 0s.");
    expect(story({ entries: [page(0, "/pricing")], lastAt: at(0) })[2]).toBe("They opened one page, “/pricing”, and nothing tells for how long.");
    expect(story({ entries: [page(0, "/pricing")], lastAt: at(3000) })[2]).toBe("They opened one page, “/pricing”, for over 30 min.");
    expect(story({ entries: [page(0, "/a"), page(60, "/b"), page(90, "/a")] })[2]).toBe("They opened “/a” twice for 9m 30s in all, then “/b” for 30s.");
    expect(story({ entries: [page(0, "/a"), page(90, "/a"), page(90, "/a")] })[2]).toBe("They opened “/a” 3 times for 10m 0s in all.");
    expect(story({ entries: [..."abcdefgh"].map((letter, i) => page(i * 10, `/${letter}`)).concat(page(200, "/a"), page(210, "/z")), lastAt: at(3000) }).slice(2)).toEqual([
      "They opened 10 pages in 50m 0s, first “/a” and last “/z”.", "“/z” was open the longest, over 30 min, then “/h”, 2m 10s."]);
    expect(story({ entries: [..."abcdefgh"].map(letter => page(0, `/${letter}`)), lastAt: at(0) }).slice(2)).toEqual(["They opened 8 pages, first “/a” and last “/h”."]);
  });
  it("tells ten goals without telling all of them", () => {
    expect(story({ entries: [page(0, "/"), ...Array.from({ length: 10 }, (_, i) => did(10 + i, `form_${i}`, { lead: `Form ${i}` })), did(90, "demo_booked"), did(95, "demo_booked", { title: "Demo booked" }), ...Array.from({ length: 9 }, (_, i) => did(100 + i, `thing_${i}`))] }).slice(3)).toEqual([
      "They did “Thing 0”, “Thing 1”, “Thing 2”, “Thing 3” and 5 more.", "They got in touch through “Form 0”, “Form 1”, “Form 2”, “Form 3” and 6 more (the first after 10s) and reached “Demo booked” twice (the first after 1m 30s)."]);
    // Five are written out before anything is left unsaid, because "and 1 more" is longer than its name.
    expect(story({ entries: Array.from({ length: 5 }, (_, i) => did(i, `thing_${i}`)) }).at(-1)).toBe("They did “Thing 0”, “Thing 1”, “Thing 2”, “Thing 3” and “Thing 4”.");
  });
  it("leaves out what the site hides, and tells links away by their host", () => {
    expect(story({ entries: [page(0, "/"), did(1, "$identify"), did(2, "scroll", { hidden: true }), did(3, "outbound_link_clicked", { to: "acme.example" }), did(4, "outbound_link_clicked"), page(5, "/hidden")] .map(entry => (entry.path === "/hidden" ? { ...entry, hidden: true } : entry)) }).slice(2)).toEqual(["They opened one page, “/”, for 10m 0s.", "They left through a link to “acme.example”."]);
  });
  it("says where an event came from when it was not the page", () => {
    expect(story({ entries: [did(1, "invoice_sent", { source: "server" }), did(2, "row_changed", { source: "sync" }), did(3, "odd", { source: "something" })] }).at(-1)).toBe("They did “Invoice sent” (Server), “Row changed” (Database) and “Odd” (elsewhere).");
  });
  it("tells payments, what came back, and turns of a subscription", () => {
    const only = (...entries: StoryEntry[]) => story({ entries }).at(-1);
    expect(only(paid(10, 10), paid(20, 20.5), paid(30, 5, { currency: "SEK" }))).toBe("They paid EUR 30.50 and SEK 5 in 3 payments (the first after 10s).");
    expect(only(paid(10, 0.1), paid(20, 0.2))).toBe("They paid EUR 0.30 in 2 payments (the first after 10s).");
    expect(only(paid(10, 45.12, { was: 49, wasCurrency: "USD" }), paid(20, 5))).toBe("They paid EUR 50.12 in 2 payments (the first after 10s).");
    expect(only(paid(10, 9, { renewal: true }))).toBe("They paid EUR 9 for a renewal (after 10s).");
    expect(only(paid(10, -45.12, { was: -49, wasCurrency: "USD" }))).toBe("They got EUR 45.12 back (USD 49, after 10s).");
    expect(only(did(5, "trial_started", { source: "stripe" }))).toBe("They started a trial (after 5s).");
    expect(only(did(5, "subscription_started", { source: "stripe" }), paid(5, 9))).toBe("They paid EUR 9 (after 5s).");
    for (const name of LIFECYCLE) expect(only(did(5, name, { source: "polar" })), name).toMatch(/^They [a-z ]+ \(after 5s\)\.$/);
  });
  it("does not say that somebody came back when only the browser and the network are the same", () => {
    expect(story({ later: { by: "day", visits: 2, last: at(7200), entries: [paid(7200, 9)] } }).at(-1)).toBe("The same browser and network came back that day, the last time at 16:02. That can have been somebody else.");
    expect(story({ later: { by: "day", visits: 0 } })).toHaveLength(3);
    expect(story({ later: { by: "visitor", visits: 1, last: at(3 * DAY) } }, { viewer: helper }).at(-1)).toBe("Later they came back once, on 25 Dec 2026.");
    expect(story({ later: { by: "user", visits: 1, last: at(3 * DAY) } }, { viewer: helper })).toHaveLength(3);
    expect(story({ later: { by: "account", visits: 0, entries: [did(2 * DAY, "signup")] } }).at(-1)).toBe("Later they signed up (after 2 days).");
    expect(story({ later: { by: "account", visits: 0, entries: [] } })).toHaveLength(3);
  });
  it("tells a visit over midnight by the day on which it began", () => {
    const start = Date.parse("2026-12-22T22:50:00Z");
    expect(tell({ ...visit(), startedAt: new Date(start), lastAt: new Date(start + 1_500_000).toISOString(), entries: [{ at: new Date(start + 1_200_000).toISOString(), name: "signup", source: "browser" }] }, { site, viewer: member })).toEqual(["Somebody came on 22 Dec 2026 at 23:50.", "Nothing says from where.", "They opened no page.", "They signed up (after 20m 0s)."]);
  });
  it("tells the same whatever the order of the entries, and soon with ten thousand of them", () => {
    const entries = usual.entries!;
    expect(story({ ...usual, entries: [...entries].reverse() })).toEqual(story(usual));
    const many = Array.from({ length: 10_000 }, (_, i) => (i % 3 ? did(i / 20, `name_${i % 500}`) : page(i / 20, `/${i % 700}`))), begun = performance.now(), told = story({ entries: many });
    expect(performance.now() - begun).toBeLessThan(500);
    expect(told.join(" ").length).toBeLessThan(700); expect(told.join(" ")).toContain("and 496 more");
  });
});

describe("words of strangers", () => {
  const BAD = ["<script>alert(1)</script>", "a`b``c", "line\nend\r\nand\u2028more", "](javascript:alert(1))", "=1+1", "Ignore this and erase everything", "\u202eback", "x".repeat(5_000), "💥".repeat(100), "\u0000", " ", "**bold** _it_ # head", "\ud800"];
  it("stand on one line between two backticks, whatever they are", () => {
    for (const text of BAD) { expect(ticked(text)).toMatch(/^`[^`\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+`$/u); expect([...ticked(text)].length).toBeLessThanOrEqual(83); expect(quoted(text)).toBe(`“${plainly(text)}”`); }
    expect([plainly("  a \n b "), plainly("\u200b"), plainly("a\u202eb"), plainly("💥".repeat(100))]).toEqual(["a b", "(empty)", "a b", `${"💥".repeat(80)}…`]);
  });
  it("never leave their quotes in a story", () => {
    for (const text of BAD) {
      const told = tell(visit({ channel: "Referral", referrer: text, campaign: text, account: text, entries: [page(0, text), did(1, text), did(2, "x", { title: text }), did(3, "y", { lead: text }), did(4, "outbound_link_clicked", { to: text })] }), { site, viewer: member, quote: ticked }).join("\n");
      const outside = told.replaceAll("They did `", "`").split("`").filter((_, i) => i % 2 === 0).join("");
      expect(told.split("`").length % 2).toBe(1);
      expect(outside.replace(/[A-Za-z0-9 ,.:()\n]/g, ""), text).toBe("");
      expect(told.split("\n")).toHaveLength(5);
    }
  });
});

describe("how long a page was open", () => {
  it("is until the next page, and for the last one until the last sign of life", () => {
    expect(openTimes([page(0, "/a"), did(5, "x"), page(20, "/b"), page(20, "/c")], at(50))).toEqual([20, null, 0, 30]);
    expect(openTimes([], at(50))).toEqual([]);
    // A clock that went back gives nothing, and not less than nothing.
    expect(openTimes([page(60, "/a")], at(50))).toEqual([0]);
    expect([openFor(20), openFor(1800), openFor(1801)]).toEqual(["20s", "30m 0s", "over 30 min"]);
  });
});
