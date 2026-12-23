import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Outside } from "../lib/core/outside.ts";
import type { Site } from "../lib/core/sites.ts";
import type { By } from "../lib/reports/types.ts";
import { keyView, memberView, shareView } from "../lib/share/view.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";

const { isFrom, linkIsPersonal, linkOf, serviceFor, SERVICES, serviceOf, titleOf } = await import("../lib/notes/links.ts");
const { guarded, holdsWord, instant, line, plain, subject, typeOf } = await import("../lib/notes/texts.ts");
const { tx } = await import("../lib/core/db.ts");
const { addNote, changeNote, countNotes, deleteNote, hideNote, listNotes, namesOf, noteById, PER_DAY, PER_SITE, saveFound } = await import("../lib/notes/store.ts");

const holder = globalThis as unknown as { __frondsightOutside?: Outside };
const member = memberView("editor", true), key: By = { kind: "key", id: "k1", name: "Build" }, app: By = { kind: "app", id: "a1", name: "Assistant" };
let site: Site, person: By;

/** Lets all of them go at the same moment: nobody can write before each has looked at what is there. */
async function atOnce<T>(...runs: (() => Promise<T>)[]): Promise<T[]> {
  let all!: Promise<T[]>;
  await tx(async db => {
    await db.query("lock table frondsight.notes in share mode");
    all = Promise.all(runs.map(run => run())); all.catch(() => {});
    const waiting = async () => (await db.query("select count(*)::int as n from pg_locks where not granted and database = (select oid from pg_database where datname = current_database())")).rows[0].n as number;
    for (let tries = 0; tries < 500 && await waiting() < runs.length; tries++) await new Promise(resolve => setTimeout(resolve, 5));
    expect(await waiting()).toBe(runs.length);
  });
  return all;
}

beforeEach(async () => {
  await reset();
  site = await makeSite("s1", { hostnames: ["example.com"] });
  const { id, email } = await makeMember("jo@example.com");
  person = { kind: "member", id, name: email };
  // Nothing here calls anybody unless a test says whom.
  holder.__frondsightOutside = { instead: () => { throw new Error("This test called somebody."); } };
});
afterAll(async () => { holder.__frondsightOutside = undefined; await stop(); });

