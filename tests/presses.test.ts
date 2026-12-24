import { act, createContext, createElement, startTransition, use, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What a press does to the address while the page for the one before is on its way. React runs for real here, in a window
 * that has an address and nothing to look at, and the router is one that waits until the test lets a page come.
 */
const Where = createContext(new URL("http://app/")), START = "/s1/sources?range=30d";
let go: (address: string) => void = () => {};
/** The pages that were asked for, in order. `come` lets one arrive. */
let pages: { address: string; come: () => Promise<void> }[] = [];
/** The pages that the server was told about, because nobody waits for them any more. */
let left: string[] = [];
const ROUTER = { push: (address: string) => go(address), replace: (address: string) => go(address) };
vi.mock("next/navigation", () => ({ useRouter: () => ROUTER, usePathname: () => useContext(Where).pathname, useSearchParams: () => useContext(Where).searchParams }));

function Router({ children }: { children: ReactNode }) {
  const [there, setThere] = useState<string | Promise<string>>(START), address = typeof there === "string" ? there : use(there), url = new URL(address, "http://app");
  // Like the router of Next: a page that another one has replaced does not show any more, whenever it comes.
  go = next => { let come!: () => void; const page = new Promise<string>(resolve => { come = () => resolve(next); }); pages.push({ address: next, come: () => act(async () => { come(); await page; }) }); startTransition(() => setThere(page)); };
  useLayoutEffect(() => { Object.assign(window.location, { pathname: url.pathname, search: url.search }); });
  return createElement(Where, { value: url }, children);
}

const { goesOn, usePart, useQuery } = await import("../components/app/use-query.ts");
let query: ReturnType<typeof useQuery>, root: Root;
const Control = () => { query = useQuery(); return null; }, List = ({ address }: { address: string }) => { usePart(true, address); return null; };
const lines = () => query.search.getAll("line").join("");
/** Another row is ticked, on top of what the page shows by now. `series` is for what is pressed again and again. */
const tick = (value: string, series = true) => act(async () => query.set({ line: [...query.search.getAll("line"), value] }, { series }));
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const show = (...more: ReactNode[]) => act(async () => root.render(createElement(Router, null, createElement(Control, { key: 1 }), createElement(Control, { key: 2 }), ...more)));

/** The module remembers when somebody last pressed something, so every test begins ten minutes later. */
let clock = Date.now();
beforeEach(async () => {
  vi.useFakeTimers({ now: (clock += 600_000) }); pages = []; left = [];
  const page = Object.assign(new EventTarget(), { nodeType: 9, defaultView: null as unknown }), box = Object.assign(new EventTarget(), { nodeType: 1, tagName: "DIV", nodeName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml", ownerDocument: page });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("window", Object.assign(new EventTarget(), { location: {}, event: undefined, HTMLIFrameElement: class {} })); vi.stubGlobal("document", page); page.defaultView = window;
  vi.stubGlobal("fetch", async (url: string, { body }: { body: string }) => { expect(url).toBe("/api/app/s1/leave"); left.push(JSON.parse(body).address); return new Response(null); });
  root = createRoot(box as unknown as HTMLElement); await show();
});
afterEach(async () => { await act(async () => { window.dispatchEvent(new Event("popstate")); root.unmount(); }); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("presses that follow each other", () => {
  it("are seen at once, and the server hears of them when they are over", async () => {
    await tick("a"); expect(lines()).toBe("a"); expect(query.pending).toBe(true); await tick("b"); expect(lines()).toBe("ab"); await pass(299); expect(pages).toEqual([]); await pass(1);
    expect(pages.map(page => page.address)).toEqual([`${START}&line=a&line=b`]); await pages[0].come(); expect(lines()).toBe("ab"); expect(query.pending).toBe(false); expect(left).toEqual([]);
  });
  it("change what they are about, and keep what another one changed that is not there yet", async () => {
    await tick("a", false); await act(async () => query.set({ per: "week" })); expect(query.search.toString()).toBe("range=30d&line=a&per=week"); await pages[0].come(); await pass(300);
    expect(pages.map(page => page.address)).toEqual([`${START}&line=a`, `${START}&line=a&per=week`]); await pages[1].come(); expect(query.search.toString()).toBe("range=30d&line=a&per=week"); expect(query.pending).toBe(false);
  });
  it("are kept when the page for the one before comes in between", async () => {
    await tick("a"); await pass(300); await tick("b"); await pass(300);
    // The second one is due, and is asked for in the moment in which the page for the first is there.
    expect(pages).toHaveLength(1); await pages[0].come(); expect(pages.map(page => page.address)).toEqual([`${START}&line=a`, `${START}&line=a&line=b`]); expect(lines()).toBe("ab"); expect(query.pending).toBe(true);
    await tick("c"); expect(lines()).toBe("abc"); await pages[1].come(); await pass(300); await pages[2].come(); expect(lines()).toBe("abc"); expect(pages).toHaveLength(3); expect(query.pending).toBe(false); expect(left).toEqual([]);
  });
  it("ask for two pages at most, however many they are", async () => {
    for (const value of "abcdefghij") { await tick(value, false); expect(lines().endsWith(value)).toBe(true); await pass(100); }
    // The first is asked for at once, and the last one when that page is there.
    expect(pages.map(page => page.address)).toEqual([`${START}&line=a`]); await pages[0].come(); await pass(300); expect(pages).toHaveLength(2); await pages[1].come(); expect(lines()).toBe("abcdefghij"); expect(query.pending).toBe(false);
  });
  it("do not wait for a slow page, and the server hears that nobody does", async () => {
    await tick("a", false); await tick("b", false); await pass(1_999); expect(pages).toHaveLength(1); expect(left).toEqual([]);
    await pass(1); expect(left).toEqual([`${START}&line=a`]); expect(pages.map(page => page.address)).toEqual([`${START}&line=a`, `${START}&line=a&line=b`]);
    // It comes all the same, and changes nothing any more.
    await pages[0].come(); expect(lines()).toBe("ab"); await pages[1].come(); expect(lines()).toBe("ab"); expect(query.pending).toBe(false);
  });
  it("ask for nothing when they lead back to what is there, or on its way", async () => {
    await tick("a"); await act(async () => query.set({ line: null }, { series: true })); await pass(5_000); expect(pages).toEqual([]); expect(query.pending).toBe(false);
    await act(async () => query.set({ line: null })); await pass(5_000); expect(pages).toEqual([]); expect(query.pending).toBe(false);
    await tick("a", false); await tick("b", false); await act(async () => query.set({ line: "a" })); await pass(5_000); expect(pages).toHaveLength(1); expect(left).toEqual([]); await pages[0].come(); expect(lines()).toBe("a"); expect(query.pending).toBe(false);
  });
  it("are forgotten when somebody goes back, or when their page never comes", async () => {
    await tick("a", false); await act(async () => { window.dispatchEvent(new Event("popstate")); }); expect(lines()).toBe(""); expect(left).toEqual([`${START}&line=a`]);
    await pass(5_000); await tick("b", false); expect(lines()).toBe("b"); await pass(59_999); expect(lines()).toBe("b"); await pass(1); expect(lines()).toBe("");
  });
});

it("tells the server about a list that comes after its page, when somebody goes on before it is there", async () => {
  await show(createElement(List, { key: 3, address: "/s1?range=30d" })); await pass(5_000); expect(left).toEqual([]); await act(async () => goesOn()); expect(left).toEqual(["/s1?range=30d"]);
  // Once it has come there is nothing to say.
  await show(createElement(List, { key: 4, address: "/s1?range=7d" })); await show(); await act(async () => goesOn()); expect(left).toEqual(["/s1?range=30d"]);
});
