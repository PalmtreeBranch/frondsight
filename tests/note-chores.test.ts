import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Site } from "../lib/core/sites.ts";
import type { Found } from "../lib/notes/types.ts";
import type { By } from "../lib/reports/types.ts";
import { memberView } from "../lib/share/view.ts";
import { hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { called, calledAt, closeWorld, freshWorld, hosts, openWorld, runChore } from "./note-servers.ts";
import { noteTables } from "./note-tables.ts";

const { noteChores } = await import("../lib/chores/notes.ts");
const { postBehind } = await import("../lib/notes/post.ts");
const { addSource, listSources } = await import("../lib/notes/sources.ts");
const { addNote, changeNote, listNotes, saveFound } = await import("../lib/notes/store.ts");
const { forgetKept } = await import("../lib/core/kept.ts");
const { forgetSite } = await import("../lib/core/sites.ts");

const [feeds, words, gone, newSites] = noteChores, member = memberView("editor"), app: By = { kind: "app", id: "a1", name: "Assistant" }, HOUR = 3_600_000, DAY = 24 * HOUR;
let site: Site, person: By;
beforeAll(async () => { await noteTables(); await openWorld(); });
beforeEach(async () => { await reset(); freshWorld(); for (const id of ["s1", "s2", "s3"]) forgetKept(id); site = await makeSite("s1", { hostnames: ["example.com"] }); const { id, email } = await makeMember(); person = { kind: "member", id, name: email }; });
afterAll(async () => { await closeWorld(); await stop(); });

const written = async (of = site) => (await listNotes(of, {}, member)).notes.map(({ kind, text, link }) => [kind, text, link]);
const later = (ms: number) => new Date(Date.now() + ms);
/** As if everything had been asked for so long ago. */
const waited = (ms: number) => sql("update frondsight.note_sources set asked_at = asked_at - $1 * interval '1 millisecond', ok_at = ok_at - $1 * interval '1 millisecond'", [ms]);

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", HN = "https://news.ycombinator.com/item?id=", BLUESKY = `https://bsky.app/profile/${DID}/post/`, X = "https://x.com/i/status/";
/** Hacker News, Bluesky and X with these posts, and with the ones that everybody knows. */
function posts({ stories = {}, blue = {}, x = {}, sound = true }: { stories?: Record<string, unknown>; blue?: Record<string, number | string>; x?: Record<string, number>; sound?: boolean } = {}) {
  hosts["hacker-news.firebaseio.com"] = url => { const id = /item\/(\d+)\.json$/.exec(url.pathname)![1], item = stories[id] ?? (id === "8863" && sound ? { title: "One that everybody knows" } : null); return typeof item === "number" ? { status: item } : { body: item && { id: Number(id), time: 1_766_484_000, ...item } }; };
  hosts["embed.bsky.app"] = url => { const [, , , , , , id] = url.searchParams.get("url")!.split("/"), is = blue[id] ?? (id === "3jx77xtydbu2e" && sound ? "Hello" : 404); return typeof is === "number" ? { status: is } : { body: { html: `<blockquote class="bluesky-embed" data-bluesky-uri="at://${DID}/app.bsky.feed.post/${id}"><p lang="en">${is}</p>&mdash; Some User (<a href="#">@someuser.example.org</a>) <a href="#">2026-12-20T09:00:00.000Z</a></blockquote><script></script>` } }; };
  hosts["publish.x.com"] = url => { const id = url.searchParams.get("url")!.split("/").at(-1)!, status = x[id] ?? (id === "463440424141459456" && sound ? 200 : 404); return { status, body: { url: "https://x.com/someuser/status/1", author_name: "Some User", html: "<p>Words</p>" } }; };
}
const source = (id: string, kind: string, settings: unknown = {}) => insert("note_sources", { site_id: id, kind, settings: JSON.stringify(settings) });

describe("the post behind a note", () => {
  it("is shown with its words, which are not kept", async () => {
    posts({ stories: { 100: { title: "Show HN: Acme", text: "We made <i>this</i> &amp; more.<p>Tell us what you think.", by: "someuser" } }, blue: { "3n4q5acz3h22a": "I like Acme.<br><br>Really." } });
    const story = await postBehind(site, { link: `${HN}100` });
    expect(story).toEqual({ state: "there", title: "Show HN: Acme", text: "We made this & more. Tell us what you think.", at: "2025-12-23T10:00:00.000Z" });
    expect(await postBehind(site, { link: `${BLUESKY}3n4q5acz3h22a` })).toMatchObject({ state: "there", title: "", text: "I like Acme. Really.", at: "2026-12-20T09:00:00.000Z" });
    // Opening the box again and again asks nobody.
    const { length } = called;
    expect(await postBehind(site, { link: `${HN}100` })).toEqual(story);
    expect(called).toHaveLength(length);
    expect(JSON.stringify(await sql("select * from frondsight.notes"))).toBe("[]");
  });
  it("is nothing but the link where nobody can be asked, or not everybody may read", async () => {
    posts({ x: { "1766484000000000001": 200 }, blue: { "3n4q5acz3h22c": 403 } });
    const link = { state: "link", title: "", text: "", at: null };
    for (const other of [null, "https://www.linkedin.com/feed/update/urn:li:activity:7130000000000000000", "https://www.reddit.com/comments/19934kd", "https://example.com/blog", "https://github.com/acme/app/releases/tag/v2"]) expect(await postBehind(site, { link: other }), String(other)).toEqual(link);
    expect(called).toEqual([]);
    // X answers with the words and the name of somebody, and neither is taken along.
    expect(await postBehind(site, { link: `${X}1766484000000000001` })).toEqual(link);
    expect(await postBehind(site, { link: `${BLUESKY}3n4q5acz3h22c` })).toEqual(link);
  });
  it("takes its note along when it is gone, on every site, and leaves what somebody wrote about it", async () => {
    const link = `${HN}101`, other = await makeSite("s2"), found: Found[] = [{ kind: "mention", at: inDays(-2), text: "Show HN: Acme", link }], { id } = await source("s1", "hackernews"), { id: second } = await source("s2", "hackernews");
    await saveFound(site, { id }, found); await saveFound(other, { id: second }, found);
    const third = await makeSite("s3"), fourth = await makeSite("s4");
    await addNote(third, { link }, person); await addNote(fourth, { text: "We are on Hacker News", link }, app);
    await addNote(site, { text: "Unlike this one", link: `${HN}102` }, person);
    // Nor what somebody wrote on what a search had found.
    const fifth = await makeSite("s5"), { id: last } = await source("s5", "hackernews");
    await saveFound(fifth, { id: last }, found); await changeNote(fifth, (await listNotes(fifth, {}, member)).notes[0].id, { text: "Our launch" }, person);
    posts({ stories: { 101: { deleted: true }, 102: { title: "There" } } });
    expect(await postBehind(site, { link })).toMatchObject({ state: "gone" });
    expect([await written(), await written(other), await written(third), await written(fourth)]).toEqual([[["mention", "Unlike this one", `${HN}102`]], [], [], [["mention", "We are on Hacker News", null]]]);
    expect(await written(fifth)).toEqual([["mention", "Our launch", null]]);
    // A search that is slower than the owner of the post does not bring it back.
    expect(await saveFound(site, { id }, found)).toEqual({ added: 0, left: 0 });
    expect(await written()).toHaveLength(1);
  });
  it("is only believed to be gone while the service still knows others", async () => {
    await saveFound(site, null, [{ kind: "mention", at: null, text: "", link: `${X}1766484000000000001` }, { kind: "mention", at: null, text: "Show HN: Acme", link: `${HN}103` }]);
    posts({ sound: false });
    expect([await postBehind(site, { link: `${X}1766484000000000001` }), await postBehind(site, { link: `${HN}103` })]).toMatchObject([{ state: "silent" }, { state: "silent" }]);
    expect(await written()).toHaveLength(2);
    freshWorld(); posts();
    expect(await postBehind(site, { link: `${X}1766484000000000001` })).toMatchObject({ state: "gone" });
    expect(await written()).toHaveLength(1);
  });
  it("says nothing about itself while nobody answers", async () => {
    await saveFound(site, null, [{ kind: "mention", at: null, text: "Show HN: Acme", link: `${HN}104` }]);
    for (const answer of [undefined, () => ({ status: 503 }), () => ({ body: "<html>Sorry</html>" }), () => ({ body: { id: 5 } }), () => ({ body: "" })]) {
      if (answer) hosts["hacker-news.firebaseio.com"] = answer; else delete hosts["hacker-news.firebaseio.com"];
      expect(await postBehind(site, { link: `${HN}104` })).toEqual({ state: "silent", title: "", text: "", at: null });
    }
    expect(await written()).toHaveLength(1);
  });
});

describe("following feeds", () => {
  const RSS = (...entries: [title: string, day: number][]) => `<rss><channel><title>Acme</title>${entries.map(([title, day]) => `<item><title>${title}</title><link>https://example.org/${title}</link><pubDate>${inDays(day).toUTCString()}</pubDate></item>`).join("")}</channel></rss>`;
  const follow = (url: string, more: object = {}, of = "s1") => source(of, "feed", { url, as: "release", ...more }), state = async (of = site) => (await listSources(of)).map(({ error, okAt, notes }) => [error, !!okAt, notes]);
  it("takes in what is there, and later only what is new", async () => {
    let entries: [string, number][] = [["one", -40], ["two", -3]], version = '"1"';
    hosts["example.org"] = (_, { headers }) => (headers["if-none-match"] === version ? { status: 304 } : { body: RSS(...entries), headers: { etag: version } });
    await follow("https://example.org/feed.xml");
    expect(await runChore(feeds, site)).toMatchObject({ again: undefined, rounds: 1 });
    expect(await written()).toEqual([["release", "two", "https://example.org/two"], ["release", "one", "https://example.org/one"]]);
    expect(await state()).toEqual([[null, true, 2]]);
    // Not before an hour has gone.
    await runChore(feeds, site);
    expect(called).toHaveLength(1);
    await waited(HOUR);
    await runChore(feeds, site);
    expect([called.length, (await written()).length]).toEqual([2, 2]);
    entries = [["two", -3], ["three", 0]]; version = '"2"';
    await waited(HOUR);
    await runChore(feeds, site);
    expect((await written()).map(([, text]) => text)).toEqual(["three", "two", "one"]);
    expect(await state()).toEqual([[null, true, 3]]);
  });
  it("asks once a day where projects publish, and fewer times an hour at gitlab.com than it allows", async () => {
    hosts["github.com"] = hosts["gitlab.com"] = () => ({ body: RSS(["v1", -2]) });
    await follow("https://github.com/acme/app/releases.atom");
    for (let i = 0; i < 14; i++) await follow(`https://gitlab.com/acme/app-${i}/-/releases.atom`);
    await runChore(feeds, site);
    expect([calledAt("github.com").length, calledAt("gitlab.com").length]).toEqual([1, 10]);
    await waited(5 * HOUR);
    await runChore(feeds, site);
    // Those that had to wait are still due, and nobody else is.
    expect([calledAt("github.com").length, new Set(calledAt("gitlab.com")).size]).toEqual([1, calledAt("gitlab.com").length]);
    await waited(DAY);
    await runChore(feeds, site);
    expect(calledAt("github.com")).toHaveLength(2);
  });
  it("asks somebody who does not answer less and less often, and forgets that when they are back", async () => {
    hosts["example.org"] = () => ({ status: 500 });
    await follow("https://example.org/feed.xml");
    const asked = async () => { called.length = 0; await runChore(feeds, site); return called.length > 0; };
    expect(await asked()).toBe(true);
    expect((await state())[0]).toEqual([expect.stringContaining("(500)"), false, 0]);
    await waited(HOUR); expect(await asked()).toBe(false);
    await waited(HOUR); expect(await asked()).toBe(true);
    await waited(3 * HOUR); expect(await asked()).toBe(false);
    await waited(HOUR); expect(await asked()).toBe(true);
    for (let i = 0; i < 4; i++) { await waited(DAY); expect(await asked()).toBe(true); }
    hosts["example.org"] = () => ({ body: RSS(["one", -1]) });
    await waited(DAY); expect(await asked()).toBe(true);
    expect(await state()).toEqual([[null, true, 1]]);
    await waited(HOUR); expect(await asked()).toBe(true);
  });
  it("does not let one that is a page, endless, or silent hold up the others", async () => {
    hosts["page.example.org"] = () => ({ body: "<!doctype html><html><body>Hello</body></html>" });
    hosts["large.example.org"] = (_, __, response) => { const part = Buffer.alloc(1_000_000, "x"); let sent = 0; const go = () => { while (sent++ < 50 && !response.destroyed) if (!response.write(part)) return void response.once("drain", go); response.end(); }; go(); };
    hosts["silent.example.org"] = () => {};
    hosts["example.org"] = () => ({ body: RSS(["one", -1]) });
    for (const host of ["silent", "page", "large"]) await follow(`https://${host}.example.org/feed.xml`);
    await follow("https://example.org/feed.xml");
    const began = performance.now();
    await runChore(feeds, site, { signal: AbortSignal.timeout(1_500) });
    expect(performance.now() - began).toBeLessThan(4_000);
    expect(await written()).toEqual([["release", "one", "https://example.org/one"]]);
    const errors = Object.fromEntries((await listSources(site)).map(({ settings, error }) => [new URL(settings.url!).host, error]));
    expect(errors).toEqual({ "page.example.org": expect.stringContaining("no feed at this address"), "large.example.org": expect.stringContaining("larger than 2 MB"), "example.org": null,
      // The time of the run was over, which is no fault of theirs.
      "silent.example.org": null });
  });
  it("asks nobody for a workspace that no longer sees its reports", async () => {
    const undo = hostedOn();
    try {
      hosts["example.org"] = () => ({ body: RSS(["one", -1]) });
      const one = await makeSite("h1", { workspace_id: await workspaceIn("suspended") }), two = await makeSite("h2", { workspace_id: await workspaceIn("active") });
      await follow("https://example.org/feed.xml", {}, "h1"); await follow("https://example.org/feed.xml", {}, "h2");
      await runChore(feeds, one);
      expect(called).toEqual([]);
      await runChore(feeds, two);
      expect(called).toHaveLength(1);
    } finally { undo(); }
  });
});

describe("words to watch", () => {
  const story = (id: number, title: string, days = -1, more: object = {}) => ({ objectID: String(id), title, url: "https://elsewhere.example.org/", created_at: inDays(days).toISOString(), ...more });
  const queries = (host: string) => calledAt(host).map(address => new URL(address).searchParams.get("q") ?? new URL(address).searchParams.get("query"));
  const search = (hits: (word: string) => unknown) => { hosts["hn.algolia.com"] = url => { const body = hits(url.searchParams.get("query")!.replaceAll('"', "")); return typeof body === "number" ? { status: body } : { body: { hits: body } }; }; };
  const watch = (kind: string, words: string[], more: { of?: string; without?: string[] } = {}) => source(more.of ?? "s1", kind, { words, without: more.without ?? [] });
  const run = async (now = new Date(), state: Record<string, unknown> = {}) => runChore(words, null, { now, state });
  it("are asked for once for everybody, and everybody gets what is theirs", async () => {
    const other = await makeSite("s2", { hostnames: ["other.example.net"] });
    search(word => (word === "acme" ? [story(1, "Acme is great"), story(2, "Acme is hiring")] : word === "example.com" ? [story(3, "A tool", -2, { url: "https://example.com/" })] : []));
    await watch("hackernews", ["Acme"]); await watch("hackernews", ["ACME", "plants"], { of: "s2", without: ["hiring"] });
    await run();
    expect(queries("hn.algolia.com").sort()).toEqual(['"acme"', '"example.com"', '"other.example.net"', '"plants"']);
    expect((await written()).sort()).toEqual([["mention", "A tool", `${HN}3`], ["mention", "Acme is great", `${HN}1`], ["mention", "Acme is hiring", `${HN}2`]]);
    expect(await written(other)).toEqual([["mention", "Acme is great", `${HN}1`]]);
    expect((await listNotes(site, {}, member)).notes.map(({ word, by }) => [word, by])).toEqual([["acme", "source"], ["acme", "source"], ["example.com", "source"]]);
    // Within the hour nobody is asked again, and after it everybody is, and nothing is written twice.
    await run(later(HOUR / 2));
    expect(called).toHaveLength(4);
    await run(later(HOUR));
    expect([called.length, (await written()).length]).toEqual([8, 3]);
  });
  it("are looked for thirty days back at first, and then with two days that overlap", async () => {
    const since = () => Number(/>(\d+)$/.exec(new URL(called.at(-1)!).searchParams.get("numericFilters")!)![1]) * 1_000, now = new Date();
    await sql("update frondsight.sites set hostnames = '{}'");
    search(() => [story(1, "Acme then", -29), story(2, "Acme now", 0)]);
    const { id } = await watch("hackernews", ["acme"]);
    await run(now);
    expect(Math.abs(now.getTime() - 30 * DAY - since())).toBeLessThan(2_000);
    expect(await written()).toHaveLength(2);
    await run(new Date(now.getTime() + HOUR));
    expect(Math.abs(now.getTime() - 2 * DAY - since())).toBeLessThan(2_000);
    // One that nobody looked for since the summer begins again.
    await sql(`update frondsight.note_sources set state = jsonb_build_object('words', jsonb_build_object('acme', jsonb_build_object('asked', $2::text, 'ok', $2::text))) where id = $1`, [id, inDays(-100).toISOString()]);
    await run(now);
    expect(Math.abs(now.getTime() - 30 * DAY - since())).toBeLessThan(2_000);
  });
  it("bring what was written before them all at once, and that counts as nothing new today", async () => {
    await sql("update frondsight.sites set hostnames = '{}'");
    search(word => Array.from({ length: 80 }, (_, i) => story(word.length * 1_000 + i, `About ${word}`, -3)));
    await watch("hackernews", ["acme", "plants"]);
    await run();
    // Two times eighty are more than what may come in on one day.
    expect((await listSources(site))[0]).toMatchObject({ notes: 160, today: { added: 0, left: 0 } });
  });
  it("say of a service that refuses that it does, and leave it alone for a day", async () => {
    search(() => [story(1, "Acme")]);
    hosts["api.bsky.app"] = () => ({ status: 403 });
    await watch("bluesky", ["acme"]); await watch("hackernews", ["acme"]);
    const now = new Date(), first = await run(now);
    const asked = calledAt("api.bsky.app").length, errors = async () => Object.fromEntries((await listSources(site)).map(({ kind, error }) => [kind, error]));
    expect(first.state).toMatchObject({ resting: { bluesky: { why: expect.stringContaining("(403)") } } });
    expect(await errors()).toEqual({ bluesky: expect.stringContaining("no longer answers searches"), hackernews: null });
    expect(await written()).toHaveLength(1);
    const second = await run(new Date(now.getTime() + 20 * HOUR), first.state);
    expect(calledAt("api.bsky.app")).toHaveLength(asked);
    hosts["api.bsky.app"] = () => ({ body: { posts: [] } });
    const third = await run(new Date(now.getTime() + 25 * HOUR), second.state);
    expect([third.state, await errors()]).toEqual([{ resting: {} }, { bluesky: null, hackernews: null }]);
  });
  it("end a round after three errors in a row, and the others have their turn in the next", async () => {
    search(() => 500);
    for (let i = 1; i <= 8; i++) { if (i > 1) await makeSite(`s${i}`, { hostnames: [] }); await watch("hackernews", [`word ${i}a`, `word ${i}b`, `word ${i}c`], { of: `s${i}` }); }
    const now = new Date(), first = await run(now), one = called.length;
    expect(one).toBeGreaterThanOrEqual(3); expect(one).toBeLessThan(8);
    expect(first).toMatchObject({ again: undefined, rounds: 1 });
    await run(new Date(now.getTime() + 5 * 60_000));
    expect(new Set(called).size).toBe(called.length);
    search(word => [story(1, `About ${word}`)]);
    await run(new Date(now.getTime() + 10 * 60_000));
    expect(await sql("select 1 from frondsight.notes")).not.toHaveLength(0);
  });
  it("are all asked for, also after one that went wrong", async () => {
    search(word => (word === "wrong" ? 400 : []));
    await watch("hackernews", ["wrong", "acme"]);
    for (const of of ["s2", "s3", "s4"]) { await makeSite(of, { hostnames: [] }); await watch("hackernews", ["a", "b", "c"].map(letter => `word ${letter} ${of}`), { of }); }
    await run();
    expect(queries("hn.algolia.com")).toHaveLength(12);
  });
  it("that a service cannot search for disturb no others", async () => {
    search(word => (word === "wrong" ? 400 : [story(1, `About ${word}`)]));
    await watch("hackernews", ["wrong", "acme"]);
    await run();
    expect((await listSources(site))[0]).toMatchObject({ error: "Hacker News cannot search for this.", notes: 1, okAt: expect.any(String) });
    const error = async () => (await listSources(site))[0].error;
    // It stays there to be read while the others go well, and goes once somebody takes the word out.
    await run(later(HOUR));
    expect(await error()).toBe("Hacker News cannot search for this.");
    await addSource(site, "hackernews", { words: ["acme"] }, person);
    expect(await error()).toBeNull();
    // The same with an address that the site no longer has, of which nobody says so here.
    await sql("update frondsight.sites set hostnames = '{wrong.example.com}'"); forgetSite("s1");
    search(word => (word === "wrong.example.com" ? 400 : []));
    await run(later(2 * HOUR));
    expect(await error()).toBe("Hacker News cannot search for this.");
    await sql("update frondsight.sites set hostnames = '{}'"); forgetSite("s1");
    await run(later(3 * HOUR));
    expect(await error()).toBe("Hacker News cannot search for this.");
    await run(later(27 * HOUR));
    expect(await error()).toBeNull();
  });
  it("are never more questions than a service allows", async () => {
    search(() => []);
    await sql("insert into frondsight.sites (id, workspace_id, name, hostnames) select 'm' || n, (select id from frondsight.workspaces limit 1), 'Test', array['m' || n || '.example.org'] from generate_series(1, 700) n");
    await sql("insert into frondsight.note_sources (site_id, kind, settings) select 'm' || n, 'hackernews', '{\"words\":[]}' from generate_series(1, 700) n");
    const { again } = await run();
    expect(called.length).toBeGreaterThanOrEqual(500); expect(called.length).toBeLessThan(540);
    // The rest waits for the next round, and does not try again at once.
    expect(again).toBeUndefined();
    expect(await sql("select 1 from frondsight.note_sources where asked_at is null and error is not null")).toEqual([]);
  }, 30_000);
  it("are not looked for when nobody could read what comes", async () => {
    const undo = hostedOn();
    try {
      search(() => []);
      for (const [id, state] of [["h1", "suspended"], ["h2", "active"], ["h3", "trial"], ["h4", "closed"]] as const) { await makeSite(id, { workspace_id: await workspaceIn(state), hostnames: [`${id}.example.org`] }); await watch("hackernews", [], { of: id }); }
      await insert("note_sources", { site_id: "h2", kind: "bluesky", settings: '{"words":[]}', enabled: false });
      await run();
      expect(queries("hn.algolia.com").sort()).toEqual(['"h2.example.org"', '"h3.example.org"']);
      expect(calledAt("api.bsky.app")).toEqual([]);
    } finally { undo(); }
  });
});

describe("posts that are gone", () => {
  const found = (links: string[], days = -1) => saveFound(site, null, links.map(link => ({ kind: "mention" as const, at: inDays(days), text: "Acme", link })), { past: true });
  it("take their notes along, whichever service they were on", async () => {
    posts({ stories: { 100: { title: "There" }, 101: { dead: true } }, blue: { "3n4q5acz3h22a": "There", "3n4q5acz3h22b": 404, "3n4q5acz3h22c": 403 }, x: { "1766484000000000001": 200, "1766484000000000002": 404 } });
    await found([`${HN}100`, `${HN}101`, `${BLUESKY}3n4q5acz3h22a`, `${BLUESKY}3n4q5acz3h22b`, `${BLUESKY}3n4q5acz3h22c`, `${X}1766484000000000001`, `${X}1766484000000000002`, "https://www.linkedin.com/feed/update/urn:li:activity:7130000000000000000"]);
    const { state, again, rounds } = await runChore(gone, null);
    expect([state, again, rounds]).toEqual([{}, undefined, 4]);
    expect((await written()).map(([, , link]) => link).sort()).toEqual([`${BLUESKY}3n4q5acz3h22a`, `${BLUESKY}3n4q5acz3h22c`, `${HN}100`, "https://www.linkedin.com/feed/update/urn:li:activity:7130000000000000000", `${X}1766484000000000001`].sort());
  });
  it("are asked for one by one, in as many rounds as it takes, for thirty days", async () => {
    posts({ stories: Object.fromEntries(Array.from({ length: 130 }, (_, i) => [1_000 + i, { title: "There" }])) });
    for (const from of [0, 65]) await found(Array.from({ length: 65 }, (_, i) => `${HN}${1_000 + from + i}`));
    await sql("update frondsight.notes set created_at = now() - interval '31 days' where link in ($1, $2)", [`${HN}1000`, `${HN}1129`]);
    await runChore(gone, null);
    const asked = calledAt("hacker-news.firebaseio.com");
    expect([asked.length, new Set(asked).size]).toEqual([128, 128]);
    expect(await sql("select 1 from frondsight.notes where link is not null")).toHaveLength(130);
  });
  it("stay when their service does not answer, or says that everything is gone", async () => {
    posts({ x: { "1766484000000000002": 404 } });
    hosts["embed.bsky.app"] = () => ({ status: 502 });
    const ids = Array.from("234567abcdefghij", letter => `${BLUESKY}3n4q5acz3h2${letter}a`);
    await found([...ids, `${X}1766484000000000002`]);
    await runChore(gone, null);
    // Three errors in a row, and the next service has its turn.
    expect(calledAt("embed.bsky.app").length).toBeLessThan(8);
    expect(await written()).toHaveLength(ids.length);
    freshWorld(); posts({ sound: false });
    await runChore(gone, null);
    expect(await written()).toHaveLength(ids.length);
  });
});

describe("sites that sent somebody for the first time", () => {
  const visits = (host: string, day: string, n = 3, { hour = 12, ...row }: Record<string, unknown> = {}) => sql(`insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, channel, referrer_host, entry_path, country, account_id)
    select gen_random_uuid(), 's1', gen_random_uuid()::text, t, t, 'Referral', $1, '/', 'SE', $5 from generate_series(1, $3::int) i, lateral (select ($2::timestamp + make_interval(hours => $4)) at time zone 'Europe/Stockholm' + i * interval '1 second' as t) x`, [host, day, n, hour, row.account ?? null]);
  const night = (day: string) => new Date(`${day}T00:20:00+01:00`), hosts_ = async () => Object.fromEntries((await sql<{ host: string; day: string }>("select host, first_day::text as day from frondsight.seen_hosts order by host")).map(({ host, day }) => [host, day])), known = { state: { day: "2026-12-09" } };
  it("are none on the first day, whoever has sent somebody until then", async () => {
    await visits("blog.example.org", "2026-03-01", 1); await visits("blog.example.org", "2026-12-08", 5); await visits("google.se", "2026-05-05"); await visits("google.de", "2026-07-07"); await visits("m.facebook.com", "2026-06-06"); await visits("late.example.org", "2026-12-10");
    const { state, again } = await runChore(newSites, site, { now: night("2026-12-10") });
    expect([state, again]).toEqual([{ day: "2026-12-09" }, 23 * 60 + 40 + 10]);
    expect(await hosts_()).toEqual({ "blog.example.org": "2026-03-01", "facebook.com": "2026-06-06", google: "2026-05-05" });
    expect(await written()).toEqual([]);
  });
  it("get a note when three visitors came on one day, and only one", async () => {
    await visits("blog.example.org", "2026-12-10", 3, { hour: 9 }); await visits("small.example.org", "2026-12-10", 2); await visits("today.example.org", "2026-12-11", 9, { hour: 0 });
    const { state } = await runChore(newSites, site, { now: night("2026-12-11"), ...known });
    expect(state).toEqual({ day: "2026-12-10" });
    const { notes } = await listNotes(site, {}, member);
    expect(notes).toMatchObject([{ kind: "source", text: "First visitors from blog.example.org", link: null, word: "blog.example.org", by: "self", at: "2026-12-10T08:00:01.000Z", day: "2026-12-10" }]);
    expect(await hosts_()).toEqual({ "blog.example.org": "2026-12-10" });
    // A day is looked through once. What is brought along for it later is no news.
    await visits("blog.example.org", "2026-12-11"); await visits("late.example.org", "2026-12-10");
    await runChore(newSites, site, { now: night("2026-12-12"), state });
    expect((await written()).map(([, text]) => text)).toEqual(["First visitors from today.example.org", "First visitors from blog.example.org"]);
    // Done twice, nothing is there twice.
    await sql("delete from frondsight.seen_hosts");
    await runChore(newSites, site, { now: night("2026-12-12"), state });
    expect(await written()).toHaveLength(2);
  });
  it("are not those that sent somebody within ninety days, however few they were", async () => {
    await visits("small.example.org", "2026-10-01", 1); await visits("small.example.org", "2026-12-10"); await visits("old.example.org", "2026-08-01", 1); await visits("old.example.org", "2026-12-10");
    await runChore(newSites, site, { now: night("2026-12-11"), ...known });
    expect((await written()).map(([, text]) => text)).toEqual(["First visitors from old.example.org"]);
    expect(Object.keys(await hosts_())).toEqual(["old.example.org", "small.example.org"]);
  });
  it("are one site with their apps, their short addresses and all their countries", async () => {
    await insert("seen_hosts", { site_id: "s1", host: "google", first_day: "2026-01-01" });
    await visits("google.de", "2026-12-10", 30); await visits("t.co", "2026-12-10", 2); await visits("x.com", "2026-12-10", 1); await visits("news.ycombinator.com", "2026-12-10", 4);
    await runChore(newSites, site, { now: night("2026-12-11"), ...known });
    expect((await written()).map(([, text]) => text).sort()).toEqual(["First visitors from Hacker News", "First visitors from X"]);
  });
  it("are found on the days that were missed, and not on those of last month", async () => {
    await visits("a.example.org", "2026-12-06"); await visits("b.example.org", "2026-12-04"); await visits("c.example.org", "2026-12-01"); await visits("d.example.org", "2026-11-20");
    await runChore(newSites, site, { now: night("2026-12-10"), state: { day: "2026-11-15" } });
    expect((await listNotes(site, {}, member)).notes.map(({ text, day }) => [text, day])).toEqual([["First visitors from a.example.org", "2026-12-06"], ["First visitors from b.example.org", "2026-12-04"]]);
  });
  it("leave out visitors who are not counted, and are twenty a day at most", async () => {
    await insert("accounts", { site_id: "s1", id: "team", excluded: true });
    await visits("ours.example.org", "2026-12-10", 90, { account: "team" });
    for (let i = 0; i < 25; i++) await visits(`h${String(i).padStart(2, "0")}.example.org`, "2026-12-10", 3 + i);
    await runChore(newSites, site, { now: night("2026-12-11"), ...known });
    const texts = (await written()).map(([, text]) => text);
    expect([texts.length, ...["h24", "h05", "h04", "ours"].map(name => texts.includes(`First visitors from ${name}.example.org`))]).toEqual([20, true, true, false, false]);
    // The others are known from now on as well, so they do not come tomorrow in their place.
    expect(Object.keys(await hosts_())).toHaveLength(25);
  });
  it("are remembered five thousand at most, and the oldest make room", async () => {
    await sql("insert into frondsight.seen_hosts (site_id, host, first_day) select 's1', 'h' || n || '.example.net', date '2020-01-01' + n from generate_series(1, 5000) n");
    await visits("a.example.org", "2026-12-10"); await visits("b.example.org", "2026-12-10");
    await runChore(newSites, site, { now: night("2026-12-11"), ...known });
    const [{ n, first }] = await sql<{ n: number; first: string }>("select count(*)::int as n, min(first_day)::text as first from frondsight.seen_hosts");
    expect([n, first]).toEqual([5_000, "2020-01-04"]);
    expect(await hosts_()).toMatchObject({ "a.example.org": "2026-12-10", "b.example.org": "2026-12-10" });
  });
  it("wait for the end of the day in the time zone of the site, also when a clock is changed", async () => {
    const far = await makeSite("s2", { timezone: "Pacific/Auckland" });
    expect(await runChore(newSites, far, { now: new Date("2026-12-10T11:30:00Z"), state: { day: "2026-12-08" } })).toMatchObject({ state: { day: "2026-12-10" }, again: 23 * 60 + 30 + 10 });
    // On the day on which summer begins an hour is missing.
    expect(await runChore(newSites, site, { now: new Date("2026-03-29T00:00:00+01:00"), state: { day: "2026-03-27" } })).toMatchObject({ state: { day: "2026-03-28" }, again: 23 * 60 + 10 });
  });
});
