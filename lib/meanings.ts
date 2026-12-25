/**
 * What a figure is, in a sentence or two, for whoever rests on it with the pointer or reaches it with the keyboard. The page
 * docs/figures.md has a row for each and says more, and a test looks that both know the same figures.
 */
export const MEANINGS = {
  visitors: "How many people came, each counted once. Without a sign-in or consent somebody is recognised for one day, so a person who comes on three days counts as three.",
  visits: "How often somebody came. A visit ends after 30 minutes in which nothing happens.",
  pageviews: "How often a page was opened.",
  pagesPerVisitor: "Page views, divided by visitors.",
  bounceRate: "The share of visits with one page and nothing else.",
  duration: "From opening the first page to leaving the last one, on average over all visits.",
} as const;
/** What came of visits. */
export const RESULT_MEANINGS = {
  goals: "Everybody who did it, once each.",
  leads: "People who asked for something: a form, a call, a booking.",
  signups: "Accounts that were created in this period.",
  customers: "Accounts that paid for the first time in this period.",
  recurring: "What those new customers pay a month.",
  revenue: "Everything that was paid in this period, less what was paid back.",
} as const;
/** The two rates, for the result that each goes by. */
export const conversionMeans = (label: string) => `Out of every hundred visitors, how many count under ${label}.`;
export const eachMeans = (label: string) => `${label}, divided by visitors.`;
/** What ads brought, out of what they cost. */
export const AD_RETURN = "What the channels that you paid for earned, divided by what the ads cost. At 1.42x, every 1.00 that you spent brought 1.42 back.";
/** What stands below figures that hold costs against what they brought, when some costs came before the first visit. */
export const costsFrom = (day: string) => `Ad costs count from ${day}, the first day of which single visits are known. What earlier ads brought, nobody knows.`;
/** And when a channel earned something before the first day with a cost of it. */
export const earnedEarly = (amount: string) => `${amount} came through ads before their costs are known, and the return leaves it out. Bring in the older costs to count it.`;
export const leadsEarly = (amount: string, one: boolean) => `${amount} came through ads before their costs are known, and the cost per lead leaves ${one ? "it" : "them"} out. Bring in the older costs to count ${one ? "it" : "them"}.`;
/** Why the return is not there, when somebody filters by what no ad account knows. */
export const adsUnsplit = (label: string) => `What ads cost cannot be split by “${label}”, so it is left out.`;
/** Rows of lists that are no source, page or country, but the lack of one. */
export const DIRECT = "Visits that came without a link: somebody typed the address, used a bookmark, or came from an app that does not say so.";
export const NO_VISIT = "What came from people without a recorded visit, such as customers from before the script was on the site.";
export const PAYMENTS = "How many payments came in. A refund is none.";
