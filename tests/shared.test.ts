import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { sql, stop } from "./helpers.ts";
import { APP_RIGHTS, can, isRight, KEY_SETS, needs, OLD_KEYS, RIGHTS, ROLES, within, type Right, type Role } from "../lib/auth/roles.ts";
import { COLORS, IN_ORDER, isColor, paint } from "../lib/colors.ts";
import { fromProvider, isProvider, PROVIDERS } from "../lib/payments/names.ts";
import { keyView, memberView, shareView } from "../lib/share/view.ts";

afterAll(stop);
const rights = Object.keys(RIGHTS) as Right[];

describe("what a role may do", () => {
  it("grows from viewer to editor to admin, and an admin may do everything", () => {
    const [viewer, editor, admin] = (["viewer", "editor", "admin"] as Role[]).map(role => rights.filter(right => can(role, right)));
    expect(viewer).toEqual(["read", "money"]);
    expect(editor).toEqual(["read", "money", "notes", "manage", "share", "send", "bots", "spend"]);
    expect(admin).toEqual(rights);
  });
  it("is said by the lowest role that may do it", () => { expect(rights.map(needs)).toEqual(["viewer", "viewer", "editor", "editor", "editor", "editor", "editor", "editor", "admin", "admin", "admin", "admin", "admin", "admin"]); });
  it("shrinks a key together with whoever made it", () => {
    expect(within(KEY_SETS.everything.rights, "admin")).toEqual(rights.filter(right => right !== "plan"));
    expect(within(KEY_SETS.server.rights, "editor")).toEqual(["send", "bots", "spend", "notes"]);
    expect(within(KEY_SETS.everything.rights, "viewer")).toEqual(["read", "money"]);
  });
  it("never lets a connected app send numbers out, let something in or destroy", () => {
    for (const right of ["share", "send", "bots", "export", "erase", "delete", "people", "keys", "plan"] as Right[]) expect(APP_RIGHTS, right).not.toContain(right);
  });
  it("has nothing that deletes in a ready set, but in the one that says so, and the bill in none", () => {
    for (const [name, set] of Object.entries(KEY_SETS)) { expect(set.rights.every(isRight), name).toBe(true); expect(set.rights, name).not.toContain("plan"); if (name !== "everything") for (const right of ["delete", "people", "keys", "export"] as Right[]) expect(set.rights, name).not.toContain(right); }
    expect(KEY_SETS.plugin.rights).not.toContain("erase");
    expect(OLD_KEYS).toEqual({ read: ["read", "money"], write: ["send", "spend", "erase"] });
  });
  it("is told in words that a page can show", () => { for (const { label, hint } of [...Object.values(RIGHTS), ...Object.values(ROLES), ...Object.values(KEY_SETS)]) { expect(label).toMatch(/^[A-Z][a-z ]+$/); expect(hint).toMatch(/^[A-Z].*\.$/); } });
});

it("knows who looks: only a member and a key that may read money see single accounts, and a link never does", () => {
  expect(memberView("viewer")).toEqual({ kind: "member", role: "viewer", money: true, accounts: true });
  expect(keyView(["read"])).toEqual({ kind: "key", role: null, money: false, accounts: false });
  expect(keyView(["read", "money"])).toMatchObject({ money: true, accounts: true });
  expect(shareView(["map", "money", "accounts"])).toEqual({ kind: "share", role: null, money: true, accounts: false });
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
