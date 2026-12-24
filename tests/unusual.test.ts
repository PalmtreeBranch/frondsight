import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Site } from "../lib/core/sites.ts";
import type { By } from "../lib/reports/types.ts";
import type { Note } from "../lib/notes/types.ts";
import { keyView, memberView, shareView } from "../lib/share/view.ts";
import { insert, makeSite, reset, sql, stop } from "./helpers.ts";

const { DAYS_BEFORE, judge, ordinary, unusual, unusualDays } = await import("../lib/query/unusual.ts");
const { marks } = await import("../lib/query/marks.ts");
const { resolveRange, slotsOf } = await import("../lib/query/range.ts");
const { addNote, deleteNote, hideNote, listNotes, saveFound } = await import("../lib/notes/store.ts");
const { brought, nextLink } = await import("../lib/notes/brought.ts");
const { isFrom, SERVICES } = await import("../lib/notes/links.ts");
const { webOverview } = await import("../lib/query/web.ts");
const { forgetKept } = await import("../lib/core/kept.ts");

const member = memberView("editor"), key: By = { kind: "key", id: "k1", name: "Build" }, ZONE = "Europe/Stockholm";
let site: Site;
beforeEach(async () => { await reset(); site = await makeSite("s1", { hostnames: ["example.com"] }); for (const id of ["s1", "s2"]) forgetKept(id); });
afterAll(stop);

/** So many visitors on every day from one to another, all of them new, one a second from an hour on. */
const visits = (from: string, to: string, n: number, { hour = 12, of = "s1", ...row }: Record<string, unknown> = {}) => sql(`
  insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, channel, referrer_host, utm_source, entry_path, country, account_id, user_id)
  select gen_random_uuid(), $1, gen_random_uuid()::text, t, t, $6, $7, $8, $9, $10, $11, $12 from generate_series($2::date, $3::date, interval '1 day') d, generate_series(1, $4::int) i, lateral (select (d::timestamp + make_interval(hours => $5)) at time zone '${ZONE}' + i * interval '1 second' as t) x`,
[of, from, to, n, hour, row.channel ?? (row.host || row.source ? "Referral" : "Direct"), row.host ?? null, row.source ?? null, row.page ?? "/", row.country ?? "SE", row.account ?? null, row.user ?? null]);

