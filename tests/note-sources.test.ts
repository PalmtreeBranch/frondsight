import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Outside } from "../lib/core/outside.ts";
import type { Site } from "../lib/core/sites.ts";
import type { By } from "../lib/reports/types.ts";
import type { Found } from "../lib/notes/types.ts";
import { memberView } from "../lib/share/view.ts";
import { hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { called, calledAt, closeWorld, freshWorld, hosts, openWorld } from "./note-servers.ts";

const { fromGitHub, fromGitLab } = await import("../lib/notes/sources/code.ts");
const { bodyOf, fromMessage } = await import("../lib/notes/sources/received.ts");
const { fetchFeed, foundIn, readFeed } = await import("../lib/notes/sources/feed.ts");
const { searchHackerNews } = await import("../lib/notes/sources/hackernews.ts");
const { searchBluesky, withNumber } = await import("../lib/notes/sources/bluesky.ts");
const { isRefused } = await import("../lib/notes/sources/shape.ts");
const { addSource, changeSource, connectionOf, domainsOf, findFeed, listSources, previewWords, readWords, removeSource, renewSecret } = await import("../lib/notes/sources.ts");
const { answerHook } = await import("../lib/notes/hook.ts");
const { changeNote, deleteNote, listNotes, saveFound } = await import("../lib/notes/store.ts");
const { sign, standardHeaders, standardKey } = await import("../lib/core/signature.ts");
const { limits } = await import("../lib/ingest/ratelimit.ts");

const ALL = { commits: true, releases: true, deployments: true, only: [] as string[] }, now = new Date("2026-12-23T12:00:00Z"), member = memberView("editor");
let site: Site, person: By;
beforeAll(async () => { await openWorld(); });
beforeEach(async () => { await reset(); freshWorld(); site = await makeSite("s1", { hostnames: ["example.com", "www.example.com", "docs.example.com"] }); const { id, email } = await makeMember(); person = { kind: "member", id, name: email }; });
afterAll(async () => { await closeWorld(); await stop(); });

const said = (found: Found[]) => found.map(({ kind, text, link }) => [kind, text, link]);
const written = async (of = site) => (await listNotes(of, {}, member)).notes.map(({ kind, text, link }) => [kind, text, link]);

describe("what GitHub and those like it say", () => {
  const repository = { full_name: "acme/app", default_branch: "main", pushed_at: 1_766_484_000, owner: { login: "acme", email: "jo@example.com" } }, commit = (id: string, message: string, more: object = {}) => ({ id, message, distinct: true, url: `https://github.com/acme/app/commit/${id}`, author: { name: "Jo Example", email: "jo@example.com", username: "jo" }, ...more });
  const push = (commits: unknown[], more: object = {}) => ({ ref: "refs/heads/main", before: "0", after: "9", compare: "https://github.com/acme/app/compare/0...9", repository, commits, pusher: { name: "jo", email: "jo@example.com" }, ...more });
  const read = (body: unknown, wanted = ALL, event = "push") => fromGitHub(event, body, wanted, now);
  it("is the first line of every new commit on the main branch, and names nobody", () => {
    const { name, found } = read(push([commit("1", "feat: a page for prices\n\nLong words.\n\nCo-authored-by: Jo Example <jo@example.com>"), commit("2", "Merge pull request #7 from jo-example/secret-branch\n\nNew front page"), commit("3", "Merge branch 'jo-example/x' into main"), commit("4", "Was there before", { distinct: false })]));
    expect(name).toBe("acme/app");
    expect(said(found)).toEqual([["commit", "feat: a page for prices", "https://github.com/acme/app/commit/1"], ["commit", "New front page", "https://github.com/acme/app/commit/2"]]);
    expect(found[0].at!.toISOString()).toBe("2025-12-23T10:00:00.000Z");
    expect(JSON.stringify(found)).not.toMatch(/jo|example\.com/i);
  });
  it("is nothing from other branches, from tags, or when a branch goes", () => {
    for (const other of [push([commit("1", "a")], { ref: "refs/heads/next" }), push([commit("1", "a")], { ref: "refs/tags/v2" }), push([], { deleted: true }), push([commit("1", "a")], { deleted: true }), push([commit("1", "a")], { repository: {} }), {}, null, [], "text", 5, { ref: 5, commits: "no", repository: null }]) expect(read(other).found, JSON.stringify(other)).toEqual([]);
    expect(read(push([commit("1", "a")]), { ...ALL, commits: false }).found).toEqual([]);
    expect(read(push([commit("1", "a")]), ALL, "issues").found).toEqual([]);
  });
  it("can be only commits of some types", () => {
    expect(said(read(push([commit("1", "feat: one"), commit("2", "fix(login)!: two"), commit("3", "chore: three"), commit("4", "features are here")]), { ...ALL, only: ["feat", "fix"] }).found).map(([, text]) => text)).toEqual(["feat: one", "fix(login)!: two"]);
  });
  it("becomes one note for more than twenty commits at once, also for five thousand", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => commit(String(i), `Step ${i}`));
    expect(read(push(many(20))).found).toHaveLength(20);
    expect(said(read(push(many(21))).found)).toEqual([["commit", "21 commits", "https://github.com/acme/app/compare/0...9"]]);
    const began = performance.now();
    expect(said(read(push(many(5_000))).found)).toEqual([["commit", "5000 commits", "https://github.com/acme/app/compare/0...9"]]);
    expect(performance.now() - began).toBeLessThan(500);
    // Gitea and Forgejo send the newest five and say how many there were.
    expect(said(read(push(many(5), { total_commits: 80, compare: undefined, compare_url: "https://git.example.org/acme/app/compare/0...9" })).found)).toEqual([["commit", "80 commits", "https://git.example.org/acme/app/compare/0...9"]]);
  });
  it("is a release once it is out, and a deployment that visitors see", () => {
    const release = (action: string, more: object = {}) => read({ action, repository, release: { name: "Version 2", tag_name: "v2.0.0", html_url: "https://github.com/acme/app/releases/tag/v2.0.0", published_at: "2026-12-20T08:00:00Z", body: "Thanks to @jo", author: { login: "jo" }, ...more } }, ALL, "release").found;
    expect(release("published")).toEqual([{ kind: "release", at: new Date("2026-12-20T08:00:00Z"), text: "Version 2", link: "https://github.com/acme/app/releases/tag/v2.0.0" }]);
    expect(release("published", { name: null })[0].text).toBe("v2.0.0");
    for (const other of ["created", "edited", "prereleased", "deleted", ""]) expect(release(other), other).toEqual([]);
    const deployed = (state: string, deployment: object) => read({ deployment_status: { state, created_at: "2026-12-20T08:00:00Z", environment_url: "https://example.com/" }, deployment: { id: 7, ...deployment }, repository }, ALL, "deployment_status").found;
    expect(deployed("success", { environment: "Production" })).toEqual([{ kind: "release", at: new Date("2026-12-20T08:00:00Z"), text: "Deployed to Production", link: "https://example.com/", key: "github:acme/app:7" }]);
    for (const other of [deployed("pending", { environment: "Production" }), deployed("success", { environment: "Preview" }), deployed("success", { environment: "preproduction" })]) expect(other).toEqual([]);
  });
});

