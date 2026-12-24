import { dropDemo, isStale, makeDemo, type Ahead } from "../demo/day.ts";
import { DEMO, demoOpen } from "../demo/open.ts";
import { hosted } from "../core/env.ts";
import { siteById } from "../core/sites.ts";
import type { Chore } from "./types.ts";

/**
 * The open demo of a service, made anew every night, and taken away when it is switched off. It is looked for every few minutes,
 * so it is there soon after the setting has changed. On an install of one's own a site with that name is nobody's business here.
 */
export const demoChore: Chore<Ahead | { made: null }> = {
  id: "demo", everyMinutes: 5, sites: null,
  async run(_, { state, now }) {
    if (!hosted()) return { again: 24 * 60 };
    const made = (await siteById(DEMO, true))?.created_at;
    if (!demoOpen()) { if (!state.made) return; await dropDemo(); return { state: { made: null } }; }
    // What is still to come belongs to the one that is there. One without it would stand still.
    if (state.made && made?.toISOString() === state.made && !isStale(made, now)) return;
    return { state: await makeDemo(now) };
  },
};
