import type { Insider } from "../auth/rights.ts";
import { one } from "../core/db.ts";
import { Busy, Gate } from "../core/gate.ts";
import { siteById, type Site } from "../core/sites.ts";
import { clientIp } from "../ingest/client.ts";
import { addressGroup, limits } from "../ingest/ratelimit.ts";
import { stir } from "./day.ts";
import { DEMO, DEMO_HOME } from "./open.ts";

/**
 * Whoever looks at the open demo, signed in or not: nobody is at home in its workspace. They read what somebody with the role
 * viewer reads, on the pages below and from the routes that say `guests`. They can change nothing, because no action knows them.
 */
export const GUEST: Insider = Object.freeze({ id: "00000000-0000-4000-8000-000000000000", email: "", session_epoch: 0, password: false, role: "viewer", all: true });

/** All pages that a guest may open. Settings, imports and whatever makes or changes something are not there for them, and neither is a new page before it stands here. */
const LISTS = ["live", "visits", "sources", "leads", "revenue", "buyers", "events", "funnels", "retention", "journeys", "accounts", "alerts", "bots", "notes"], SINGLE = ["visits", "events", "accounts", "funnels", "alerts"];
const PAGES = new RegExp(`^/${DEMO}(?:/(?:${LISTS.join("|")})|/(?:${SINGLE.join("|")})/(?!new$)[^/]+)?$`);
export const forGuests = (path: string): boolean => PAGES.test(path.split("?")[0]);

/** For how long somebody waits for what has just happened there. After that they see what is there. */
const PATIENCE = 1_500;
/** The demo. Nothing while it is not made yet, and for a site of that name that a team has. */
export const demoSite = async (): Promise<Site | undefined> => ((await one(`select 1 from frondsight.workspaces w where ${DEMO_HOME}`)) ? siteById(DEMO) : undefined);
/** The same for a guest who opens a page of it or asks for a list. `free` is for what an open page asks for by itself all the time. */
export async function openDemo(headers: Headers, free = false): Promise<Site | undefined> {
  if (!limits.demo.allow(addressGroup(clientIp(headers)))) throw new Busy();
  const [site] = await Promise.all([demoSite(), Promise.race([stir(), new Promise(done => { setTimeout(done, PATIENCE).unref(); })])]);
  if (site && !free && !limits.pages.allow(site.workspace_id)) throw new Busy();
  return site;
}

/**
 * One process makes the pages of everybody, and each takes a tenth of a second or more of it. So those for guests are made one
 * after the other, with a rest in between that is as long as the page before took. A rush at the demo then has half of the
 * process at most, and the reports of a customer the other half. Whoever stands in line for too long is told to come back.
 */
const holder = globalThis as unknown as { __frondsightGuests?: Gate };
const line = () => (holder.__frondsightGuests ??= new Gate({ each: 1, all: 1, line: 20, lineAll: 100, patience: 15_000 })), LONGEST = 20_000, REST = 1_000;
/** Waits for a place, and keeps it until the page is made. `made` ends then, and also when whoever asked has gone. Each address has its turn, so one that asks for a hundred pages holds up only itself. */
export const inGuestLine = (headers: Headers, made: AbortSignal | null): Promise<void> => new Promise((begin, refuse) => {
  line().run(addressGroup(clientIp(headers)), () => new Promise<void>(done => {
    const from = performance.now();
    begin();
    if (!made || made.aborted) return done();
    const timer = setTimeout(done, LONGEST);
    made.addEventListener("abort", () => { clearTimeout(timer); setTimeout(done, Math.min(REST, performance.now() - from)); }, { once: true });
  }), made).catch(refuse);
});
