import { createHmac } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { addNoteSource, changeNoteSource, removeNote, removeNoteSource, saveNote, showConnection, showNote, switchNewSites } from "../app/actions/notes.ts";
import Overview from "../app/[site]/page.tsx";
import Notes from "../app/[site]/notes/page.tsx";
import { GET } from "../app/api/app/[site]/notes/route.ts";
import { POST as github } from "../app/api/hooks/github/[id]/route.ts";
import { POST as gitlab } from "../app/api/hooks/gitlab/[id]/route.ts";
import { POST as elsewhere } from "../app/api/hooks/notes/route.ts";
import { POST as byAddress } from "../app/api/hooks/notes/[key]/route.ts";
import { POST } from "../app/api/v1/notes/route.ts";
import { createKey } from "../lib/auth/keys.ts";
import { CHORES } from "../lib/chores/list.ts";
import type { Site } from "../lib/core/sites.ts";
import { siteById } from "../lib/core/sites.ts";
import { listNotes } from "../lib/notes/store.ts";
import { isoDate } from "../lib/query/range.ts";
import { reports } from "../lib/reports/registry.ts";
import { memberView } from "../lib/share/view.ts";
import { forgetStanding } from "../lib/workspace/standing.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";

/* Notes from the button to the chart, and the doors that let them in. What a note may hold and how messages are read stands in the tests of lib/notes. */

const HOUR = 3_600_000, DAY = 24 * HOUR, days = (n: number) => isoDate(new Date(Date.now() - n * DAY), "Europe/Stockholm");
let ann: Browser, vic: Browser, site: Site;
beforeEach(async () => {
  await reset(); for (const name of ["__frondsightLines", "__frondsightNoteHooks", "__frondsightLimits"]) (globalThis as Record<string, unknown>)[name] = undefined;
  site = await makeSite("s1", { name: "Acme", hostnames: ["example.com"], timezone: "Europe/Stockholm" });
  ann = await signedIn(await makeMember("ann@example.com", "admin", site.workspace_id)); vic = await signedIn(await makeMember("vic@example.com", "viewer", site.workspace_id));
});
afterAll(stop);

