import { LISTS, MOST_ROWS } from "../reports/lists.ts";
/**
 * What each report answers, with a sentence for every field, and what its example asks. The pages of the API and its description
 * for programs are made from this. A test asks every report of the made-up site and fails for a field without a sentence, for a
 * sentence whose field is gone, and for a report that is missing here. `scripts/api-docs.ts` writes the examples.
 */
import { MEANINGS } from "../meanings.ts";

export type Kind = "number" | "text" | "moment" | "day" | "true or false" | "object" | "list";
export interface Field {
  kind: Kind; says: string;
  /** What an object holds, or each entry of a list. */ of?: Fields; /** What a list of plain values holds. */ each?: Kind;
  /** It can be null. */ empty?: true; /** Entries of a list can be null. */ holes?: true; /** It is not always there. */ sometimes?: true; /** A request does not work without it. */ needed?: true;
}
export type Fields = { [name: string]: Field };
export interface Answered {
  /** For the list of all reports. */ about: string; /** Under which heading it stands there. */ part: Part;
  /** What the example asks. A word that begins with a colon is an id, which the script finds in the made-up site. */ ask: Record<string, string>;
  /** The chapters that explain what stands in it, as Markdown. */ more: string;
  /** What a setting means that the report itself leaves without a word, as Markdown. */ settings?: Record<string, string>;
  /** Most answers are an object, and some a list of them. */ answer: Fields; list?: true; /** A report that answers with a plain list as long as nobody sets anything: when that is, and what each entry holds. */ bare?: { says: string; answer: Fields }; /** An example written by hand, for what the made-up site cannot have. */ given?: unknown;
}
/** The headings in the list of all reports, in their order. */
export const PARTS = ["Visitors", "Customers and money", "What people do", "Accounts", "Everything else"] as const;
export type Part = (typeof PARTS)[number];

const field = (kind: Kind) => (says: string): Field => ({ kind, says });
export const number = field("number"), text = field("text"), moment = field("moment"), day = field("day"), yes = field("true or false"), free = field("object");
export const group = (says: string, of: Fields): Field => ({ kind: "object", says, of });
export const list = (says: string, of: Fields | Kind): Field => ({ kind: "list", says, ...(typeof of === "string" ? { each: of } : { of }) });
export const maybe = (one: Field): Field => ({ ...one, empty: true });
const holes = (one: Field): Field => ({ ...one, holes: true });
export const sometimes = (one: Field): Field => ({ ...one, sometimes: true });

const GAP: Fields = {
  visitsSince: sometimes(day("The first day that has visits and events, when the period begins before it. What came earlier is not in this answer.")),
  gap: sometimes(text("From which days of the period something is missing. Only on a service, after a full month or a day with too much at once.")),
  sorting: sometimes(text("Older visits are still being sorted by new channel rules. Ask again later.")),
};
const PERIOD: Fields = {
  ...GAP,
  period: group("The days that were asked for.", {
    from: moment("When it begins."), to: moment("When it ends. For a period that still goes on, that is now."), timezone: text("The time zone in which its days begin and end."),
    comparedWith: maybe(group("The earlier period. Null when there is none to compare with.", { from: moment("When it begins."), to: moment("When it ends.") })),
  }),
};
/** For the answers that can read totals by day. */
const TOTALS: Fields = {
  totals: sometimes(list("Days that were read from totals by day and not from visits. Somebody who came on three of them counts three times.", { source: text("`own` for our own totals, or the tool that they came from, such as `plausible`."), from: day("The first day."), to: day("The last day.") })),
  daysLeftOut: sometimes(list("Days whose visits are deleted, when they have no totals or those cannot answer. Two different filters at once are such a case, and so are cities. Their visitors are missing in all numbers.", { from: day("The first day."), to: day("The last day.") })), since: sometimes(day("The first day after them.")), notPlaced: sometimes(number("How many visitors in those totals nobody can say of whether the filters fit, because their country, page or source has no row of its own there. The numbers can be off by that many.")),
};
const MONEY: Fields = { currency: text("The currency of every amount, such as `EUR`. It is the one of the site.") };
const WEB: Fields = {
  visitors: number(MEANINGS.visitors), visits: number(MEANINGS.visits), pageviews: number(MEANINGS.pageviews), pagesPerVisitor: sometimes(number(MEANINGS.pagesPerVisitor)),
  bounceRate: number("The share of visits with one page and nothing else, from 0 to 1."), duration: number("How long a visit took on average, in seconds."),
  imported: number("How many of the visitors came on days that have only totals, from another tool or because the visits became too old. Nobody knows what those did, so leave them out of a rate."),
};
/** What the visitors of a row were worth. */
const WORTH: Fields = {
  signupRate: maybe(number("The share of the visitors who signed up, from 0 to 1. Null without visitors, and when more signed up than came, because then visits from before the period have a part in it.")),
  conversionRate: maybe(number("The share of them who became customers, in the same way.")), goalRate: sometimes(maybe(number("The share of them who did the event that you named in `goal`."))),
  revenuePerVisitor: maybe(number("`revenue` divided by the visitors. Null without visitors.")),
};
const CAME: Fields = {
  leads: number("Leads."), signups: number("New accounts."), goals: sometimes(number("Everybody who did the event that you named in `goal`. Only there when you did.")),
  customers: number("Accounts that paid for the first time."), recurring: number("What those new customers pay a month."), payments: number("How many payments."), revenue: number("What was paid, less what was paid back."),
};
const BROUGHT: Fields = { ...CAME, ...WORTH };
/** With `by=whole_link` a row says its parts one by one. */
const LINK_PARTS: Fields = {
  page: sometimes(maybe(text("The first page of the visits. This and the next five are only there with `by=whole_link`."))), source: sometimes(maybe(text("The campaign source, as in `utm_source`."))), medium: sometimes(maybe(text("The medium."))),
  campaign: sometimes(maybe(text("The campaign."))), ad: sometimes(maybe(text("The ad or link, as in `utm_content`."))), term: sometimes(maybe(text("The search term."))),
};
/** Of how many a visit is known. */
const SEEN: Fields = {
  total: number("All of them."), visitKnown: number("Those of whom we know a visit."), onlyDirectVisits: number("The part of `visitKnown` whose visits all came directly."),
  toldWithoutVisit: number("No visit is known, but their signup or a lead says where they came from."), neverSeen: number("Nothing is known of their way. A browser that blocks the script is one reason."),
};
const PAID_FOR: Fields = {
  renewals: number("What renewals of subscriptions brought."), upgrades: number("What changes to a larger plan brought."), otherPayments: number("Later payments of which nobody said what they were for."),
};
const RESULTS: Fields = {
  ...BROUGHT, refunds: number("What was paid back, as a number below zero."),
  firstPayments: number("What was new: the first payment of a customer or of a subscription."), laterPayments: number("Every payment that was not new: the next three together."), ...PAID_FOR,
};
/** Visitors by whether they had been here before. */
const COMERS = group("The visitors by whether they had been here before. The three add up to `visitors`.", {
  new: number("Those who came for the first time."), returning: number("Those who had been here before the period, or in `series` before that part of it."), unknown: number("Those who neither signed in nor agreed to be recognised, and those that another tool counted. Nobody can say it of them."),
});
const PRODUCT: Fields = {
  active: number("Accounts that did something in the period."), created: number("Accounts that were created in it."), leads: number("Leads."),
  revenue: number("What was paid, less what was paid back."), paying: number("Accounts that paid in the period."),
};
/** What a report says about the filters of a question. Each is only there when it has something to say. */
const IN_PART: Fields = { filtersFollowedInPart: sometimes(free("Filters that it could follow only in part, by their names, each with what that means.")) };
const NARROWED: Fields = { segment: sometimes(text("The name of the segment, when it was asked for one.")), filtersEstimated: sometimes(text("How sure a filter for a region or a city is.")), places_from: sometimes(list("Whose data the places are from. Only when a filter or the rows go by region or city.", "text")) };
const NOTHING_FITS: Fields = {
  nothingFits: sometimes(text("Why the answer is empty: which filter is in the way, and how much there is without it.")),
  ...NARROWED,
};
/** For rows that stand for places. */
const BY_PLACE: Fields = { note: sometimes(text("How exact places are. Only with `by=region` and `by=city`.")) };
const NOT_KNOWN: Fields = { notKnown: sometimes(text("Of how many nobody knows what a filter asks. They are left out, unless the filter leaves something out itself.")) };
const NOT_LISTED: Fields = { notListed: sometimes(text("Why nobody is listed one by one: a filter leads to a place where few people live, or leaves a region or a city out.")) };
const MORE_THAN_READ = "True when the period held more than one question reads, so the figures are too low. Ask for a shorter one.";
const OPEN: Fields = { open: text("The page in FrondSight that shows the same.") };
const ADS = maybe(group("What ads cost and brought. Null when no cost is known for the period, or when a filter asks for something that costs know nothing about.", { spent: number("What was spent."), earned: number("Revenue of the channels that it was spent on."), return: number("How much came back for each 1 that was spent: `earned` divided by `spent`."), earnedBefore: sometimes(number("What the same channels earned before the first day with a cost of them. It is in neither of the others, because nobody knows what those ads cost.")) }));
const COSTS_SINCE: Fields = { costsSince: sometimes(moment("The first visit of all. Only there when ads cost something before its day: those costs stand in none of the figures here, because nobody knows what they brought.")) };
const COST = maybe(number("What the ads cost. 0 for a row that no cost was sent for. Null when none was sent for the whole period, or when the rows stand for something without costs, such as a country."));
const AT = text("When this point begins, in the time zone of the site, such as `2026-12-01T00:00`.");
const PER = text("How much time one entry of `series` stands for: `hour`, `day`, `week` or `month`.");