describe("whether a number is unusual", () => {
  const steady = (n: number) => Array.from({ length: DAYS_BEFORE }, () => n);
  it("says nothing without four weeks, below twenty, or close to what is usual", () => {
    expect(judge(500, steady(10).slice(0, 27))).toMatchObject({ usual: null, way: null });
    expect(judge(500, steady(10).slice(0, 28))).toMatchObject({ usual: 10, way: "up" });
    expect(judge(19, steady(1)).way).toBeNull();
    expect(judge(20, steady(1)).way).toBe("up");
    expect(judge(130, steady(100)).way).toBeNull();
    expect(judge(145, steady(100)).way).toBe("up");
    expect(judge(65, steady(100)).way).toBe("down");
    expect(judge(3, steady(15)).way).toBeNull();
    expect(judge(0, steady(20)).way).toBe("down");
  });
  it("knows that weekends are quiet, that some sites waver, and that one that grows has more every week", () => {
    const week = (back: number, usual: number) => (back % 7 < 2 ? usual / 5 : usual);
    expect(judge(100, steady(0).map((_, i) => week(i + 1, 500))).way).toBeNull();
    expect(judge(500, steady(0).map((_, i) => week(i + 1, 500))).way).toBe("up");
    // Every other day half, every other day twice as many: 200 is a day like many here, and on a steady site it would not be.
    const wavers = steady(0).map((_, i) => [50, 200, 90, 45, 160][i % 5]);
    expect(judge(200, wavers).way).toBeNull();
    expect(judge(1_500, wavers).way).toBe("up");
    const grows = steady(0).map((_, i) => 1_000 / 1.2 ** ((i + 1) / 7));
    expect(judge(1_000, grows)).toMatchObject({ way: null });
    expect(judge(3_000, grows)).toMatchObject({ way: "up" });
    expect(judge(1_000, steady(0).map((_, i) => 1_000 * 1.2 ** ((i + 1) / 7))).way).toBeNull();
  });
  it("takes one other day like it as chance, and two as something usual", () => {
    const other = (...weeks: number[]) => steady(100).map((n, i) => (weeks.includes((i + 1) / 7) ? 1_000 : n));
    expect(judge(1_000, other(3)).way).toBe("up");
    expect(judge(1_000, other(3, 7)).way).toBeNull();
  });
  it("calls fewer than one ordinary day in a hundred unusual, also on small, wild and growing sites", () => {
    let seed = 11;
    const random = () => (seed = (seed * 1_664_525 + 1_013_904_223) >>> 0) / 2 ** 32, normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    for (const [mean, wavers, grows] of [[8, .3, 1], [40, 0, 1], [40, .5, 1], [400, .2, 1], [400, .6, 1], [400, .15, 1.1], [5_000, .3, 1]]) {
      let called = 0;
      for (let i = 0; i < 2_000; i++) {
        const all = Array.from({ length: DAYS_BEFORE + 1 }, (_, back) => { const level = mean / grows ** (back / 7) * [1, 1.1, 1, 1, .9, .5, .4][(back + i) % 7] * Math.exp(wavers * normal() - wavers ** 2 / 2); return Math.max(0, Math.round(level + Math.sqrt(level) * normal())); });
        if (judge(all[0], all.slice(1)).way) called++;
      }
      expect(called / 2_000, `${mean} a day, wavering by ${wavers}, growing ${grows}`).toBeLessThan(.01);
    }
  });
});