const note = (text: string, more: Partial<{ link: string; day: string; time: string }> = {}) => ({ text, link: "", day: days(2), time: "", ...more });
const all = async (hidden = false) => (await listNotes(site, { hidden }, memberView("admin"))).notes;
const ask = async (who: Browser, query: string, on = "s1") => { const answer = await who.ask(GET, `/api/app/${on}/notes?${query}`, { site: on }); return { status: answer.status, body: answer.status === 200 || answer.status === 404 ? await answer.json() : null }; };
const page = async (who: Browser, query: Record<string, string> = {}) => String(await who.show(Notes, { site: "s1" }, query)).replaceAll("<!-- -->", "");
const visit = (id: number, at: number, more: object = {}) => insert("sessions", { id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`, site_id: "s1", visitor_id: `v${id}`, started_at: new Date(at), last_at: new Date(at), pageviews: 1, entry_path: "/", exit_path: "/", channel: "Direct", ...more });
/** The overview shows a chart once somebody was there. */
const seen = async (at: number) => { await visit(1, at); await insert("events", { site_id: "s1", ts: new Date(at), name: "$pageview", source: "browser", visitor_id: "v1", session_id: "00000000-0000-4000-8000-000000000001", path: "/" }); };

describe("somebody writes a note", () => {
  it("puts it on the chart, in the list and in the box of its day", async () => {
    await seen(Date.now() - 3 * DAY);
    expect(await ann.run(() => saveNote("s1", null, note("New prices")))).toMatchObject({ ok: true, added: true, day: days(2) });
    // The same again is one note.
    expect(await ann.run(() => saveNote("s1", null, note("New prices")))).toMatchObject({ ok: true, added: false });
    for (const who of [ann, vic]) {
      expect(await page(who)).toContain("New prices");
      expect(String(await who.show(Overview, { site: "s1" }))).toMatch(/aria-label="[^"]+: 1 note"/);
      const { body } = await ask(who, `from=${days(2)}&to=${days(2)}`); expect(body).toMatchObject({ more: false, notes: [{ text: "New prices", kind: "note", by: "person", author: "ann@example.com" }] });
    }
    expect((await ask(ann, `from=${days(1)}&to=${days(1)}`)).body.notes).toEqual([]);
    // Turned round, or nonsense, is no reason to fail.
    expect((await ask(ann, `from=${days(0)}&to=${days(5)}`)).body.notes).toHaveLength(1); for (const odd of ["from=2026-02-31&to=x", "from=1900-01-01&to=2999-01-01", "", "from=&to="]) expect((await ask(ann, odd)).status, odd).toBe(200);
  });
  it("shows buttons only to whoever may press them", async () => {
    await seen(Date.now() - 3 * DAY);
    await ann.run(() => saveNote("s1", null, note("New prices"))); const mine = await page(ann), theirs = await page(vic);
    expect(mine).toContain("Add a note"); expect(mine).toContain("Choose where notes come from"); expect(theirs).not.toContain("Add a note"); expect(theirs).not.toContain("Choose where"); expect(theirs).toContain("Nothing is connected. An editor or an admin can do that.");
    expect(String(await ann.show(Overview, { site: "s1" }))).toContain("Add a note"); expect(String(await vic.show(Overview, { site: "s1" }))).not.toContain("Add a note");
  });
  it("changes, hides, shows and deletes it", async () => {
    await seen(Date.now() - 3 * DAY); await ann.run(() => saveNote("s1", null, note("New prices"))); const [{ id }] = await all();
    expect(await ann.run(() => saveNote("s1", id, note("Higher prices", { time: "09:30" })))).toMatchObject({ ok: true }); const [changed] = await all(); expect(changed.text).toBe("Higher prices"); expect(changed.at).not.toBeNull();
    expect(await ann.run(() => showNote("s1", id, false))).toEqual({ ok: true }); expect(await all()).toEqual([]); expect(await page(ann)).toContain("Hidden"); expect(await page(ann, { kind: "hidden" })).toContain("Higher prices");
    expect(String(await ann.show(Overview, { site: "s1" }))).not.toContain(": 1 note");
    expect(await ann.run(() => showNote("s1", id, true))).toEqual({ ok: true }); expect(await all()).toHaveLength(1);
    expect(await ann.run(() => removeNote("s1", id))).toEqual({ ok: true }); expect(await all()).toEqual([]);
    for (const again of [() => removeNote("s1", id), () => showNote("s1", id, true), () => saveNote("s1", id, note("x"))]) expect(await ann.run(again)).toMatchObject({ ok: false, error: expect.stringContaining("not there any more") });
  });
  it("says what is wrong, and takes no nonsense", async () => {
    expect(await ann.run(() => saveNote("s1", null, note("")))).toMatchObject({ ok: false, error: expect.any(String) });
    expect(await ann.run(() => saveNote("s1", null, note("x", { day: "2026-02-31" })))).toMatchObject({ ok: false, error: "Write the day as a date, such as 2026-12-24." });
    expect(await ann.run(() => saveNote("s1", null, note("Called jo@example.com")))).toMatchObject({ ok: false, error: expect.stringContaining("mail address") });
    for (const junk of [null, undefined, 7, "x", [], { text: {} }]) expect(await ann.run(() => saveNote("s1", null, junk as never))).toMatchObject({ ok: false });
    for (const junk of [NaN, -1, 1.5, "1; drop", {}, null]) expect(await ann.run(() => removeNote("s1", junk as never))).toMatchObject({ ok: false });
    expect(await all()).toEqual([]);
  });
  it("is nobody else's business on the service", async () => {
    // On an install of one's own everybody is in the same workspace.
    const off = hostedOn(); try {
    const stranger = await makeMember("bob@example.com"), bob = await signedIn(stranger); await makeSite("s2", { name: "Other", workspace_id: stranger.workspace }); expect(stranger.workspace).not.toBe(site.workspace_id);
    await ann.run(() => saveNote("s1", null, note("New prices"))); const [{ id }] = await all();
    expect((await ask(bob, `from=${days(2)}&to=${days(2)}`)).status).toBe(404); expect((await ask(bob, `note=${id}`, "s2")).status).toBe(404);
    for (const act of [() => saveNote("s2", id, note("Taken")), () => showNote("s2", id, false), () => removeNote("s2", id)]) expect(await bob.run(act)).toMatchObject({ ok: false });
    expect(await all()).toMatchObject([{ text: "New prices" }]);
    } finally { off(); }
  });
  it("tells what came in the 48 hours before and after", async () => {
    const at = Date.now() - 4 * DAY; await visit(1, at - HOUR); for (const n of [2, 3, 4]) await visit(n, at + n * HOUR);
    const { body } = await ((await ann.run(() => saveNote("s1", null, note("Version 2", { day: isoDate(new Date(at), site.timezone), time: new Intl.DateTimeFormat("en-GB", { timeZone: site.timezone, hour: "2-digit", minute: "2-digit" }).format(new Date(at)) })))) && ask(ann, `note=${(await all())[0].id}`));
    expect(body).toMatchObject({ behind: { state: "link" }, brought: { of: "site", running: false, before: { visitors: 1 }, after: { visitors: 3 } } });
    for (const no of ["0", "999", "x"]) expect((await ask(ann, `note=${no}`)).status).toBe(404);
  });
});

describe("a program sends notes", () => {
  const send = async (key: string | null, body: unknown) => { const answer = await POST(new Request("http://localhost/api/v1/notes", { method: "POST", headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) }, body: typeof body === "string" ? body : JSON.stringify(body) })); return [answer.status, await answer.json()] as const; };
  let key: string; beforeEach(async () => { key = await createKey("s1", "Server", "write"); });

  it("takes one or a list, and the same key once", async () => {
    const [status, first] = await ann.run(() => send(key, { text: "Version 2.4", kind: "release", key: "v2.4" })); expect([status, first]).toEqual([200, { notes: [{ id: expect.any(Number), added: true }] }]);
    expect(await ann.run(() => send(key, [{ text: "Version 2.4 again", kind: "release", key: "v2.4" }, { text: "Prices", day: "2026-12-01" }]))).toEqual([200, { notes: [{ id: first.notes[0].id, added: false }, { id: expect.any(Number), added: true }] }]);
    expect((await all()).map(({ text, by }) => [text, by])).toEqual([["Version 2.4", "key"], ["Prices", "key"]]);
  });
  it("says which one is wrong, and what", async () => {
    expect(await ann.run(() => send(key, [{ text: "Fine", key: "1" }, { text: "" }]))).toEqual([400, { error: expect.any(String), index: 1, notes: [{ id: expect.any(Number), added: true }] }]);
    for (const [body, status] of [["{", 400], ["7", 400], [[], 400], [Array.from({ length: 101 }, () => ({ text: "x" })), 400], [[null], 400], ["x".repeat(1_000_001), 413]] as const) expect((await ann.run(() => send(key, body)))[0]).toBe(status);
  });
  it("needs a key that may write", async () => {
    for (const [no, status] of [[null, 401], ["fs_write_nothing", 401], [await createKey("s1", "Reader", "read"), 403]] as const) expect((await ann.run(() => send(no, { text: "x" })))[0]).toBe(status);
    expect(await all()).toEqual([]);
  });
  it("is turned away while the workspace is suspended", async () => {
    const off = hostedOn(); try {
      await sql("update frondsight.workspaces set suspended_at = now() where id = $1", [site.workspace_id]); forgetStanding(site.workspace_id);
      expect((await ann.run(() => send(key, { text: "x" })))[0]).toBe(402); expect(await all()).toEqual([]);
    } finally { off(); forgetStanding(site.workspace_id); }
  });
});

describe("notes come by themselves", () => {
  const id = async (made: Promise<Awaited<ReturnType<typeof addNoteSource>>>) => { const answer = await made; if (!answer.ok) throw new Error(answer.error); return answer; };
  const sign = (secret: string, body: string) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

  it("gives GitHub an address and a secret, and lets its messages in", async () => {
    const { id: source, connection } = await id(ann.run(() => addNoteSource("s1", "github", { releases: true, commits: false }))); expect(connection).toMatchObject({ address: expect.stringMatching(new RegExp(`/api/hooks/github/${source}$`)), secret: expect.any(String) });
    expect(await page(ann)).toContain("Waiting for the first message."); expect(await page(vic)).not.toContain(connection!.secret!);
    const tell = (event: string, body: string, secret = connection!.secret!) => github(new Request(connection!.address, { method: "POST", headers: { "content-type": "application/json", "x-github-event": event, "x-hub-signature-256": sign(secret, body) }, body }), { params: Promise.resolve({ id: source }) });
    const hello = JSON.stringify({ zen: "x", repository: { full_name: "acme/shop" } }); expect((await tell("ping", hello)).status).toBe(200); expect(await page(vic)).toContain("GitHub: acme/shop");
    const release = JSON.stringify({ action: "published", release: { name: "2.4", tag_name: "v2.4", html_url: "https://github.com/acme/shop/releases/tag/v2.4", published_at: new Date().toISOString(), draft: false, prerelease: false }, repository: { full_name: "acme/shop" } });
    expect((await tell("release", release, "not the secret")).status).toBe(401); expect(await all()).toEqual([]);
    expect((await tell("release", release)).status).toBe(200); const [made] = await all(); expect(made).toMatchObject({ kind: "release", source: "github", by: "source" });
    // The words are not ours.
    expect(await ann.run(() => saveNote("s1", made.id, note("Ours")))).toMatchObject({ ok: false, error: expect.stringContaining("not changed") });
    // A new secret ends the old one, and what is off takes nothing.
    const fresh = await ann.run(() => showConnection("s1", source, true)); expect(fresh.ok && fresh.connection.secret).not.toBe(connection!.secret); expect((await tell("ping", hello)).status).toBe(401);
    expect(await ann.run(() => changeNoteSource("s1", source, { enabled: false }))).toEqual({ ok: true }); expect(await page(vic)).toContain("Off");
    expect(await ann.run(() => removeNoteSource("s1", source, true))).toEqual({ ok: true }); expect(await all()).toEqual([]);
  });
  it("waits for the token of GitLab, and turns away what is not signed with it", async () => {
    const { id: source, connection } = await id(ann.run(() => addNoteSource("s1", "gitlab", {}))); expect(connection!.secret).toBeNull(); expect(await page(ann)).toContain("Waiting for the signing token of GitLab.");
    expect(await ann.run(() => changeNoteSource("s1", source, { token: "abc" }))).toMatchObject({ ok: false, error: expect.stringContaining("The token begins with") });
    expect(await ann.run(() => changeNoteSource("s1", source, { token: `whsec${"_"}${Buffer.from("k".repeat(32)).toString("base64")}` }))).toEqual({ ok: true }); expect(await page(ann)).toContain("Waiting for the first message.");
    expect((await gitlab(new Request(connection!.address, { method: "POST", body: "{}" }), { params: Promise.resolve({ id: source }) })).status).toBe(401);
  });
  it("takes links by an address with a key in it, and by a header", async () => {
    const { connection } = await id(ann.run(() => addNoteSource("s1", "posts", {}))), body = (n: number) => JSON.stringify({ link: `https://x.com/acme/status/180000000000000000${n}` });
    const by = (key: string, n: number) => byAddress(new Request(connection!.address, { method: "POST", headers: { "content-type": "application/json" }, body: body(n) }), { params: Promise.resolve({ key }) });
    expect((await by(connection!.secret!, 1)).status).toBe(200); expect((await by(`${connection!.secret!}x`, 2)).status).toBe(401);
    expect((await elsewhere(new Request("http://localhost/api/hooks/notes", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${connection!.secret}` }, body: body(3) }))).status).toBe(200);
    expect(await all()).toMatchObject([{ kind: "mention", source: "posts" }, { kind: "mention", source: "posts" }]);
  });
  it("has the background look at once for what was just switched on", async () => {
    const { connection } = await id(ann.run(() => addNoteSource("s1", "bluesky", { words: ["Acme Shop"] }))); expect(connection).toBeNull();
    expect(await sql("select id, site_id from frondsight.chores where id like 'notes-%'")).toEqual([{ id: "notes-words", site_id: null }]); expect(await page(vic)).toContain("Looks for example.com, Acme Shop.");
    expect(CHORES.map(({ id }) => id).filter(id => id.startsWith("notes"))).toEqual(["notes-feeds", "notes-words", "notes-gone", "notes-new-sites"]);
  });
  it("can stop saying when another site sends somebody for the first time", async () => {
    expect((await siteById("s1"))!.new_sites).toBe(true); expect(await ann.run(() => switchNewSites("s1", false))).toEqual({ ok: true }); expect((await siteById("s1"))!.new_sites).toBe(false);
  });
});

describe("an assistant", () => {
  it("reads what happened, and what was unusual about one day", async () => {
    await ann.run(() => saveNote("s1", null, note("New prices"))); await ann.run(() => saveNote("s1", null, note("", { link: "https://news.ycombinator.com/item?id=1", day: days(3) })));
    const { run } = reports.find(({ name }) => name === "list_notes")!, read = (args: object) => run(site, args) as Promise<{ notes: Record<string, unknown>[]; unusual?: string | null }>;
    expect((await read({})).notes).toMatchObject([{ kind: "note", text: "New prices", day: days(2) }, { kind: "mention", where: "Hacker News" }]); expect((await read({})).unusual).toBeUndefined();
    expect((await read({ kind: "mention" })).notes).toHaveLength(1); expect((await read({ search: "prices" })).notes).toHaveLength(1); expect(await read({ from: days(2), to: days(2) })).toMatchObject({ unusual: null, notes: [{ text: "New prices" }] });
    // Whoever wrote it is a person, and stays out.
    expect(JSON.stringify(await read({}))).not.toContain("ann@example.com");
  });
});