describe("what GitLab says", () => {
  const project = { path_with_namespace: "acme/app", web_url: "https://gitlab.com/acme/app", default_branch: "main" }, commit = (id: string, message: string) => ({ id, message, title: message, timestamp: "2020-01-01T00:00:00Z", url: `https://gitlab.com/acme/app/-/commit/${id}`, author: { name: "Jo Example", email: "[REDACTED]" } });
  const push = (commits: unknown[], more: object = {}) => ({ object_kind: "push", event_name: "push", ref: "refs/heads/main", before: "0a", after: "9f", user_name: "Jo Example", project, commits, total_commits_count: commits.length, ...more });
  const read = (body: unknown, wanted = ALL) => fromGitLab(body, wanted, null, now).found;
  it("is every commit, or the merge that brought them", () => {
    expect(said(read(push([commit("1", "One"), commit("2", "Two\n\nSigned-off-by: Jo")])))).toEqual([["commit", "One", "https://gitlab.com/acme/app/-/commit/1"], ["commit", "Two", "https://gitlab.com/acme/app/-/commit/2"]]);
    expect(said(read(push([commit("1", "wip"), commit("2", "wip 2"), commit("3", "Merge branch 'jo/prices' into 'main'\n\nNew prices\n\nSee merge request acme/app!7")])))).toEqual([["commit", "New prices", "https://gitlab.com/acme/app/-/commit/3"]]);
    expect(said(read(push(Array.from({ length: 20 }, (_, i) => commit(String(i), `Step ${i}`)), { total_commits_count: 5_000 })))).toEqual([["commit", "5000 commits", "https://gitlab.com/acme/app/-/compare/0a...9f"]]);
    expect(said(read(push(Array.from({ length: 20 }, (_, i) => commit(String(i), `Step ${i}`)), { total_commits_count: 300, before: "0".repeat(40) })))).toEqual([["commit", "300 commits", "https://gitlab.com/acme/app/-/commits/9f"]]);
  });
  it("is nothing from another branch, or from the button for a test", () => {
    for (const other of [push([commit("1", "One")], { ref: "refs/heads/next" }), push([commit("0a", "Before"), commit("1", "One")]), push([commit("1", "One")], { project: { ...project, web_url: "http://test.example.com/gitlab/gitlab-test" } }), { object_kind: "issue" }, null, []]) expect(read(other)).toEqual([]);
  });
  it("is a new release and a deployment", () => {
    expect(said(read({ object_kind: "release", action: "create", name: "v2", tag: "v2", released_at: "2026-12-20 08:00:00 UTC", url: "https://gitlab.com/acme/app/-/releases/v2", project }))).toEqual([["release", "v2", "https://gitlab.com/acme/app/-/releases/v2"]]);
    expect(read({ object_kind: "release", action: "update", name: "v2", project })).toEqual([]);
    expect(read({ object_kind: "deployment", status: "success", deployment_id: 15, environment: "live", environment_tier: "production", environment_external_url: "https://example.com/", project })).toEqual([{ kind: "release", at: now, text: "Deployed to live", link: "https://example.com/", key: "gitlab:acme/app:15" }]);
    expect(read({ object_kind: "deployment", status: "success", deployment_id: 15, environment: "review/x", environment_tier: "development", project })).toEqual([]);
  });
});

describe("messages of everybody else", () => {
  const REDDIT = "https://www.reddit.com/r/startups/comments/19934kd/a_title/kijvtk5/", at = new Date("2026-12-20T09:00:00Z");
  it("of the alert services are a link, a headline at most, and the word that was looked for", () => {
    const words = "Words that somebody else wrote.";
    expect(fromMessage({ id: "F5BOT-1", url: REDDIT, title: "acme - Reddit Comments - Which tool - for a small team", content_html: words, date_published: "2026-12-20T10:00:00+01:00", username: "someuser", tags: ["acme", "Reddit Comments"] })).toEqual([{ kind: "mention", at, text: "Which tool - for a small team", link: REDDIT, word: "acme" }]);
    expect(fromMessage({ platform: "reddit", query: "Keywords: acme", datetime: "2026-12-20 09:00:00", link: REDDIT, author: "someuser", content: words })).toEqual([{ kind: "mention", at, text: "", link: REDDIT, word: "acme" }]);
    expect(fromMessage([{ backend: "Reddit", timestamp: "2026-12-20T09:00:00Z", item_url: REDDIT, author: "someuser", text: words, title: "Which tool", filter: "acme" }])).toEqual([{ kind: "mention", at, text: "Which tool", link: REDDIT, word: "acme" }]);
    expect(fromMessage({ action: "mention_created", data: { title: "Which tool", body: words, url: REDDIT, timestamp: "2026-12-20 09:00:00.000", author: "someuser", keyword: "acme" } })).toEqual([{ kind: "mention", at, text: "Which tool", link: REDDIT, word: "acme" }]);
    expect(fromMessage({ action: "view_created", data: { url: REDDIT } })).toEqual([]);
    expect(fromMessage({ update_id: 5, topic_name: "acme", headline: "Acme is in the news", content: words, created_at: "2026-12-20T09:00:00Z" })).toEqual([{ kind: "mention", at, text: "Acme is in the news", link: null, key: "ayewatch:5", word: "acme" }]);
  });
  it("of X are nothing but the link, whoever hands them in", async () => {
    const link = (n: number) => `https://x.com/someuser/status/46344042414145945${n}`, feed = readFeed(`<rss><item><title>Words</title><link>${link(5)}</link><pubDate>Sun, 20 Dec 2026 09:00:00 GMT</pubDate></item></rss>`, "https://example.org/")!;
    await saveFound(site, null, [...[{ platform: "twitter", link: link(1), content: "Words", datetime: "2026-12-20 09:00:00" }, { action: "mention_created", data: { title: "Words", url: link(2) } }, { text: "Words", link: link(3) }, { kind: "note", text: "Words", link: link(4) }].flatMap(one => fromMessage(one)), ...foundIn(feed.entries, "mention")]);
    expect((await written()).map(([, text, there]) => [text, there]).sort()).toEqual([1, 2, 3, 4, 5].map(n => ["", `https://x.com/i/status/46344042414145945${n}`]));
  });
  it("can be our own form, a form of a tool, many at once, or a link alone", () => {
    expect(fromMessage({ text: "Price up", time: "2026-12-20T09:00:00Z", key: "price-1" })).toEqual([{ kind: "note", at, text: "Price up", link: null, key: "price-1" }]);
    expect(fromMessage({ kind: "release", text: "Version 2", link: "https://example.com/v2" })).toEqual([{ kind: "release", at: null, text: "Version 2", link: "https://example.com/v2" }]);
    expect(fromMessage(bodyOf("link=https%3A%2F%2Fnews.ycombinator.com%2Fitem%3Fid%3D8863&text=", "application/x-www-form-urlencoded; charset=utf-8"))).toEqual([{ kind: "mention", at: null, text: "", link: "https://news.ycombinator.com/item?id=8863" }]);
    expect(said(fromMessage(bodyOf(" https://news.ycombinator.com/item?id=8863\n", "text/plain")))).toEqual([["mention", "", "https://news.ycombinator.com/item?id=8863"]]);
    expect(fromMessage(Array.from({ length: 10_000 }, (_, i) => ({ text: `Note ${i}` })))).toHaveLength(100);
  });
  it("are no note when nothing in them can be read", () => {
    for (const body of [undefined, null, {}, [], [[]], [null], 5, "text", { text: "" }, { text: { a: 1 } }, { link: "javascript:alert(1)" }, { text: "Later", time: "the day after" }, { platform: "x", link: "javascript:alert(1)" }, bodyOf("<html>", "text/html"), bodyOf("", null)]) expect(fromMessage(body), JSON.stringify(body)).toEqual([]);
    expect(fromMessage({ kind: "source", text: "a" })[0].kind).toBe("note");
    expect(fromMessage({ kind: "constructor", text: "a" })[0].kind).toBe("note");
  });
});

