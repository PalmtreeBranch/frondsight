import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Outside } from "../lib/core/outside.ts";
import { FakePolar } from "./fake-providers.ts";
import { hostedOn } from "./helpers.ts";

/*
 * What pages and routes have to share stands on `globalThis`, under a name. Two parts of the code that take the same name for
 * two things break each other, and only in the order in which somebody happens to load them.
 */
const holder = globalThis as Record<string, unknown>;

/** Names that several files use for one and the same thing. Every other name belongs to one file. */
const TOGETHER: Record<string, string[]> = {
  __frondsightOutside: ["lib/core/outside.ts", "lib/payments/ask.ts"],
  __frondsightPooler: ["lib/core/db.ts", "lib/core/indexes.ts"],
};
const files = (path: string): string[] => readdirSync(path, { withFileTypes: true }).flatMap(item => (item.isDirectory() ? files(join(path, item.name)) : /\.tsx?$/.test(item.name) ? [join(path, item.name)] : []));

it("gives every name to one file, or to files that mean the same by it", () => {
  const found: Record<string, string[]> = {};
  for (const path of [...["app", "components", "lib", "scripts"].flatMap(files), "instrumentation.ts", "proxy.ts"].sort())
    for (const name of new Set(readFileSync(path, "utf8").match(/__frondsight\w+/g))) (found[name] ??= []).push(path);
  expect(Object.keys(found).length).toBeGreaterThan(30);
  expect(Object.fromEntries(Object.entries(found).filter(([, paths]) => paths.length > 1))).toEqual(TOGETHER);
});

/** These lead to each other. What one of them works out while it loads must not need another that waits for it, and then it hangs on what somebody opens first. */
it("can begin with any part of what stores events and payments", async () => {
  const wrong: string[] = [];
  for (const path of ["lib/ingest", "lib/money", "lib/payments", "lib/stripe"].flatMap(files).filter(path => !path.endsWith(".d.ts"))) { vi.resetModules(); await import(/* @vite-ignore */ `../${path}`).catch((error: Error) => wrong.push(`${path}: ${error.message}`)); }
  expect(wrong).toEqual([]);
});

/** All that stood on `globalThis` before a try, so that one try leaves nothing to the next. */
let kept: Record<string, unknown>, off = () => {}, polar: FakePolar;
const names = () => Object.keys(holder).filter(name => name.startsWith("__frondsight"));
beforeEach(async () => {
  kept = Object.fromEntries(names().map(name => [name, holder[name]])); for (const name of names()) delete holder[name];
  vi.resetModules(); off = hostedOn(); polar = await new FakePolar().start() as FakePolar;
  holder.__frondsightOutside = { instead: url => polar.instead(url) ?? "http://127.0.0.1:9", wait: async () => {} } satisfies Outside;
});
afterEach(async () => { off(); await polar.stop(); for (const name of names()) delete holder[name]; Object.assign(holder, kept); });
afterAll(() => { vi.resetModules(); });

/** Asks a payment provider, as the page does on which somebody pastes a key, and as each message of a sale does. */
const ask = async () => {
  const { polar: provider } = await import("../lib/payments/polar.ts"), to = { key: polar.key, secret: null, settings: {}, test: false };
  for (let place: string | null = null, found = 0; ;) {
    const said = await provider.list(to, place, { now: new Date("2026-12-23T12:00:00Z") });
    found += said.told.payments.length; place = said.place;
    if (said.done) return found;
  }
};
/** Takes something with a key, as each event of a server does. */
const take = async () => { const { inLine } = await import("../lib/ingest/lines.ts"); return (await inLine("short", { workspace_id: "w1" }, async () => new Response("taken"))).text(); };

it("asks a payment provider after something came with a key", async () => {
  expect(await take()).toBe("taken");
  expect(await ask()).toBeGreaterThan(0);
  expect(await take()).toBe("taken");
});
it("takes something with a key after a payment provider was asked", async () => {
  expect(await ask()).toBeGreaterThan(0);
  expect(await take()).toBe("taken");
  expect(await ask()).toBeGreaterThan(0);
});
