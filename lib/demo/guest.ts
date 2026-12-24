import type { Insider } from "../auth/rights.ts";
import { one } from "../core/db.ts";
import { Busy } from "../core/gate.ts";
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
const LISTS = ["live", "visits", "sources", "leads", "revenue", "events", "funnels", "retention", "journeys", "accounts", "alerts", "bots", "notes"], SINGLE = ["visits", "events", "accounts", "funnels", "alerts"];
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