describe("feeds", () => {
  const RSS = (items: string, head = "") => `<?xml version="1.0"?><rss version="2.0"><channel><title>Acme &amp; friends</title>${head}${items}</channel></rss>`, item = (title: string, link: string, date = "Sun, 20 Dec 2026 09:00:00 GMT", more = "") => `<item><title>${title}</title><link>${link}</link><pubDate>${date}</pubDate>${more}</item>`;
  const read = (body: string, own = false) => readFeed(body, "https://example.org/blog/feed.xml", own);
  it("are read as RSS, Atom, RDF and JSON", () => {
    const wants = { title: "Acme & friends", entries: [{ at: new Date("2026-12-20T09:00:00Z"), title: "New & better", link: "https://example.org/new" }] };
    expect(read(RSS(item("New &amp; better", "https://example.org/new", undefined, "<description>&lt;p&gt;Words of somebody&lt;/p&gt;</description><author>jo@example.com</author>")))).toEqual(wants);
    expect(read(RSS(item("<![CDATA[New <b>&amp;</b> better]]>", "/new")))).toEqual(wants);
    expect(read(`<feed xmlns="http://www.w3.org/2005/Atom"><title type="html">Acme &amp;amp; friends</title><link rel="self" href="https://example.org/self"/><entry><id>tag:1</id><title type="html">New &amp;lt;b&amp;gt;&amp;amp;&amp;lt;/b&amp;gt; better</title><link rel="replies" href="https://example.org/no"/><link rel="alternate" href="https://example.org/new"/><updated>2026-12-21T09:00:00Z</updated><published>2026-12-20T09:00:00Z</published><author><name>Jo</name></author><content type="html">Words</content></entry></feed>`)?.entries[0]).toMatchObject({ at: wants.entries[0].at, link: wants.entries[0].link });
    expect(read(`<rdf:RDF><channel><title>Acme &amp; friends</title></channel><item rdf:about="https://example.org/new"><title>New &amp; better</title><dc:date>2026-12-20T09:00:00Z</dc:date></item></rdf:RDF>`)).toEqual(wants);
    expect(read(JSON.stringify({ version: "https://jsonfeed.org/version/1.1", title: "Acme & friends", items: [{ id: "1", url: "https://example.org/new", title: "New & better", content_html: "<p>Words</p>", date_published: "2026-12-20T10:00:00+01:00", authors: [{ name: "Jo" }] }] }))).toEqual(wants);
  });
  it("give the newest twenty, in whatever order they stand there", () => {
    const { entries } = read(RSS(Array.from({ length: 700 }, (_, i) => item(`Entry ${i}`, `/e${i}`, new Date(Date.UTC(2026, 0, 1 + (i * 37) % 300)).toUTCString())).join("")))!;
    expect(entries).toHaveLength(20);
    expect(entries.map(({ at }) => at.getTime())).toEqual(entries.map(({ at }) => at.getTime()).sort((a, b) => b - a));
  });
  it("without a title show words of one's own, and never those of others", () => {
    const body = RSS(`<item><link>https://example.org/new</link><pubDate>Sun, 20 Dec 2026 09:00:00 GMT</pubDate><description>&lt;p&gt;Words &lt;b&gt;here&lt;/b&gt;&lt;/p&gt;</description></item>`);
    expect(read(body)!.entries[0].title).toBe("");
    expect(read(body, true)!.entries[0].title).toBe("Words here");
  });
  it("leave out what has no date, leads nowhere, or is a merge", () => {
    const { entries } = read(RSS([item("No date", "/a", ""), item("Wrong date", "/a", "soon"), item("Script", "javascript:alert(1)"), item("Merge pull request #1 from jo/x", "/b"), item("", "")].join("")))!;
    expect(entries).toEqual([{ at: new Date("2026-12-20T09:00:00Z"), title: "Script", link: null }]);
  });
  it("are no pages, no broken texts and no files of this machine", () => {
    for (const other of ["", "<!doctype html><html><head><title>Hi</title></head><body><item></body></html>", "{", "{}", '{"items":[]}', '{"items":[{"a":1}]}', "text", "\u0000"]) expect(read(other), other).toBeNull();
    const { entries } = read(`<!DOCTYPE x [<!ENTITY a SYSTEM "file:///etc/passwd"><!ENTITY b "&a;&a;">]>${RSS(item("&a; &b;", "/a"))}`)!;
    expect(entries[0].title).toBe("&a; &b;");
    expect(read(RSS("<item><title>Never closed"))).toEqual({ title: "Acme & friends", entries: [] });
  });
  it("made to keep us busy end soon", () => {
    for (const [name, body] of Object.entries({ entries: `<feed>${"<entry>".repeat(150_000)}`, "closed entries": `<feed>${"<entry></entry>".repeat(100_000)}`, links: `<feed><entry>${"<link ".repeat(200_000)}</entry></feed>`, titles: `<feed><entry>${"<title".repeat(200_000)}</entry></feed>`, cdata: `<rss><item><title>${"<![CDATA[".repeat(100_000)}</title></item></rss>`, signs: `<rss><item><title>${"&lt;".repeat(300_000)}</title><pubDate>${"9".repeat(500_000)}</pubDate></item></rss>`, spaces: `<rss>${" ".repeat(1_900_000)}<item>` })) {
      const began = performance.now();
      read(body);
      expect(performance.now() - began, name).toBeLessThan(1_000);
    }
  });
  it("are fetched with what we know of the last version, and come packed", async () => {
    hosts["example.org"] = (_, { headers }) => (headers["if-none-match"] === '"1"' && headers["if-modified-since"] === "Sun, 20 Dec 2026 09:00:00 GMT" ? { status: 304 } : { body: RSS(item("New", "/new")), headers: { etag: '"1"', "last-modified": "Sun, 20 Dec 2026 09:00:00 GMT" } });
    const first = await fetchFeed("https://example.org/feed.xml");
    if (first === "same") throw new Error("There was no version before this one.");
    expect(first).toMatchObject({ address: "https://example.org/feed.xml", version: { etag: '"1"', modified: "Sun, 20 Dec 2026 09:00:00 GMT" }, feed: { entries: [{ title: "New", link: "https://example.org/new" }] } });
    expect(await fetchFeed("https://example.org/feed.xml", { version: first.version })).toBe("same");
    expect(foundIn(first.feed.entries, "release")).toEqual([{ kind: "release", at: new Date("2026-12-20T09:00:00Z"), text: "New", link: "https://example.org/new" }]);
    hosts["example.org"] = (_, __, response) => { response.writeHead(200, { "content-encoding": "gzip" }).end(gzipSync(RSS(item("New", "/new")))); };
    expect(await fetchFeed("https://example.org/feed.xml")).toMatchObject({ feed: { entries: [{ title: "New" }] } });
  });
  it("say in a sentence why there is none", async () => {
    const problem = async (reply: Parameters<typeof hosts[string]> extends never ? never : (typeof hosts)[string]) => { hosts["example.org"] = reply; return fetchFeed("https://example.org/feed.xml").then(() => "it worked", (error: Error) => error.message); };
    expect(await problem(() => ({ body: "<html><body>Hello</body></html>" }))).toBe("There is no feed at this address. It has to be RSS, Atom or JSON Feed.");
    expect(await problem(() => ({ status: 404 }))).toBe("There is nothing at this address any more.");
    expect(await problem(() => ({ status: 403 }))).toContain("does not let everybody read it (403)");
    expect(await problem(() => ({ status: 429 }))).toContain("(429)");
    expect(await problem(() => ({ status: 503 }))).toContain("(503)");
    // Fifty megabytes, and nobody says so before.
    let sent = 0;
    expect(await problem((_, __, response) => { const part = Buffer.alloc(1_000_000, "x"), go = () => { while (sent < 50 && !response.destroyed) { sent++; if (!response.write(part)) return void response.once("drain", go); } response.end(); }; go(); })).toContain("larger than 2 MB");
    expect(sent).toBeLessThan(20);
    delete hosts["example.org"];
    expect(await fetchFeed("https://example.org/feed.xml").then(() => "it worked", (error: Error) => error.message)).toMatch(/^[A-Z].*\.$/);
  });
});

