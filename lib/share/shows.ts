/** What whoever makes a link can tick. Nothing here reaches the database, so the form in the browser uses it as well. In the database the overview is "web", which every link had at first. */
export const SHOWS = {
  web: { label: "The overview", short: "the overview", hint: "Visitors, page views, what came of them, channels, pages, countries, devices and events." },
  sources: { label: "Services and campaigns", short: "services and campaigns", hint: "Also which sites, apps and campaigns people came from. Without this there are only channels, such as Organic search." },
  live: { label: "Live", short: "Live", hint: "How many people are there now, and where on a map. Nothing about any one of them." },
  money: { label: "Amounts of money and paying customers", short: "amounts", hint: "Revenue and new customers, in all and for each source, page and country." },
  buyers: { label: "What buyers have in common", short: "what buyers have in common", hint: "Where they came from, what they did before they paid, when they pay and how long they take. Only together with amounts." },
  filter: { label: "They may filter", short: "filters", hint: "By everything that stands in the lists. Whoever does that sees no amounts, and nothing at all where fewer than 10 visitors a day are left." },
} as const;
export type Shows = keyof typeof SHOWS;
/** What says nothing without something else. */
export const NEEDS: Partial<Record<Shows, Shows>> = { sources: "web", money: "web", buyers: "money", filter: "web" };
/** Whether everything is there that a tick needs. */
export const stands = (key: Shows, shows: readonly Shows[]): boolean => { const needs = NEEDS[key]; return !needs || (shows.includes(needs) && stands(needs, shows)); };
const ALL = Object.keys(SHOWS) as Shows[];

/** What stands in the database. A word that this version does not know shows nothing. */
export const knownShows = (stored: readonly string[]): Shows[] => ALL.filter(key => stored.includes(key));
/** Reads what somebody ticked. Throws a sentence that can be shown. */
export function readShows(given: unknown): Shows[] {
  const wanted = Array.isArray(given) ? knownShows(given) : [];
  if (!wanted.includes("web") && !wanted.includes("live")) throw new Error("Choose what the link shows: the overview, Live, or both.");
  return wanted.filter(key => stands(key, wanted));
}
