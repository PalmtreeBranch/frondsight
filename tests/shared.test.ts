import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { at, from, makeSite, reset, sql, stop } from "./helpers.ts";
import { APP_RIGHTS, can, isRight, KEY_SETS, needs, OLD_KEYS, RIGHTS, ROLES, within, type Right, type Role } from "../lib/auth/roles.ts";
import { COLORS, IN_ORDER, isColor, paint } from "../lib/colors.ts";
import { fromProvider, isProvider, PROVIDERS } from "../lib/payments/names.ts";
import { forgetKept, kept } from "../lib/core/kept.ts";
import { recordBrowserHit } from "../lib/ingest/record.ts";
import { visitorsSql } from "../lib/query/people.ts";
import { keyView, memberView, shareView } from "../lib/share/view.ts";

afterAll(stop);
const rights = Object.keys(RIGHTS) as Right[];

describe("what a role may do", () => {
  it("grows from viewer to editor to admin, and an admin may do everything", () => {
    const [viewer, editor, admin] = (["viewer", "editor", "admin"] as Role[]).map(role => rights.filter(right => can(role, right)));
    expect(viewer).toEqual(["read", "visits", "money"]);
    expect(editor).toEqual(["read", "visits", "money", "notes", "manage", "share", "send", "bots", "spend"]);
    expect(admin).toEqual(rights);
  });
  it("is said by the lowest role that may do it", () => { expect(rights.map(needs)).toEqual(["viewer", "viewer", "viewer", "editor", "editor", "editor", "editor", "editor", "editor", "admin", "admin", "admin", "admin", "admin", "admin", "admin"]); });
  it("shrinks a key together with whoever made it", () => {
    expect(within(KEY_SETS.everything.rights, "admin")).toEqual(rights.filter(right => right !== "plan"));
    expect(within(KEY_SETS.server.rights, "editor")).toEqual(["send", "bots", "spend", "notes"]);
    expect(within(KEY_SETS.everything.rights, "viewer")).toEqual(["read", "visits", "money"]);
  });
  it("never lets a connected app send numbers out, let something in or destroy", () => {
    for (const right of ["share", "send", "bots", "export", "erase", "remove", "delete", "people", "keys", "plan"] as Right[]) expect(APP_RIGHTS, right).not.toContain(right);
  });
  it("has nothing that deletes in a ready set, but in the one that says so, and the bill in none", () => {
    for (const [name, set] of Object.entries(KEY_SETS)) { expect(set.rights.every(isRight), name).toBe(true); expect(set.rights, name).not.toContain("plan"); if (name !== "everything") for (const right of ["delete", "people", "keys", "export"] as Right[]) expect(set.rights, name).not.toContain(right); }
    expect(KEY_SETS.plugin.rights).not.toContain("erase");
    expect(OLD_KEYS).toEqual({ read: ["read", "visits", "money"], write: ["send", "bots", "spend", "notes", "erase"] });
  });
  it("is told in words that a page can show", () => { for (const { label, hint } of [...Object.values(RIGHTS), ...Object.values(ROLES), ...Object.values(KEY_SETS)]) { expect(label).toMatch(/^[A-Z][a-z ]+$/); expect(hint).toMatch(/^[A-Z].*\.$/); } });
});

it("knows who looks: only a member and a key that may read money see single accounts, and a link never does", () => {
  expect(memberView("viewer")).toEqual({ kind: "member", role: "viewer", money: true, visits: true, accounts: true, people: false }); expect(memberView("viewer", true)).toMatchObject({ people: true });
  expect(keyView(["read"])).toEqual({ kind: "key", role: null, money: false, visits: false, accounts: false });
  expect(keyView(["read", "money"])).toMatchObject({ money: true, visits: false, accounts: true });
  expect(keyView(["read", "visits"])).toMatchObject({ money: false, visits: true, accounts: false });
  expect(shareView(["map", "money", "visits", "accounts"])).toEqual({ kind: "share", role: null, money: true, visits: false, accounts: false });
});

describe("the names of providers", () => {
  it("are the ones that the tables take", async () => {
    const [{ events, subscriptions }] = await sql<{ events: string; subscriptions: string }>(`select (select pg_get_constraintdef(oid) from pg_constraint where conname = 'events_source_check') as events, (select pg_get_constraintdef(oid) from pg_constraint where conname = 'subscriptions_source_check') as subscriptions`);
    const names = (text: string) => [...text.matchAll(/'([a-z]+)'/g)].map(found => found[1]);
    expect(names(events)).toEqual(["browser", "server", "sync", ...Object.keys(PROVIDERS)]);
    expect(names(subscriptions)).toEqual(["server", "sync", ...Object.keys(PROVIDERS)]);
    expect([isProvider("stripe"), isProvider("server"), isProvider("constructor")]).toEqual([true, false, false]);
  });
  it("are written so that the index for payments is used", async () => {
    await sql("set enable_seqscan = off");
    const plan = (await sql(`explain select 1 from frondsight.events e where e.site_id = 'x' and ${fromProvider("e")} and e.props ->> 'payment' = 'y'`)).map(row => Object.values(row)[0]).join("\n");
    expect(plan).toContain("events_paid_payment");
  });
});