describe("the search of Hacker News", () => {
  const hit = (id: number, more: object = {}) => ({ objectID: String(id), created_at: "2026-12-20T09:00:00.000Z", title: null, url: null, story_text: null, comment_text: null, author: "someuser", ...more });
  const serve = (hits: unknown, status = 200) => { hosts["hn.algolia.com"] = () => ({ status, body: { hits, nbHits: 1 } }); };
  it("asks for the words as they are, and looks at every hit again", async () => {
    serve([hit(1, { title: "Show HN: Acme", url: "https://www.example.com/launch" }), hit(2, { comment_text: "I use <a href=\"https:&#x2F;&#x2F;example.com\">example.com</a>" }), hit(3, { title: "Other", url: "https://my-example.com/" }), hit(4, { title: "Other", url: "https://example.com.org/" }), hit(5, { story_text: "an example. com" }), { objectID: "x" }, null, 5]);
    expect(await searchHackerNews("example.com", { since: new Date("2026-12-01T00:00:00Z") })).toEqual([
      { at: new Date("2026-12-20T09:00:00Z"), link: "https://news.ycombinator.com/item?id=1", title: "Show HN: Acme", says: "Show HN: Acme", words: expect.stringContaining("https://www.example.com/launch") }, { at: new Date("2026-12-20T09:00:00Z"), link: "https://news.ycombinator.com/item?id=2", title: "", says: "I use example.com", words: expect.stringContaining("I use example.com https://example.com") },
    ]);
    const asked = new URL(called[0]).searchParams;
    expect(Object.fromEntries(asked)).toMatchObject({ query: '"example.com"', tags: "(story,comment)", typoTolerance: "false", numericFilters: "created_at_i>1796083200" });
    expect(asked.get("attributesToRetrieve")).not.toContain("author");
  });
  it("stops for good reasons, and says which", async () => {
    for (const status of [401, 403, 429]) { serve([], status); expect(isRefused(await searchHackerNews("acme").catch(error => error)), String(status)).toBe(true); }
    for (const [status, text] of [[400, "cannot search for this"], [500, "a problem of its own"]] as const) { serve([], status); const error = await searchHackerNews("acme").catch(error => error); expect([isRefused(error), error.message]).toEqual([false, expect.stringContaining(text)]); }
    for (const body of ["<html>Sorry</html>", "", {}, null, []]) { hosts["hn.algolia.com"] = () => ({ body }); await expect(searchHackerNews("acme"), JSON.stringify(body)).rejects.toThrow(); }
    serve([]);
    expect(await searchHackerNews("acme")).toEqual([]);
  });
});

describe("the search of Bluesky", () => {
  const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", post = (id: string, text: string, more: { labels?: string[]; created?: string; indexed?: string; link?: string } = {}) => ({ uri: `at://${DID}/app.bsky.feed.post/${id}`, author: { did: DID, handle: "someuser.example.org", displayName: "Some User", labels: (more.labels ?? []).map(val => ({ val })) }, record: { text, createdAt: more.created ?? "2026-12-20T09:00:00Z", ...(more.link ? { facets: [{ features: [{ $type: "app.bsky.richtext.facet#link", uri: more.link }] }] } : {}) }, indexedAt: more.indexed ?? "2026-12-20T09:00:01Z" });
  it("finds links and words, without anybody's name, and leaves out who wants to be read only by members", async () => {
    hosts["api.bsky.app"] = url => ({ body: { posts: url.searchParams.has("domain") ? [post("3n4q5acz3h22a", "Look at this", { link: "https://example.com/blog" }), post("3n4q5acz3h22b", "Hidden", { link: "https://example.com/", labels: ["!no-unauthenticated"] }), post("3n4q5acz3h22c", "Elsewhere", { link: "https://my-example.com/" })] : [post("3n4q5acz3h22d", "I like example.com.", { created: "2030-01-01T00:00:00Z" }), post("3n4q5acz3h22a", "Look at this")] } });
    const found = await searchBluesky("example.com");
    expect(found.map(({ link, at }) => [link, at!.toISOString()])).toEqual([[`https://bsky.app/profile/${DID}/post/3n4q5acz3h22a`, "2026-12-20T09:00:00.000Z"], [`https://bsky.app/profile/${DID}/post/3n4q5acz3h22d`, "2026-12-20T09:00:01.000Z"]]);
    expect(JSON.stringify(found)).not.toContain("someuser");
  });
  it("asks for ten first, and for a hundred only when there can be more", async () => {
    const all = Array.from({ length: 30 }, (_, i) => post(`3n4q5acz3h2${"234567abcdefghijklmnopqrstuvwxyz"[i]}a`, "acme", { created: `2026-12-20T09:${String(59 - i).padStart(2, "0")}:00Z`, indexed: `2026-12-20T09:${String(59 - i).padStart(2, "0")}:00Z` }));
    hosts["api.bsky.app"] = url => ({ body: { posts: all.slice(0, Number(url.searchParams.get("limit"))) } });
    expect(await searchBluesky("acme", { since: new Date("2026-12-20T09:55:00Z") })).toHaveLength(5);
    expect(called.map(address => new URL(address).searchParams.get("limit"))).toEqual(["10"]);
    called.length = 0;
    expect(await searchBluesky("acme", { since: new Date("2026-12-20T09:40:00Z") })).toHaveLength(20);
    expect(called.map(address => new URL(address).searchParams.get("limit"))).toEqual(["10", "100"]);
  });
  it("never asks more than two at once, whoever wants to know", async () => {
    let now = 0, most = 0;
    hosts["api.bsky.app"] = async () => { most = Math.max(most, ++now); await new Promise(done => setTimeout(done, 20)); now--; return { body: { posts: [] } }; };
    await Promise.all(Array.from({ length: 12 }, (_, i) => searchBluesky(`acme${i}`)));
    expect([most, called.length]).toEqual([2, 12]);
  });
  it("stops when it is told to", async () => {
    for (const status of [401, 403, 404, 429]) { hosts["api.bsky.app"] = () => ({ status, body: { error: "Forbidden" } }); expect(isRefused(await searchBluesky("acme").catch(error => error)), String(status)).toBe(true); }
    for (const [status, body] of [[400, {}], [502, {}], [200, "<html>"], [200, {}]] as const) { hosts["api.bsky.app"] = () => ({ status, body }); expect(isRefused(await searchBluesky("acme").catch(error => error)), `${status} ${JSON.stringify(body)}`).toBe(false); await expect(searchBluesky("acme")).rejects.toThrow(); }
  });
});