describe("an unusual day", () => {
  it("is told by the source, the page and the country that made it so", async () => {
    await visits("2026-10-01", "2026-12-20", 10, { host: "google.com", channel: "Organic search" });
    await visits("2026-10-01", "2026-12-20", 2);
    await visits("2026-10-01", "2026-12-20", 3, { host: "news.ycombinator.com", page: "/blog" });
    await visits("2026-12-15", "2026-12-15", 409, { host: "news.ycombinator.com", page: "/blog/launch", country: "US" });
    const day = await unusual(site, "2026-12-15");
    expect(day).toEqual({
      day: "2026-12-15", weekday: "Tuesday", running: false, visitors: 424, usual: 15, weeks: 8, way: "up", text: "Hacker News brought 412 visitors, usually 3.",
      because: [
        { kind: "source", value: "hackernews", name: "Hacker News", visitors: 412, usual: 3, text: "Hacker News brought 412 visitors, usually 3." },
        { kind: "page", value: "/blog/launch", name: "/blog/launch", visitors: 409, usual: 0, text: "409 visitors came to /blog/launch first, usually none." }, { kind: "country", value: "US", name: "United States", visitors: 409, usual: 0, text: "409 visitors came from the United States, usually none." },
      ],
    });
    expect(day.visitors).toBe((await webOverview(site, resolveRange({ from: "2026-12-15", to: "2026-12-15" }, ZONE, new Date("2027-01-10T12:00:00Z")))).totals.visitors);
    // The days around it are as always, and the one a week later is too: one like it is no habit, and it does not raise what is usual.
    for (const other of ["2026-12-14", "2026-12-16", "2026-12-13"]) expect(await unusual(site, other), other).toMatchObject({ visitors: 15, usual: 15, way: null, text: null, because: [] });
  });
  it("counts the app, the short address and the tag of a service as one", async () => {
    await visits("2026-10-01", "2026-12-20", 5);
    for (const row of [{ host: "t.co" }, { host: "x.com" }, { source: "twitter", host: "t.co" }, { host: "com.twitter.android" }]) await visits("2026-12-15", "2026-12-15", 30, row);
    expect((await unusual(site, "2026-12-15")).because[0]).toMatchObject({ value: "x", name: "X", visitors: 120, usual: 0 });
  });
  it("can be one without visitors, or with far fewer", async () => {
    await visits("2026-10-01", "2026-12-14", 60, { host: "google.com" });
    await visits("2026-10-01", "2026-12-15", 8);
    expect(await unusual(site, "2026-12-15")).toMatchObject({ visitors: 8, usual: 68, way: "down", text: "google.com brought no visitors, usually 60." });
    expect(await unusual(site, "2026-12-16")).toMatchObject({ visitors: 0, usual: 68, way: "down", because: [], text: "Nobody came, usually 68 on a Wednesday. Check that the script is still on your pages." });
  });
  it("is told by its number when no source, page or country explains it", async () => {
    await visits("2026-10-01", "2026-12-20", 40);
    // Sixty more, one from each of sixty sites, pages and countries.
    for (let i = 0; i < 60; i++) await visits("2026-12-15", "2026-12-15", 1, { host: `site-${i}.example`, page: `/page-${i}`, country: `X${String.fromCharCode(65 + i % 26)}`, account: null });
    expect(await unusual(site, "2026-12-15")).toMatchObject({ visitors: 100, usual: 40, way: "up", because: [], text: "100 visitors came, usually 40 on a Tuesday." });
    // Nor does one that did not even double, when everything grew with it.
    await visits("2026-12-16", "2026-12-16", 30);
    expect(await unusual(site, "2026-12-16")).toMatchObject({ visitors: 70, usual: 40, way: "up", because: [], text: "70 visitors came, usually 40 on a Wednesday." });
  });
  it("is none on a small site, a young one, or one of another site", async () => {
    await visits("2026-10-01", "2026-12-14", 3);
    await visits("2026-12-15", "2026-12-15", 18, { host: "news.ycombinator.com" });
    expect(await unusual(site, "2026-12-15")).toMatchObject({ visitors: 18, usual: 3, way: null, text: null });
    const other = await makeSite("s2");
    await visits("2026-11-25", "2026-12-14", 3, { of: "s2" });
    await visits("2026-12-15", "2026-12-15", 400, { of: "s2", host: "news.ycombinator.com" });
    expect(await unusual(other, "2026-12-15")).toMatchObject({ visitors: 400, usual: null, weeks: 2, way: null, text: null });
    expect(await unusual(site, "2026-12-15")).toMatchObject({ visitors: 18 });
    expect(await unusual(await makeSite("s3"), "2026-12-15")).toMatchObject({ visitors: 0, usual: null, weeks: 0, way: null, text: null });
  });
  it("is held against the days on which somebody counted", async () => {
    await visits("2026-10-01", "2026-12-20", 50);
    // The script was missing for ten days, and two Tuesdays are among them. A site where nobody comes on a Tuesday is another matter.
    await sql("delete from frondsight.sessions where started_at >= '2026-11-30' and started_at < '2026-12-10'");
    expect(await unusual(site, "2026-12-15")).toMatchObject({ visitors: 50, usual: 50, weeks: 6, way: null });
  });
  it("goes on until midnight, and is held against as much of the days before", async () => {
    await visits("2026-10-01", "2026-12-14", 30, { hour: 8 });
    await visits("2026-10-01", "2026-12-14", 300, { hour: 20 });
    await visits("2026-12-15", "2026-12-15", 30, { hour: 8 });
    const nine = new Date("2026-12-15T08:00:00Z");
    expect(await unusual(site, "2026-12-15", nine)).toMatchObject({ running: true, visitors: 30, usual: 30, way: null });
    await visits("2026-12-15", "2026-12-15", 90, { hour: 8, host: "bsky.app" });
    forgetKept("s1");
    expect(await unusual(site, "2026-12-15", nine)).toMatchObject({ running: true, visitors: 120, usual: 30, way: "up", text: "Bluesky brought 90 visitors, usually none by this time." });
    // In the evening of the same day, when nobody came any more.
    forgetKept("s1");
    expect(await unusual(site, "2026-12-15", new Date("2026-12-15T22:00:00Z"))).toMatchObject({ visitors: 120, usual: 330, way: "down", text: "30 visitors came directly, usually 330 by this time." });
    expect(await unusual(site, "2026-12-16", nine)).toMatchObject({ running: false, visitors: 0, usual: null, text: null });
  });
  it("has 25 hours in October and 23 in March", async () => {
    const at = (time: string, n: number) => sql("insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at) select gen_random_uuid(), 's1', gen_random_uuid()::text, $1, $1 from generate_series(1, $2::int)", [time, n]);
    // Stockholm: 25 October begins at 22:00 and ends at 23:00 UTC, 29 March begins at 23:00 and ends at 22:00.
    for (const [time, n] of [["2026-10-24T21:59:59Z", 1], ["2026-10-24T22:00:00Z", 2], ["2026-10-25T22:59:59Z", 4], ["2026-10-25T23:00:00Z", 8], ["2026-03-28T22:59:59Z", 1], ["2026-03-28T23:00:00Z", 2], ["2026-03-29T21:59:59Z", 4], ["2026-03-29T22:00:00Z", 8]] as const) await at(time, n);
    expect((await unusual(site, "2026-10-25")).visitors).toBe(6);
    expect((await unusual(site, "2026-03-29")).visitors).toBe(6);
  });
  it("leaves out who is left out everywhere, and counts somebody who signed in once", async () => {
    await insert("accounts", { id: "team", site_id: "s1", excluded: true });
    await visits("2026-10-01", "2026-12-20", 30);
    await visits("2026-12-15", "2026-12-15", 500, { account: "team" });
    await visits("2026-12-15", "2026-12-15", 500, { user: "u1" });
    expect(await unusual(site, "2026-12-15")).toMatchObject({ visitors: 31, way: null });
  });
  it("needs a date", async () => {
    for (const wrong of ["2026-02-30", "yesterday", "", "2026-12-15T00:00", "2026-1-5"]) await expect(unusual(site, wrong), wrong).rejects.toThrow(/such as 2026-12-24/);
  });
});

