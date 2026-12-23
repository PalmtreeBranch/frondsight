import { tellBroken } from "../ads/broken.ts";
import { date } from "../format.ts";
import { dropOldAnswers } from "../search/answers.ts";
import { checkSearch, dropOldSignIns, revokePending, type SearchState } from "../search/connection.ts";
import type { SearchWhy } from "../search/google.ts";
import { standing } from "../workspace/standing.ts";
import type { Chore } from "./types.ts";

/** What only a person can mend. The rest passes by itself, or is for whoever runs the install. */
const MEND: ReadonlySet<SearchWhy> = new Set(["ended", "key", "denied", "off"]);
const SOON = 14 * 86_400_000;
/** What to tell about a connection, or nothing. */
export function searchTrouble({ problem, until }: SearchState, now: Date): { key: string; subject: string; text: string } | null {
  if (problem && MEND.has(problem.why)) return { key: `search:${problem.why}`, subject: "Search Console has stopped", text: problem.text };
  if (until && until.getTime() - now.getTime() < SOON) return { key: `search:until:${until.toISOString().slice(0, 10)}`, subject: "Search Console will stop soon", text: `The permission that was given at Google ends on ${date(until, "UTC")}. Connect once more before that, and the search terms stay.` };
  return null;
}

/** What Google says about search terms is asked for when somebody looks. This only tidies up, and looks whether the connections still stand. */
export const searchChores: Chore[] = [
  { id: "search", everyMinutes: 60, sites: null, async run() { await dropOldAnswers(); await dropOldSignIns(); } },
  // The rows whose id begins with "revoke:" are no chores to run. They are what this one works through.
  { id: "search-revoke", everyMinutes: 2, outside: true, sites: null, async run(_, { signal }) { await revokePending({ signal }); } },
  {
    // Google ends a permission that nobody used for half a year, and this uses it.
    id: "search-check", everyMinutes: 24 * 60, outside: true, sites: "select o.site_id as id from frondsight.outside o join frondsight.sites s on s.id = o.site_id where o.service = 'google_search' and s.closed_at is null",
    async run(site, { state, now, signal }) {
      if (!site || !(await standing(site.workspace_id)).reports) return { state };
      const found = await checkSearch(site, signal), trouble = searchTrouble(found, now);
      if (!trouble) return { state: {} };
      if (state.told === trouble.key) return { state };
      return { state: await tellBroken(site, { ...trouble, go: "settings", label: "Open the settings" }) ? { told: trouble.key } : state };
    },
  },
];