/** How likely somebody in a visit is to pay. */
const CHANCE = sometimes(group("How likely they are to pay. Only there when something is known about it.", {
  score: maybe(number("From 1 to 5, for an account. Null for a visitor without one, who gets only the words.")), name: text("The same in words, such as `Likely`."), signs: list("What it goes by, in sentences.", "text"),
  couldBring: maybe(number("What somebody like that brings in the first year, on average. Null while too few customers are that old.")),
}));
/** Somebody in a visit. */
const PERSON: Fields = {
  id: text("The visit. `get_visit` takes it."), name: text("A made-up name, or what the reports call the account."),
  lasting: yes("Whether the visitor agreed to be recognised, so that the name is the same tomorrow."),
  account: maybe(group("The account, when somebody was signed in.", { id: text("Its id."), name: text("What the reports call it.") })),
  page: maybe(text("The page they were on last.")), source: maybe(text("The `utm_source` of the link, or the site that it stood on.")), channel: text("The channel, such as `Organic search`."),
  country: maybe(text("Two letters, such as `SE`.")), place: text("Where they are, as closely as it may be said of a single visit."),
  device: maybe(text("`Desktop`, `Mobile` or `Tablet`.")), browser: maybe(text("The browser.")), os: maybe(text("The operating system.")),
  since: moment("When the visit began."), last: moment("When they did something for the last time."),
  pages: number("Pages they opened."), events: number("How many other events your website sent."),
};
const PLACES_FROM = sometimes(list("Whose data the places are from. Only when regions and cities come from a file that wants to be named.", "text"));
const VISIT: Fields = {
  ...PERSON, chance: CHANCE, entry: maybe(text("The first page.")), campaign: maybe(text("The campaign in the link.")),
  did: list("What they did, each thing once, in the order in which it happened first.", "text"), more: number("How many other things they did that `did` has no room for."),
  paid: maybe(number("What the account has paid in all. Null without an account.")), user: maybe(text("The id of the person, when your code told who is signed in.")),
};
/** What a list about one event says of each visit. */
const DONE: Fields = {
  doneAt: sometimes(moment("When they did the event that `event` in the filter names. Only there when it names one.")), secondsToIt: sometimes(number("How many seconds of the visit had gone by then.")),
};
const VISITORS = number("Visitors.");
const NAMED = (name: string, says: string): Fields => ({ [name]: text(says), visitors: VISITORS });

const PLAIN_STEP: Fields = { event: sometimes(text("The name of an event. `paid`, `renewed` and `refunded` stand for every payment of that kind, and `trial_converted` for a trial that went on to pay.")), page: sometimes(text("Or a page. `/blog/*` is every page under it.")), label: sometimes(text("What the step is called, when it has a name of its own.")) };
export const STEP: Fields = {
  ...PLAIN_STEP, match: sometimes(text("How the page is compared: `is`, `not`, `has` or `ends`. Without it, it is this page.")), host: sometimes(text("The host that the page has to be on.")), absent: sometimes(yes("True for something that must not happen.")),
  filters: sometimes(list("What the event has to come with.", { key: text("The property."), op: text("`is`, `is_not`, `contains`, `gt`, `lt`, `exists` or `not_exists`."), value: sometimes(text("What it is held against.")) })),
};
/** An event as people here read it. */
const CALLED: Fields = {
  name: text("The name that it is sent with. Other reports take it as `event`, `goal` or in a step."), title: text("What people read. It is the name in words, or the one that somebody here gave it."),
  hidden: sometimes(yes("True for one that somebody took out of lists and menus. It is still counted.")),
};
/** How many of all did it. */
const SHARES: Fields = {
  shareOfVisitors: maybe(number("The visitors who did it as a share of everybody who came, from 0 to 1. Null when fewer than 30 came.")),
  shareOfActive: maybe(number("The accounts that did it as a share of those that did anything, in the same way. Null as well for what a payment company tells.")),
};
export const FUNNEL: Fields = {
  counts: text("What is counted: `account`, `user`, `visitor`, or `mixed`, which follows a visitor into the account they create."),
  window_hours: number("How many hours somebody has to finish, from the first step on."),
};
const SIGN: Fields = {
  event: sometimes(text("The event they did, for a sign of this kind.")), channel: sometimes(text("`Channel`, when the sign is the one that brought them.")), prop: sometimes(text("Or a property of the account.")), value: sometimes(text("Which channel it was, or what the property holds.")),
  people: number("How many of those who entered have this sign."), finished: number("How many of them finished."), others: number("How many entered without it."), othersFinished: number("How many of those finished."),
};
const PROPS = free("What you told about the account.");
const TOOK: Fields = { days: number("Whole days."), visits: number("Visits up to then, the first one among them.") };
/** The figures of one line about whoever paid. */
const ORIGIN: Fields = {
  value: text("The channel, the country, or whatever you asked for."), visitors: number("Visitors, each counted once."), customers: number("Accounts that paid for the first time."), percentPaid: maybe(number("Of a hundred visitors, how many became customers.")),
  revenue: number("What was paid, less what was paid back."), percentOfRevenue: maybe(number("Its part of all revenue, out of a hundred.")), revenuePerVisitor: maybe(number("`revenue` divided by the visitors.")),
};
const WEEK = (says: string): Field => list(says, {
  weekday: text("The day of the week, in English."), hours: sometimes(free("Six blocks of four hours, such as `08:00-12:00`, each with its `payments` and `revenue`.")),
  payments: sometimes(number("How many on that day. Only there when most payments come with a date and no time.")), revenue: sometimes(number("What they came to, in the same case.")),
});
const BANDS = (says: string): Field => list(says, { label: text("From when to when, in words."), customers: number("How many customers.") });

const LEAD: Fields = {
  id: sometimes(text("Your own id for it, when it came with one.")), at: moment("When they asked."), kind: text("What they asked for, in your own words."), status: maybe(text("How far it got, in your own words.")),
  page: maybe(text("The page they asked on.")), account: maybe(text("The account they became.")), channel: maybe(text("The channel they came through.")),
  source: sometimes(text("The `utm_source`.")), campaign: sometimes(text("The campaign.")), referrer: sometimes(text("The site that the link stood on.")), props: free("What the lead came with."),
};
const LEADS: Fields = {
  leads: number("Leads."), accounts: number("Accounts that became of them."), customers: number("Accounts that paid after they had asked."),
  revenue: number("What those have paid until today."), recurring: number("What they pay a month today."),
};
const LEAD_TOTALS: Fields = { ...LEADS, daysToCustomer: maybe(number("The median of the days from asking to paying.")), alreadyCustomers: number("Leads from somebody who had paid before. They count as leads and not as new customers.") };

const LEFT_OUT: Fields = { leftOutUnlinked: sometimes(number("What was left out because no account is known. Only there with `renewals=false`.")) };
const PAID: Fields = {
  revenue: number("What was paid, less what was paid back."), fresh: number("What was new: the first payment of a customer or of a subscription."), repeat: number("Every payment that was not new: the next three together."), ...PAID_FOR, refunds: number("What was paid back, as a number below zero."), payments: number("How many payments. A refund is none."),
  ...LEFT_OUT,
  unlinked: number("The part of `revenue` from payments that name no account."), payers: number("Accounts that paid."), customers: number("Accounts that paid for the first time."),
};
const RATES_SINCE = sometimes(maybe(moment("The first visit of all. It is there when the period begins sooner, because the rates count only what came since then. Null when there was no visit yet.")));
const PAID_RATES: Fields = { conversionRate: WORTH.conversionRate, revenuePerVisitor: WORTH.revenuePerVisitor };
const WHAT_FOR = text("What it was for: `new`, `renewal`, `upgrade`, `other` or `refund`.");
const MOVE = (says: string): Field => group(says, { payers: number("How many customers."), monthly: number("The change in what they pay a month.") });
const RECURRING: Fields = {
  monthly: number("What subscriptions bring in a month, at the end of the period."), monthlyAtStart: number("The same when it began."),
  paying: number("Customers with a subscription that costs something, at the end."), payingAtStart: number("The same when it began."),
  new: MOVE("Paid for the first time."), returned: MOVE("Had stopped, and pay again."), upgraded: MOVE("Pay more than before."), downgraded: MOVE("Pay less than before."), lost: MOVE("Stopped paying."),
  lostPerMonthPercent: sometimes(number("Of a hundred customers, how many leave in a month. Missing while there are too few to say.")),
  keptPercent: sometimes(number("Of the amount at the beginning, how many percent the same customers still pay, without what they pay more.")),
  keptWithUpgradesPercent: sometimes(number("The same with what they pay more.")),
};
const SUM = (says: string): Field => group(says, { subscriptions: number("How many."), monthly: number("What they are worth a month.") });

export const BOT_SETTINGS: Fields = { off: list("What is not counted: ids of bots, or words such as `company:openai` and `class:training`.", "text"), proven: yes("Whether only confirmed visits are counted."), hidden: yes("Whether the page Bots is hidden."), unseen: list("What is counted and not shown on that page, in the same words.", "text") };
const FETCHED: Fields = { fetches: number("How many pages and files they fetched."), shareWithError: maybe(number("The share of those that your server answered with an error, from 0 to 1. Null when it did not say.")) };
const FETCHES_BEFORE = sometimes(number("Fetches in the earlier period."));

