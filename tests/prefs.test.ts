import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { makeMember, reset, stop } from "./helpers.ts";
import { keepPref, prefsOf } from "../lib/auth/prefs.ts";

beforeEach(reset);
afterAll(stop);

describe("what somebody chose for themselves", () => {
  it("is kept by name, so two tabs do not undo each other, and nobody else has it", async () => {
    const ann = await makeMember("ann@example.com"), bob = await makeMember("bob@example.com", "viewer");
    expect(await prefsOf(ann.id)).toEqual({});
    expect(await Promise.all([keepPref(ann.id, "order", ["s2", "s1"]), keepPref(ann.id, "view:s1", { range: "7d" }), keepPref(ann.id, "last", "s1")])).toEqual([true, true, true]);
    await keepPref(ann.id, "last", "s2"); expect(await prefsOf(ann.id)).toEqual({ order: ["s2", "s1"], "view:s1": { range: "7d" }, last: "s2" });
    await keepPref(ann.id, "last", null); expect(await prefsOf(ann.id)).toEqual({ order: ["s2", "s1"], "view:s1": { range: "7d" } });
    expect(await prefsOf(bob.id)).toEqual({}); expect(await prefsOf("00000000-0000-4000-8000-000000000000")).toEqual({});
  });
  it("stays small, and what is too much changes nothing", async () => {
    const { id } = await makeMember(); await keepPref(id, "a", "å".repeat(4_000));
    expect(await keepPref(id, "b", "å".repeat(8_000))).toBe(false); expect(Object.keys(await prefsOf(id))).toEqual(["a"]);
    expect(await keepPref(id, "a", "short")).toBe(true); expect(await prefsOf(id)).toEqual({ a: "short" });
  });
});