describe("links to posts", () => {
  const X = "https://x.com/i/status/463440424141459456";
  it("write a post in the one form that names nobody", () => {
    for (const [given, link, service] of [
      ["https://x.com/someuser/status/463440424141459456?s=20&t=abc", X, "x"], ["http://twitter.com/someuser/status/463440424141459456", X, "x"], ["https://mobile.twitter.com/someuser/statuses/463440424141459456/photo/1", X, "x"], ["https://x.com/i/web/status/463440424141459456", X, "x"],
      ["https://www.linkedin.com/posts/some-user_we-shipped-activity-7130000000000000000-AbCd?utm_source=share&rcm=ACoAAA", "https://www.linkedin.com/feed/update/urn:li:activity:7130000000000000000", "linkedin"],
      ["https://www.linkedin.com/feed/update/urn%3Ali%3Ashare%3A7130000000000000001/", "https://www.linkedin.com/feed/update/urn:li:share:7130000000000000001", "linkedin"], ["https://linkedin.com/posts/acme-ugcPost-7130000000000000002-x_yZ", "https://www.linkedin.com/feed/update/urn:li:ugcPost:7130000000000000002", "linkedin"],
      ["https://old.reddit.com/r/startups/comments/19934kd/some_title/?share_id=1", "https://www.reddit.com/comments/19934kd", "reddit"], ["https://www.reddit.com/user/someuser/comments/19934KD/x/", "https://www.reddit.com/comments/19934kd", "reddit"], ["https://redd.it/19934kd", "https://www.reddit.com/comments/19934kd", "reddit"],
      ["https://www.reddit.com/r/startups/comments/19934kd/some_title/kijvtk5/", "https://www.reddit.com/comments/19934kd/_/kijvtk5", "reddit"], ["https://www.reddit.com/r/startups/comments/19934kd/comment/kijvtk5/?utm_source=share", "https://www.reddit.com/comments/19934kd/_/kijvtk5", "reddit"],
      ["https://news.ycombinator.com/item?id=8863&p=2", "https://news.ycombinator.com/item?id=8863", "hackernews"], ["https://news.ycombinator.com/item?id=8863#9224", "https://news.ycombinator.com/item?id=9224", "hackernews"],
      ["https://m.youtube.com/watch?v=tEteIRs6ma8&t=20&si=abc", "https://www.youtube.com/watch?v=tEteIRs6ma8", "youtube"], ["https://youtu.be/tEteIRs6ma8?si=abc", "https://www.youtube.com/watch?v=tEteIRs6ma8", "youtube"], ["https://www.youtube.com/shorts/tEteIRs6ma8", "https://www.youtube.com/watch?v=tEteIRs6ma8", "youtube"],
      ["https://producthunt.com/posts/acme?utm_source=x#comment-1", "https://www.producthunt.com/posts/acme", "producthunt"],
      ["https://bsky.app/profile/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/post/3n4q5acz3h22a?ref_src=embed", "https://bsky.app/profile/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/post/3n4q5acz3h22a", "bluesky"],
      ["https://social.example/@someuser@other.example/115750000000000001/?x=1", "https://social.example/@someuser@other.example/115750000000000001", "mastodon"],
    ]) { const read = linkOf(given)!; expect([given, read.link, read.service.id, read.post]).toEqual([given, link, service, true]); expect(linkIsPersonal(read), given).toBe(false); }
  });
  it("leave every other address as it was pasted, apart from what says who shared it", () => {
    for (const same of ["https://example.com/a?b=c&d=%20e#f", "http://example.com/", "https://www.reddit.com/r/startups/s/AbCdEf", "https://www.instagram.com/p/AbC-123/?img_index=2", "https://github.com/acme/app/releases/tag/v2.0?x=1"]) expect(linkOf(same)).toMatchObject({ link: same, post: false });
    expect(linkOf("https://www.instagram.com/p/AbC-123/?igsh=abc%3D%3D&img_index=2")!.link).toBe("https://www.instagram.com/p/AbC-123/?img_index=2");
    expect(linkOf("https://example.com/blog?utm_source=x&page=2&fbclid=1")!.link).toBe("https://example.com/blog?page=2");
    expect(linkOf("https://x.com/acme?s=21&t=abc")!.link).toBe("https://x.com/acme");
    expect(linkOf("https://user:secret@example.com/a")!.link).toBe("https://example.com/a");
    expect(linkOf("https://www.google.com/url?rct=j&sa=t&url=https://news.example.org/tools%3Fpage%3D2&ct=ga&usg=AOvVaw0")!.link).toBe("https://news.example.org/tools?page=2");
    expect(linkOf(`https://www.google.com/url?url=${"https://www.google.com/url?url=".repeat(50)}https://example.com/`)).not.toBeNull();
  });
  it("take nothing that is no page", () => {
    for (const wrong of ["javascript:alert(1)", " javascript:alert(1)", "data:text/html,<b>", "ftp://example.com/a", "file:///etc/passwd", "no address", "", null, undefined, 5, {}, `https://example.com/${"a".repeat(2_000)}`, "https://www.google.com/url?url=javascript:alert(1)"]) expect(linkOf(wrong), String(wrong)).toBeNull();
    expect(linkIsPersonal(linkOf("https://example.com/unsubscribe?email=jo%40example.com")!)).toBe(true);
    expect(linkIsPersonal(linkOf("https://example.com/call/+46701234567")!)).toBe(true);
  });
  it("say when a post was written where its number holds that, and only when that can be true", () => {
    for (const [id, time] of [["463440424141459456", "2014-05-05T22:09:42.079Z"], ["1212092628029698048", "2019-12-31T19:26:16.771Z"], ["2019881225587167406", "2026-02-06T21:09:46.415Z"]]) expect(linkOf(`https://x.com/a/status/${id}`)!.at!.toISOString()).toBe(time);
    expect(linkOf("https://x.com/a/status/20")!.at).toBeUndefined();
    expect(linkOf("https://x.com/a/status/9019881225587167406")!.at).toBeUndefined();
    // The letters of a number on Bluesky are the time it was made at.
    expect(linkOf("https://bsky.app/profile/bsky.app/post/3jx77xtydbu2e")).toMatchObject({ named: { handle: "bsky.app", id: "3jx77xtydbu2e" } });
    expect(linkOf("https://bsky.app/profile/bsky.app/post/3jx77xtydbu2e")!.at!.toISOString().slice(0, 16)).toBe("2023-06-02T18:11");
    expect(linkOf("https://bsky.app/profile/bsky.app/post/zzzzzzzzzzzzz")!.at).toBeUndefined();
    expect(linkOf("https://social.example/@a/115750000000000001")!.at!.toISOString().slice(0, 10)).toBe("2025-12-20");
  });
  it("know a service by the site and by the tag of a visit", () => {
    expect(isFrom(SERVICES.x, "t.co", null)).toBe(true);
    expect(isFrom(SERVICES.x, "example.com", "twitter")).toBe(true);
    expect(isFrom(SERVICES.x, "x.com.example.org", "xbox")).toBe(false);
    expect(serviceFor("old.reddit.com", null)).toMatchObject({ id: "reddit", label: "Reddit" });
    expect(serviceFor("t.co", "newsletter")).toEqual({ id: "newsletter", label: "newsletter" });
    expect(serviceFor(null, null)).toBeNull();
    expect(serviceOf("https://news.example.org/a")).toMatchObject({ id: "news.example.org", label: "news.example.org" });
    expect(titleOf({ kind: "mention", text: "", link: "https://bsky.app/profile/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/post/3n4q5acz3h22a" })).toBe("Post on Bluesky");
    expect(titleOf({ kind: "mention", text: "", link: "https://news.example.org/a" })).toBe("Link on news.example.org");
    expect(titleOf({ kind: "release", text: "", link: "https://github.com/acme/app/releases/tag/v2" })).toBe("Release");
  });
});