describe("the unusual days of a chart", () => {
  const range = (from: string, to: string, per = "day", now = "2027-01-10T12:00:00Z") => resolveRange({ from, to, per }, ZONE, new Date(now)), later = new Date("2027-01-10T12:00:00Z");
  it("are the ones that are unusual by themselves, each with the source that made it so", async () => {
    await visits("2026-10-01", "2026-12-31", 30);
    await visits("2026-12-08", "2026-12-08", 412, { host: "news.ycombinator.com" });
    await sql("delete from frondsight.sessions where site_id = 's1' and (started_at at time zone $1)::date = '2026-12-20'", [ZONE]);
    const found = await unusualDays(site, range("2026-12-01", "2026-12-31"), later);
    expect(found).toEqual([
      { point: 7, day: "2026-12-08", text: "Hacker News brought 412 visitors, usually none." },
      { point: 19, day: "2026-12-20", text: "Nobody came, usually 30 on a Sunday. Check that the script is still on your pages." },
    ]);
    for (let day = 1; day <= 31; day++) { const at = `2026-12-${String(day).padStart(2, "0")}`; expect((await unusual(site, at, later)).text, at).toBe(found.find(one => one.day === at)?.text ?? null); }
    expect(ordinary(await unusual(site, "2026-12-09", later))).toBe("A day like others: 30 visitors, usually 30 on a Wednesday.");
    expect(ordinary(await unusual(site, "2026-12-08", later))).toBeNull(); expect(ordinary(await unusual(site, "2026-10-02", later))).toBeNull();
  });
  it("are looked for by days, up to a quarter of a year, and not on days to come", async () => {
    await visits("2026-10-01", "2026-12-15", 30); await visits("2026-12-08", "2026-12-08", 400);
    for (const [from, to, per] of [["2026-12-01", "2026-12-31", "week"], ["2026-12-08", "2026-12-08", "hour"], ["2026-01-01", "2026-12-31", "day"]]) expect(await unusualDays(site, range(from, to, per), later), per).toEqual([]);
    const now = new Date("2026-12-15T22:00:00Z");
    expect((await unusualDays(site, range("2026-12-01", "2026-12-31", "day", now.toISOString()), now)).map(({ day }) => day)).toEqual(["2026-12-08"]);
  });
  it("do not name a source whose visits were taken out", async () => {
    await visits("2026-10-01", "2026-12-15", 30); await visits("2026-12-08", "2026-12-08", 400, { host: "spam.example.net" });
    const ask = () => unusualDays(site, range("2026-12-01", "2026-12-15"), later);
    expect((await ask())[0].text).toContain("spam.example.net");
    // Another process does it, so what this one remembers is not forgotten here.
    await sql("delete from frondsight.sessions where site_id = 's1' and referrer_host is not null"); await sql(`update frondsight.sites set removing = '{"id":"r","at":"2026-12-16T10:00:00Z","done":400,"over":"2026-12-16T10:01:00Z"}' where id = 's1'`);
    expect(await ask()).toEqual([]);
  });
});

