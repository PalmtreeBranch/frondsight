import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { hostedOn, insert, keyTo, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { countEvents, countVisits, deleteEvents, removeVisits, stopRemoving, switchShield } from "../app/actions/exclusions.ts";
import { POST } from "../app/api/v1/changes/[name]/route.ts";
import { siteById } from "../lib/core/sites.ts";
import { changeLeftOut } from "../lib/ingest/left-out.ts";
import { clockText, howMany, periodOf, removalOf, removeSome, startRemoval, stopRemoval, wantEvents, wantVisits, type Want } from "../lib/ingest/remove.ts";
import { changeByName, runChange } from "../lib/reports/changes.ts";
import { reportByName } from "../lib/reports/registry.ts";

afterAll(stop);
beforeEach(async () => { await reset(); await makeSite("s1", { timezone: "Europe/Stockholm" }); });
const signal = new AbortController().signal, AT = "2026-05-04T10:00:00Z", DAY = { from: "2026-05-04", to: "2026-05-04" }, id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** So many visits from a place, each with one page view. */
const visits = async (from: number, n: number, over = "'spam.example'", at = AT) => {
  await sql(`insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, pageviews, custom_events, entry_path, exit_path, channel, referrer_host, country, hostname)
    select ('00000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, 's1', 'v' || i, $1::timestamptz + i * interval '1 millisecond', $1::timestamptz + i * interval '1 millisecond', 1, 0, '/', '/', 'Referral', ${over}, 'US', 'example.com' from generate_series($2::int, $3::int) i`, [at, from, from + n - 1]);
  await sql("insert into frondsight.events (site_id, ts, name, source, visitor_id, session_id, path) select site_id, started_at, '$pageview', 'browser', visitor_id, id, '/' from frondsight.sessions s where not exists (select 1 from frondsight.events e where e.session_id = s.id)");
};
const event = (over: Record<string, unknown>) => insert("events", { site_id: "s1", ts: AT, name: "tested", source: "browser", ...over });
const many = async (table: string) => (await sql<{ n: number }>(`select count(*)::int as n from frondsight.${table}`))[0].n, site = async () => (await siteById("s1", true))!;
const spam = async (filters = { service: "spam.example" }) => wantVisits(await site(), { ...DAY, filters });
const all = async () => { while (await removeSome("s1", signal)); };

describe("removing visits", () => {
  it("takes the visits with what the page sent, and leaves payments, leads and what a server said", async () => {
    await visits(1, 3); await visits(10, 2, "'news.example'"); await insert("accounts", { site_id: "s1", id: "acme", first_seen_at: AT, last_seen_at: AT, referrer_host: "spam.example", channel: "Referral" });
    const here = { session_id: id(1), visitor_id: "v1" };
    await event({ ...here }); await event({ ...here, name: "invoice_paid", source: "stripe", account_id: "acme", revenue: 20 }); await event({ ...here, name: "exported", source: "server", account_id: "acme" });
    await insert("leads", { site_id: "s1", id: "l1", source: "browser", at: AT, kind: "Demo", kind_key: "demo", ...here }); await event({ ...here, name: "lead", dedupe_key: "l:l1" });
    const wanted = await spam(); expect((await howMany(await site(), wanted.want)).said).toBe("3 visits with 4 events");
    await startRemoval(await site(), wanted); await all();
    expect((await sql("select referrer_host from frondsight.sessions")).map(row => row.referrer_host)).toEqual(["news.example", "news.example"]);
    expect(await sql("select name, session_id, visitor_id from frondsight.events where name <> '$pageview' order by name")).toEqual(["exported", "invoice_paid", "lead"].map(name => ({ name, session_id: null, visitor_id: null })));
    expect(await sql("select session_id, visitor_id, referrer_host from frondsight.leads")).toEqual([{ session_id: null, visitor_id: null, referrer_host: "spam.example" }]); expect((await sql("select referrer_host from frondsight.accounts"))[0].referrer_host).toBe("spam.example");
    expect(await removalOf("s1")).toMatchObject({ of: 3, done: 3, over: expect.any(String), what: "Visits, 2026-05-04, source spam.example" }); expect(await removalOf("s1", new Date(Date.now() + 25 * 3_600_000))).toBeNull();
  });
  it("goes in steps, one removal at a time, and what is stopped goes no further", async () => {
    // So much came since Postgres last counted how much there is, as after a flood.
    for (const table of ["events", "sessions"]) await sql(`vacuum analyze frondsight.${table}`);
    await visits(1, 12_000); await startRemoval(await site(), await spam()); await expect(startRemoval(await site(), await spam())).rejects.toThrow("being removed already");
    expect(await removeSome("s1", signal, 0)).toBe(true); expect(await many("sessions")).toBe(12_000); await removeSome("s1", signal, 1); expect(await many("sessions")).toBe(7_000); expect(await removalOf("s1")).toMatchObject({ done: 5_000, of: 12_000 });
    await stopRemoval("s1"); expect(await removeSome("s1", signal)).toBe(false); expect(await many("sessions")).toBe(7_000); expect(await removalOf("s1")).toMatchObject({ done: 5_000, stopped: true });
    await startRemoval(await site(), await spam()); await Promise.all([all(), all()]); expect(await many("sessions")).toBe(0); expect(await many("events")).toBe(0); expect((await removalOf("s1"))!.done).toBe(7_000);
  });
  it("does not give the month back", async () => {
    const off = hostedOn();
    try {
      const workspace = await workspaceIn("active" as never); await sql("update frondsight.sites set workspace_id = $1", [workspace]); await visits(1, 2); await insert("usage", { workspace_id: workspace, month: "2026-05-01", events: 9 }).catch(() => {});
      const before = await sql("select * from frondsight.usage"); await startRemoval(await site(), await spam()); await all(); expect(await many("sessions")).toBe(0); expect(await sql("select * from frondsight.usage")).toEqual(before);
    } finally { off(); }
  });
  it("chooses by what a visit is, and by nothing about people", async () => {
    await visits(1, 2); await visits(5, 1, "null"); const count = async (over: object) => (await howMany(await site(), wantVisits(await site(), { ...DAY, filters: {}, ...over }).want)).n;
    await sql("update frondsight.sessions set last_at = last_at + interval '5 seconds' where visitor_id = 'v1'"); expect(await count({})).toBe(3); expect(await count({ short: true })).toBe(2); expect(await count({ filters: { service: "(none)" } })).toBe(1); expect(await count({ filters: { page: "/", country: "US" } })).toBe(3);
    await expect(count({ filters: { country: "SE" } })).rejects.toThrow("No visit fits"); await expect(count({ filters: { reached: "paid" } })).rejects.toThrow("chosen by what they are"); await expect(count({ from: "yesterday" })).rejects.toThrow("Say from when");
  });
  it("reads a time as the clock of the site shows it, also in the night when it changes", () => {
    const zone = { timezone: "Europe/Stockholm" }, now = new Date("2026-12-01T00:00:00Z"), at = (from: string, to: string) => { const range = periodOf(zone, from, to, now); return [range.from.toISOString(), range.to.toISOString()]; };
    expect(at("2026-05-04T12:00", "2026-05-04T13:30")).toEqual(["2026-05-04T10:00:00.000Z", "2026-05-04T11:30:00.000Z"]); expect(at("2026-10-25T01:30", "2026-10-25T04:00")).toEqual(["2026-10-24T23:30:00.000Z", "2026-10-25T03:00:00.000Z"]);
    expect(clockText(new Date("2026-05-04T10:00:00Z"), "Europe/Stockholm")).toBe("2026-05-04T12:00");
  });
});

describe("deleting an event", () => {
  const want = async (over: object = {}) => wantEvents(await site(), { ...DAY, name: "tested", ...over });
  it("takes it between two days, and the visit stays with one event less", async () => {
    await visits(1, 1); await event({ session_id: id(1), visitor_id: "v1" }); await event({ source: "server" }); await event({ ts: "2026-05-06T10:00:00Z" }); await event({ name: "other" }); await sql("update frondsight.sessions set custom_events = 1");
    expect((await howMany(await site(), (await want()).want)).said).toBe("2 events"); await startRemoval(await site(), await want()); await all();
    expect((await sql("select name from frondsight.events order by name")).map(row => row.name)).toEqual(["$pageview", "other", "tested"]); expect((await sql("select custom_events from frondsight.sessions"))[0].custom_events).toBe(0);
  });
  it("can be about one visitor alone", async () => { await event({ visitor_id: "pabcdefgh-12345678" }); await event({ visitor_id: "v2" }); await startRemoval(await site(), await want({ visitor: "abcdefgh-12345678" })); await all(); expect(await many("events")).toBe(1); });
  it.each([["lead", "on the page Leads"], ["$pageview", "together with their visits"], ["subscription_started", "where it was sent"], ["", "Say which"]])("is not for %s", async (name, says) => { await expect(want({ name })).rejects.toThrow(says); });
  it("is not for payments, nor for what would come back", async () => {
    await event({ source: "sync" }); await expect(howMany(await site(), (await want()).want)).rejects.toThrow("comes from your database"); await event({}); expect((await howMany(await site(), (await want()).want)).said).toBe("1 event. Those that come from your database stay");
    await event({ source: "server", revenue: 5 }); await expect(howMany(await site(), (await want()).want)).rejects.toThrow("Payments are corrected"); expect(((await want()).want as Want).kind).toBe("events");
  });
});

describe("who may", () => {
  let ann: Browser, eve: Browser, vic: Browser; const which = { ...DAY, service: "spam.example", country: "", page: "", host: "", short: false }, what = { ...DAY, name: "tested" };
  beforeEach(async () => { ann = await signedIn(await makeMember("ann@example.com")); eve = await signedIn(await makeMember("eve@example.com", "editor")); vic = await signedIn(await makeMember("vic@example.com", "viewer")); await visits(1, 2); await event({}); });
  it("an editor sees what would go, an admin removes it with the name, a viewer does neither", async () => {
    expect(await eve.run(() => countVisits("s1", which))).toEqual({ ok: true, said: "2 visits with 2 events" }); expect(await eve.run(() => countEvents("s1", what))).toEqual({ ok: true, said: "1 event" }); expect(await eve.run(() => countVisits("s1", { ...which, page: "https://example.com/", country: "united states", host: "https://example.com/x" }))).toMatchObject({ ok: true });
    const [{ name }] = await sql<{ name: string }>("select name from frondsight.sites"); for (const who of [eve, vic]) for (const act of [() => removeVisits("s1", which, name), () => deleteEvents("s1", what, "tested"), () => stopRemoving("s1")]) expect(await who.run(act)).toMatchObject({ ok: false });
    for (const act of [() => countVisits("s1", which), () => countEvents("s1", what), () => switchShield("s1", "off")]) expect(await vic.run(act)).toMatchObject({ ok: false });
    expect(await ann.run(() => removeVisits("s1", which, "wrong"))).toMatchObject({ ok: false, error: `Write "${name}" to confirm.` }); expect(await ann.run(() => removeVisits("s1", which, name))).toEqual({ ok: true }); expect(await ann.run(() => deleteEvents("s1", what, "tested"))).toMatchObject({ ok: false, error: expect.stringContaining("already") });
    expect(await eve.run(() => switchShield("s1", "on"))).toEqual({ ok: true }); expect(await eve.run(() => switchShield("s1", "sometimes"))).toMatchObject({ ok: false }); expect((await sql("select shield from frondsight.sites"))[0].shield).toBe("on");
  });
});

describe("for programs", () => {
  const change = async (name: string, body: Record<string, unknown>) => await runChange(changeByName(name)!, await site(), body, { kind: "key", id: "", name: "" }) as Record<string, unknown>;
  it("the lists change one entry at a time, and addresses are never given back", async () => {
    expect(await change("leave_out", { kind: "pages", add: ["/admin/*", "https://example.com/thanks/"] })).toEqual({ kind: "pages", holds: 2, entries: ["/admin/*", "/thanks"] }); expect(await change("leave_out", { kind: "pages", remove: ["/thanks/"], add: ["/x"], dry: true })).toMatchObject({ entries: ["/admin/*", "/x"] });
    expect(await change("leave_out", { kind: "addresses", add: ["203.0.113.7"] })).toEqual({ kind: "addresses", holds: 1, entries: null }); expect((await site()).left_out).toEqual({ paths: ["/admin/*", "/thanks"], addresses: ["203.0.113.7"] });
    await expect(change("leave_out", { kind: "pages", remove: ["/never"] })).rejects.toThrow("not on the list"); await expect(change("leave_out", { kind: "pages", add: "x" })).rejects.toThrow("list of texts"); await expect(change("leave_out", { kind: "toString", add: ["x"] })).rejects.toThrow("one of");
    await expect(changeLeftOut("s1", "paths", Array.from({ length: 199 }, (_, i) => `/p${i}`), [])).rejects.toThrow("200 entries");
    const told = JSON.stringify(await reportByName("list_exclusions")!.run(await site(), {})); expect(told).toContain('"addresses":1'); expect(told).not.toContain("203.0.113"); expect(JSON.parse(told)).toMatchObject({ pages: ["/admin/*", "/thanks"], spamProtection: { mode: "auto", on: false }, removal: null });
  });
  it("needs a key with the right for it, and one for sending has none of them", async () => {
    const key = await keyTo("s1", "send"), send = async (name: string, body: object) => { const answer = await POST(new Request(`http://localhost/api/v1/changes/${name}`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body) }), { params: Promise.resolve({ name }) }); return [answer.status, (await answer.json() as { error?: string }).error]; };
    await visits(1, 2); const asked = [["leave_out", { kind: "pages", add: ["/*"], dry: true }], ["remove_visits", { ...DAY, dry: true }], ["delete_events", { ...DAY, event: "tested", dry: true }]] as const;
    for (const [name, body] of asked) expect(await send(name, body), name).toEqual([403, expect.stringMatching(/^This key was not made for this\. Tick ".+" for it under Settings, API and assistants\.$/)]);
    await sql("update frondsight.api_keys set rights = '{send,remove}'"); expect(await send("remove_visits", asked[1][1])).toEqual([200, undefined]); expect((await send("leave_out", asked[0][1]))[0]).toBe(403);
    // Whoever may take a test out of the numbers may not end the whole site, and the other way round.
    const ends = ["delete_site", { confirm: (await site()).name, dry: true }] as const; expect((await send(...ends))[0]).toBe(403);
    await sql("update frondsight.api_keys set rights = '{delete}'"); expect(await send(...ends)).toEqual([200, undefined]); for (const [name, body] of asked) expect((await send(name, body))[0], name).toBe(403);
  });
  it("a removal is counted with dry, wants the name, and is followed in the report", async () => {
    await visits(1, 2); await event({}); const ask = { ...DAY, filters: { service: "spam.example" } }, { name } = await site();
    expect(await change("remove_visits", { ...ask, dry: true })).toMatchObject({ found: "2 visits with 2 events", removing: false }); await expect(change("remove_visits", ask)).rejects.toThrow("as confirm"); expect(await change("delete_events", { ...DAY, event: "tested", dry: true })).toMatchObject({ found: "1 event", removing: false });
    expect(await change("remove_visits", { ...ask, confirm: name })).toMatchObject({ found: "2 visits with 2 events", removing: true }); await all(); expect(await many("sessions")).toBe(0); expect(await reportByName("list_exclusions")!.run(await site(), {})).toMatchObject({ removal: { gone: 2, of: 2, over: expect.any(String) } });
    for (const name of ["remove_visits", "delete_events"]) expect(changeByName(name)).toMatchObject({ right: "remove", destroys: true });
  });
});