it("has the same eight colours in both themes, under the names that people choose from", () => {
  const css = readFileSync(new URL("../app/theme.css", import.meta.url), "utf8"), themes = [...css.matchAll(/--color-blue:.*$/gm)].map(([line]) => [...line.matchAll(/--color-([a-z]+): (#[0-9a-f]{6});/g)].map(found => found[1]));
  expect(themes).toEqual([Object.keys(COLORS), Object.keys(COLORS)]);
  expect([IN_ORDER.length, paint("teal"), isColor("teal"), isColor("mauve"), isColor("toString")]).toEqual([8, "var(--color-teal)", true, false, false]);
});

describe("an answer that is kept", () => {
  const late = <T,>(answer: T, ms = 20) => new Promise<T>(done => setTimeout(() => done(answer), ms));
  it("is worked out once for all who ask meanwhile and for some time after, and each gets their own copy", async () => {
    let times = 0;
    const work = () => late({ n: ++times, list: [1] }), ask = (what = "a", site = "k1", seconds = .15) => kept(site, what, seconds, work);
    const [one, two] = await Promise.all([ask(), ask()]);
    one.list.push(2);
    expect([one.n, two, (await ask()).n]).toEqual([1, { n: 1, list: [1] }, 1]);
    expect([(await ask("b")).n, (await ask("a", "k2")).n]).toEqual([2, 3]);
    await late(null, 200);
    expect((await ask()).n).toBe(4);
    expect([(await ask("now", "k1", 0)).n, (await ask("now", "k1", 0)).n]).toEqual([5, 6]);
    expect(await kept("k1", "nothing", 5, async () => undefined)).toBeNull();
  });
  it("tells an error to all who wait, and tries again for the next one", async () => {
    let times = 0;
    const work = async () => { await late(null); if (++times === 1) throw new Error("Broken."); return times; };
    const both = await Promise.allSettled([kept("k3", "a", 5, work), kept("k3", "a", 5, work)]);
    expect(both.map(item => item.status)).toEqual(["rejected", "rejected"]);
    expect(await kept("k3", "a", 5, work)).toBe(2);
  });
  it("is forgotten when the site changes, also while it is being worked out", async () => {
    let times = 0;
    const ask = () => kept("k4", "a", 5, () => late(++times)), room = () => (globalThis as any).__frondsightKept.size, taken = room();
    const before = ask();
    forgetKept("k4");
    expect([await ask(), await before, await ask()]).toEqual([2, 1, 2]);
    forgetKept("k4");
    expect(await ask()).toBe(3);
    await kept("k40", "a", 5, async () => "other");
    forgetKept("k4");
    expect(await kept("k40", "a", 5, async () => "again")).toBe("other");
    // An answer that came too late to be kept takes no room either, or a site that changes often would leave none for the others.
    forgetKept("k40"); expect(room()).toBe(taken);
  });
  it("makes room when all of them together are too large, and never keeps a very large one", async () => {
    const times = new Map<string, number>(), text = "x".repeat(15_000_000), ask = (what: string, size = text) => kept("k5", what, 60, async () => { times.set(what, (times.get(what) ?? 0) + 1); return size; });
    for (const what of ["1", "2", "3", "4", "5", "6", "7"]) await ask(what);
    await ask("7"); await ask("2"); await ask("1");
    expect(Object.fromEntries(times)).toEqual({ 1: 2, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1, 7: 1 });
    await ask("huge", "x".repeat(20_000_001)); await ask("huge", "x");
    expect(times.get("huge")).toBe(2);
    forgetKept("k5");
    expect((globalThis as any).__frondsightKept.size).toBeLessThan(1_000);
  });
});

it("counts a signed-in user once for all their days, and somebody who signs in later that day as one", async () => {
  await reset();
  const site = await makeSite(), count = async () => Number((await sql(`select ${visitorsSql("s")} as n from frondsight.sessions s`))[0].n);
  const visit = (vid: string, time: string) => recordBrowserHit(site, { n: "$pageview", u: "https://x.se/", vid }, from(), at(time));
  await visit("pa", "2026-12-01T08:00:00Z"); expect(await count()).toBe(1);
  // The same browser an hour later, now signed in.
  await visit("pa", "2026-12-01T10:00:00Z");
  await sql("update frondsight.sessions set user_id = 'u1' where started_at > '2026-12-01T09:00:00Z'");
  expect(await count()).toBe(1);
  for (const [vid, day] of [["pb", "02"], ["pc", "03"], ["pd", "04"]]) await visit(vid, `2026-12-${day}T10:00:00Z`);
  expect(await count()).toBe(4);
  await sql("update frondsight.sessions set user_id = 'u1' where started_at between '2026-12-02' and '2026-12-04'");
  expect(await count()).toBe(2);
  // Two people at one browser.
  await visit("pd", "2026-12-04T12:00:00Z"); await sql("update frondsight.sessions set user_id = case when started_at < '2026-12-04T11:00:00Z' then 'u2' else 'u3' end where started_at > '2026-12-04'");
  expect(await count()).toBe(3);
});