describe("marks under a chart", () => {
  const bare = (found: Awaited<ReturnType<typeof marks>>) => found.map(({ lines, ...mark }) => mark);
  const range = (from: string, to: string, per: string, now?: string) => resolveRange({ from, to, per }, ZONE, now ? new Date(now) : new Date("2027-01-10T12:00:00Z"));
  const note = (input: Parameters<typeof addNote>[1]) => addNote(site, input, key);
  it("stand at the day, the week or the month, together when there are many", async () => {
    await note({ text: "Version 2", kind: "release", at: "2026-12-14T22:59:00Z" });
    for (let i = 0; i < 3; i++) await note({ text: `Commit ${i}`, kind: "commit", at: `2026-12-15T0${i}:00:00Z` });
    await note({ text: "Price up", day: "2026-12-15" });
    await note({ link: "https://x.com/i/status/463440424141459456", at: "2026-12-17T10:00:00Z" });
    await note({ text: "The first of January", day: "2027-01-01" });
    expect(await marks(site, range("2026-12-01", "2026-12-31", "day"), member)).toEqual([
      { point: 13, at: "2026-12-14T00:00", kind: "release", count: 1, kinds: { release: 1 }, lines: ["Version 2"], title: "Version 2", from: "2026-12-14", to: "2026-12-14" },
      { point: 14, at: "2026-12-15T00:00", kind: "note", count: 4, kinds: { commit: 3, note: 1 }, lines: ["Price up", "Commit 0", "Commit 1"], title: "1 note, 3 commits", from: "2026-12-15", to: "2026-12-15" },
      { point: 16, at: "2026-12-17T00:00", kind: "mention", count: 1, kinds: { mention: 1 }, lines: ["Post on X"], title: "Post on X", from: "2026-12-17", to: "2026-12-17" },
    ]);
    expect(bare(await marks(site, range("2026-12-15", "2027-01-31", "week"), member))).toEqual([
      // The chart begins on Monday the 14th, but the period does not, so the release of that day is not in it.
      { point: 0, at: "2026-12-14T00:00", kind: "note", count: 5, kinds: { commit: 3, note: 1, mention: 1 }, title: "1 note, 3 commits, 1 mention", from: "2026-12-15", to: "2026-12-20" },
      { point: 2, at: "2026-12-28T00:00", kind: "note", count: 1, kinds: { note: 1 }, title: "The first of January", from: "2026-12-28", to: "2027-01-03" },
    ]);
    const months = await marks(site, range("2026-11-01", "2027-01-31", "month"), member);
    expect(months.map(({ at, count, from, to }) => ({ at, count, from, to }))).toEqual([{ at: "2026-12-01T00:00", count: 6, from: "2026-12-01", to: "2026-12-31" }, { at: "2027-01-01T00:00", count: 1, from: "2027-01-01", to: "2027-01-10" }]);
    expect(bare(await marks(site, range("2026-11-01", "2026-11-30", "day"), member))).toEqual([]);
  });
  it("stand at the hour, also in a night with an hour twice", async () => {
    await note({ text: "Before the hour comes again", at: "2026-10-25T00:30:00Z" });
    await note({ text: "In the second one", at: "2026-10-25T01:30:00Z" });
    await note({ text: "All day", day: "2026-10-25" });
    const chart = range("2026-10-25", "2026-10-25", "hour"), found = await marks(site, chart, member), slots = slotsOf(chart, ZONE);
    expect(slots).toHaveLength(25);
    expect(found.map(({ point, at, title }) => [point, at, title])).toEqual([[0, "2026-10-25T00:00", "All day"], [2, "2026-10-25T02:00", "Before the hour comes again"], [3, "2026-10-25T02:00", "In the second one"]]);
    for (const { point, at } of found) expect(slots[point].at).toBe(at);
    await note({ text: "In the night of March", day: "2026-03-29", time: "03:10" });
    expect(await marks(site, range("2026-03-29", "2026-03-29", "hour"), member)).toMatchObject([{ at: "2026-03-29T03:00", title: "In the night of March" }]);
  });
  it("show what is about a whole day at its first hour in sight, and nothing that has yet to come", async () => {
    const now = new Date("2026-12-23T09:20:00Z"), day = resolveRange({ range: "24h" }, ZONE, now);
    for (const [text, date] of [["Two days ago", "2026-12-21"], ["Yesterday", "2026-12-22"], ["Today", "2026-12-23"], ["Tomorrow", "2026-12-24"]]) await note({ text, day: date });
    await note({ text: "In an hour", at: "2026-12-23T10:20:00Z" });
    await note({ text: "Just now", at: "2026-12-23T09:19:59Z" });
    await note({ text: "An hour before the chart begins", at: "2026-12-22T08:59:59Z" });
    expect((await marks(site, day, member)).map(({ at, title }) => [at, title])).toEqual([["2026-12-22T11:00", "Yesterday"], ["2026-12-23T00:00", "Today"], ["2026-12-23T10:00", "Just now"]]);
  });
  it("leave out what is hidden or deleted, and show a stranger only what somebody here wrote", async () => {
    const day = "2026-12-15", one = async (text: string, more: object = {}) => (await note({ text, day, ...more })).note!.id;
    await hideNote(site, await one("Hidden"));
    await deleteNote(site, await one("Deleted", { key: "k" }));
    await saveFound(site, null, [{ kind: "mention", at: new Date("2026-12-15T10:00:00Z"), text: "A headline of somebody", link: "https://news.example.org/a" }, { kind: "source", at: new Date("2026-12-15T10:00:00Z"), text: "First visitors from news.example.org", link: null }, { kind: "commit", at: new Date("2026-12-15T10:00:00Z"), text: "A commit", link: "https://github.com/acme/app/commit/1" }]);
    const chart = range("2026-12-01", "2026-12-31", "day");
    expect(await marks(site, chart, shareView(["money"]))).toEqual([]);
    expect(await marks(site, chart, keyView(["read"]))).toMatchObject([{ count: 3, kind: "mention", title: "1 commit, 1 mention, 1 new site" }]);
    await one("Version 2", { kind: "release" });
    expect(await marks(site, chart, shareView([]))).toMatchObject([{ count: 1, title: "Version 2" }]);
    expect(await marks(await makeSite("s2"), chart, member)).toEqual([]);
  });
  it("are quick with five thousand notes, three hundred of them on one day", async () => {
    await sql(`insert into frondsight.notes (site_id, at, body, made_by, kind) select 's1', timestamptz '2026-12-15 10:00Z' - (case when n <= 300 then n else n * 90 end) * interval '1 minute', 'Note ' || n, 'source', case when n % 3 = 0 then 'commit' else 'mention' end from generate_series(1, 5000) n`);
    const began = performance.now(), found = await marks(site, resolveRange({ range: "12m", per: "day" }, ZONE, new Date("2026-12-23T12:00:00Z")), member);
    // A third of a second on a busy machine. The room is for one that does ten things at once.
    expect(performance.now() - began).toBeLessThan(6_000);
    expect(found.at(-1)).toMatchObject({ at: "2026-12-15T00:00", count: 300, title: "100 commits, 200 mentions" });
    expect(found.reduce((sum, mark) => sum + mark.count, 0)).toBe(5_000);
  });
});