describe("texts from outside", () => {
  it("become one plain line", () => {
    expect(line("  two\n lines\t and \u202Ea trick\0 ")).toBe("two lines and a trick");
    expect(line("a".repeat(600))).toHaveLength(500);
    expect(line(5)).toBe("");
    expect(line(plain("<p>One &amp; two</p><p>it&#x27;s <b>bold</b> &#8364;5 &nope; &#99999999;<br/>"))).toBe("One & two it's bold €5 &nope; &#99999999;");
    // Hacker News writes only where a paragraph begins.
    expect(line(plain("One.<p>Two<i>s</i>.<p>Three."))).toBe("One. Twos. Three.");
  });
  it("of a commit are its first line, and of a merge the next one that says something", () => {
    for (const [message, words] of [
      ["Merge pull request #123 from someuser/patch-1\n\nFix the login", "Fix the login"], ["Merge branch 'a' into 'main'\n\nfeat: b\n\nSee merge request !1", "feat: b"], ["fix: c\n\nCo-authored-by: Some User <user@example.com>", "fix: c"], ["Merge branch 'someuser/a'", ""],
      ["Merge remote-tracking branch 'origin/someuser/a'\n\nCo-authored-by: Some User <user@example.com>\nSigned-off-by: x\nCloses #5", ""], ["Merge branch 'someuser/a' into 'main'\n\nSee merge request acme/app!7", ""], ["Merge the two lists", "Merge the two lists"], ["\n\n  Late start  ", "Late start"], [undefined, ""],
    ]) expect(subject(message)).toBe(words);
    expect([typeOf("feat(login)!: a"), typeOf("Fix: a"), typeOf("a plain line"), typeOf("https://example.com")]).toEqual(["feat", "fix", null, "https"]);
  });
  it("lose mail addresses and telephone numbers, and are dropped when that is not enough", () => {
    expect(guarded("Fix the login for jo@example.com (+46 70 123 45 67)", true)).toBe("Fix the login for … (…)");
    expect(guarded("Fix the login for jo@example.com", false)).toBe("Fix the login for jo@example.com");
    expect(guarded("Version 2.0.1 of 2026-12-24", true)).toBe("Version 2.0.1 of 2026-12-24");
    expect(guarded("070-123 45 67", true)).not.toMatch(/\d/);
  });
  it("hold a word only when it stands by itself", () => {
    for (const [text, word, yes] of [["I moved to example.com.", "example.com", true], ["https://www.EXAMPLE.com/blog", "example.com", true], ["blog.example.com", "example.com", true], ["my-example.com", "example.com", false], ["example.com.org", "example.com", false], ["example.common", "example.com", false], ["notexample.com, but example.com", "example.com", true],
      ["Acme's new price", "acme", true], ["acme-like", "acme", true], ["Acmeology", "acme", false], ["a .* b", ".*", true], ["abc", ".*", false], ["", "acme", false], ["anything", "", false], ["Räksmörgås", "smörgås", false]] as const) expect(holdsWord(text, word), `${word} in ${text}`).toBe(yes);
  });
  it("say a time in many ways", () => {
    const same = "2026-12-20T09:59:58.000Z";
    for (const way of [1797760798, "1797760798", 1797760798000, "2026-12-20T09:59:58Z", "2026-12-20T10:59:58+01:00", "2026-12-20 09:59:58", "2026-12-20 09:59:58 UTC", "Sun, 20 Dec 2026 09:59:58 +0000"]) expect(instant(way)!.toISOString(), String(way)).toBe(same);
    expect(instant("19 Jan 24 05:52 UTC")!.toISOString()).toBe("2024-01-19T05:52:00.000Z");
    expect(instant(String(new Date(same)))!.toISOString()).toBe(same);
    for (const wrong of ["yesterday", "", null, undefined, {}, NaN, Infinity, 1e300, "2".repeat(100), "Version 2", "May 2", "12/11/2026 09:30", "05-06-2026"]) expect(instant(wrong), String(wrong)).toBeNull();
  });
  it("say a time without a zone, which is the one of the site and never that of the server", () => {
    // Winter, summer, the hour that a night has twice, and the one that it leaves out.
    const ways = [["2026-12-24 09:30", "2026-12-24T08:30:00.000Z"], ["December 24, 2026 at 09:30AM", "2026-12-24T08:30:00.000Z"], ["May 6, 2026 at 01:00PM", "2026-05-06T11:00:00.000Z"], ["Thu, 24 Dec 2026 09:30:00", "2026-12-24T08:30:00.000Z"], ["2026-12-24", "2026-12-23T23:00:00.000Z"], ["2026-10-25 02:30", "2026-10-25T01:30:00.000Z"], ["2026-03-29 02:30", "2026-03-29T01:30:00.000Z"],
      ["2026-12-24T09:30:00Z", "2026-12-24T09:30:00.000Z"], ["Thu Dec 24 09:30:00 +0000 2026", "2026-12-24T09:30:00.000Z"]];
    for (const home of ["UTC", "America/New_York", "Asia/Kolkata"]) {
      vi.stubEnv("TZ", home);
      expect(new Date(2026, 0, 1).getTimezoneOffset(), home).toBe({ UTC: 0, "America/New_York": 300, "Asia/Kolkata": -330 }[home]);
      for (const [text, at] of ways) expect(instant(text, "Europe/Stockholm")?.toISOString(), `${text} on a server in ${home}`).toBe(at);
      expect(instant("24 Dec 2026 09:30")?.toISOString()).toBe("2026-12-24T09:30:00.000Z");
    }
    vi.unstubAllEnvs();
  });
});

