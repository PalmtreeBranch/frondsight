import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { from, hostedOn, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { signedIn } from "./signed-in.ts";
import { waysOf } from "../lib/alerts/where.ts";
import { demoChore } from "../lib/chores/demo.ts";
import { one } from "../lib/core/db.ts";
import { siteById } from "../lib/core/sites.ts";
import { whileWaited } from "../lib/core/waits.ts";
import { atWork, cutAt, dropDemo, isStale, letIn, makeDemo, type Ahead } from "../lib/demo/day.ts";
import { inGuestLine, forGuests } from "../lib/demo/guest.ts";
import { DEMO, demoOpen, isOpenDemo } from "../lib/demo/open.ts";
import { demo, madeUp } from "../scripts/demo.ts";

vi.mock("next/server", async original => ({ ...(await original<object>()), after: (work: unknown) => { void (typeof work === "function" ? work() : work); } }));

const MINUTE = 60_000, HOUR = 60 * MINUTE, now = new Date(), app = fileURLToPath(new URL("../app", import.meta.url)), signal = new AbortController().signal;
const below = (folder: string, name: RegExp) => readdirSync(`${app}/${folder}`, { recursive: true, encoding: "utf8" }).filter(file => name.test(file)).map(file => file.replace(/\/?[^/]+$/, "")).sort();
const load = async (file: string) => import(/* @vite-ignore */ `${app}/${file}`), page = async (path: string) => (await load(`[site]/${path ? `${path}/` : ""}page.tsx`)).default;
const count = async (table: string, where = "true") => (await one<{ n: number }>(`select count(*)::int as n from frondsight.${table} where site_id = 'demo' and ${where}`))!.n;
/** Nothing is remembered from one part to the next. */
const forget = () => { for (const name of ["__frondsightDemo", "__frondsightCrowd", "__frondsightKept"]) delete (globalThis as Record<string, unknown>)[name]; };

let off = () => {};
const service = (over: Record<string, string | undefined> = {}) => { off(); off = hostedOn({ DEMO: "on", ...over }); };
afterAll(async () => { off(); await stop(); });

describe("the numbers of the demo", () => {
  const made = madeUp(now, new Date(now.getTime() + 40 * HOUR));

  it("are the same each time they are made for the same moment", () => expect(JSON.stringify(madeUp(now, new Date(now.getTime() + 40 * HOUR)))).toBe(JSON.stringify(made)));

  it("end no visit before the last thing that somebody did in it", () => {
    const over = new Map(made.sessions.map(row => [row[0], new Date(row[6] as string)])), late = made.events.filter(row => row[5] && over.has(row[5]) && new Date(row[1] as string) > over.get(row[5])!);
    expect(over.size).toBeGreaterThan(1_000); expect(late.map(row => [row[2], row[1]])).toEqual([]);
  });

  it("are cut at a moment, and nothing is lost or there twice", () => {
    for (const hours of [0, 1, 9.5, 27]) {
      const at = new Date(now.getTime() + hours * HOUR), { there, ahead } = cutAt(made, at);
      for (const table of ["events", "leads", "accounts", "users", "crawls"] as const) expect(there[table].length + ahead[table].length, table).toBe(made[table].length);
      expect(there.events.every(row => new Date(row[1] as string) <= at)).toBe(true); expect(ahead.events.every(row => new Date(row[1] as string) > at)).toBe(true);
      expect(new Set(ahead.events.map(row => row[15])).size).toBe(ahead.events.length);
      // A visit is there once it has begun, and its rest comes later.
      const begun = made.sessions.filter(row => new Date(row[5] as string) <= at); expect(there.sessions.map(row => row[0])).toEqual(begun.map(row => row[0]));
      for (const row of there.sessions) expect(new Date(row[6] as string) <= at, String(row[0])).toBe(true);
      const pages = Map.groupBy(there.events.filter(row => row[2] === "$pageview"), row => row[5]); for (const row of there.sessions) expect(row[7], String(row[0])).toBe(pages.get(row[0])?.length ?? 0);
    }
  });

  it("have a few people at work at every minute, who are the same for everybody who looks", () => {
    for (const from of [0, 7, 100, 1000]) {
      const start = now.getTime() + from * MINUTE, one = atWork(made.regulars, start, start + 30 * MINUTE), again = atWork(made.regulars, start, start + 30 * MINUTE);
      expect(again).toEqual(one); expect(one.sessions.length).toBeGreaterThan(1); expect(one.sessions.length).toBeLessThan(16);
      // Two looks one after the other find together what one look finds.
      const half = start + 12 * MINUTE, parts = [atWork(made.regulars, start, half), atWork(made.regulars, half, start + 30 * MINUTE)].flatMap(part => part.events.map(row => row[15])).sort();
      expect(parts).toEqual(one.events.map(row => row[15]).sort());
    }
    expect(atWork([], now.getTime(), now.getTime() + HOUR)).toEqual({ events: [], sessions: [] });
  });

  it("are made anew once in every night", () => {
    const night = new Date("2026-12-24T02:36:00Z");
    expect(isStale(undefined, night)).toBe(true); expect(isStale(new Date("2026-12-24T02:35:59Z"), night)).toBe(true); expect(isStale(night, night)).toBe(false);
    expect(isStale(new Date("2026-12-23T09:00:00Z"), new Date("2026-12-24T02:35:00Z"))).toBe(false); expect(isStale(night, new Date("2026-12-25T02:35:59Z"))).toBe(false); expect(isStale(night, new Date("2026-12-25T02:36:00Z"))).toBe(true);
  });
});

describe("the open demo of a service", () => {
  let ahead: Ahead, home: string, /** Until when things have been let in. */ reached = 0;
  beforeAll(async () => {
    service(); await reset(); forget();
    ahead = (await demoChore.run(null, { state: {} as Ahead, now, signal }) as { state: Ahead }).state; home = (await siteById(DEMO, true))!.workspace_id;
  }, 120_000);

  it("stands in a workspace of its own, in which there is nobody", async () => {
    expect(await one("select w.name, (select count(*)::int from frondsight.workspace_members p where p.workspace_id = w.id) as people, (select count(*)::int from frondsight.billing b where b.workspace_id = w.id) as bills, w.trial_ends_at from frondsight.workspaces w where id = $1", [home])).toEqual({ name: "Demo", people: 0, bills: 0, trial_ends_at: null });
    expect((await siteById(DEMO))!.created_at.toISOString()).toBe(ahead.made); expect(await count("events")).toBeGreaterThan(50_000);
  });

  it("is left alone until the next night, and then keeps its address and its workspace", async () => {
    const run = (at: Date, state: Partial<Ahead>) => demoChore.run(null, { state: state as Ahead, now: at, signal });
    expect(await run(new Date(ahead.made), ahead)).toBeUndefined();
    // One whose rest of the day was lost would stand still, so it is made anew.
    const next = await run(now, { ...ahead, made: "2020-01-01T00:00:00.000Z" }) as { state: Ahead };
    expect(next.state.made).toBe(ahead.made); expect((await siteById(DEMO, true))!.workspace_id).toBe(home); expect((await sql("select 1 from frondsight.workspaces")).length).toBe(1);
  }, 120_000);

  it("lets in what has happened, once, however often and by however many it is asked", async () => {
    const from = Date.parse(ahead.made), until = (rows: unknown[][], at: number, column: number) => rows.filter(row => Date.parse(row[column] as string) <= at).length;
    // Nights are quiet, so how long it takes until enough has happened depends on the hour.
    let to = from + 5 * HOUR; while (to < from + 24 * HOUR && (until(ahead.events, to, 1) <= 20 || until(ahead.accounts, to, 3) < 1 || until(ahead.sessions, to, 6) <= 20)) to += HOUR;
    const before = await count("events"), visits = await count("sessions"), accounts = await count("accounts");
    const due = ahead.events.filter(row => Date.parse(row[1] as string) <= to).length, signups = ahead.accounts.filter(row => Date.parse(row[3] as string) <= to).length;
    expect(due).toBeGreaterThan(20); expect(signups).toBeGreaterThan(0);
    await Promise.all([letIn(ahead, from, to), letIn(ahead, from, to), letIn(ahead, from, to)]); await letIn(ahead, from, to);
    expect(await count("events", "dedupe_key !~ '^demo:w:' and dedupe_key like 'demo:%'")).toBe(due); expect(await count("events") - before - due).toBe(await count("events", "dedupe_key like 'demo:w:%'"));
    expect(await count("accounts") - accounts).toBe(signups); expect(await count("sessions")).toBeGreaterThan(visits);
    // What a visit says about itself is what its pages say, and it ends when the last of them has been read.
    expect(await sql(`select s.id from frondsight.sessions s join (select session_id, count(*) filter (where name = '$pageview')::int as n, min(ts) as first, max(ts) as last from frondsight.events where site_id = 'demo' and session_id is not null group by 1) e on e.session_id = s.id
      where s.site_id = 'demo' and s.last_at > $1 and (s.pageviews <> e.n or s.last_at < e.last or s.last_at > $2)`, [new Date(from), new Date(to)])).toEqual([]);
    const ends = new Map((await sql<{ id: string; last_at: Date }>("select id, last_at from frondsight.sessions where site_id = 'demo' and last_at > $1", [new Date(from - HOUR)])).map(row => [row.id, row.last_at.toISOString()])), over = ahead.sessions.filter(row => Date.parse(row[6] as string) <= to);
    expect(over.length).toBeGreaterThan(20); expect(over.filter(row => ends.get(row[0] as string) !== new Date(row[6] as string).toISOString()).map(row => row[0])).toEqual([]);
    expect(await count("events", "account_id is not null and not exists (select 1 from frondsight.accounts a where a.site_id = 'demo' and a.id = events.account_id)")).toBe(0);
    // Whoever was at work earlier has made place.
    reached = to + 3 * HOUR; await letIn(ahead, to, reached); expect(await count("events", `dedupe_key like 'demo:w:%' and ts < '${new Date(to + 2 * HOUR).toISOString()}'`)).toBe(0);
  });

  it("puts nothing of an old day into a new one", async () => {
    const n = await count("events"); await letIn({ ...ahead, made: "2020-01-01T00:00:00.000Z" }, 0, Date.parse(ahead.made) + 30 * HOUR); expect(await count("events")).toBe(n);
  });

  it("has alerts that seem to go to a channel, and really go nowhere", async () => {
    const site = (await siteById(DEMO, true))!; expect(await waysOf(site)).toEqual([{ place: "slack", kind: "slack", name: "Slack", on: true }]);
    const told = await sql<{ kind: string; n: number; late: number }>("select kind, count(*)::int as n, count(*) filter (where delivered_at is null or place <> 'slack' or at > $1 or at < $1::timestamptz - interval '30 days')::int as late from frondsight.sent where site_id = 'demo' and key like '%:past:%' group by 1 order by 1", [now]);
    expect(told.map(row => row.kind)).toEqual(["payment", "quiet", "stuck"]); for (const { n, late } of told) { expect(n).toBeGreaterThan(3); expect(late).toBe(0); }
    // The payments of the day that goes on are on the list of what the alerts look at next.
    const paid = ahead.events.filter(row => row[13] !== null && Date.parse(row[1] as string) <= reached).length; expect((await sql("select 1 from frondsight.alert_queue where site_id = 'demo'")).length).toBeLessThanOrEqual(paid);
  });

  it("shows a stranger all of its reports, and every page and route is either for them or not", async () => {
    // The team of the made-up shop is left out of every report, and its visits have no page.
    const stranger = await signedIn(), account = (await one<{ id: string }>("select id from frondsight.accounts where site_id = 'demo' order by last_seen_at desc limit 1"))!.id, visit = (await one<{ id: string }>(`select id from frondsight.sessions s where site_id = 'demo' and not exists (select 1 from frondsight.accounts a where a.site_id = s.site_id and a.id = s.account_id and a.excluded) order by last_at desc limit 1`))!.id;
    const [funnel, rule] = [(await one<{ id: string }>("select id from frondsight.funnels where site_id = 'demo' limit 1"))!.id, (await one<{ id: string }>("select id from frondsight.alert_rules where site_id = 'demo' limit 1"))!.id];
    const CLOSED = ["alerts/[id]/edit", "alerts/new", "funnels/[id]/edit", "funnels/new", "import", "settings"], open: string[] = [];
    for (const path of below("[site]", /(^|\/)page\.tsx$/)) {
      const id = path.startsWith("funnels") ? funnel : path.startsWith("alerts") ? rule : path.startsWith("visits") ? visit : account, address = `/demo${path && `/${path}`}`.replace("[id]", id).replace("[name]", "signup_completed");
      if (!CLOSED.includes(path)) open.push(path);
      expect(forGuests(address), `Say in lib/demo/guest.ts whether guests of the demo see ${path || "the overview"}, and here.`).toBe(!CLOSED.includes(path));
      stranger.headers.set("x-path", address); const shown = await stranger.show(await page(path), { site: DEMO, id, name: "signup_completed" });
      if (CLOSED.includes(path)) { expect(shown, path).toBe(404); continue; }
      expect(shown, path).toContain("<h1"); expect(shown, path).not.toMatch(/data-dgst=|\$RX\(|busy right now/); expect(shown.replace(/<[^>]+>/g, " "), path).not.toMatch(/an admin|nowhere to go|undefined|NaN/i);
      // No link leads to a page that is not there for them.
      for (const [, link] of shown.matchAll(/href="(\/demo[^"#]*)/g)) expect(forGuests(link.replaceAll("&amp;", "&")), `${path} leads to ${link}`).toBe(true);
    }
    expect(open.length).toBeGreaterThan(16);
  }, 180_000);

  it("answers a stranger's questions about it, and does nothing for them", async () => {
    const stranger = await signedIn(), OPEN = ["breakdown?by=page", "export?report=sources", "leave", "live", "live?brief", "live?history", "notes", "props?event=call_answered", "segments", "timeline?account=x", "values?field=country"], SHUT = "This is a demo. Nothing can be changed in it.";
    const rows = async () => Object.fromEntries(await Promise.all(["events", "sessions", "notes", "segments", "funnels", "alert_rules", "sent", "api_keys"].map(async table => [table, await count(table)])));
    const before = await rows();
    for (const path of below("api/app/[site]", /(^|\/)route\.ts$/)) {
      const route = await load(`api/app/[site]/${path}/route.ts`), asked = OPEN.filter(one => one.split("?")[0] === path);
      for (const method of ["GET", "POST", "PUT"].filter(name => route[name])) for (const address of asked.length ? asked : [path]) {
        const answer = await stranger.ask(route[method], `/api/app/demo/${address}`, { site: DEMO, id: "1", n: "1" }, { method, ...(method === "GET" ? {} : { body: "{}", headers: { "content-type": "application/json" } }) });
        if (asked.length) expect([200, 204, 400, 404], `${method} ${address}`).toContain(answer.status);
        else { expect(answer.status, `Say in the route whether guests of the demo may ask ${method} ${path}, and here.`).toBe(403); expect([SHUT, "Only the page of the imports can send this."]).toContain((await answer.json()).error); }
      }
    }
    expect(await rows()).toEqual(before);
  }, 60_000);

  it("cannot be changed by anybody, signed in or not, nor from outside", async () => {
    const { deleteSite } = await import("../app/actions/site.ts"), { saveNote } = await import("../app/actions/notes.ts"), { POST } = await import("../app/api/e/route.ts"), workspace = await workspaceIn("active"), member = await makeMember("jo@example.com", "admin", workspace);
    const [notes, events] = [await count("notes"), await count("events")];
    for (const browser of [await signedIn(), await signedIn(member)]) {
      for (const change of [() => deleteSite(DEMO, "Demo"), () => saveNote(DEMO, null, { body: "Hello", day: "2026-12-24", kind: "note" } as any)]) { const said = await browser.run(change); if (typeof said === "object") expect(said.ok).toBe(false); else expect(String(said)).toMatch(/^404$|^\/(login|setup)/); }
    }
    for (let i = 0; i < 20; i++) { const answer = await POST(new Request("http://localhost:3000/api/e", { method: "POST", headers: { "x-forwarded-for": `192.0.2.${i}`, "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/143.0 Safari/537.36" }, body: JSON.stringify({ s: DEMO, n: "$pageview", u: "https://demo.example/pricing" }) })); expect(answer.status).toBe(202); }
    expect(await count("notes")).toBe(notes); expect(await count("events")).toBe(events); expect(await siteById(DEMO, true)).toBeTruthy();
  });

  it("shows somebody who is signed in the same as everybody, and leads them back", async () => {
    const member = await makeMember("kim@example.com", "admin", await workspaceIn("active")), browser = await signedIn(member), layout = (await import("../app/[site]/layout.tsx")).default;
    browser.headers.set("x-path", "/demo"); const shown = await browser.show(layout, { site: DEMO }); expect(shown).toContain("Back to your sites"); expect(shown).not.toContain("Start a free trial"); expect(shown).toContain("kim@example.com");
    const stranger = await signedIn(); stranger.headers.set("x-path", "/demo"); const other = await stranger.show(layout, { site: DEMO }); expect(other).toMatch(/Start a free trial|Create an account/); expect(other).toContain("Made-up numbers of a made-up company");
    // It never becomes the site that somebody left last.
    await browser.show(await page(""), { site: DEMO }); expect((await one<{ last: string | null }>("select prefs ->> 'last' as last from frondsight.members where email = 'kim@example.com'"))!.last).toBeNull();
  });

  it("makes the pages of guests one after the other, with a rest in between, so that customers do not wait for them", async () => {
    const pages = Array.from({ length: 3 }, () => new AbortController()), done: number[] = [], begun = pages.map((page, i) => inGuestLine(from("198.51.100.7"), page.signal).then(() => { done.push(i); })), wait = (ms: number) => new Promise(over => setTimeout(over, ms));
    await wait(120); expect(done).toEqual([0]);
    pages[0].abort(); await wait(40); expect(done).toEqual([0]); await wait(200); expect(done).toEqual([0, 1]);
    // Whoever goes away while they wait takes no place, and what cannot tell when it is made keeps nobody waiting.
    pages[2].abort(new Error("gone")); await expect(begun[2]).rejects.toThrow("gone"); pages[1].abort(); const nobody = from("198.51.100.7"); await inGuestLine(nobody, null); await inGuestLine(nobody, null); expect(done).toEqual([0, 1]);
  });

  it("gives each address its turn, so one that asks for many pages holds up only itself", async () => {
    const made: string[] = [], all: Promise<void>[] = [], ask = (ip: string, name: string) => { const page = new AbortController(); all.push(inGuestLine(from(ip), page.signal).then(() => { made.push(name); page.abort(); })); };
    for (const n of [1, 2, 3, 4]) ask("198.51.100.7", `greedy ${n}`);
    ask("203.0.113.9", "somebody else"); await Promise.all(all); expect(made.slice(0, 2)).toEqual(["greedy 1", "somebody else"]); expect(made).toHaveLength(5);
    // More than twenty at once from one address are too many, and the others still get their place.
    const held = new AbortController(); await inGuestLine(from("198.51.100.7"), held.signal);
    const crowd = Array.from({ length: 25 }, () => inGuestLine(from("198.51.100.7"), null).then(() => "made", () => "told to come back")), other = inGuestLine(from("203.0.113.9"), null).then(() => "made", () => "told to come back"); held.abort();
    const told = await Promise.all(crowd); expect(told.filter(answer => answer === "made")).toHaveLength(20); expect(told.filter(answer => answer !== "made")).toHaveLength(5); expect(await other).toBe("made");
  });

  it("turns away an address that asks without end", async () => {
    forget(); const stranger = await signedIn(), { GET } = await import("../app/api/app/[site]/live/route.ts"), answers: number[] = [];
    stranger.headers.set("x-forwarded-for", "198.51.100.50");
    for (let i = 0; i < 520; i++) answers.push((await stranger.ask(GET, "/api/app/demo/live?brief", { site: DEMO })).status);
    expect(answers.slice(0, 480).every(status => status === 200)).toBe(true); expect(answers.at(-1)).toBe(503);
    const other = await signedIn(); other.headers.set("x-forwarded-for", "198.51.100.7"); expect((await other.ask(GET, "/api/app/demo/live?brief", { site: DEMO })).status).toBe(200); forget();
  }, 60_000);

  it("asks the database once for what many want to see in the same half minute", async () => {
    forget(); vi.useFakeTimers({ toFake: ["Date"], now: Math.floor(Date.now() / 30_000) * 30_000 + 1_000 });
    try {
      const { pool } = await import("../lib/core/db.ts"), Overview = await page(""), asked = vi.spyOn(pool(), "query"), look = async () => { const guest = await signedIn(); guest.headers.set("x-path", "/demo"); guest.headers.set("x-forwarded-for", `203.0.113.${asked.mock.calls.length % 200}`); return whileWaited(signal, () => guest.show(Overview, { site: DEMO })); };
      const first = await look(), alone = asked.mock.calls.length; asked.mockClear();
      const others = await Promise.all(Array.from({ length: 10 }, look)); for (const other of others) expect(other.replace(/[a-z0-9]{8,}|_R_\w+_/gi, "").length).toBe(first.replace(/[a-z0-9]{8,}|_R_\w+_/gi, "").length);
      expect(asked.mock.calls.length / 10).toBeLessThan(alone / 2);
    } finally { vi.useRealTimers(); vi.restoreAllMocks(); }
  }, 60_000);

  it("goes when it is switched off, and nobody gets in", async () => {
    service({ DEMO: "off" }); expect(demoOpen()).toBe(false); expect(isOpenDemo(DEMO)).toBe(false);
    const stranger = await signedIn(); stranger.headers.set("x-path", "/demo"); expect(String(await stranger.show(await page(""), { site: DEMO }))).toMatch(/^\/login/);
    expect(await demoChore.run(null, { state: ahead, now, signal })).toEqual({ state: { made: null } }); expect(await siteById(DEMO, true)).toBeUndefined(); expect(await one("select 1 from frondsight.workspaces where id = $1", [home])).toBeUndefined();
    expect(await demoChore.run(null, { state: { made: null }, now, signal })).toBeUndefined();
    service(); forget(); stranger.headers.set("x-path", "/demo"); expect(await stranger.show(await page(""), { site: DEMO })).toBe(404);
  });
});

describe("a site with the name of the demo", () => {
  it("stays with the team that has it", async () => {
    service(); await reset(); forget(); const workspace = await workspaceIn("active"), member = await makeMember("jo@example.com", "admin", workspace); await makeSite(DEMO, { workspace_id: workspace });
    await expect(makeDemo(now)).rejects.toThrow("A team here has a site with the id demo"); await dropDemo(); expect((await siteById(DEMO, true))!.workspace_id).toBe(workspace);
    // Nobody else sees it, also while the setting says that there is a demo.
    const stranger = await signedIn(); stranger.headers.set("x-path", "/demo"); expect(await stranger.show(await page(""), { site: DEMO })).toBe(404);
    service({ DEMO: "off" }); const browser = await signedIn(member); browser.headers.set("x-path", "/demo"); expect(await browser.show(await page(""), { site: DEMO })).toContain("<h1");
  }, 60_000);

  it("is a site like any other on an install of one's own", async () => {
    off(); off = () => {}; process.env.DEMO = "on";
    try {
      await reset(); forget(); expect(demoOpen()).toBe(false); expect(await demoChore.run(null, { state: {} as Ahead, now, signal })).toEqual({ again: 1440 });
      const member = await makeMember("jo@example.com", "admin"); await demo(now); expect(await siteById(DEMO, true)).toBeTruthy();
      const stranger = await signedIn(); stranger.headers.set("x-path", "/demo"); expect(String(await stranger.show(await page(""), { site: DEMO }))).toMatch(/^\/login/);
      const browser = await signedIn(member); browser.headers.set("x-path", "/demo"); expect(await browser.show(await page(""), { site: DEMO })).toContain("<h1"); expect(await waysOf((await siteById(DEMO))!)).not.toContainEqual(expect.objectContaining({ place: "slack" }));
    } finally { delete process.env.DEMO; }
  }, 120_000);
});

