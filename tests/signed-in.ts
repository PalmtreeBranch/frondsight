/**
 * Calls the actions, pages and routes of the app as somebody of your choice, without a server. What Next gives them for each
 * request is replaced here, so import this before anything of `app/`.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createElement, type ComponentType } from "react";
import { renderToReadableStream } from "react-dom/server";
import { vi } from "vitest";
import { startSession, type Member } from "../lib/auth/session.ts";

const asking = new AsyncLocalStorage<Browser>(), /** What the address of the page that is shown asks for. */ open = new AsyncLocalStorage<URLSearchParams>();
const browser = () => { const found = asking.getStore(); if (!found) throw new Error("Nobody is asking. Call this through a Browser."); return found; };

vi.mock("next/headers", () => ({
  headers: async () => browser().headers,
  cookies: async () => { const { cookies } = browser(); return { get: (name: string) => (cookies.has(name) ? { name, value: cookies.get(name)! } : undefined), set: (name: string, value: string) => { cookies.set(name, value); }, delete: (name: string) => { cookies.delete(name); } }; },
}));
vi.mock("next/cache", async real => ({ ...(await real<object>()), refresh: () => { const here = asking.getStore(); if (here) here.drawn++; } }));
vi.mock("next/server", async real => ({ ...(await real<object>()), after: (work: Later) => { browser().later.push(work); } }));
// `redirect` and `notFound` are the real ones. These need a page that is open in a browser.
vi.mock("next/navigation", async real => ({ ...(await real<object>()), usePathname: () => "/", useSearchParams: () => new URLSearchParams(open.getStore()), useRouter: () => ({ push() {}, replace() {}, refresh() {}, back() {}, prefetch() {} }) }));

type Later = Promise<unknown> | (() => unknown);

/** Each has cookies of its own, so two people can do something at the same moment. */
export class Browser {
  readonly cookies = new Map<string, string>();
  readonly headers = new Headers({ host: "localhost:3000", "user-agent": "Mozilla/5.0", "x-forwarded-for": "192.0.2.1" });
  /** How often an action had the page behind it drawn anew. */
  drawn = 0;
  /** What `after()` was given and has not run yet. */
  later: Later[] = [];
  /** False leaves it there, for a test that wants to look at it or has no time for it: sorting visits by new rules waits 12 seconds. */
  finishes = true;

  /** Calls an action, or anything else that asks who is there, and then does what was left for after the answer. Gives back the result, or the address it leads to, or 404. */
  async run<T>(work: () => T | Promise<T>): Promise<any> {
    return asking.run(this, async () => {
      try { return await work(); }
      catch (error) { const instead = leads(error); if (instead === undefined) throw error; return instead; }
      finally { if (this.finishes) while (this.later.length) { const next = this.later.shift()!; await (typeof next === "function" ? next() : next); } }
    });
  }
  /** What a page or a layout shows, as HTML, together with the parts of it that load something on their own. */
  show(page: (props: any) => unknown, params: Record<string, string> = {}, query: Record<string, string | string[]> = {}): Promise<any> {
    return this.run(() => open.run(new URLSearchParams(Object.entries(query).flatMap(([name, value]) => [value].flat().map(one => [name, one]))), async () => {
      let problem: unknown;
      const stream = await renderToReadableStream(createElement(page as ComponentType<any>, { params: Promise.resolve(params), searchParams: Promise.resolve(query) }), { onError: error => { problem ??= error; } });
      await stream.allReady; if (problem) throw problem;
      return new Response(stream).text();
    }));
  }
  /** What a route answers. */
  ask(route: (request: Request, context: any) => Promise<Response>, address: string, params: Record<string, string> = {}, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(this.headers); new Headers(init.headers).forEach((value, name) => headers.set(name, value));
    return this.run(() => route(new Request(new URL(address, "http://localhost:3000"), { ...init, headers }), { params: Promise.resolve(params) }));
  }
}

function leads(error: unknown): string | 404 | undefined {
  const [kind, , where] = String((error as { digest?: unknown } | null)?.digest).split(";");
  return kind === "NEXT_REDIRECT" ? where : kind === "NEXT_HTTP_ERROR_FALLBACK" ? 404 : undefined;
}

/** The browser of this member, or of somebody who is not signed in. */
export async function signedIn(member?: Pick<Member, "id" | "session_epoch">): Promise<Browser> {
  const browser = new Browser();
  if (member) await browser.run(() => startSession(member));
  return browser;
}

/** What a form sends. */
export const form = (fields: Record<string, string>) => { const data = new FormData(); for (const [name, value] of Object.entries(fields)) data.set(name, value); return data; };