describe("a note by hand", () => {
  it("is about a whole day, or about a minute of it in the time zone of the site", async () => {
    const { note: day, added } = await addNote(site, { text: " Raised\nthe price ", day: "2026-06-24" }, person);
    expect(added).toBe(true);
    expect(day).toMatchObject({ kind: "note", day: "2026-06-24", at: null, text: "Raised the price", title: "Raised the price", link: null, by: "person", author: "jo@example.com", hidden: false, source: null });
    // Stockholm is two hours ahead in summer and one in winter. In the night of 29 March 2026 the hour from two to three does not exist.
    for (const [when, at] of [["2026-06-24 09:30", "2026-06-24T07:30:00.000Z"], ["2026-12-24 09:30", "2026-12-24T08:30:00.000Z"], ["2026-03-29 02:30", "2026-03-29T01:30:00.000Z"], ["2026-10-25 02:30", "2026-10-25T01:30:00.000Z"]]) {
      const [date, time] = when.split(" "), { note } = await addNote(site, { text: `At ${when}`, day: date, time }, person);
      expect([when, note!.at, note!.day]).toEqual([when, at, date]);
    }
    const { note: late } = await addNote(site, { text: "New year", at: "2026-12-31T23:30:00Z" }, key);
    expect(late).toMatchObject({ day: "2027-01-01", at: "2026-12-31T23:30:00.000Z", by: "key", author: null });
    expect((await addNote(site, { text: "Without a zone", at: "2026-06-24T09:30" }, key)).note!.at).toBe("2026-06-24T07:30:00.000Z");
    expect((await addNote(site, { text: "As IFTTT says it", at: "June 24, 2026 at 09:30AM" }, key)).note!.at).toBe("2026-06-24T07:30:00.000Z");
    expect((await addNote(site, { text: "A date only", at: "2026-06-24" }, key)).note).toMatchObject({ day: "2026-06-24", at: null });
    expect((await addNote(site, { text: "Today" }, person)).note).toMatchObject({ at: null, day: new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm" }).format(new Date()) });
    expect(Date.now() - Date.parse((await addNote(site, { text: "Now" }, app)).note!.at!)).toBeLessThan(5_000);
  });
  it("says in a sentence what is wrong with it", async () => {
    for (const [input, says] of [
      [{}, /Say what happened/], [{ text: "   " }, /Say what happened/], [{ text: "a".repeat(281) }, /room for 280 characters, and this one has 281/], [{ text: "Ask jo@example.com" }, /mail address/], [{ text: "Call 070-123 45 67" }, /telephone number/], [{ text: ["a"] }, /line of words/],
      [{ link: "javascript:alert(1)" }, /has to be an address/], [{ link: "<script>alert(1)</script>" }, /has to be an address/], [{ link: "example" }, /has to be an address/], [{ link: "https://example.com/?mail=jo@example.com" }, /holds a mail address/],
      [{ text: "a", day: "2026-02-30" }, /such as 2026-12-24/], [{ text: "a", day: "24/12/2026" }, /such as 2026-12-24/], [{ text: "a", day: "1999-12-31" }, /from the year 2000/], [{ text: "a", day: "2999-01-01" }, /a year ahead/], [{ text: "a", time: "09:30" }, /needs a day/], [{ text: "a", day: "2026-12-24", time: "24:00" }, /such as 09:30/], [{ text: "a", at: "yesterday" }, /seconds since 1970/],
      [{ text: "a", kind: "source" }, /a commit or a mention/], [{ text: "a", kind: "__proto__" }, /a commit or a mention/], [{ text: "a", linkId: "nope" }, /not there any more/], [{ text: "a", linkId: "00000000-0000-4000-8000-000000000000" }, /not there any more/],
    ] as const) await expect(addNote(site, input, person), JSON.stringify(input)).rejects.toThrow(says);
    await expect(addNote(site, { text: "a", key: "k".repeat(129) }, key)).rejects.toThrow(/1 to 128/);
    await expect(addNote(site, { text: "a".repeat(501) }, key)).rejects.toThrow(/room for 500/);
    expect((await addNote(site, { text: "a".repeat(500) }, key)).note!.text).toHaveLength(500);
    expect((await listNotes(site, {}, member)).notes).toHaveLength(1);
  });
  it("keeps a script as the text it is, and never as a link", async () => {
    const { note } = await addNote(site, { text: "<script>alert(1)</script>", link: "example.com/a?b=<script>" }, person);
    expect(note).toMatchObject({ text: "<script>alert(1)</script>", link: "https://example.com/a?b=%3Cscript%3E", kind: "note" });
  });
  it("takes a mail address where the guard is off, and never on a hosted install", async () => {
    await sql("update frondsight.sites set privacy_guard = false");
    const { siteById } = await import("../lib/core/sites.ts");
    expect((await addNote((await siteById("s1", true))!, { text: "Ask jo@example.com" }, person)).added).toBe(true);
    const off = hostedOn({});
    try { await expect(addNote((await siteById("s1", true))!, { text: "Ask jo@example.com again" }, person)).rejects.toThrow(/mail address/); } finally { off(); }
  });
  it("about a post is there once, whatever address of it somebody pastes", async () => {
    const first = await addNote(site, { link: "https://x.com/someuser/status/463440424141459456" }, person);
    expect(first).toMatchObject({ added: true, note: { kind: "mention", service: "X", title: "Post on X", at: "2014-05-05T22:09:42.079Z", link: "https://x.com/i/status/463440424141459456" } });
    expect(await addNote(site, { link: "twitter.com/someuser/status/463440424141459456?s=20", text: "Again" }, person)).toMatchObject({ added: false, note: { id: first.note!.id, text: "" } });
    // Notes of one's own can lead to the same page, and a day is a day of its own.
    const page = { link: "https://example.com/pricing", text: "Price" };
    expect((await addNote(site, { ...page, day: "2026-12-01" }, person)).added).toBe(true);
    expect((await addNote(site, { ...page, day: "2026-12-02" }, person)).added).toBe(true);
    // Somebody pressed twice.
    expect((await addNote(site, { ...page, day: "2026-12-02" }, person)).added).toBe(false);
    await sql("update frondsight.notes set created_at = now() - interval '11 minutes'");
    expect((await addNote(site, { ...page, day: "2026-12-02" }, person)).added).toBe(true);
    // Twice so quickly that neither had seen the other.
    const twice = () => addNote(site, { ...page, day: "2026-12-03" }, person);
    expect((await atOnce(twice, twice)).map(({ added }) => added).sort()).toEqual([false, true]);
  });
  it("of a program is written once for each key, also by five at the same moment", async () => {
    const send = () => addNote(site, { text: "Version 2", kind: "release", key: "build-7" }, key), tries = await atOnce(send, send, send, send, send);
    expect(tries.filter(({ added }) => added)).toHaveLength(1);
    expect(new Set(tries.map(({ note }) => note!.id)).size).toBe(1);
    expect((await addNote(site, { text: "Version 2", kind: "release", key: "build-8" }, key)).added).toBe(true);
    // A key is only what somebody made up. It has nothing to do with a link of the same name, or with another site.
    expect((await addNote(site, { text: "a", key: "https://x.com/i/status/463440424141459456" }, key)).added).toBe(true);
    expect((await addNote(site, { link: "https://x.com/i/status/463440424141459456" }, key)).added).toBe(true);
    const other = await makeSite("s2");
    expect((await addNote(other, { text: "Version 2", key: "build-7" }, key)).added).toBe(true);
  });
  it("holds a saved link of the same site and forgets it when that is deleted", async () => {
    const link = await insert("links", { site_id: "s1", name: "Post", url: "https://example.com/?utm_source=x", utm_source: "x" }), other = await makeSite("s2");
    await expect(addNote(other, { text: "a", linkId: link.id }, person)).rejects.toThrow(/not there/);
    const { note } = await addNote(site, { text: "a", linkId: link.id }, person);
    expect(note!.linkId).toBe(link.id);
    await sql("delete from frondsight.links");
    expect((await noteById(site, note!.id))!.linkId).toBeNull();
  });
});

describe("changing, hiding and deleting", () => {
  it("changes what is named and leaves the rest", async () => {
    const { note } = await addNote(site, { text: "Price up", day: "2026-06-24", time: "09:30", link: "https://example.com/a" }, person), id = note!.id;
    expect(await changeNote(site, id, { text: "Price down" }, person)).toMatchObject({ text: "Price down", at: "2026-06-24T07:30:00.000Z", link: "https://example.com/a" });
    expect(await changeNote(site, id, { time: "10:00" }, person)).toMatchObject({ at: "2026-06-24T08:00:00.000Z" });
    expect(await changeNote(site, id, { day: "2026-06-25" }, person)).toMatchObject({ at: null, day: "2026-06-25" });
    expect(await changeNote(site, id, { link: null, kind: "release" }, person)).toMatchObject({ link: null, kind: "release", text: "Price down" });
    await expect(changeNote(site, id, { text: "" }, person)).rejects.toThrow(/Say what happened/);
    await expect(changeNote(site, id, { text: "Ask jo@example.com" }, person)).rejects.toThrow(/mail address/);
    expect(await changeNote(site, 999_999, { text: "a" }, person)).toBeUndefined();
    const other = await makeSite("s2");
    expect(await changeNote(other, id, { text: "Not yours" }, person)).toBeUndefined();
    expect(await deleteNote(other, id)).toBe(false);
    expect(await hideNote(other, id)).toBe(false);
    expect((await noteById(site, id))!.text).toBe("Price down");
  });
  it("makes new words those of whoever wrote them, and leaves everything else as it was", async () => {
    await saveFound(site, null, [{ kind: "mention", at: new Date("2026-12-01T10:00:00Z"), text: "Show HN", link: "https://news.ycombinator.com/item?id=1" }]);
    const { id } = (await listNotes(site, {}, member)).notes[0], long = "x".repeat(400);
    expect(await changeNote(site, id, { day: "2026-12-02", link: "https://news.ycombinator.com/item?id=2", text: "Show HN" }, person)).toMatchObject({ by: "self", author: null });
    expect(await changeNote(site, id, { text: "Our own post" }, person)).toMatchObject({ by: "person", author: "jo@example.com", text: "Our own post" });
    expect(await changeNote(site, id, { text: long }, app)).toMatchObject({ by: "app", author: null });
    expect((await noteById(site, id))!.author).toBeNull();
    // A person has less room, and need not cut what is longer already.
    expect(await changeNote(site, id, { text: long.replace("x", "y") }, person)).toMatchObject({ by: "person", author: "jo@example.com" });
    await expect(changeNote(site, id, { text: `${long}x` }, person)).rejects.toThrow(/room for 400 characters/);
    // Without words of theirs there is nothing that is theirs.
    await saveFound(site, null, [{ kind: "mention", at: new Date("2026-12-03T10:00:00Z"), text: "A headline", link: "https://news.ycombinator.com/item?id=3" }]);
    expect(await changeNote(site, (await listNotes(site, { text: "headline" }, member)).notes[0].id, { text: "" }, person)).toMatchObject({ by: "self", text: "" });
  });
  it("does not make two of one post, and lets a program find its own note after a change", async () => {
    const X = "https://x.com/i/status/463440424141459456";
    await addNote(site, { link: X }, person);
    const { note } = await addNote(site, { text: "A post", link: "https://example.com/a", key: "k" }, key);
    await expect(changeNote(site, (await addNote(site, { text: "Another", kind: "mention", link: "https://example.com/b" }, person)).note!.id, { link: X }, person)).rejects.toThrow(/a note about this post already/);
    await changeNote(site, note!.id, { text: "Changed", link: "https://example.com/c" }, person);
    expect(await addNote(site, { text: "A post", key: "k" }, key)).toMatchObject({ added: false, note: { text: "Changed" } });
  });
  it("leaves nothing to read of a deleted note, and it does not come back by itself", async () => {
    const X = "https://x.com/i/status/463440424141459456", found = [{ kind: "mention" as const, at: new Date("2026-12-01T10:00:00Z"), text: "", link: X }];
    expect(await saveFound(site, null, found)).toEqual({ added: 1, left: 0 });
    const { notes: [note] } = await listNotes(site, {}, member);
    expect(await deleteNote(site, note.id)).toBe(true);
    expect(await deleteNote(site, note.id)).toBe(false);
    expect((await listNotes(site, {}, member)).notes).toEqual([]);
    expect((await listNotes(site, { hidden: true }, member)).notes).toEqual([]);
    expect(await noteById(site, note.id)).toBeUndefined();
    expect(await hideNote(site, note.id, false)).toBe(false);
    const [row] = await sql("select body, link, word, member_id, key from frondsight.notes");
    expect(row).toEqual({ body: "", link: null, word: null, member_id: null, key: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(await saveFound(site, null, found)).toEqual({ added: 0, left: 0 });
    // A program that sends its message again does not bring it back either. Whoever pastes it by hand does.
    expect(await addNote(site, { link: X }, key)).toEqual({ note: null, added: false });
    expect(await addNote(site, { link: X }, person)).toMatchObject({ added: true, note: { link: X } });
    // Of one without a key nothing stays at all.
    const { note: own } = await addNote(site, { text: "Mine" }, person);
    expect(await deleteNote(site, own!.id)).toBe(true);
    expect(await sql("select 1 from frondsight.notes")).toHaveLength(1);
  });
  it("hides for as long as somebody wants", async () => {
    const X = "https://x.com/i/status/463440424141459456";
    await saveFound(site, null, [{ kind: "mention", at: null, text: "", link: X }]);
    const { notes: [note] } = await listNotes(site, {}, member);
    expect(await hideNote(site, note.id)).toBe(true);
    expect((await listNotes(site, {}, member)).notes).toEqual([]);
    expect((await listNotes(site, { hidden: true }, member)).notes).toMatchObject([{ id: note.id, hidden: true }]);
    expect(await countNotes(site)).toMatchObject({ mention: 0, hidden: 1 });
    expect(await saveFound(site, null, [{ kind: "mention", at: null, text: "", link: X }])).toEqual({ added: 0, left: 0 });
    expect(await hideNote(site, note.id, false)).toBe(true);
    expect((await listNotes(site, {}, member)).notes).toHaveLength(1);
    expect(await countNotes(site)).toMatchObject({ mention: 1, hidden: 0 });
  });
});

describe("what comes in by itself", () => {
  const github = () => insert("note_sources", { site_id: "s1", kind: "github" }) as Promise<{ id: string }>;
  const commits = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ kind: "commit" as const, at: new Date(Date.now() - (i + from) * 1_000), text: `Commit ${i + from}`, link: `https://github.com/acme/app/commit/${i + from}` }));
  it("is stored once, guarded, and never in the future", async () => {
    const from = await github();
    expect(await saveFound(site, from, [
      { kind: "commit", at: new Date("2099-01-01"), text: "From the future", link: "https://github.com/acme/app/commit/1" }, { kind: "commit", at: null, text: "Fix the login for jo@example.com", link: "https://github.com/acme/app/commit/2" }, { kind: "commit", at: null, text: "Twice", link: "https://github.com/acme/app/commit/2" },
      { kind: "mention", at: null, text: "", link: "https://example.com/?mail=jo@example.com" }, { kind: "mention", at: null, text: "", link: null }, { kind: "mention", at: null, text: "A headline", link: "https://example.com/?mail=jo@example.com", word: "Acme" }, { kind: "mention", at: null, text: "", link: "https://bsky.app/profile/someuser.example/post/3n4q5acz3h22a" },
    ])).toEqual({ added: 3, left: 0 });
    const { notes } = await listNotes(site, {}, member);
    expect(notes.map(({ text, link, word, source, by }) => ({ text, link, word, source, by })).sort((a, b) => a.text.localeCompare(b.text))).toEqual([
      { text: "A headline", link: null, word: "Acme", source: "github", by: "source" }, { text: "From the future", link: "https://github.com/acme/app/commit/1", word: null, source: "github", by: "source" }, { text: "Twice", link: "https://github.com/acme/app/commit/2", word: null, source: "github", by: "source" },
    ]);
    for (const { at } of notes) expect(Date.parse(at!)).toBeLessThanOrEqual(Date.now() + 1_000);
    expect((await sql("select last_at from frondsight.note_sources"))[0].last_at).toBeInstanceOf(Date);
  });
  it("without a key is known by the ten minutes that passed", async () => {
    const said = { kind: "note" as const, at: null, text: "Deployed", link: null };
    expect(await saveFound(site, null, [said])).toMatchObject({ added: 1 });
    expect(await saveFound(site, null, [said, said])).toMatchObject({ added: 0 });
    await sql("update frondsight.notes set created_at = now() - interval '11 minutes'");
    expect(await saveFound(site, null, [said, said])).toMatchObject({ added: 1 });
  });
  it("is a hundred notes a day at most, and says how many were left out", async () => {
    const from = await github(), other = await insert("note_sources", { site_id: "s1", kind: "feed" }) as { id: string }, state = async (id: string) => (await sql("select state from frondsight.note_sources where id = $1", [id]))[0].state;
    expect(await saveFound(site, from, commits(60))).toEqual({ added: 60, left: 0 });
    // The same ones again are not new, so they take no place.
    expect(await saveFound(site, from, commits(60))).toEqual({ added: 0, left: 0 });
    expect(await saveFound(site, other, commits(50, 100))).toEqual({ added: 40, left: 10 });
    // The newest were taken.
    expect((await sql("select 1 from frondsight.notes where body = 'Commit 139'"))).toHaveLength(1);
    expect((await sql("select 1 from frondsight.notes where body = 'Commit 140'"))).toHaveLength(0);
    expect(await saveFound(site, from, commits(5, 200))).toEqual({ added: 0, left: 5 });
    expect(await state(from.id)).toEqual({ came: { day: new Date().toISOString().slice(0, 10), n: 60, left: 5 } });
    expect(await state(other.id)).toMatchObject({ came: { n: 40, left: 10 } });
    // Another day, and a first look back that has a hundred of its own.
    expect(await saveFound(site, from, commits(5, 200), { now: new Date(Date.now() + 86_400_000) })).toEqual({ added: 5, left: 0 });
    expect(await saveFound(site, other, commits(150, 1_000), { past: true })).toEqual({ added: PER_DAY, left: 50 });
    expect(await state(other.id)).toMatchObject({ came: { n: 40, left: 10 } });
  });
  it("is no more than that when two sources send at the same moment", async () => {
    const from = await github(), other = await github();
    const both = await atOnce(() => saveFound(site, from, commits(60)), () => saveFound(site, other, commits(60, 100)));
    expect(both.map(({ added }) => added).sort()).toEqual([40, 60]);
    expect((await sql("select count(*) as n from frondsight.notes"))[0].n).toBe(PER_DAY);
  });
  it("makes room for itself when a site is full, and never at the cost of what a person wrote", async () => {
    const from = await github();
    await sql(`insert into frondsight.notes (site_id, at, body, made_by, key) select 's1', now() - n * interval '1 minute', 'Old ' || n, case when n % 2 = 0 then 'source' else 'person' end, n::text from generate_series(1, ${PER_SITE}) n`);
    expect(await saveFound(site, from, commits(3))).toEqual({ added: 3, left: 0 });
    expect((await sql("select count(*) as n, min(body) filter (where body = 'Old 4999') as person, min(body) filter (where body = 'Old 5000') as gone from frondsight.notes"))[0]).toEqual({ n: PER_SITE, person: "Old 4999", gone: null });
    expect((await addNote(site, { text: "By hand" }, person)).added).toBe(true);
    await sql("update frondsight.notes set made_by = 'person'");
    await expect(addNote(site, { text: "One too many" }, person)).rejects.toThrow(/5,000 notes that people wrote/);
    expect(await saveFound(site, from, commits(3, 50))).toEqual({ added: 0, left: 3 });
  }, 60_000);
});

describe("reading", () => {
  it("lists the newest first, page by page, also when many have the same moment", async () => {
    await sql("insert into frondsight.notes (site_id, at, body, made_by) select 's1', timestamptz '2026-12-24 10:00Z' + (n / 100) * interval '1 microsecond', 'Note ' || n, 'person' from generate_series(1, 300) n");
    const all: number[] = [];
    let after: string | undefined, pages = 0;
    do { const { notes, next } = await listNotes(site, { after, limit: 70 }, member); all.push(...notes.map(note => note.id)); after = next ?? undefined; pages++; } while (after);
    expect([pages, all.length, new Set(all).size]).toEqual([5, 300, 300]);
    expect(all).toEqual([...all].sort((a, b) => b - a));
    expect((await listNotes(site, { from: "2026-12-24", to: "2026-12-24", limit: 1_000 }, member)).notes).toHaveLength(300);
    await expect(listNotes(site, { after: "1; drop table" }, member)).rejects.toThrow(/list of notes ended/);
  });
  it("finds by kind, words, service and day", async () => {
    await addNote(site, { text: "Price 100% higher", day: "2026-12-01" }, person);
    await addNote(site, { text: "Version 2", kind: "release", at: "2026-12-02T22:59:00Z" }, key);
    await addNote(site, { text: "Version 3", kind: "release", at: "2026-12-02T23:01:00Z" }, key);
    await saveFound(site, null, [{ kind: "mention", at: new Date("2026-12-05T10:00:00Z"), text: "", link: "https://old.reddit.com/r/a/comments/19934kd/", word: "Acme" }, { kind: "mention", at: new Date("2026-12-06T10:00:00Z"), text: "", link: "https://social.example/@a/115750000000000001" }]);
    const titles = async (search: Parameters<typeof listNotes>[1]) => (await listNotes(site, search, member)).notes.map(note => note.title);
    expect(await titles({ kinds: ["release"] })).toEqual(["Version 3", "Version 2"]);
    expect(await titles({ text: "100%" })).toEqual(["Price 100% higher"]);
    expect(await titles({ text: "version" })).toHaveLength(2);
    expect(await titles({ text: "ACME" })).toEqual(["Post on Reddit"]);
    expect(await titles({ text: "%" })).toHaveLength(1);
    expect(await titles({ service: "reddit" })).toEqual(["Post on Reddit"]);
    expect(await titles({ service: "mastodon" })).toEqual(["Post on Mastodon"]);
    expect(await titles({ service: "social.example" })).toEqual(["Post on Mastodon"]);
    expect(await titles({ service: "constructor" })).toEqual([]);
    // Stockholm is an hour ahead, so one of the two versions came out on the third.
    expect(await titles({ from: "2026-12-03", to: "2026-12-03" })).toEqual(["Version 3"]);
    expect(await titles({ from: "2026-12-01", to: "2026-12-02" })).toEqual(["Version 2", "Price 100% higher"]);
    expect(await titles({ sourceId: "nope" })).toEqual([]);
    expect(namesOf({ mention: 2, release: 1, source: 3 })).toBe("1 release, 2 mentions, 3 new sites");
  });
  it("shows a stranger with a link what somebody here wrote down, and never what others did", async () => {
    await addNote(site, { text: "Price up" }, person);
    await addNote(site, { link: "https://x.com/i/status/463440424141459456", text: "Somebody liked it" }, person);
    const hidden = await addNote(site, { text: "Hidden" }, person);
    await hideNote(site, hidden.note!.id);
    await saveFound(site, null, [{ kind: "release", at: null, text: "Version 2", link: "https://github.com/acme/app/releases/tag/2", word: "x" }, { kind: "commit", at: null, text: "A commit", link: "https://github.com/acme/app/commit/2" }, { kind: "source", at: null, text: "First visitors from news.example.org", link: "https://news.example.org/" }]);
    const share = await listNotes(site, {}, shareView([]));
    expect(share.notes.map(note => note.title).sort()).toEqual(["Price up", "Version 2"]);
    expect(share.notes.every(({ author, word, linkId }) => !author && !word && !linkId)).toBe(true);
    expect((await listNotes(site, { hidden: true }, shareView([]))).notes.map(note => note.title)).not.toContain("Hidden");
    expect(await noteById(site, hidden.note!.id, shareView([]))).toBeUndefined();
    expect((await listNotes(site, {}, keyView(["read"]))).notes.map(note => note.author)).toEqual([null, null, null, null, null]);
    expect((await listNotes(site, {}, member)).notes.filter(note => note.author === "jo@example.com")).toHaveLength(2);
    // Whoever is in for some sites reads the note, and not who else works here.
    expect((await listNotes(site, {}, memberView("admin"))).notes.map(note => note.author)).toEqual([null, null, null, null, null]);
    // Whoever left the workspace is not named any more. Their notes stay.
    await sql("delete from frondsight.workspace_members");
    expect((await listNotes(site, {}, member)).notes.map(note => note.author)).toEqual([null, null, null, null, null]);
  });
  it("keeps notes of somebody whose account is gone", async () => {
    await addNote(site, { text: "Price up" }, person);
    await sql("delete from frondsight.members");
    expect((await listNotes(site, {}, member)).notes).toMatchObject([{ text: "Price up", by: "person", author: null }]);
  });
});