describe("sources", () => {
  const RSS = (title = "Acme") => `<rss><channel><title>${title}</title><item><title>New</title><link>https://example.org/new</link><pubDate>Sun, 20 Dec 2026 09:00:00 GMT</pubDate></item></channel></rss>`;
  it("for GitHub and tools get an address and a secret, which the table holds locked away", async () => {
    const github = await addSource(site, "github", { only: ["Feat:", "fix, feat"] as string[], commits: true }, person), posts = await addSource(site, "posts", {}, person);
    expect(github).toMatchObject({ kind: "github", name: "GitHub", enabled: true, ready: true, settings: { commits: true, releases: true, deployments: false, only: ["feat", "fixfeat"] }, notes: 0, error: null, okAt: null });
    const one = await connectionOf(site, github.id), other = await connectionOf(site, posts.id);
    expect(one).toEqual({ address: expect.stringMatching(new RegExp(`/api/hooks/github/${github.id}$`)), secret: expect.stringMatching(/^[\w-]{40,}$/) });
    expect(other).toEqual({ address: expect.stringMatching(/\/api\/hooks\/notes\/fsn_[0-9a-f]{32}_[\w-]{20,64}$/), secret: expect.stringMatching(/^fsn_/) });
    expect(JSON.stringify([await listSources(site), await sql("select * from frondsight.note_sources")])).not.toContain(one.secret);
    // One address for tools is enough.
    expect((await addSource(site, "posts", {}, person)).id).toBe(posts.id);
  });
  it("take types of commits as people write them", async () => {
    const { id } = await addSource(site, "github", { only: "feat:, fix: ,feat" as unknown as string[] }, person);
    expect((await listSources(site))[0].settings.only).toEqual(["feat", "fix"]);
    expect((await changeSource(site, id, { commits: false })).settings).toMatchObject({ commits: false, releases: true, only: ["feat", "fix"] });
    expect((await changeSource(site, id, { only: [], enabled: false }))).toMatchObject({ enabled: false, settings: { commits: false, only: [] } });
  });
  it("for GitLab wait for the token that GitLab shows", async () => {
    const { id, ready } = await addSource(site, "gitlab", {}, person);
    expect(ready).toBe(false);
    expect((await connectionOf(site, id)).secret).toBeNull();
    for (const wrong of ["", "glpat-123", "whsec_", "whsec_abc", "abc"]) await expect(changeSource(site, id, { token: wrong }), wrong).rejects.toThrow(/whsec_/);
    expect(await changeSource(site, id, { token: ` ${"whsec_"}${Buffer.alloc(32, 7).toString("base64")} ` })).toMatchObject({ ready: true });
    // An older one takes a secret of ours.
    const old = await changeSource(site, id, { plain: true });
    expect([old.ready, (await connectionOf(site, id)).secret]).toEqual([true, expect.stringMatching(/^[\w-]{40,}$/)]);
  });
  it("look for the domain of the site and three more words, never for a person", async () => {
    expect(domainsOf(site, "hackernews")).toEqual(["example.com"]);
    expect(domainsOf(site, "bluesky")).toEqual(["example.com", "docs.example.com"]);
    expect(domainsOf({ hostnames: ["localhost", "127.0.0.1", "app.local", "*"] }, "bluesky")).toEqual([]);
    expect(await addSource(site, "hackernews", { words: ["Acme", "acme", "\"Acme Tools\""] }, person)).toMatchObject({ settings: { words: ["Acme", "Acme Tools"], without: [] } });
    for (const [words, text] of [[["jo@example.com"], /never for a person/], [["+46 70 123 45 67"], /never for a person/], [["@someuser"], /never for a person/], [["ab"], /too short/], [["x".repeat(41)], /too long/], [["one", "two", "three", "four"], /room for 3 words/]] as const) expect(() => readWords({ words }), String(words)).toThrow(text);
    expect(() => readWords({ without: Array.from({ length: 21 }, (_, i) => `word${i}`) })).toThrow(/room for 20/);
    await expect(addSource(await makeSite("s2"), "bluesky", {}, person)).rejects.toThrow(/which address/);
    for (const kind of ["x", "constructor", "", null]) await expect(addSource(site, kind as "github", {}, person), String(kind)).rejects.toThrow("There is no such source.");
  });
  it("of a feed are found behind a page, a project and a channel", async () => {
    hosts["example.org"] = url => (url.pathname === "/feed.xml" ? { body: RSS("Acme &amp; friends") } : { body: `<html><head><link rel="stylesheet" href="/a.css"><link rel='alternate' type='application/rss+xml' href='/feed.xml?a=1&amp;b=2'></head></html>` });
    expect(await addSource(site, "feed", { url: "example.org/blog", as: "mention" }, person)).toMatchObject({ kind: "feed", name: "Acme & friends", settings: { url: "https://example.org/feed.xml?a=1&b=2", as: "mention" } });
    await expect(addSource(site, "feed", { url: "https://example.org/blog", as: "mention" }, person)).rejects.toThrow(/followed already/);
    hosts["github.com"] = hosts["www.youtube.com"] = () => ({ body: RSS() });
    expect((await findFeed(site, "github.com/acme/app.git", true)).address).toBe("https://github.com/acme/app/releases.atom");
    expect((await findFeed(site, "https://www.youtube.com/channel/UCaaaaaaaaaaaaaaaaaaaaaa")).address).toBe("https://www.youtube.com/feeds/videos.xml?channel_id=UCaaaaaaaaaaaaaaaaaaaaaa");
    hosts["example.org"] = () => ({ body: "<html><head></head></html>" });
    await expect(findFeed(site, "https://example.org/")).rejects.toThrow(/no feed at this address/);
    for (const wrong of ["", undefined, 5, "javascript:alert(1)", "file:///etc/passwd", "ftp://example.org/feed"]) await expect(findFeed(site, wrong), String(wrong)).rejects.toThrow();
  });
  it("have an end for a site, and nobody can try out addresses without one", async () => {
    await Promise.all(Array.from({ length: 19 }, () => addSource(site, "github", {}, person)));
    // Two take the last place at the same moment.
    const both = await Promise.allSettled([addSource(site, "github", {}, person), addSource(site, "github", {}, person)]);
    expect(both.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    await expect(addSource(site, "gitlab", {}, person)).rejects.toThrow(/room for 20 sources/);
    hosts["example.org"] = () => ({ body: RSS() });
    let slowed = 0;
    for (let i = 0; i < 25; i++) await findFeed(site, "https://example.org/feed.xml").catch(error => { expect(error.message).toContain("Wait a minute"); slowed++; });
    expect(slowed).toBeGreaterThan(0);
    expect(called.length).toBeLessThan(25);
  });
  it("get a new secret, and the old one is worth nothing from then on", async () => {
    const { id } = await addSource(site, "github", {}, person), old = (await connectionOf(site, id)).secret, renewed = await renewSecret(site, id);
    expect(renewed.secret).not.toBe(old);
    expect((await connectionOf(site, id)).secret).toBe(renewed.secret);
    await expect(renewSecret(site, (await addSource(site, "bluesky", {}, person)).id)).rejects.toThrow(/no secret/);
  });
  it("go alone or with their notes, and are nobody else's", async () => {
    const { id } = await addSource(site, "posts", {}, person), { secret } = await connectionOf(site, id), other = await makeSite("s2");
    const send = () => answerHook("posts", secret!, new Request("https://stats.example.com/x", { method: "POST", body: '{"text":"Price up","key":"1"}' }));
    expect(await (await send()).json()).toEqual({ notes: 1 });
    for (const stranger of [() => connectionOf(other, id), () => changeSource(other, id, { enabled: false }), () => renewSecret(other, id), () => removeSource(other, id, { withNotes: true }), () => removeSource(site, "not-an-id"), () => connectionOf(site, "00000000-0000-0000-0000-000000000000")]) await expect(stranger()).rejects.toThrow("This source is not there any more.");
    expect(await listSources(site)).toMatchObject([{ notes: 1, today: { added: 1, left: 0 }, lastAt: expect.any(String) }]);
    await removeSource(site, id);
    expect([await listSources(site), await written()]).toEqual([[], [["note", "Price up", null]]]);
    const again = await addSource(site, "posts", {}, person), next = await connectionOf(site, again.id);
    await answerHook("posts", next.secret!, new Request("https://stats.example.com/x", { method: "POST", body: '{"text":"Price down","key":"2"}' }));
    await answerHook("posts", next.secret!, new Request("https://stats.example.com/x", { method: "POST", body: '{"text":"Price gone","key":"3"}' }));
    await changeNote(site, (await listNotes(site, { text: "gone" }, member)).notes[0].id, { text: "It is free now" }, person);
    await removeSource(site, again.id, { withNotes: true });
    expect((await written()).sort()).toEqual([["note", "It is free now", null], ["note", "Price up", null]]);
  });
  it("show before they are switched on what they would have found", async () => {
    hosts["hn.algolia.com"] = () => ({ body: { hits: [{ objectID: "1", title: "Show HN: Acme", url: "https://example.com/", created_at: inDays(-2).toISOString() }, { objectID: "2", title: "Acme is hiring", created_at: inDays(-3).toISOString() }] } });
    const { found, silent } = await previewWords(site, { words: ["Acme"], without: ["hiring"] });
    expect(found).toEqual([{ service: "hackernews", word: expect.stringMatching(/^(example\.com|Acme)$/), at: expect.any(String), link: "https://news.ycombinator.com/item?id=1", text: "Show HN: Acme" }]);
    // Nobody answers for Bluesky here.
    expect(silent).toEqual(["Bluesky"]);
    expect(await sql("select 1 from frondsight.notes")).toEqual([]);
    // A comment comes as a page would hold it. People read its words, and its tags are none of the words that it must not hold.
    hosts["hn.algolia.com"] = () => ({ body: { hits: [{ objectID: "3", created_at: inDays(-2).toISOString(), comment_text: "We moved to <a href=\"https:&#x2F;&#x2F;example.com&#x2F;a-long-way\" rel=\"nofollow\">https:&#x2F;&#x2F;example.com&#x2F;a...</a> &amp; like it.<p>Really." }] } });
    expect((await previewWords(site, { without: ["nofollow", "href"] })).found.map(({ text }) => text)).toEqual(["We moved to https://example.com/a... & like it. Really."]);
    expect((await previewWords(site, { without: ["long-way"] })).found).toEqual([]);
  });
});

describe("sources on a hosted install", () => {
  let undo: () => void;
  beforeEach(() => { undo = hostedOn(); });
  afterEach(() => undo());
  it("are five in a trial and fifty with a plan, for all sites together", async () => {
    const trial = await workspaceIn("trial"), [a, b] = [await makeSite("t1", { workspace_id: trial }), await makeSite("t2", { workspace_id: trial })]; await makeMember(person.name, "admin", trial);
    for (const one of [a, a, a, b, b]) await addSource(one, "github", {}, person);
    await expect(addSource(b, "github", {}, person)).rejects.toThrow("During the trial a workspace has room for 5 sources of notes. Choose a plan to add more.");
    const paid = await workspaceIn("active"), sites = await Promise.all(["p1", "p2", "p3"].map(id => makeSite(id, { workspace_id: paid }))); await makeMember(person.name, "admin", paid);
    await sql("insert into frondsight.note_sources (site_id, kind) select 'p' || 1 + n % 3, 'github' from generate_series(0, 49) n");
    await expect(addSource(sites[0], "github", {}, person)).rejects.toThrow("A workspace has room for 50 sources of notes. Remove one that you no longer need.");
  });
  it("read only over an encrypted line", async () => {
    const one = await makeSite("t1", { workspace_id: await workspaceIn("active") }), holder = globalThis as unknown as { __frondsightOutside?: Outside }, world = holder.__frondsightOutside, looked: string[] = [];
    // Nobody stands in for the others here, because then their addresses would not be checked. No name is ever really looked up.
    holder.__frondsightOutside = { find: async host => { looked.push(host); return ["10.0.0.1"]; } };
    try {
      for (const wrong of ["http://example.org/feed.xml", "https://example.org:8443/feed.xml", "https://jo:secret@example.org/feed.xml"]) await expect(findFeed(one, wrong), wrong).rejects.toThrow();
      expect(looked).toEqual([]);
      // A name that leads into our own network.
      await expect(findFeed(one, "https://example.org/feed.xml")).rejects.toThrow();
      expect(looked).toEqual(["example.org"]);
    } finally { holder.__frondsightOutside = world; }
  });
  it("take nothing for a workspace that is suspended or long over, and refuse nothing either", async () => {
    for (const [i, state, extra] of [[1, "suspended", {}], [2, "ended", { ended_at: inDays(-60) }], [3, "active", {}]] as const) {
      const one = await makeSite(`h${i}`, { workspace_id: await workspaceIn(state, extra) }), [{ id }] = await sql<{ id: string }>("select id from frondsight.workspaces where id = $1", [one.workspace_id]), row = await insert("note_sources", { site_id: one.id, kind: "posts", secret_enc: (await import("../lib/core/secret.ts")).encrypt("a-secret-that-nobody-knows") });
      const answer = await answerHook("posts", `fsn_${row.id.replaceAll("-", "")}_a-secret-that-nobody-knows`, new Request("https://stats.example.com/x", { method: "POST", body: '{"text":"Hello"}' }));
      expect([id, answer.status, await answer.json()], state).toEqual([one.workspace_id, 200, state === "active" ? { notes: 1 } : { notes: 0, skipped: expect.stringMatching(/taken in/) }]);
    }
  });
});

describe("the addresses that others send to", () => {
  const push = { ref: "refs/heads/main", repository: { full_name: "acme/app", default_branch: "main", pushed_at: 1_766_484_000 }, commits: [{ id: "1", distinct: true, message: "New front page", url: "https://github.com/acme/app/commit/1", author: { name: "Jo Example", email: "jo@example.com" } }] };
  const post = (body: string, headers: Record<string, string> = {}) => new Request("https://stats.example.com/api/hooks/x", { method: "POST", body, headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), "x-forwarded-for": "192.0.2.7", ...headers } });
  const signed = (body: string, secret: string, event = "push") => post(body, { "x-github-event": event, "x-hub-signature-256": `sha256=${sign(secret, body)}` });
  const github = async () => { const { id } = await addSource(site, "github", { deployments: true }, person); return { id, secret: (await connectionOf(site, id)).secret! }; };
  const tell = async (answer: Response) => [answer.status, await answer.json()];

  it("take a push that is signed, and write it once, however often it comes", async () => {
    const { id, secret } = await github(), body = JSON.stringify(push), send = () => answerHook("github", id, signed(body, secret));
    expect(await tell(await send())).toEqual([200, { notes: 1 }]);
    expect(await tell(await send())).toEqual([200, { notes: 0 }]);
    // Ten at the same moment, of another push.
    const next = JSON.stringify({ ...push, commits: [{ ...push.commits[0], id: "2", url: "https://github.com/acme/app/commit/2" }] });
    const ten = await Promise.all(Array.from({ length: 10 }, async () => (await answerHook("github", id, signed(next, secret))).json()));
    expect(ten.reduce((sum, { notes }) => sum + notes, 0)).toBe(1);
    expect(await written()).toHaveLength(2);
    expect(await listSources(site)).toMatchObject([{ name: "acme/app", error: null, okAt: expect.any(String), today: { added: 2 } }]);
    // One that somebody deleted does not come back when it is sent again.
    const [{ id: note }] = (await listNotes(site, {}, member)).notes;
    await deleteNote(site, note);
    await send(); await answerHook("github", id, signed(next, secret));
    expect(await written()).toHaveLength(1);
  });
  it("say who they belong to with the first message, and keep that name for a whole organization", async () => {
    const { id, secret } = await github(), name = async () => (await listSources(site))[0].name, of = (full_name: string) => JSON.stringify({ ...push, repository: { ...push.repository, full_name }, commits: [] });
    expect(await tell(await answerHook("github", id, signed(JSON.stringify({ zen: "Words.", organization: { login: "acme" } }), secret, "ping")))).toEqual([200, { notes: 0 }]);
    expect(await name()).toBe("acme");
    await answerHook("github", id, signed(of("acme/one"), secret)); await answerHook("github", id, signed(of("acme/two"), secret));
    expect(await name()).toBe("acme");
    await answerHook("github", id, signed(JSON.stringify({ zen: "Words.", repository: { full_name: "acme/three" } }), secret, "ping"));
    expect(await name()).toBe("acme/three");
  });
  it("give a stranger the same answer, whatever is wrong", async () => {
    const { id, secret } = await github(), body = JSON.stringify(push);
    const wrong = [signed(body, "another secret"), signed(body.replace("New", "Old"), secret), post(body, { "x-github-event": "push" }), post(body, { "x-github-event": "push", "x-hub-signature-256": "sha256=" }), post(body, { "x-hub-signature": `sha1=${sign(secret, body)}` })];
    // The third is a request whose body was changed after it was signed.
    wrong[1] = post(body.replace("New", "Old"), { "x-github-event": "push", "x-hub-signature-256": `sha256=${sign(secret, body)}` });
    const answers = [...await Promise.all(wrong.map(async request => tell(await answerHook("github", id, request)))), await tell(await answerHook("github", "00000000-0000-0000-0000-000000000000", signed(body, secret))), await tell(await answerHook("github", "no-id", signed(body, secret))), await tell(await answerHook("gitlab", id, signed(body, secret)))];
    expect(new Set(answers.slice(0, -1).map(answer => JSON.stringify(answer))).size).toBe(1);
    expect(answers[0]).toEqual([401, { error: "The signature does not match. Copy the secret from FrondSight again." }]);
    expect(answers.at(-1)![0]).toBe(401);
    expect(await written()).toEqual([]);
    // Whoever set it up sees that something does not fit, and the next good one makes it well.
    expect((await listSources(site))[0]).toMatchObject({ error: expect.stringContaining("signature does not match"), okAt: null });
    await answerHook("github", id, signed(body, secret));
    expect((await listSources(site))[0]).toMatchObject({ error: null, okAt: expect.any(String) });
  });
  it("slow down whoever tries out secrets", async () => {
    const { id } = await github(), statuses: number[] = [];
    for (let i = 0; i < 130; i++) statuses.push((await answerHook("github", i % 2 ? id : "00000000-0000-0000-0000-000000000000", post("{}"))).status);
    expect(statuses.slice(0, 120).every(status => status === 401)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
    (limits.badKey as unknown as { buckets: Map<string, unknown> }).buckets.clear();
  });
  it("take what speaks like GitHub, and a form around the message", async () => {
    const { id, secret } = await github(), body = JSON.stringify({ ...push, commits: [{ id: "f", message: "From a server of one's own", url: "https://git.example.org/acme/app/commit/f" }], total_commits: 1 }), form = new URLSearchParams({ payload: JSON.stringify(push) }).toString();
    expect(await tell(await answerHook("github", id, post(body, { "x-forgejo-event": "push", "x-forgejo-signature": sign(secret, body) })))).toEqual([200, { notes: 1 }]);
    expect(await tell(await answerHook("github", id, post(form, { "content-type": "application/x-www-form-urlencoded", "x-github-event": "push", "x-hub-signature-256": `sha256=${sign(secret, form)}` })))).toEqual([200, { notes: 1 }]);
  });
  it("of GitLab know when a message left, and refuse one from yesterday", async () => {
    const token = `${"whsec_"}${Buffer.alloc(32, 7).toString("base64")}`, { id } = await addSource(site, "gitlab", {}, person), body = JSON.stringify({ object_kind: "push", ref: "refs/heads/main", before: "0", after: "1", project: { path_with_namespace: "acme/app", web_url: "https://gitlab.com/acme/app", default_branch: "main" }, commits: [{ id: "1", message: "One", url: "https://gitlab.com/acme/app/-/commit/1" }], total_commits_count: 1 });
    const send = (at: Date, key = token) => answerHook("gitlab", id, post(body, { "x-gitlab-event": "Push Hook", ...standardHeaders("msg_1", body, standardKey(key), at) }));
    // Without the token nobody can say who sent it.
    expect((await send(new Date())).status).toBe(401);
    await changeSource(site, id, { token });
    for (const at of [inDays(-1), new Date(Date.now() - 400_000), new Date(Date.now() + 400_000)]) expect(await tell(await send(at)), at.toISOString()).toEqual([401, { error: expect.stringContaining("older than five minutes") }]);
    expect((await send(new Date(), `${"whsec_"}${Buffer.alloc(32, 8).toString("base64")}`)).status).toBe(401);
    const left = new Date(Date.now() - 60_000);
    expect(await tell(await send(left))).toEqual([200, { notes: 1 }]);
    expect(await tell(await send(new Date()))).toEqual([200, { notes: 0 }]);
    expect((await listNotes(site, {}, member)).notes[0].at).toBe(new Date(Math.floor(left.getTime() / 1_000) * 1_000).toISOString());
  });
  it("of an older GitLab take the secret as it is", async () => {
    const { id } = await addSource(site, "gitlab", { plain: true }, person), { secret } = await connectionOf(site, id), body = JSON.stringify({ object_kind: "release", action: "create", name: "v2", url: "https://gitlab.example.org/acme/app/-/releases/v2", project: { path_with_namespace: "acme/app" } });
    expect((await answerHook("gitlab", id, post(body))).status).toBe(401);
    expect((await answerHook("gitlab", id, post(body, { "x-gitlab-token": `${secret}x` }))).status).toBe(401);
    expect(await tell(await answerHook("gitlab", id, post(body, { "x-gitlab-token": secret! })))).toEqual([200, { notes: 1 }]);
  });
  it("for tools take the key in the address or in a header, and never a wrong one", async () => {
    const { id } = await addSource(site, "posts", {}, person), { secret } = await connectionOf(site, id), body = JSON.stringify({ link: "https://x.com/someuser/status/463440424141459456", text: "Words of somebody" });
    expect(await tell(await answerHook("posts", secret!, post(body)))).toEqual([200, { notes: 1 }]);
    expect(await tell(await answerHook("posts", "", post(body, { authorization: `Bearer ${secret}` })))).toEqual([200, { notes: 0 }]);
    for (const wrong of ["", id, `${secret}x`, secret!.slice(0, -1), secret!.replace("fsn_", "fsn-"), "fsn_", "../x"]) expect((await answerHook("posts", wrong, post(body))).status, wrong).toBe(401);
    expect(await written()).toEqual([["mention", "", "https://x.com/i/status/463440424141459456"]]);
  });
  it("for tools take a time without a zone for one of the site, as the API does", async () => {
    const { id } = await addSource(site, "posts", {}, person), { secret } = await connectionOf(site, id), notes = [{ text: "From a script", time: "2026-12-01 09:30" }, { text: "From IFTTT", time: "December 1, 2026 at 09:31AM" }, { text: "With a zone", time: "2026-12-01T09:32:00Z" }];
    expect(await tell(await answerHook("posts", secret!, post(JSON.stringify(notes))))).toEqual([200, { notes: 3 }]);
    expect((await listNotes(site, {}, member)).notes.map(({ text, at }) => [text, at])).toEqual([["With a zone", "2026-12-01T09:32:00.000Z"], ["From IFTTT", "2026-12-01T08:31:00.000Z"], ["From a script", "2026-12-01T08:30:00.000Z"]]);
  });
  it("read no more than a message can be, and no message before that is clear", async () => {
    const { id, secret } = await github();
    let read = 0;
    const endless = new ReadableStream<Uint8Array>({ pull(controller) { read += 1_000_000; if (read > 25_000_000) controller.close(); else controller.enqueue(new Uint8Array(1_000_000).fill(120)); } });
    const answer = await answerHook("github", id, new Request("https://stats.example.com/x", { method: "POST", body: endless, duplex: "half" } as RequestInit));
    expect(await tell(answer)).toEqual([413, { error: "This message is larger than 8 MB, so nothing of it was read." }]);
    expect(read).toBeLessThan(12_000_000);
    expect((await answerHook("github", id, post("{}", { "content-length": "25000000" }))).status).toBe(413);
    // A push of five megabytes is one of thousands of commits.
    const large = JSON.stringify({ ...push, commits: Array.from({ length: 5_000 }, (_, i) => ({ ...push.commits[0], id: String(i), message: `Step ${i} ${"x".repeat(900)}` })), compare: "https://github.com/acme/app/compare/0...9" }), began = performance.now();
    expect(await tell(await answerHook("github", id, signed(large, secret)))).toEqual([200, { notes: 1 }]);
    expect(performance.now() - began).toBeLessThan(2_000);
    expect(await written()).toEqual([["commit", "5000 commits", "https://github.com/acme/app/compare/0...9"]]);
  });
  it("read one large message of a workspace at a time, and small ones all the while", async () => {
    const { id, secret } = await github(), other = await makeSite("s2"), { id: second } = await addSource(other, "github", {}, person), large = (n: number) => JSON.stringify({ ...push, commits: [{ ...push.commits[0], id: `large${n}`, url: `https://github.com/acme/app/commit/large${n}`, added: ["x".repeat(1_500_000)] }] });
    /** One that stands still in the middle until somebody lets it go on. */
    const sent = (to: string, n: number, key: string | null = secret, says = true) => {
      const text = large(n), begun = { it: false }; let go!: () => void;
      const open = new Promise<void>(resolve => { go = resolve; }), halves = [text.slice(0, 700_000), text.slice(700_000)].map(half => new TextEncoder().encode(half));
      const body = new ReadableStream<Uint8Array>({ async pull(controller) { const half = halves.shift(); if (!half) return controller.close(); if (begun.it) await open; begun.it = true; controller.enqueue(half); } }, { highWaterMark: 0 });
      const answer = answerHook("github", to, new Request("https://stats.example.com/x", { method: "POST", body, duplex: "half", headers: { ...(says ? { "content-length": String(text.length) } : {}), "x-github-event": "push", "x-hub-signature-256": `sha256=${sign(key!, text)}` } } as RequestInit)).then(tell);
      return { answer, begun, go };
    };
    const theirs = (await connectionOf(other, second)).secret, begins = (...some: { begun: { it: boolean } }[]) => vi.waitFor(() => expect(some.map(({ begun }) => begun.it)).toContain(true), 10_000), first = sent(id, 1);
    // It has the place before the others come. Which of two is quicker is up to the machine.
    await begins(first);
    const next = sent(id, 2), foreign = sent(second, 3, theirs), silent = sent(id, 4, secret, false);
    await begins(foreign); await new Promise(resolve => setTimeout(resolve, 100));
    // One that does not say how long it is waits as well, because it could be of any length.
    expect([first.begun.it, next.begun.it, foreign.begun.it, silent.begun.it]).toEqual([true, false, true, false]);
    expect(await tell(await answerHook("github", id, signed(JSON.stringify(push), secret)))).toEqual([200, { notes: 1 }]);
    first.go();
    expect(await first.answer).toEqual([200, { notes: 1 }]);
    await begins(next, silent);
    next.go(); foreign.go(); silent.go();
    expect(await Promise.all([next.answer, foreign.answer, silent.answer])).toEqual(Array(3).fill([200, { notes: 1 }]));
    // Whoever sends more than that gets no place in the line, and hears it at once.
    const many = Array.from({ length: 8 }, (_, n) => sent(id, 10 + n)), over: unknown[] = [];
    for (const { answer } of many) void answer.then(said => over.push(said));
    await vi.waitFor(() => expect(over).toHaveLength(2), 10_000);
    many.forEach(({ go }) => go());
    const answers = await Promise.all(many.map(({ answer }) => answer));
    expect(answers.map(([status]) => status).sort()).toEqual([200, 200, 200, 200, 200, 200, 503, 503]);
    expect(answers.find(([status]) => status === 503)![1]).toEqual({ error: "There is a lot going on right now. Try again in a few seconds." });
  });
  it("do nothing while they are switched off, and slow down a site that sends without end", async () => {
    const { id, secret } = await github(), body = JSON.stringify(push);
    await changeSource(site, id, { enabled: false });
    expect(await tell(await answerHook("github", id, signed(body, secret)))).toEqual([200, { notes: 0, skipped: "This source is switched off in FrondSight." }]);
    await changeSource(site, id, { enabled: true });
    let sent = 0, held: string | undefined; const began = Date.now();
    while (!held && sent < 3_000) { held = (await (await answerHook("github", id, signed("{}", secret))).json()).skipped; sent++; }
    // While we send, more may be sent: two a second. A slow machine gets further before it is told to wait.
    expect(held).toBe("More messages came in than one site can send."); expect(sent).toBeGreaterThan(300); expect(sent).toBeLessThanOrEqual(301 + Math.ceil((Date.now() - began) / 500));
  });
  it("take what cannot be read, and give no note for it", async () => {
    const { id, secret } = await github(), { id: tools } = await addSource(site, "posts", {}, person), { secret: key } = await connectionOf(site, tools);
    for (const body of ["", "{", "null", "[]", "<html>", "\u0000", JSON.stringify({ ...push, commits: "none" }), JSON.stringify({ ...push, repository: 5 })]) expect(await tell(await answerHook("github", id, signed(body, secret))), body).toEqual([200, { notes: 0 }]);
    for (const body of ["", "{", "null", "[]", "<html>", "a=b", '{"link":"javascript:alert(1)"}', '{"text":"  "}']) expect(await tell(await answerHook("posts", key!, post(body))), body).toEqual([200, { notes: 0 }]);
    expect(await tell(await answerHook("posts", key!, post(JSON.stringify({ text: "<script>alert(1)</script>", link: "javascript:alert(1)" }))))).toEqual([200, { notes: 1 }]);
    expect(await written()).toEqual([["note", "<script>alert(1)</script>", null]]);
  });
  it("write nothing that came in to the log", async () => {
    const { id, secret } = await github(), spies = (["log", "info", "warn", "error", "debug"] as const).map(name => vi.spyOn(console, name).mockImplementation(() => {})), body = JSON.stringify(push);
    await answerHook("github", id, signed(body, secret)); await answerHook("github", id, signed(body, "wrong")); await answerHook("github", id, signed("{", secret));
    for (const spy of spies) { expect(spy).not.toHaveBeenCalled(); spy.mockRestore(); }
  });
  it("put the number of an account in place of its name, and keep the rest when Bluesky is silent", async () => {
    const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", { id } = await addSource(site, "posts", {}, person), { secret } = await connectionOf(site, id), named = (n: string) => ({ link: `https://bsky.app/profile/someuser.example.org/post/3n4q5acz3h22${n}` });
    const page = (n: string) => `<blockquote data-bluesky-uri="at://${DID}/app.bsky.feed.post/3n4q5acz3h22${n}"><p lang="en">Words</p>&mdash; Some User <a href="#">2026-12-20T09:00:00.000Z</a></blockquote>`;
    hosts["embed.bsky.app"] = url => { const n = new URL(url.searchParams.get("url")!).pathname.at(-1)!; return n === "b" ? { status: 404 } : n === "c" ? { status: 403 } : { body: { html: page(n) } }; };
    expect(await tell(await answerHook("posts", secret!, post(JSON.stringify([named("a"), named("b"), named("c"), { text: "By hand" }]))))).toEqual([200, { notes: 2 }]);
    expect((await written()).map(([, text, link]) => text || link).sort()).toEqual(["By hand", `https://bsky.app/profile/${DID}/post/3n4q5acz3h22a`]);
    expect(await withNumber({ handle: "someuser.example.org", id: "3n4q5acz3h22c" })).toBeNull();
    delete hosts["embed.bsky.app"];
    const answer = await answerHook("posts", secret!, post(JSON.stringify([named("d"), { text: "Another" }])));
    expect([answer.status, answer.headers.get("retry-after"), await answer.json()]).toEqual([503, "300", { notes: 1, error: expect.stringContaining("Bluesky did not answer") }]);
    expect(JSON.stringify(await sql("select * from frondsight.notes"))).not.toContain("someuser");
  });
  it("wait in line only once everything is checked", async () => {
    const { id, secret } = await github(), turns: string[] = [], through = async (of: Site, work: () => Promise<Response>) => { turns.push(of.id); return work(); };
    await answerHook("github", id, signed(JSON.stringify(push), "wrong"), { through }); await answerHook("github", id, post("{}"), { through });
    expect(turns).toEqual([]);
    await answerHook("github", id, signed(JSON.stringify(push), secret), { through });
    expect(turns).toEqual(["s1"]);
    expect(calledAt("github.com")).toEqual([]);
  });
});