/** What Google counts for a term, a page, a country or a device. */
const FOUND: Fields = { clicks: number("How often somebody clicked."), shown: number("How often Google showed the site."), rate: maybe(number("Clicks by times shown, from 0 to 1.")), position: maybe(number("The average place among the answers, 1 for the first.")) };
const SOUGHT: Fields = { value: maybe(text("The term, the page, the country or the device. Null when Google does not know it.")), ...FOUND, before: maybe(group("The same in the period before. Null when Google does not say it.", FOUND)) };
export const ANSWERS: Record<string, Answered> = {
  get_overview: {
    part: "Visitors", about: "Visitors, leads, signups, customers and revenue of a period, beside the one before.", ask: { range: "30d" },
    more: "[What the figures mean](../figures.md) says how each one is counted.",
    answer: {
      site: text("The name of the site."), ...MONEY, timezone: text("The time zone in which its days begin."), ...PERIOD, ...TOTALS,
      web: group("The visits to the website.", { ...WEB, visitorsBy: COMERS }), webBefore: sometimes(group("The same in the earlier period.", WEB)), webBeforeLeftOut: sometimes(text("Why `webBefore` is not there: visits of the earlier period are deleted, and their totals are missing or cannot answer.")),
      results: group("What the visits brought. Each result stands with the visit that `credit` names, also when that visit was before the period.", RESULTS), resultsBefore: sometimes(group("The same in the earlier period.", RESULTS)),
      ratesSince: RATES_SINCE,
      ads: ADS, adsBefore: sometimes({ ...ADS, says: "The same in the earlier period." }),
      notCounted: sometimes(list("What was paid in other currencies in the period and is in no sum. Only without `filters`.", { currency: text("The currency."), payments: number("How many payments."), amount: number("What they add up to, in that currency.") })),
      notCountedWhy: sometimes(text("`off` when the site does not convert, `later` when the rates are still to come, `none` when the central bank has no rate for it.")), ...LEFT_OUT,
      product: sometimes(group("The whole business, whatever brought it. With filters it is the accounts that fit, without `leads` and `revenue`.", { ...PRODUCT, leads: sometimes(PRODUCT.leads), revenue: sometimes(PRODUCT.revenue) })),
      productBefore: sometimes(group("The same in the earlier period.", { ...PRODUCT, leads: sometimes(PRODUCT.leads), revenue: sometimes(PRODUCT.revenue) })),
      productLeftOut: sometimes(text("Why `product` is not there: accounts do not keep what a filter asks.")), ...IN_PART, ...NOTHING_FITS, ...NOT_KNOWN,
      truncated: sometimes(yes(MORE_THAN_READ)), per: PER, series: list("The figures of `web` and `results` over time, the oldest first.", { at: AT, ...WEB, visitorsBy: COMERS, ...RESULTS }),
    },
  },
  get_breakdown: {
    part: "Visitors", about: "Visitors split by page, country, campaign, device and more, with what each row brought.", ask: { by: "page", range: "30d" },
    more: "[What came of visits](../figures.md#what-came-of-visits) explains the figures of a row.",
    answer: {
      ...MONEY, ...PERIOD, ...TOTALS, ...IN_PART, ...NOTHING_FITS, ...BY_PLACE, places_from: PLACES_FROM, truncated: sometimes(yes(MORE_THAN_READ)),
      rows: list("The ones with the most visitors, and then those that brought the most.", {
        value: text("The page, the country, or whatever you asked for. `(unknown)` is what came without a recorded visit."), visitors: number("Visitors, each counted once."), share: number("Their part of all visitors, from 0 to 1."),
        ...LINK_PARTS, extra: sometimes(number("Page views or events. Only with `by=page` and `by=event`.")), imported: sometimes(number("How many of the visitors came on days that have only totals.")), ...BROUGHT,
      }),
    },
  },
  get_visits: {
    part: "Visitors", about: "Single visits under made-up names, the latest first.", ask: { range: "7d", limit: "2" },
    more: "[Single visits](../visits.md) says who can be recognised, and for how long.",
    answer: {
      ...PERIOD, ...NOTHING_FITS, visits: list("The visits, the latest first.", { ...VISIT, ...DONE }), next: maybe(text("Send it as `after` to get older ones. Null when there are none.")), places_from: PLACES_FROM,
      lookedBackTo: sometimes(moment("It stopped looking here. There may be older visits that match, so go on with `next`.")), note: sometimes(text("Why nothing is listed, when a filter leads to a place where few people live.")),
    },
  },
  get_visit: {
    part: "Visitors", about: "One visit from its first page to its last, with everything that happened.", ask: { visit_id: ":visit" },
    more: "[Single visits](../visits.md) shows the same on a page.",
    answer: {
      ...VISIT, places_from: PLACES_FROM,
      known: text("By what they were recognised: `account`, `user`, `visitor` for somebody who agreed to it, or `day`. With `day`, `others` can hold visits of several people behind one connection."),
      cut: yes("True when more happened than `entries` has room for."), left: number("How many entries it leaves out."), clickIds: free("The ids that ad platforms put into the link, such as `gclid`. Empty unless your site keeps them."), text: sometimes(text("The whole visit as Markdown. Only there with `text=true`.")), referrer: maybe(text("The site that the link stood on.")), hostname: maybe(text("Which of your hosts they were on, such as `www.example.com`.")),
      tags: group("What the link was tagged with.", { source: maybe(text("`utm_source`.")), medium: maybe(text("`utm_medium`.")), campaign: maybe(text("`utm_campaign`.")), content: maybe(text("`utm_content`.")), term: maybe(text("`utm_term`.")) }),
      others: list("Up to 20 other visits of the same visitor or account, the latest first.", PERSON),
      entries: list("What happened, the oldest first.", {
        id: number("The event."), at: moment("When it happened."), name: text("The name of the event. A page view is `$pageview`."), title: text("The same in words, or the page."), path: maybe(text("The page it happened on.")),
        source: text("Who told of it: `browser`, `server`, `sync` for a database, or the company that takes your payments."), props: free("What the event came with."),
        amount: sometimes(maybe(number("What was paid, when it was a payment."))), currency: sometimes(maybe(text("The currency of `amount`."))), open: maybe(number("For how many seconds a page was open, as far as it can be told.")),
      }),
      story: text("What happened, in a few sentences."),
    },
  },
  get_live: {
    part: "Visitors", about: "Who is on the site at this moment, on which pages, and the latest events.", ask: {},
    more: "[Live](../live.md) says who counts as there.",
    answer: {
      ...GAP, ...NARROWED, ...NOT_LISTED, visitors: number("Everybody who did something in the last five minutes."), minutes: list("Visitors in each of the last 30 minutes, the oldest first.", "number"),
      pages: list("The eight pages with the most of them.", NAMED("path", "The page.")), sources: list("The eight largest sites and campaigns that they came from.", NAMED("source", "The site or the campaign source.")), channels: list("The eight largest channels.", NAMED("channel", "The channel.")),
      countries: list("The eight largest countries.", NAMED("country", "Two letters, such as `SE`.")), devices: list("The kinds of device.", NAMED("device", "`Desktop`, `Mobile` or `Tablet`.")), browsers: list("The eight largest browsers.", NAMED("browser", "The browser.")),
      places: list("Up to 50 places, the largest first.", { country: maybe(text("Two letters, such as `SE`.")), name: text("The place in words."), lat: sometimes(number("Where it is on a map. Missing when only the country is known.")), lon: sometimes(number("Goes with `lat`.")), visitors: VISITORS }), places_from: PLACES_FROM,
      people: maybe(list("Up to a hundred of them one by one, the latest first. Null where single visits are switched off, and when `notListed` is there.", {
        ...PERSON, chance: CHANCE, visits: number("How many visits they have made by now, with this one and up to 1,000, as far as they were recognised."),
        lastEvent: sometimes(group("The last thing they did in this visit besides opening pages, also when a server or a payment company told of it.", { name: text("The name of the event."), ts: moment("When it happened."), amount: sometimes(number("What was paid, when it was a payment.")), currency: sometimes(text("The currency of `amount`.")) })),
      })),
      log: text("Which events are listed: what `log` asked for, or `events` where it asked for payments and the key may not see money."),
      eventsSince: sometimes(moment("With filters, on a site where a lot happens, `events` goes back until here and not 24 hours.")),
      events: maybe(list("The latest 40 events of the last 24 hours, whoever sent them, of the kind asked for with `log`, without those that the team hid. Null in the same cases.", {
        id: number("The event."), ts: moment("When it happened."), name: text("The name of the event. A page view is `$pageview`."), source: text("Who told of it: `browser`, `server`, `sync` for a database, or the company that takes your payments."),
        path: maybe(text("The page it happened on.")), country: maybe(text("Two letters, such as `SE`.")), device: maybe(text("`Desktop`, `Mobile` or `Tablet`.")), props: free("What the event came with."),
        amount: sometimes(maybe(number("What was paid, when it was a payment."))), currency: sometimes(maybe(text("The currency of `amount`."))), renewal: sometimes(yes("True for a payment that came by itself.")),
        visit: maybe(text("The visit it belongs to.")), who: maybe(text("The made-up name of the visitor.")), accountId: maybe(text("The account.")), accountProps: maybe(PROPS),
      })),
    },
  },
  get_live_history: {
    part: "Visitors", about: "How many visitors were there at once in the last eight hours.", ask: {},
    more: "[Live](../live.md) shows the same as a film.",
    answer: {
      ...GAP, ...NARROWED, steps: list("33 moments, a quarter of an hour apart, the oldest first.", {
        at: moment("The moment."), visitors: number("Everybody who had done something in the five minutes before."), pages: list("The three pages with the most of them.", NAMED("path", "The page.")),
        sources: list("The three largest sites and campaigns that they came from.", NAMED("source", "The site or the campaign source.")), countries: list("The three largest countries.", NAMED("country", "The country in words, or `Unknown`.")),
      }),
    },
  },

  get_sources: {
    part: "Customers and money", about: "Which channels, sites and campaigns brought visitors, leads, signups and revenue.", ask: { by: "channel", range: "30d" },
    more: "[Where customers come from](../attribution.md) explains channels, and which visit gets the credit.",
    answer: {
      by: text("What the rows stand for."), model: text("Which visit got the credit, as in `credit`."), goal: maybe(text("The event that you named in `goal`.")),
      ads: ADS, ...COSTS_SINCE, ...MONEY, ...PERIOD,
      totals: group("All rows together.", { visitors: number("Visitors, each counted once."), ...BROUGHT, goals: number("Everybody who did the event that you named in `goal`. 0 when you named none.") }),
      totalsBefore: sometimes(group("The same for the earlier period. Not there when nothing at all was found then, with the filters you sent, and `comparedWith` is null in that case.", { visitors: number("Visitors, each counted once."), ...CAME, goals: number("As above.") })), ratesSince: RATES_SINCE,
      ...IN_PART, ...NOTHING_FITS, ...BY_PLACE, visitorsWithoutSource: number("Visitors who came without a link, who opened the site by its address, for example."), ...LEFT_OUT,
      known: sometimes(group("How complete the rows are: of how many new accounts and customers a visit is known. Not there with a filter about a visit, because then everybody who is left has one.", { newAccounts: group("Accounts that were created in the period.", SEEN), newCustomers: group("Accounts that paid for the first time in it.", SEEN) })), truncated: yes(MORE_THAN_READ),
      rows: list("One for each source. Shared credit makes fractions of customers.", { value: text("The channel, the campaign, or whatever you asked for. `(unknown)` is what came without a recorded visit."), visitors: number("Visitors, each counted once."), ...LINK_PARTS, ...BROUGHT, goals: number("Everybody who did the event that you named in `goal`."), cost: COST }),
    },
  },
  get_buyers: {
    part: "Customers and money", about: "What people who pay have in common: where they came from, what they did before, and when they paid.", ask: { range: "90d", by: "channel" },
    more: "[What makes people pay](../buyers.md) says how to read each part.",
    answer: {
      ...MONEY, ...PERIOD, ...IN_PART, ...NOTHING_FITS, visitors: number("Visitors, each counted once."), customers: number("Accounts that paid for the first time."), payments: number("How many payments."), revenue: number("What was paid, less what was paid back."),
      enough: yes("Whether there are enough visitors and payments to go by."), needs: group("How many that takes.", { visitors: number("Visitors."), payments: number("Payments.") }),
      where: sometimes(group("Where buyers come from. The credit goes to the first visit.", {
        by: text("What the rows stand for."), percentPaidOfAll: maybe(number("Of a hundred visitors of all kinds, how many became customers.")), ratesSince: RATES_SINCE, mostRevenue: maybe(text("The row with the most revenue.")), largestSharePaid: maybe(text("The row with the largest share of visitors who paid. Null when the difference can be chance.")),
        rows: list("Rows with at least 30 visitors and 3 customers, the most revenue first.", ORIGIN), tooFewToTell: list("The other rows.", ORIGIN), withoutKnownVisit: group("Customers of whom no visit is known. They stand in no row.", { customers: number("How many."), revenue: number("What they paid, less what was paid back.") }),
      })),
      before: sometimes(group("What customers did in the 90 days before their first payment.", {
        customers: number("How many customers were looked at."), compared: maybe(group("The accounts that began in the period, those that paid later beside those that did not. Null when no account can be asked what a filter asks.", {
          paidLater: number("How many paid later."), others: number("How many did not."), firstHours: number("For how many hours from the visit of the signup on both were watched."), enough: yes("Whether there are ten of each, which it takes to say anything."),
        })),
        rows: list("Up to seven events and pages, the most common first.", {
          what: text("The event or the page, in words."), customers: number("How many customers did it."), percentOfCustomers: number("The same, out of a hundred."), timesEach: number("How often each of them did it, on average."), revenue: number("What these customers paid in the period."),
          besideOthers: maybe(group("The same beside accounts that did not pay. Null while there are too few to compare.", { percentOfThosePaidLater: number("Of a hundred that paid later, how many did it in those hours."), percentOfOthers: number("Of a hundred others, how many did."), says: text("`more often`, `less often` or `no difference`. The last one stands also for what can be chance.") })),
        }),
      })),
      when: sometimes(group("When payments come in, by the clock of the site.", {
        timezone: text("The time zone of the site."), onlyDates: yes("True when most payments come with a date and no time, so that nobody knows the hour."), firstPayments: WEEK("Seven days from Monday on, with first payments only."), allPayments: WEEK("The same with every payment."),
        peakOfFirstPayments: maybe(group("The time with the most first payments. Null while there are too few, or when two times have as many.", { weekday: text("The day of the week."), hours: text("The block of four hours, such as `08:00-12:00`.") })), peakNeeds: number("How many first payments it takes to name one."),
      })),
      time: sometimes(group("How long it took from the first visit to the first payment.", {
        customers: number("How many customers there are."), firstVisitKnown: number("Of how many of them the first visit is known. The rest of this part is about those."), usualDays: maybe(number("Half of them took no longer than this many days.")), usualVisits: maybe(number("Half of them came no more often than this. Every visit counts, also those to use the product.")),
        paidOnFirstVisit: number("How many paid on their first visit."), byDays: BANDS("The customers by days."), byVisits: BANDS("The customers by visits."),
      })),
      back: sometimes(group("New and returning visitors.", {
        new: number("Those who came for the first time."), returning: number("Those who had been here before the period."), unknown: number("Those of whom nobody can say it, because they neither signed in nor agreed to be recognised."), percentReturning: maybe(number("Of a hundred of whom it is known, how many had been here before.")), percentKnown: maybe(number("Of how many out of a hundred it is known.")),
        pagesPerNew: maybe(number("Pages that a new visitor opened, on average.")), pagesPerReturning: maybe(number("Pages that a returning one opened.")),
        points: list("The same over time, the oldest first.", { at: AT, new: number("New."), returning: number("Returning."), unknown: number("Not known.") }),
      })),
      likely: sometimes(group("Who is likely to pay next.", {
        accounts: list("Up to ten accounts, the most likely first.", {
          id: text("Your own id for it."), name: text("What the reports call it."), likely: number("From 1 to 5."), step: text("The same in words."), signs: list("What speaks for it and against it, in sentences.", "text"), couldBring: maybe(number("What an account like that brings in its first year, on average. Null while too few customers are that old.")), lastSeen: maybe(moment("When it did something last.")),
        }),
        why: text("What it goes by, or why nobody is listed."),
      })),
    },
  },
  get_leads: {
    part: "Customers and money", about: "Who asked for something, where they came from, and what became of them.", ask: { by: "channel", range: "30d", limit: "2" },
    more: "[Leads](../attribution.md#leads) says what counts as one, and [how to tell of them](../tracking.md#leads).",
    answer: {
      by: text("What the rows stand for."), credit: text("Which visit got the credit."), ...MONEY, ...PERIOD, ...IN_PART, ...NOTHING_FITS, ...BY_PLACE, ...NOT_LISTED, totals: group("All leads of the period, and what became of them by today.", LEAD_TOTALS), before: sometimes(group("The same for the earlier period.", LEAD_TOTALS)),
      kinds: list("The kinds of lead there are.", { kind: text("The kind. The setting `kind` takes it."), everRecorded: number("How many of them ever came.") }), details: list("What else leads can be split by. `size` in this list is `by=prop:size`.", "text"),
      rows: list("One for each source, or whatever you asked for.", { value: text("The channel, the kind, or whatever you asked for. `(unknown)` is a lead without a recorded visit."), ...LINK_PARTS, ...LEADS, cost: COST }),
      ads: maybe(group("What ads cost and brought. Null when no cost is known.", { spent: number("What was spent."), leads: number("Leads of the channels that it was spent on."), leadsBefore: sometimes(number("Leads that these channels brought before the first day with a cost of them. They are not in `leads`.")) })), ...COSTS_SINCE,
      latest: maybe(list("The latest leads one by one. Null when `notListed` is there.", { ...LEAD, customer: maybe(text("Whether they pay: `after 12 days`, `on the same day`, or `before this lead`. Null while they do not.")) })), next: maybe(text("Send it as `after` to get older ones. Null when there are none.")), truncated: yes(MORE_THAN_READ), ...OPEN,
    },
  },
  get_revenue: {
    part: "Customers and money", about: "Revenue by source, the visits before a first payment, and the latest payments.", ask: { by: "channel", range: "30d" },
    more: "[Payments and what led to them](../revenue.md) goes through the same page by page.",
    answer: {
      by: text("What the rows stand for."), model: text("Which visit got the credit, as in `credit`."), totals: group("The money of the period.", { ...PAID, ...PAID_RATES }), ratesSince: RATES_SINCE,
      per: PER, series: list("The money over time, the oldest first.", { at: AT, revenue: PAID.revenue, fresh: PAID.fresh, repeat: PAID.repeat, ...PAID_FOR, refunds: PAID.refunds, payments: PAID.payments, ...PAID_RATES }), truncated: yes(MORE_THAN_READ),
      unknown: number("Money without a recorded visit behind it."), otherCurrencies: list("Money that is not in `totals`, because it came in another currency that the site does not convert.", { currency: text("The currency."), revenue: number("How much, in that currency.") }),
      ads: ADS, ...COSTS_SINCE,
      paths: list("The most common ways to a first payment.", { steps: list("The channels of their visits, in order.", "text"), customers: number("New customers who came this way."), revenue: number("What they paid."), days: maybe(number("The median of the days from the first visit to paying.")) }),
      timing: group("How long it took to win a customer.", {
        days: maybe(number("The median of the days from the first visit to paying.")), visits: maybe(number("The median of the visits before paying.")), known: number("New customers whose visits are known."),
        byVisits: list("How many needed how many visits.", { label: text("How many visits."), customers: number("New customers.") }), byDays: list("How many needed how long.", { label: text("How long."), customers: number("New customers.") }),
      }),
      previous: sometimes(group("The money of the earlier period.", PAID)), ...MONEY, ...PERIOD, ...IN_PART, ...NOTHING_FITS, ...BY_PLACE, ...NOT_LISTED,
      untold: sometimes(number("Money of which nobody knows whether it fits the filters, because no visit stands behind it. It is in no other figure. Only there with filters.")),
      rows: list("One for each source, the largest first.", {
        value: text("The channel, the campaign, or whatever you asked for. `(unknown)` is money without a recorded visit."), ...LINK_PARTS, revenue: number("Revenue with the credit that you asked for."), fresh: PAID.fresh, ...PAID_FOR, refunds: PAID.refunds, customers: number("New customers. Shared credit makes fractions."), cost: COST,
        models: group("The revenue of this row with every other way to give credit, to see how much depends on it.", { first: number("All to the first visit."), last: number("All to the last."), last_known: number("All to the last that was not direct."), linear: number("The same share to each."), position: number("40% each to the first and the last."), decay: number("More to later visits.") }),
      }),
      latestPayments: maybe(list("The latest ten. Null when `notListed` is there.", { ts: moment("When it was paid."), account_id: maybe(text("Who paid.")), name: text("The event that came with it."), what: WHAT_FOR, revenue: number("How much. Below zero for a refund."), channel: maybe(text("The channel that brought the account.")) })),
    },
  },
  get_payments: {
    part: "Customers and money", about: "Single payments and refunds, each with what it was for and where it came from.", ask: { range: "30d", limit: "2" },
    more: "[What a payment was for](../revenue.md#new-renewals-and-refunds) says how that is known.",
    answer: {
      ...MONEY, ...PERIOD, ...IN_PART, ...NOTHING_FITS, ...NOT_LISTED,
      payments: maybe(list("The payments, the latest first. Null when `notListed` is there.", {
        id: text("Its number here."), at: moment("When it was paid."), account: maybe(text("The account that paid. Null when nobody knows it.")), event: text("The event that came with it."), what: WHAT_FOR, plan: maybe(text("The plan, where somebody said it.")),
        amount: number("How much. Below zero for a refund."), was: sometimes(number("What was paid, when it was converted.")), wasCurrency: sometimes(text("The currency of that.")), toldBy: text("Who told of it, such as `stripe` or `server`."),
        channel: maybe(text("The channel that the account came from first.")), source: maybe(text("The campaign source, or the site with the link.")), campaign: maybe(text("The campaign.")), firstPage: maybe(text("The first page of its first visit.")), visitKnown: yes("Whether any visit of the account is known."),
      })),
      next: maybe(text("Give it as `after` for the ones before these. Null when there are none.")), ...OPEN,
    },
  },
  get_payment_connections: {
    part: "Customers and money", about: "Which payment providers are connected, how each is doing, and whether payments count twice.", ask: {},
    more: "[Payments](../payments.md) says how to connect each of them, and [Counted twice?](../attribution.md#counted-twice) what to do when revenue is too high.",
    answer: {
      open: text("The page where somebody connects a provider or gives it another key."),
      providers: list("Every provider that can be connected, also those that are not.", {
        provider: text("Its short name, such as `stripe`."), name: text("Its name."), state: text("`not_connected`, `up_to_date`, `reading` while the past is still being read, `failing`, `waiting` while your workspace takes nothing in, or `webhook_only` when only new payments are told of."), says: text("The same in a sentence, or the reason why it does not work."),
        warnings: list("What is missing although it works.", "text"), key: maybe(group("Its key, as far as it may be shown. Null without one.", { endsWith: text("The last four signs."), endsAt: maybe(moment("When it ends by itself.")), sandbox: yes("Whether it is one of a sandbox.") })),
        askedAt: maybe(moment("When it was last asked.")), readUntil: maybe(moment("Until when everything is here.")), webhook: group("What it tells by itself, at once.", { state: text("`none`, `works`, `quiet` when nothing came in the last seven days, or `broken`."), lastMessageAt: maybe(moment("When it last told of something.")) }),
        subscriptions: maybe(group("Null where only a key could tell of them.", { running: number("How many run."), ended: number("How many have ended.") })), payments: number("How many payments of it are here, also from before it was disconnected."), lastPaymentAt: maybe(moment("The latest of them.")),
        refunds: number("How many refunds of it are here."), withoutVisit: number("Payments of buyers of whom no visit and no account is known."),
        paidThroughStripe: number("Payments of a shop that takes cards through a Stripe account of its own. They count here, and `payments` of Stripe leaves them out."),
      }),
      ownPayments: group("Payments that your server sends or your database holds.", {
        count: yes("Whether their amounts count beside those of the providers."), leftOut: number("How many amounts are left out."), onlyYours: maybe(group("Those that no provider knows, although one was connected. Null as long as nobody has looked.", { payments: number("How many."), amounts: free("What they came to, by currency.") })),
      }),
      countedTwice: maybe(group("Payments that a provider and you both tell of. Null as long as nobody has looked, which happens once a day.", {
        payments: number("How many. 0 when nothing counts twice."), tooHighBy: free("By how much revenue is too high for that, by currency."), yours: list("Who tells of them on your side: `server` or `database`.", "text"), providers: list("Which providers tell of them.", "text"),
        daysLookedAt: number("How many days it went back."), checkedAt: moment("When it looked."), says: text("The same in a sentence or two."),
      })),
    },
  },
  get_recurring: {
    part: "Customers and money", about: "What subscriptions bring in a month: new, upgraded, downgraded and lost.", ask: { by: "plan", range: "30d", limit: "2" },
    more: "[Recurring revenue](../attribution.md#recurring-revenue) says what counts and what does not.",
    answer: {
      ...MONEY, ...PERIOD, ...NOTHING_FITS, ...BY_PLACE, ...NOT_KNOWN, ...NOT_LISTED,
      totals: group("All customers together.", {
        ...RECURRING, perPayingCustomer: maybe(number("What a customer pays a month, on average.")), aYear: number("Twelve times `monthly`."),
        perCustomer: sometimes(group("What to expect of one customer. Missing while too few have left to say.", { months: number("How many months one stays."), pays: number("What one pays in that time.") })),
      }),
      before: sometimes(group("The same in the earlier period.", RECURRING)), per: PER, points: list("What it came to at the end of each part of the period, the oldest first.", { at: AT, monthly: number("What subscriptions bring in a month."), paying: number("Customers who pay."), changes: group("By how much the month changed, by what happened.", { new: number("New customers."), returned: number("Those who came back."), upgraded: number("Those who pay more."), downgraded: number("Those who pay less."), lost: number("Those who left.") }) }),
      by: text("What the rows stand for."), rows: list("One for each plan, or whatever you asked for.", { value: text("The plan, the source, or whatever you asked for."), ...LINK_PARTS, valuePerCustomer: maybe(number("What a customer of this row pays before leaving. Null with less than ten customers, or less than five who left.")), ...RECURRING }),
      subscriptionDetails: list("What else subscriptions can be split by. `interval` in this list is `by=sub:interval`.", "text"),
      trials: group("Trials that ended in the period.", { ended: number("How many."), wentOnToPay: number("How many of those pay now.") }),
      coming: group("What is known to come from today on, whatever the period.", {
        trialsThatEnd: SUM("Trials that go on now."), subscriptionsThatEnd: SUM("Subscriptions that somebody has cancelled and that still run. One that was never paid for adds nothing to the amount."), latePayments: SUM("Subscriptions whose last payment has not come in. One that was never paid for adds nothing to the amount."),
        next: maybe(list("The first of them. Null when `notListed` is there.", { at: maybe(moment("When. Null for a late payment.")), what: text("`trial`, `ends` or `late`."), accountId: maybe(text("The account.")), customer: maybe(text("Its id at the company that takes the payments.")), plan: maybe(text("The plan.")), monthly: number("What it is worth a month.") })),
      }),
      changes: number("How many changes the period had."),
      latestChanges: maybe(list("The latest of them. Null when `notListed` is there.", {
        at: moment("When."), accountId: maybe(text("The account.")), customer: maybe(text("Its id at the company that takes the payments.")), kind: text("`new`, `returned`, `upgraded`, `downgraded` or `lost`."),
        before: number("What they paid a month before."), after: number("And after."), from: maybe(text("The plan before.")), to: maybe(text("And after.")),
      })),
      notCounted: group("Subscriptions that are in no figure above.", {
        endedWithinDays: sometimes(number("The site leaves out what ended within so many days.")), ended: sometimes(number("How many that were.")), free: number("Subscriptions that cost nothing."),
        otherCurrencies: list("Subscriptions in a currency that the site does not convert.", { currency: text("The currency."), subscriptions: number("How many."), monthly: number("What they are worth a month, in that currency.") }),
      }),
      notTiedToAnAccount: group("Customers of the company that takes your payments whose account is not known. They count in the totals.", { payers: number("How many."), monthly: number("What they pay a month.") }),
      hint: sometimes(text("Many subscriptions ended soon after they began. They may be tests, and a setting leaves them out.")), truncated: yes("True when there are more subscriptions than one question reads, so the figures are too low."), ...OPEN,
    },
  },

  list_events: {
    part: "What people do", about: "Every event of a period: how often, by how many, and what it brought.", ask: { range: "30d" },
    more: "[Events](../events.md) says which ones are worth sending, and how to give one a name.",
    answer: {
      ...MONEY, ...PERIOD, ...IN_PART, ...NOTHING_FITS, ...NOT_KNOWN, visitors: number("Everybody who came in the period."), activeAccounts: number("The accounts that did anything in it."),
      events: list("The events, the most frequent first.", {
        ...CALLED, times: number("How often it happened."), before: sometimes(number("How often it happened in the earlier period.")), accounts: number("How many accounts did it."), visitors: number("How many visitors did it, for an event that the website sends."), ...SHARES,
        revenue: number("What these events themselves brought."), last: moment("When it came last in the period."), sentFrom: list("Where it comes from: `Website`, `Server`, `Database` or `Stripe`.", "text"),
      }),
    },
    bare: { says: "Without any setting the answer is a plain list of every event there ever was, with its name, how often it came in the last 90 days, and when it came last.", answer: { ...CALLED, count: number("How often it came in the last 90 days."), last: moment("When it came last.") } },
  },
  get_event: {
    part: "What people do", about: "One event over time, by its properties, and who did it most.", ask: { event: "report_exported", range: "30d" },
    more: "[Events](../events.md) shows the same on a page.",
    answer: {
      event: text("The name that it is sent with."), title: CALLED.title, note: sometimes(text("What people here wrote about it.")), hidden: CALLED.hidden, sentFrom: list("Where it comes from: `Website`, `Server`, `Database` or `Stripe`.", "text"), first: moment("When it came for the first time ever."), last: moment("When it came last."), ...PERIOD,
      ...IN_PART, ...NOTHING_FITS, ...NOT_KNOWN, ...NOT_LISTED, totals: group("The period.", { count: number("How often it happened."), accounts: number("How many accounts did it."), visitors: number("How many visitors did it, for an event that the website sends."), revenue: number("What it brought, in the currency of the site.") }), ...SHARES,
      before: sometimes(group("The same in the earlier period.", { count: number("How often it happened."), accounts: number("How many accounts did it."), visitors: number("How many visitors did it."), revenue: number("What it brought.") })), per: PER,
      series: list("The same over time, the oldest first.", { at: AT, count: number("How often it happened."), accounts: number("How many accounts did it."), visitors: number("How many visitors did it."), revenue: number("What it brought.") }),
      cameWith: list("Every property of these events, each with its most common values.", { property: text("The property."), times: number("How many of the events had it."), values: number("How many different values it had."), top: list("The five most common ones.", { value: text("The value."), times: number("How often."), accounts: sometimes(number("How many accounts, for an event that accounts do.")), visitors: sometimes(number("How many visitors, for one that only visitors do.")) }) }),
      cameWithReadFrom: sometimes(text("How many of the latest events `cameWith` was read from, when there were more than that.")),
      by: text("What the rows stand for."), values: number("How many different values there are, also those that are not listed."),
      numbers: sometimes(group("When the property is a number: all its values summed up.", { count: number("How many events had a number."), sum: number("All added up."), mean: number("The average."), middle: number("The median."), low: number("The lowest."), high: number("The highest.") })),
      rows: list("One for each value, the most frequent first.", { value: text("The value."), times: number("How often."), accounts: sometimes(number("How many accounts, for an event that accounts do.")), visitors: sometimes(number("How many visitors, for one that only visitors do.")) }),
      properties: list("What `by` takes for this event.", "text"), most: maybe(list("The ten accounts that did it most often. Null when `notListed` is there.", { account: text("The account."), times: number("How often."), last: moment("The last time.") })),
      latest: maybe(list("The latest five as they came in. Null when `notListed` is there.", { ts: moment("When."), from: text("Who told of it: `browser`, `server`, `sync` for a database, or the company that takes your payments."), account: sometimes(text("The account.")), path: sometimes(text("The page it happened on.")), revenue: sometimes(number("What was paid.")), currency: sometimes(maybe(text("The currency of `revenue`."))), props: free("What the event came with.") })), ...OPEN,
    },
  },
  list_funnels: {
    part: "What people do", about: "The funnels that were saved, with their steps and ids.", ask: {}, list: true,
    more: "[Funnels](../funnels.md) says how to make one.",
    answer: { id: text("The funnel. Other reports take it as `funnel_id`."), name: text("Its name."), main: yes("True for the first one that is on. The weekly message compares it."), off: yes("Whether somebody switched it off. It can be asked for all the same."), ...FUNNEL, ordering: text("`sequential` when the order of the steps matters, and `any` when it does not."), steps: list("The steps, first to last. Each is an event or a page.", STEP) },
  },
  suggest_funnels: {
    part: "What people do", about: "Funnels that fit this site, made from the order in which things usually happen.", ask: {}, list: true,
    more: "[Funnels](../funnels.md) says how to read them.",
    answer: {
      name: text("A name for it."), why: text("What it would tell you."), ...FUNNEL, steps: list("The steps, first to last. `run_funnel` takes them as they are.", PLAIN_STEP),
      reached: list("How many came to each step in the last 30 days.", { label: text("The step in words."), count: number("How many.") }), open: text("The page in FrondSight that shows it, ready to save."),
    },
  },
  run_funnel: {
    part: "What people do", about: "How many get from one step to the next, for a saved funnel or steps of your own.", ask: { funnel_id: ":funnel", by: "device", range: "30d" },
    more: "[Funnels](../funnels.md) explains how steps are counted.",
    answer: {
      name: text("The name of the funnel, or `Not saved`."), off: sometimes(yes("True for a funnel that somebody switched off.")), ...FUNNEL, ...PERIOD, ...IN_PART, ...NOTHING_FITS, ...NOT_KNOWN, ...MONEY,
      revenuePerStart: maybe(number("What all of them paid within the time to finish, for each one who began. Null when nobody paid.")),
      beyond: sometimes(list("Steps that nobody can reach the way this funnel counts.", { step: number("Which step, counted from 1."), why: text("Why, and what to count instead.") })),
      steps: list("The steps, first to last.", {
        label: text("The step in words."), count: number("How many reached it."), fromPrevious: number("How many percent of the step before."), fromStart: number("How many percent of the first step."),
        revenue: maybe(number("What those who reached it paid from then on, until their time to finish was over, with refunds taken off. Null when nobody paid.")), absent: sometimes(yes("True for something that must not happen. The step counts those who did not do it.")),
        waiting: number("How many stopped here and still have time to go on."), dropped: number("How many stopped here, and their time is over."), medianSeconds: maybe(number("The median of the seconds from the step before to this one. Null for the first step.")),
        before: sometimes(number("How many reached it in the earlier period.")),
      }),
      entered: number("How many did the first step."), completed: number("How many did the last."), medianSeconds: maybe(number("The median of the seconds from the first step to the last.")),
      small: yes("True when so few entered that percentages say little. Read the counts then."), truncated: yes(MORE_THAN_READ),
      segments: list("One for each value of `by`. Empty without it.", { value: text("The channel, the device, or whatever you asked for."), counts: list("How many reached each step.", "number") }), units: text("A reminder that two of the figures are percentages."), ...OPEN,
    },
  },
  explain_funnel: {
    part: "What people do", about: "What those who finished a funnel have in common, and what the others did instead.", ask: { funnel_id: ":funnel", range: "90d" },
    more: "[Funnels](../funnels.md) says how far to trust this. It shows what goes together with finishing, and never why.",
    answer: {
      name: text("The name of the funnel, or `Not saved`."), ...PERIOD, ...IN_PART, ...NOTHING_FITS, ...NOT_KNOWN, entered: number("How many did the first step."), completed: number("How many did the last."), watchedHours: number("For how many hours after the first step everybody was watched."),
      thin: yes("True when too few finished or stopped to compare them."), finishMoreOften: list("Signs of those who finish more often than others.", SIGN), finishLessOften: list("Signs of those who finish less often.", SIGN),
      stoppedAfter: group("Those who stopped after one step.", { step: number("Which step, counted from 1."), label: text("The step in words."), count: number("How many stopped there."), didInstead: list("What they did next.", { label: text("In words."), count: number("How many did it.") }) }), ...OPEN,
    },
  },
  get_retention: {
    part: "What people do", about: "How many accounts or people come back in the weeks after they began.", ask: { period: "week", cohorts: "4" },
    more: "[Retention and journeys](../retention.md) explains how to read the table.",
    settings: {
      entity: "Who is followed. Left out, it is `account`.", period: "How long a group, and each step after it, lasts. Left out, it is `week`.", cohorts: "How many groups, with the one that is still running. Left out, it is 8.",
      mode: "`on` counts who came back in exactly that period, and `after` who came back in it or in a later one. Left out, it is `on`.",
    },
    answer: {
      ...GAP, ...NOTHING_FITS, ...NOT_KNOWN, cohorts: list("Everybody who began in the same week, month or on the same day, the oldest first.", {
        start: day("The first day of it."), size: number("How many began."), counts: holes(list("How many were back, first in the period they began in, then in each one after. Null for one that has not come yet.", "number")), partial: maybe(number("Which entry of `counts` still goes on, counted from 0. Null when none does.")),
      }),
      average: holes(list("The share that was back, from 0 to 1, over all cohorts and in the same order as `counts`. A period that still goes on is left out of it.", "number")), bases: list("On how many that share rests.", "number"), total: number("How many are in all cohorts together."),
    },
  },
  get_journeys: {
    part: "What people do", about: "The most common orders in which pages or events follow each other.", ask: { range: "30d", depth: "3" },
    more: "[Retention and journeys](../retention.md#journeys) shows the same as a picture.",
    settings: { unit: "Whose steps are followed: those of one visit, or those of an account in the whole period. Left out, it is `session`, which is a visit.", show: "Left out, it is `pages`.", depth: "How many steps. Left out, it is 4." },
    answer: {
      ...PERIOD, ...NOTHING_FITS, ...NOT_KNOWN, total: number("How many visits or accounts there were."), paths: list("The twelve most common ways.", { steps: list("What followed what.", "text"), count: number("How many went this way.") }),
      links: list("The 40 most common moves from one step to the next.", { from: text("From here. `Other` holds everything rare."), to: text("To there. `Stopped` when nothing followed."), value: number("How many.") }),
    },
  },

  list_accounts: {
    part: "Accounts", about: "Accounts with their properties, activity, channel and revenue.", ask: { sort: "likely" },
    more: "[Accounts](../accounts.md) says what active, quiet and inactive mean, and [Who is likely to pay](../score.md) where `likely` comes from.",
    settings: {
      status: "`active` was seen in the last 7 days, `quiet` in the last 30 but not the last 7, and `inactive` not for 30 days or more. `excluded` ones count in no report, and `all` is everybody but them. Left out, it is `all`.",
      sort: "What comes first: who was seen last, the newest, the most events in the last 30 days, the most revenue, who is most likely to pay, who paid for the first time last, whose trial ends next, or who cancelled last. Left out, it is `last_seen`.", page: "An answer holds as many accounts as `limit` says. With `page=2` come the next ones. Left out, it is 1.",
    },
    answer: {
      ...GAP, ...NOTHING_FITS, ...NOT_KNOWN, ...NOT_LISTED, period: sometimes(PERIOD.period), counts: group("How many accounts there are. `new` and `search` change nothing here.", { all: number("All that are not left out."), active: number("Did something in the last 7 days."), quiet: number("Did something in the 23 days before those."), inactive: number("Did nothing for 30 days, or never did."), excluded: number("Left out of all reports.") }),
      total: number("How many match what you asked. `page` takes you to the next ones."),
      accounts: maybe(list("The accounts. Null when `notListed` is there.", {
        id: text("Your own id for it."), props: PROPS, created_at: maybe(moment("When it was created, as you told it.")), first_seen_at: maybe(moment("When something was heard of it for the first time.")), last_seen_at: maybe(moment("And for the last.")), excluded: yes("Whether it is left out of all reports."),
        channel: maybe(text("The channel that brought it.")), events: number("What it did in the last 30 days."), activeDays: number("On how many of those days."), users: number("How many people it has."), revenue: number("What it has paid in all, less what was paid back."),
        country: maybe(text("Two letters, such as `SE`. This and the next three are of the visit that brought it.")), device: maybe(text("`Desktop`, `Mobile` or `Tablet`.")), browser: maybe(text("The browser.")), os: maybe(text("The operating system.")),
        firstPaid: maybe(moment("When it paid for the first time.")), firstVisit: maybe(moment("When its first visit began, as far as we know. Null when none is known, so nobody can say where they came from.")), trialEnds: maybe(moment("When the trial ends that it is on.")), canceled: maybe(moment("When it cancelled the last subscription that it paid for.")), runsUntil: maybe(moment("Until when it has what it cancelled.")),
        user: sometimes(text("The person in it whom the search is about.")),
        likely: maybe(number("How likely it is to pay, from 1 to 5. Null for whoever has paid, and when that is switched off.")), signs: list("What speaks for that and against it, in sentences.", "text"), couldBring: maybe(number("What an account like that brings in its first year, on average. Null while too few customers are that old.")),
      })),
    },
  },
  get_account: {
    part: "Accounts", about: "Everything about one account: how it came, what it did and what it paid.", ask: { account_id: ":account", limit: "3" },
    more: "[Accounts](../accounts.md#one-account) shows the same on a page.",
    settings: { account_id: "The id that your product gave it, as `list_accounts` has it.", limit: "How many entries of the timeline to list. Left out, it is 50." },
    answer: {
      account: group("The account.", {
        site_id: text("The id of the site."), id: text("Your own id for it."), props: PROPS, created_at: maybe(moment("When it was created, as you told it.")), first_seen_at: maybe(moment("When something was heard of it for the first time.")), last_seen_at: maybe(moment("And for the last.")),
        excluded: yes("Whether it is left out of all reports."), excluded_by: maybe(text("Who left it out: `manual` for somebody in FrondSight, `sync` for your database.")),
        channel: maybe(text("The channel that brought it.")), auto_channel: maybe(text("The same before your own channel rules.")), referrer_host: maybe(text("The site that the link stood on.")),
        utm_source: maybe(text("The tags of that link.")), utm_medium: maybe(text("The tags of that link.")), utm_campaign: maybe(text("The tags of that link.")), utm_content: maybe(text("The tags of that link.")), utm_term: maybe(text("The tags of that link.")),
        campaign_id: maybe(text("The number of the campaign in the ad account.")), landing_path: maybe(text("The first page.")), attributed_by: maybe(text("Who said where it came from: `visit`, `lead`, `api` for your server, or `sync` for your database.")),
        country: maybe(text("Two letters, from the first visit.")), region: maybe(text("The region of that visit.")), device: maybe(text("Its device.")), browser: maybe(text("Its browser.")), os: maybe(text("Its operating system.")), hostname: maybe(text("Which of your hosts it was on.")),
        trusted_keys: list("Properties that came from your server or database, so the website cannot change them.", "text"), made_by: maybe(text("The connected database that told of it first.")), is_user: sometimes(yes("Whether this is a single person without a company or a team.")),
        events: number("What it did in the last 30 days."), activeDays: number("On how many of those days."), users: number("How many people it has."), revenue: number("What it has paid in all, less what was paid back."),
      }),
      days: list("The last 90 days, the oldest first.", { date: day("The day."), events: number("What the account did.") }), topEvents: list("What it does most.", { name: text("The event."), count: number("How often."), last: moment("The last time.") }),
      totals: group("All that is stored of it.", { visits: number("Visits."), pageviews: number("Page views."), paid: number("What it has paid in all, less what was paid back.") }),
      toSignup: maybe(group("How long it took from the first visit to the signup. Null while no visit from before it is known.", TOOK)), toPayment: maybe(group("The same up to the first payment. Null for whoever has not paid.", TOOK)),
      source: text("What the channel stands on, in a sentence."), visits: sometimes(list("Its latest 50 visits, as `get_visits` lists them. Not there where single visits are switched off.", VISIT)), text: sometimes(text("The account and its latest 2,000 steps as Markdown. Only there with `text=true`.")),
      users: list("The people in it.", { id: text("Your own id for the person."), props: free("What you told about the person."), last_seen_at: maybe(moment("When they did something last.")), events: number("How much they have done.") }),
      funnels: list("How far it got in each saved funnel.", { id: text("The funnel."), name: text("Its name."), steps: list("The steps in words.", "text"), reached: number("How many of them it has done."), since: moment("When it did the last of those."), waiting: yes("Whether it still has time to go on.") }),
      likely: maybe(group("How likely it is to pay. Null for whoever has paid, and when that is switched off.", {
        score: number("From 1 to 5."), name: text("The same in words."), signs: list("What speaks for it and against it.", { text: text("The sign."), up: yes("True when it speaks for paying.") }), couldBring: maybe(number("What it could pay in its first year. Null while too few customers are that old.")),
      })),
      path: group("The visits that led to its first payment.", {
        steps: list("The visits, the oldest first.", {
          at: moment("When."), channel: text("The channel."), source: maybe(text("`utm_source`.")), medium: maybe(text("`utm_medium`.")), campaign: maybe(text("`utm_campaign`.")), referrer: maybe(text("The site that the link stood on.")), page: maybe(text("The first page of the visit.")),
          lead: maybe(text("What they asked for, when this was a lead without a visit, such as a phone call.")), recorded: yes("True when you told where it came from, and no visit did."), day: yes("True for an earlier visit of that day from the same browser and network, to which nobody signed in. It can have been somebody else."),
        }),
        more: number("How many other visits there were."), born: maybe(moment("When the account was created.")), firstPaid: maybe(moment("When it paid for the first time.")),
      }),
      leads: list("The leads it came from.", LEAD),
      payers: list("Who it is at each payment provider, because no names are stored here. Empty when no provider knows it.", { provider: text("The name of the provider."), what: text("`customer`, or `order` or `payment` where nobody can name a customer."), id: text("The number, the way it is written over there."), page: maybe(text("The page that opens it. Null where there is none that can be linked to, as at Dodo Payments and Creem.")) }),
      timeline: list("What happened, the latest first.", {
        id: number("The event."), ts: moment("When."), name: text("The name of the event. A page view is `$pageview`."), source: text("Who told of it: `browser`, `server`, `sync` for a database, or the company that takes your payments."), path: maybe(text("The page it happened on.")), props: free("What the event came with."),
        user_id: maybe(text("Which person did it.")), revenue: maybe(number("What was paid.")), currency: maybe(text("The currency of `revenue`.")), device: maybe(text("The device.")), country: maybe(text("Two letters, such as `SE`.")),
      }),
    },
  },
  get_stuck_accounts: {
    part: "Accounts", about: "Which accounts did one step of a funnel and not the next.", ask: { funnel_id: ":funnel", step: "2", limit: "2" },
    more: "[Alerts](../alerts.md) says how to be told of them.",
    settings: { limit: "How many accounts to list. Left out, it is 50." },
    answer: {
      ...GAP, ...IN_PART, ...NOTHING_FITS, ...NOT_KNOWN, ...NOT_LISTED, funnel: text("The name of the funnel, or `Not saved`."), total: number("How many stopped there."), waiting: number("How many of them still have time."),
      accounts: maybe(list("The latest of them. Null when `notListed` is there.", {
        entity: text("The account, the person or the visitor, whichever the funnel counts."), accountId: maybe(text("The account behind it.")), since: moment("When they did this step."), deadline: moment("Until when they have time for the next."), waiting: yes("Whether that is still to come."), out: sometimes(yes("True for whoever did what must not happen, and so cannot go on.")),
        lastSeen: maybe(moment("When they did something last.")), props: PROPS, visited: yes("False when no visit of theirs is known, so nobody can say where they came from."), channel: maybe(text("The channel that brought the account.")), visit: maybe(text("The visit in which somebody without an account came so far. Null for an account.")),
      })),
    },
  },
  get_alerts: {
    part: "Accounts", about: "Your alerts: what each looks for, where it goes, and how often it sent something.", ask: {}, list: true,
    more: "[Alerts and summaries](../alerts.md) says how to make one. [What was sent](get_sent_messages.md) is a report of its own, and a program can [save an alert](save_alert.md).",
    answer: {
      id: text("The alert."), name: text("Its name."), enabled: yes("Whether it is switched on."), kind: text("What it is about: `event`, `payment`, `trial`, `traffic`, `stuck`, `quiet`, `likely` or `broken`."), rule: text("What it looks for, in words."), conditions: free("The same for a program, as `save_alert` takes it."),
      subject: maybe(text("The subject that somebody wrote for it. Null when FrondSight writes it.")), text: maybe(text("The text that somebody wrote for it. Null when FrondSight writes it.")),
      where: maybe(list("The places of its own, and none when those are gone. Null when it goes where all alerts of the site go.", { place: text("What `save_alert` takes."), kind: text("`mail`, `phone`, `slack`, or `hook` for a web address."), name: sometimes(text("What a web address is called.")) })),
      sent30: number("How many messages arrived somewhere in the last 30 days."), lastSent: maybe(moment("When the last of them was written. Null for none.")), waits: sometimes(text("Why it is on hold at the moment.")),
      matching: sometimes(number("How many accounts match right now. Only for `stuck` and `quiet`.")), accounts: sometimes(list("The latest 50 of them.", { account_id: text("The account."), since: moment("Since when it matches."), props: PROPS })), open: text("Its page."),
    },
  },
  get_sent_messages: {
    part: "Accounts", about: "What alerts and summaries sent, where it went, and why something did not arrive.", ask: { limit: "2" },
    more: "[What was sent](../alerts.md#what-was-sent) shows the same on a page.",
    answer: {
      messages: list("The latest first. One message to three places is one entry.", {
        id: maybe(number("The message.")), at: moment("When it was written."), kind: text("The kind of the alert. `weekly`, `monthly`, `broken`, `import` and `erased` come without one."), about: sometimes(text("What it is, when no alert sent it, such as `Summary of the week`.")),
        alert: maybe(group("The alert that sent it. Null when none did.", { id: maybe(text("The alert. Null once it is deleted.")), name: text("What it is called.") })), events: number("How many happenings it is about."), account_id: maybe(text("The account it is about.")), held: sometimes(yes("True when it only says how many others were held back.")),
        subject: maybe(text("Its subject. The words are kept for 30 days, and null after that.")), text: maybe(text("What it said.")), lines: maybe(list("What stood below, such as the accounts that match.", "text")),
        places: list("Where it went.", { kind: text("`slack`, `mail`, `phone`, `hook` for a web address, `none` when there was nowhere to go, or `unknown` when that was not kept."), state: text("`sent`, `waiting` or `failed`."), at: maybe(moment("When it arrived, or when it is tried again.")), why: sometimes(text("Why it did not arrive, or not yet.")) }),
      }),
      next: maybe(number("Send it as `after` to get older ones. Null at the end.")),
    },
  },
  draft_alert: {
    part: "Accounts", about: "Writes an alert without saving it, and says how often it would have come.", ask: { kind: "payment", conditions: '{"from":100}' },
    more: "[Make an alert](../alerts.md#make-an-alert) shows the form that `open` leads to. It is made for assistants. A program can [save an alert](save_alert.md) by itself.",
    answer: {
      name: text("Its name."), rule: text("What it looks for, in words."), last30Days: sometimes(group("How often it would have come in the last 30 days. Only for `event`, `payment` and `trial`.", { times: number("How often it happened."), messages: number("How many messages that would have been.") })),
      matching: sometimes(number("How many accounts match right now. Only for `stuck` and `quiet`.")), traffic: sometimes(group("Only for `traffic`.", { lastHour: number("Visitors of the last hour."), usual: maybe(number("What this hour usually has. Null while there are too few days to say so.")) })),
      message: sometimes(group("What it would say now.", { subject: text("The subject."), text: text("The text."), lines: list("What stands below, such as the accounts that match.", "text"), madeWith: text("What it was made with: something that happened, or an example.") })), open: text("Where somebody looks at it and saves it. Nothing is saved before."), leftOut: sometimes(text("What was too long for that address.")),
    },
  },

  get_bots: {
    part: "Everything else", about: "Which assistants and search engines read your pages, and how often.", ask: { range: "30d" },
    more: "[Visits of bots](../bots.md) says how your server tells of them.",
    answer: {
      connected: yes("False while no server tells of visits by bots."), lastVisit: maybe(moment("The hour of the latest visit.")), ...PERIOD, totals: group("All bots together.", FETCHED), before: sometimes(group("The same in the earlier period.", FETCHED)),
      unconfirmed: number("How many more only said that they were such a bot. `unconfirmed=true` counts them in."), estimated: yes("True when part of the period is only kept by month, so that the figures are worked out from that."),
      hiddenOnPage: sometimes(list("What somebody here has hidden on the page Bots: a bot, a company or a purpose. It is counted in this answer, so the page shows less.", "text")),
      classes: list("By what they come for.", { class: text("`answer`: somebody asked an assistant. `search`: an index is built. `training`: pages are collected for models. `other`: everything else."), ...FETCHED, before: FETCHES_BEFORE }),
      companies: list("By who sends them, the largest first.", {
        company: text("The company."), ...FETCHED, before: FETCHES_BEFORE, last: maybe(moment("The hour of its latest visit.")),
        bots: list("Its bots.", { id: text("The setting `bot` takes it."), name: text("What it calls itself."), class: text("What it comes for."), ...FETCHED, before: FETCHES_BEFORE }),
      }),
      per: PER, series: list("The fetches over time, the oldest first.", { at: text("Where the entry begins, in the time zone of the site."), fetches: number("All of them."), answer: number("Those of assistants for somebody who asked."), search: number("Those for an index."), training: number("Those for models."), other: number("Everything else.") }),
      settings: group("What is counted and shown. [`save_bots`](save_bots.md) changes it.", BOT_SETTINGS), ...OPEN,
    },
  },
  get_bot_pages: {
    part: "Everything else", about: "Which pages bots read, what they looked for in vain, and what they never opened.", ask: { range: "30d", limit: "3" },
    more: "[Visits of bots](../bots.md) shows the same on a page.",
    settings: { limit: "How many pages to list. Left out, it is 50." },
    answer: {
      ...PERIOD,
      pages: list("The most fetched first.", { path: text("The page. `(other pages)` holds those that were too many to keep one by one."), fetches: number("How often it was fetched."), before: FETCHES_BEFORE, bots: list("Who came, the most active first.", "text"), answers: list("What your server answered.", { status: number("The status, such as 200 or 404."), fetches: number("How often.") }) }),
      pagesInAll: number("How many pages there are, also those that are not listed."), next: maybe(text("Give it as `after` for the pages below these. Null when there are none.")), files: list("Files that are meant for bots.", { file: text("`robots.txt`, `llms.txt`, sitemaps or Markdown."), fetches: number("How often it was fetched."), bots: list("Who came.", "text") }),
      neverRead: list("Pages that people opened in the period and that no assistant or search engine ever fetched.", { path: text("The page."), views: number("Page views by people.") }), ...OPEN,
    },
  },
  list_segments: {
    part: "Everything else", about: "Filters that somebody gave a name, to ask other reports with.", ask: {},
    more: "[Segments](../filters.md#segments) says how to make one, and [Filters](../api.md#filters) what each of its filters means.",
    answer: {
      segments: list("All of them, in the order of the menu.", { id: text("Its id. Other reports take it as `segment`, and the name as well."), name: text("Its name."), filters: free("Its filters by their names, as in `{ \"channel\": \"Email\" }`. Of a list, any value fits.") }),
      leftOut: sometimes(text("How many more are about customers. Only for somebody who may not see those.")),
    },
  },
  list_notes: {
    part: "Everything else", about: "What happened on which day: your own notes, releases, mentions and new sites.", ask: { range: "30d" },
    more: "[Notes](../notes.md) says where they come from. The text of releases, commits and mentions was written by others.",
    settings: { limit: "How many notes to list. Left out, it is 50." },
    answer: {
      ...GAP, period: group("The days that were asked for, both included.", { from: day("The first."), to: day("The last.") }), unusual: sometimes(maybe(text("In which way the day was unlike others. Only for a single day, and null when it was not."))),
      notes: list("The newest first.", {
        id: number("The note, for `change_note` and `delete_note`."), day: day("The day it belongs to."), at: sometimes(moment("The moment, when it is known.")), kind: text("`note`, `release`, `commit`, `mention` or `source`, which is the first visit from another site."), text: text("What it says."),
        link: sometimes(text("Where it leads.")), where: sometimes(maybe(text("The place that the link leads to, such as `Bluesky`."))), from: sometimes(text("What found it, such as `github`.")), found_by: sometimes(text("The word that it was found by.")),
      }),
      more: sometimes(yes("True when there are older ones. Ask for an earlier period, or raise `limit`.")),
    },
  },
  get_data_status: {
    part: "Everything else", about: "Whether connected databases and payments are up to date.", ask: {}, list: true,
    more: "[Read from your own Postgres](../database.md) explains what a database tells.",
    answer: {
      name: text("The database, `Stripe`, a name of your own such as `stats.example.com`, `Events` when some of those are missing, or `Visits` when old ones are kept as totals by day."), enabled: yes("Whether it is switched on."), last_ok_at: maybe(moment("When it was last read to its end.")), last_error: maybe(text("What went wrong since.")),
      warnings: list("What is missing or was left out, in sentences.", "text"),
    },
  },
  get_domain: {
    part: "Everything else", about: "Names of your own that the script comes from, and how each of them stands.", ask: {},
    more: "[Visits through your own domain](../own-domain.md) explains the record, and what each state means.",
    answer: {
      script: maybe(text("Where the tag of the site loads the script from now.")), takesNames: yes("Whether this install takes names at all."),
      names: list("The names of the site.", {
        name: text("The name, such as `stats.example.com`."), state: text("`waiting` for a record, `certificate` while that is on its way, `ready`, `broken` when it stopped working, or `removed`."),
        says: text("How it stands and what to do next, in the words of the page."), warning: maybe(text("What is not right although it still works.")),
        records: list("The records that your domain needs for it.", { type: text("`CNAME` or `TXT`."), name: text("The whole name of the record."), value: text("What it holds.") }),
        certificateUntil: maybe(moment("Until when its certificate holds. A new one comes by itself.")), lastVisit: maybe(moment("When a visit last came through it.")),
      }),
      throughSite: maybe(group("The other way, through your own server. Null when no visit came that way since the last start.", { lastVisit: moment("When a visit last came that way."), visitorKnown: yes("Whether your server said whose visit it was.") })),
      open: text("The page in the app."),
    },
  },
  list_links: {
    part: "Everything else", about: "The links with campaign tags that somebody saved.", ask: {}, list: true, more: "[`get_breakdown`](get_breakdown.md) with `by=whole_link` says what each of them brought.",
    answer: {
      id: text("The link."), name: text("Its name."), url: text("Where it leads, with its tags."), source: text("Its `utm_source`."), medium: maybe(text("Its `utm_medium`.")), campaign: maybe(text("Its `utm_campaign`.")), content: maybe(text("Its `utm_content`.")), term: maybe(text("Its `utm_term`.")), added: moment("When it was saved."),
    },
  },
  list_shares: {
    part: "Everything else", about: "The shared pages of a site, and how often each was opened.", ask: {}, list: true, more: "It takes a key with the right to share. [Share from a program](../sharing.md#from-a-program) says how to make and change them.",
    answer: {
      id: text("The id, for `change_share` and `end_share`."), address: text("Its address. Whoever has it sees the page."), name: text("What your team calls it."), shows: list("What it shows, in the words of `make_share`.", "text"), password: yes("Whether it asks for a password. The password itself is never told."),
      endsAt: maybe(moment("Until when it works. Null until somebody ends it.")), ended: yes("Whether its time is over."), views: number("How often it was opened."), lastSeen: maybe(moment("When it was opened last.")), made: moment("When it was made."),
    },
    given: [{ id: "k3Jx0PqLm9Tz7WvB2nRc4a", address: "https://analytics.example.com/share/k3Jx0PqLm9Tz7WvB2nRc4a", name: "Investors", shows: ["web", "sources"], password: false, endsAt: null, ended: false, views: 12, lastSeen: "2026-12-24T09:30:00.000Z", made: "2026-10-01T08:00:00.000Z" }],
  },
  get_delivery: {
    part: "Everything else", about: "Who gets the alerts and summaries of a site by mail.", ask: {}, more: "It takes a key with the right to share. [`save_delivery`](save_delivery.md) and [`save_weekly`](save_weekly.md) change it.",
    answer: { to: list("Who gets them.", "text"), others: list("Who may open the site and gets none.", "text"), week: yes("Whether the summary of each week comes."), month: yes("Whether the summary of each month comes.") },
    given: { to: ["anna@example.com"], others: ["ben@example.com"], week: true, month: false },
  },
  list_exclusions: {
    part: "Everything else", about: "What the site does not count, and what is being removed.", ask: {},
    more: "[Leave your own visits out](../tracking.md#leave-your-own-visits-out) says what each list does, and [`leave_out`](leave_out.md) changes them.",
    answer: {
      pages: list("The pages on the list. `/admin/*` is `/admin` with everything below it.", "text"), hosts: list("The hosts on it, on which your own pages stand.", "text"), countries: list("The countries on it, in two letters.", "text"), addresses: number("How many addresses and ranges are on it. An address can be a person, so they stand on the page of the settings only."),
      leftOut: list("What was left out in the last 30 days, the most first.", { why: text("`page`, `host`, `address` or `country` for one of the lists, and `rush` for what the spam protection held back."), hits: number("How many page views and events that was.") }),
      spamProtection: group("Protection from fake visits that arrive in a rush.", { mode: text("`auto`, `on` or `off`."), on: yes("Whether it holds something back now."), since: sometimes(maybe(moment("Since when it is on, or was the last time. Only while it is on and for a day afterwards."))), until: sometimes(maybe(moment("Until when. Null when somebody switched it on."))) }),
      removal: maybe(group("Visits, events or payments that are being removed, or were in the last day.", { what: text("What was asked for, in words. Without the right for money it does not say whose payments."), gone: number("How many are gone."), of: maybe(number("Of how many. Null for more than 200,000.")), at: moment("When it began."), over: maybe(moment("When it came to its end. Null while it goes on.")), stopped: sometimes(yes("True when somebody stopped it.")) })),
      open: text("The page in the app."),
    },
  },
  get_search_terms: {
    part: "Visitors", about: "What people typed into Google before they came, from Search Console.", ask: { range: "30d" }, more: "Whoever connected Search Console decides in FrondSight whether programs may read this, and it is off until then. [Search Console](../search-console.md) says how to connect it.",
    answer: {
      ...NARROWED, ...PERIOD, by: text("What the list is split by."), property: text("The property at Google."), countedUntil: maybe(day("The last day that Google has counted. Null when it has counted none of these yet.")), total: group("All of it.", FOUND), before: maybe(group("The same in the period before. Null when Google does not say it.", FOUND)),
      rows: list("What brought clicks, the most first.", SOUGHT), unclicked: list("What was shown and nobody clicked, the most shown first.", SOUGHT), rest: maybe(group("Everything beyond the rows. For terms it is also what Google keeps to itself, because few people typed it.", FOUND)),
      left: list("The filters that Google cannot follow, so the numbers are for everybody.", "text"), notes: list("What has to be said beside the numbers, in sentences.", "text"), askedAt: maybe(moment("When Google said it.")),
    },
    given: {
      period: { from: "2026-11-24T23:00:00.000Z", to: "2026-12-24T09:30:00.000Z", timezone: "Europe/Stockholm", comparedWith: { from: "2026-10-26T09:30:00.000Z", to: "2026-11-24T23:00:00.000Z" } }, by: "query", property: "example.com", countedUntil: "2026-12-22",
      total: { clicks: 412, shown: 9800, rate: 0.042, position: 8.4 }, before: { clicks: 380, shown: 9100, rate: 0.0418, position: 8.9 }, rows: [{ value: "answering service", clicks: 96, shown: 1210, rate: 0.0793, position: 3.2, before: { clicks: 81, shown: 1150, rate: 0.0704, position: 3.6 } }],
      unclicked: [{ value: "phone robot", clicks: 0, shown: 64, rate: 0, position: 22.1, before: null }], rest: { clicks: 210, shown: 5400, rate: 0.0389, position: 9.7 }, left: [], notes: [], askedAt: "2026-12-24T06:12:00.000Z",
    },
  },
  get_ad_costs: {
    part: "Customers and money", about: "What was spent on ads, per campaign.", ask: { range: "30d", limit: "3" }, more: "[Ads](../ads.md) says where costs come from. [`get_sources`](get_sources.md) holds them against the visitors and the revenue.",
    answer: {
      ...GAP, period: group("The days that were asked for, both included.", { from: day("The first."), to: day("The last.") }), currency: text("The currency of the site, in which all amounts are."), spent: number("All of it, also what is not listed."), campaigns: number("How many campaigns cost something."),
      rows: list("The most expensive first.", {
        channel: text("The channel."), source: maybe(text("Its `utm_source`.")), campaign: maybe(text("Its `utm_campaign`.")), title: maybe(text("What the ad account calls it.")), spent: number("What it cost in these days."), shown: maybe(number("How often an ad was shown, when the ad account said it.")), clicks: maybe(number("How often one was clicked, by the count of the ad account.")),
      }),
    },
  },
};
// What was cut says so, in every report with such a list.
for (const [name, { cut }] of Object.entries(LISTS)) if (cut) ANSWERS[name].answer.more = sometimes(yes(`There are more than are listed in \`${cut}\`. Ask with a larger \`limit\`, up to ${MOST_ROWS.toLocaleString("en")}, or narrow the question down.`));