describe("what a note brought", () => {
  const post = "https://x.com/i/status/463440424141459456", at = "2026-12-15T10:00:00.000Z", note: Pick<Note, "kind" | "link" | "word" | "day" | "at" | "linkId"> = { kind: "mention", link: post, word: null, day: "2026-12-15", at, linkId: null };
  const later = new Date("2026-12-20T10:00:00Z"), hour = (n: number) => new Date(Date.parse(at) + n * 3_600_000);
  /** Somebody who came first from a place, signed up a little later, and paid after that. */
  async function buyer(id: string, came: Date, from: Record<string, unknown>, signed: Date, paid?: [Date, number]) {
    await insert("sessions", { id: crypto.randomUUID(), site_id: "s1", visitor_id: `v-${id}`, account_id: id, started_at: came, last_at: came, channel: "Organic social", ...from });
    await insert("accounts", { id, site_id: "s1", created_at: signed, first_seen_at: signed });
    if (paid) await insert("events", { site_id: "s1", ts: paid[0], name: "payment", source: "server", account_id: id, revenue: paid[1], currency: "SEK" });
  }
  beforeEach(async () => {
    const visit = (hours: number, row: Record<string, unknown>, n = 1) => sql("insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, channel, referrer_host, utm_source) select gen_random_uuid(), 's1', gen_random_uuid()::text, $1, $1, $2, $3, $4 from generate_series(1, $5::int)", [hour(hours), row.channel ?? "Organic social", row.host ?? null, row.source ?? null, n]);
    await visit(1, { host: "t.co" }, 5); await visit(47, { source: "twitter" }, 2); await visit(48, { host: "t.co" }, 100); await visit(-1, { host: "x.com" }, 3); await visit(-49, { host: "t.co" }, 100);
    await visit(2, { host: "example.com", source: "xbox" }, 7); await visit(2, { channel: "Direct" }, 11); await visit(-2, { channel: "Direct" }, 4);
    await buyer("a", hour(3), { referrer_host: "t.co" }, hour(4), [hour(5), 100]);
    await buyer("b", hour(-3), { referrer_host: "t.co" }, hour(-2), [hour(-1), 40]);
    await buyer("c", hour(3), { referrer_host: "google.com", channel: "Organic search" }, hour(4), [hour(5), 1_000]);
  });
  it("is an estimate from its service in the 48 hours after it, beside the 48 hours before", async () => {
    expect(await brought(site, note, member, later)).toEqual({
      of: "service", name: "X", estimate: true, hours: 48, running: false, from: at,
      after: { visitors: 8, direct: 11, leads: 0, signups: 1, customers: 1, revenue: 100 }, before: { visitors: 4, direct: 4, leads: 0, signups: 1, customers: 1, revenue: 40 },
    });
    expect((await brought(site, note, keyView(["read"]), later))!.after).toMatchObject({ signups: 1, revenue: null });
  });
  it("is the whole site for what is no post", async () => {
    const release = { ...note, kind: "release" as const, link: "https://github.com/acme/app/releases/tag/v2" };
    expect(await brought(site, release, member, later)).toMatchObject({ of: "site", name: null, estimate: false, after: { visitors: 27, signups: 2, customers: 2, revenue: 1_100 }, before: { visitors: 8, signups: 1, revenue: 40 } });
    // One about a whole day begins at midnight, in Stockholm at 23:00 UTC.
    expect(await brought(site, { ...release, at: null }, member, later)).toMatchObject({ from: "2026-12-14T23:00:00.000Z", hours: 48 });
  });
  it("is exact with a tagged link of its own", async () => {
    const link = await insert("links", { site_id: "s1", name: "The launch", url: "https://example.com/?utm_source=x&utm_campaign=launch", utm_source: "x", utm_campaign: "launch" });
    await buyer("d", hour(6), { utm_source: "x", utm_campaign: "launch" }, hour(7), [hour(8), 500]);
    expect(await brought(site, { ...note, linkId: link.id }, member, later)).toMatchObject({ of: "link", name: "The launch", estimate: false, after: { visitors: 1, signups: 1, customers: 1, revenue: 500 }, before: { visitors: 0, signups: 0, customers: 0, revenue: 0 } });
  });
  it("is held against as many hours while it goes on, and is nothing before it begins", async () => {
    expect(await brought(site, note, member, hour(2.5))).toMatchObject({ hours: 3, running: true, after: { visitors: 5 }, before: { visitors: 3 } });
    expect(await brought(site, note, member, hour(-1))).toBeNull();
    expect(await brought(site, { ...note, kind: "source", link: null, word: "t.co" }, member, later)).toMatchObject({ of: "service", name: "X", after: { visitors: 8 } });
  });
  it("asks the database for the same visits as `isFrom`", async () => {
    const hosts = ["t.co", "x.com", "mobile.x.com", "netflix.com", "ax.com", "x.com.example.org", "", null], sources = ["x", "twitter", "x.com", "xbox", "t.co", null];
    await sql("delete from frondsight.sessions");
    for (const host of hosts) for (const source of sources) await insert("sessions", { id: crypto.randomUUID(), site_id: "s1", visitor_id: `${host}|${source}`, started_at: hour(1), last_at: hour(1), referrer_host: host, utm_source: source });
    expect((await brought(site, note, member, later))!.after.visitors).toBe(hosts.flatMap(host => sources.filter(source => isFrom(SERVICES.x, host, source))).length);
  });
  it("can be told from all others for the next post", async () => {
    const now = new Date("2026-12-23T23:30:00Z"), next = await nextLink(site, "x", undefined, now);
    expect(next).toEqual({ name: "X, 24 Dec 2026", url: "https://example.com/?utm_source=x&utm_medium=social&utm_campaign=x-2026-12-24", tags: { utm_source: "x", utm_medium: "social", utm_campaign: "x-2026-12-24" } });
    await insert("links", { site_id: "s1", name: next.name, url: next.url, ...next.tags });
    expect(await nextLink(site, "x", "example.com/pricing?plan=a", now)).toMatchObject({ name: "X, 24 Dec 2026 (2)", url: "https://example.com/pricing?plan=a&utm_source=x&utm_medium=social&utm_campaign=x-2026-12-24-2" });
    expect((await nextLink(site, "reddit", undefined, now)).tags).toMatchObject({ utm_source: "reddit", utm_campaign: "reddit-2026-12-24" });
    await expect(nextLink(await makeSite("s2"), "x")).rejects.toThrow(/which page/);
  });
});

it("a day with fifty new visitors an hour for a year is looked at in good time", async () => {
  await sql(`insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, referrer_host, entry_path, country)
    select gen_random_uuid(), 's1', gen_random_uuid()::text, t, t, (array['google.com', 't.co', null])[1 + n % 3], '/page-' || n % 500, (array['SE', 'US', 'DE'])[1 + n % 3] from generate_series(1, 100000) n, lateral (select timestamptz '2026-12-16' - n * interval '1 minute' as t) x`);
  const began = performance.now(), day = await unusual(site, "2026-12-15");
  expect(day.visitors).toBeGreaterThan(1_300);
  expect(performance.now() - began).toBeLessThan(5_000);
  expect((await listNotes(site, {}, member)).notes).toEqual([]);
}, 60_000);
