/** What whoever makes a link can tick. Nothing here reaches the database, so the form in the browser uses it as well. In the database the overview is "web", which every link had at first. */
export const SHOWS = {
  web: { label: "The overview", short: "the overview", hint: "Visitors, page views, what came of them, channels, pages, countries, devices and events." },
  sources: { label: "Services and campaigns", short: "services and campaigns", hint: "Also which sites, apps and campaigns people came from. Without this there are only channels, such as Organic search." },
  live: { label: "Live", short: "Live", hint: "How many people are there now, and where on a map. Nothing about any one of them." },
  money: { label: "Amounts of money and paying customers", short: "amounts", hint: "Revenue and new customers, in all and for each source, page and country." },
  filter: { label: "They may filter", short: "filters", hint: "By everything that stands in the lists. Whoever does that sees nothing where fewer than 10 visitors a day are left." },
} as const;
export type Shows = keyof typeof SHOWS;
const ALL = Object.keys(SHOWS) as Shows[];

/** What stands in the database. A word that this version does not know shows nothing. */
export const knownShows = (stored: readonly string[]): Shows[] => ALL.filter(key => stored.includes(key));
/** Reads what somebody ticked. Throws a sentence that can be shown. */
export function readShows(given: unknown): Shows[] {
  const wanted = Array.isArray(given) ? knownShows(given) : [];
  if (!wanted.includes("web") && !wanted.includes("live")) throw new Error("Choose what the link shows: the overview, Live, or both.");
  // Everything else is about the overview, and says nothing without it.
  return wanted.includes("web") ? wanted : ["live"];
}
