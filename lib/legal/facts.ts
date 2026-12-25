import { CEILING, CLOSE_DAYS, COLLECT_DAYS, HISTORY_MONTHS, KEEP_DAYS, LAUNCH_EVENTS, LAUNCH_MONTHS, LIFTED, PAST_DUE_DAYS, plans, TRIAL_DAYS, TRIAL_EVENTS } from "../billing/plans.ts";
import { billingReady, billingSettings, operator, ownSite, supportEmail } from "../operator.ts";
import { IN_TRIAL, PER_SITE, PER_WORKSPACE } from "../workspace/caps.ts";

const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/** A small number as a word, as in "three times". */
export const word = (n: number) => WORDS[n] ?? n.toLocaleString("en");
/** "1 day" and "14 days". */
export const many = (n: number, what: string) => `${n.toLocaleString("en")} ${what}${n === 1 ? "" : "s"}`;
/** How long before a change of the terms or a new subprocessor the customers are told. It stands in clause 7.7 as well. */
export const NOTICE_DAYS = 30;
/** What an event may take up on average, in kB: EVENT_BYTES in lib/usage/meter.ts, which is where a month becomes full. */
export const EVENT_KB = 2;
/** When deleted data is gone from the backups as well. No days at all means that there are none, and whoever relies on us has to know that. */
export const goneAfter = (days: number) => (days ? `gone from our backups after at most ${many(days, "day")}` : "in no backup");
export const NO_BACKUPS = "We make no backups. What is lost in a failure stays lost, so keep a download of what you cannot do without.";

/**
 * What the public pages and the legal texts claim, by name. A number in a claim comes from the constant or the setting that
 * enforces it, so what we say and what we do cannot drift apart. Every claim stands on its own and speaks to the customer.
 * One that has nothing to say on this install is an empty text: a service without billing has no trial, for example.
 */
export function facts() {
  const paid = billingReady(), { tax } = billingSettings(), who = operator(), support = supportEmail();
  const withPlans = (text: string) => (paid ? text : "");
  return {
    // The trial.
    trial: withPlans(`You can try everything for ${many(TRIAL_DAYS, "day")}. No card is needed.`),
    trialEnds: withPlans("Nothing is charged after the trial unless you have chosen a plan."),
    trialOnce: withPlans("Everybody gets one trial. A second workspace needs a plan from the start."),
    trialRoom: withPlans(`The trial takes in up to ${many(TRIAL_EVENTS, "event")} a month, and as many from before it. It has room for ${many(IN_TRIAL.databases, "database")} and ${many(IN_TRIAL.alerts, "alert")}. A plan has room for ${many(PER_WORKSPACE.databases, "database")} and ${many(PER_WORKSPACE.alerts, "alert")}, with at most ${PER_SITE.databases} and ${PER_SITE.alerts} for one site.`),
    trialPlan: withPlans("If you choose a plan during the trial, you pay from the day on which the trial ends. If at most two days of it are left, you pay from the day on which you choose. If you cancel before the first payment, nothing is charged."),

    // What it costs, and who sells it.
    price: paid ? `Plans start at €${plans[0].month} a month.` : "There are no plans here, and nothing to pay.",
    yearly: withPlans(`A year costs as much as ${word(plans[0].year / plans[0].month)} months.`),
    vat: withPlans(tax === "off" ? "Prices are in euros. No VAT is added to them." : "Prices are in euros and without VAT. Where VAT applies, it is added at checkout."),
    seller: withPlans(tax === "managed" ? "Stripe sells the plans in its own name, through its service Link. LINK.COM stands on your card statement, and at checkout you may see the price in your own currency." : who ? `You buy from ${who.name}. Stripe takes the payment.` : ""),
    renews: withPlans("A plan renews by itself, every month or every year, until you cancel it."),
    cancel: withPlans("You can cancel on any day. The plan then runs to the end of the time you have paid for, and until that day you can change your mind."),
    change: withPlans("You can change your plan on any day. What is left of the old one counts towards the new one, and you see the amount before you agree."),
    failed: withPlans(`When a payment fails, you have ${many(PAST_DUE_DAYS, "day")} to pay it. Until then everything goes on as before.`),
    refund: withPlans("Cancelling does not pay back what is left of a month or a year."),
    invoices: withPlans("The Plan tab of your workspace leads to your invoices and to the way you pay."),
    business: "This service is for businesses, not for consumers.",
    alone: "Whoever works for themselves counts as a business. Write your own name where it asks for the company.",

    // What counts, and what happens when it is a lot.
    counted: "An event is one thing that happened and was stored: a page view, an action you track, a lead, a payment, a refund, a change of a subscription, or an event read from your own database.",
    free: "Accounts, people, bots that we recognise, what you choose to leave out, visits from domains that are not on your list, and anything that arrives twice do not count.",
    bots: withPlans("Visits of bots that your server tells us about have a room of their own, as large as your plan."),
    month: "An event counts in the month in which it happened, in UTC.",
    past: withPlans(`What happened before you came to us uses up no month. There is room for ${HISTORY_MONTHS} times the monthly events of your plan.`),
    over: paid ? "When you go over your plan, we keep counting and ask you to choose a larger one. There is never a bill for extra use." : "There is no monthly limit on events.",
    ceiling: withPlans(`Collecting stops at ${word(CEILING)} times your plan, until the next month begins. That is a guard against loops and abuse.`),
    // `roomForLaunch` in lib/usage/launch.ts holds the conditions.
    launch: withPlans(`Once in ${word(LAUNCH_MONTHS)} months we make room for a good launch by ourselves. Until that month ends, visits are counted up to ${word(LIFTED)} times your plan, and at most up to ${many(LAUNCH_EVENTS, "event")}. It takes a plan that is paid for, and free room on our servers. It waits while spam protection is on for one of your sites.`),
    size: withPlans(`A month is also full when what is stored for it takes up ${EVENT_KB} kB for each event of ${word(CEILING)} times your plan. Accounts, people, leads, subscriptions and ad spend count towards that too.`),
    slowed: withPlans("While a month is over your plan, some of what the script sends is left out when very much comes from one IP address, such as a large office."),
    gaps: withPlans("Your reports name the days on which events were left out because a month was full or over your plan."),
    room: `A workspace has room for ${many(PER_WORKSPACE.sites, "site")} and ${PER_WORKSPACE.people} people.`,
    people: "Everybody in a workspace sees all of its sites, or only those that you choose for them.",

    // Keeping, leaving and deleting.
    history: `Visits and events are kept for ${many(HISTORY_MONTHS, "month")}, or for a shorter time that you choose. After that their totals by day stay, until you delete them or switch that off. Older visits and events are not taken in. Payments, subscriptions, leads and accounts stay until you delete them.`,
    ended: withPlans(`When a trial or a plan is over, the reports close. We go on collecting for ${many(COLLECT_DAYS, "day")} and keep your data for ${KEEP_DAYS}, so you can come back or take it with you.`),
    leave: paid ? `You can leave on any day. Cancel your plan, and your data can be downloaded for ${many(KEEP_DAYS, "day")} after it ends. Delete your workspace, and it goes sooner.` : "You can leave on any day. Download your data, and delete your workspace.",
    export: "An admin can download the data of a site on any day, one file for each kind of data, with every value as it is stored. FrondSight cannot read these files back in yet.",
    deleting: `A site or a workspace that you delete is closed at once, and its data is deleted ${many(CLOSE_DAYS, "day")} later. Until then we can bring it back.`,
    backups: who ? `What is deleted is ${goneAfter(who.backupDays)}.` : "",
    erase: `You can erase one customer, one person or one visitor by their id. What you erase can no longer be read here${who ? `, and it is ${goneAfter(who.backupDays)}` : ""}.`,

    changes: `We write to all admins at least ${many(NOTICE_DAYS, "day")} before our terms change, or another company gets to handle your data.`,

    // What is seen of a visitor. Annex II in dpa.ts names the same things in full.
    visit: "Of each visit we keep the time, the pages, where it came from with its campaign and the kind of ad click, the country, the region and the city, the device, the browser and the operating system. Where the site keeps the ids of clicks on ads and the visitor agreed, we keep that id for 90 days. Once your site says who is signed in, the person and the account too. What is typed into a form is not recorded, and there are no recordings of sessions.",
    // Without an agreed id, the first visit of the day gets the credit for a signup. `attributeAccounts` in lib/ingest/identity.ts does that.
    ties: "One more line of yours says who is signed in, and ties a customer to the visit that brought them.",
    cookies: "The script sets no cookies. Only when you tell it that a visitor agreed does it keep an id in their browser. Without that, whoever comes back on another day counts as new, and only the day of the signup is known.",

    // Privacy.
    region: who?.region ? `Your data ${who.backupDays ? "and its backups are" : "is"} kept in ${who.region}.` : "",
    companies: !who ? "" : who.subprocessors.length ? "The companies that handle your data for us are listed in the data processing agreement." : "No other company handles your data for us.",
    agreement: "The data processing agreement is part of signing up. It holds the standard contractual clauses of the European Commission, word for word.",
    address: "An IP address is used, in memory, to work out the place and an id for one day, and to leave out visits that you do not want counted. It is not stored with your data. The list of what you leave out can hold addresses that you typed yourself.",
    mistakes: "Emails and phone numbers that arrive by mistake are dropped where we recognise them. That is a safety net, not a guarantee.",
    pages: `These pages set no cookies unless you sign up or sign in, and load nothing from other companies.${ownSite() ? " We count the visits to them with FrondSight itself." : ""}`,

    // What reaches you without looking.
    alerts: "Say once what counts as stuck and what as quiet, and FrondSight tells you by email, in a chat or on your phone when an account gets there. You are told once, and not again every morning.",
    summary: "Switch on the summary, and on Mondays you get the week in a few sentences.",

    // Where the numbers come from.
    database: "You can connect your own Postgres database. We read the columns that you pick, over an encrypted connection, with a user that can only read.",
    stripe: "You can connect your own account at Stripe, Polar, Paddle, Dodo Payments, Creem, WooCommerce or Shopify. We read payments and subscriptions there, and change none of them. Names, emails and card details of your customers are not stored.",
    secrets: "The address of your database and the keys of your payment providers are stored encrypted, and they are not shown again.",
    assistants: "You can connect Claude or another assistant. It sees the same reports as you do. It can change something only if you allow that when you connect it.",
    blocked: "A browser can block the script, and anybody can send made-up events to a public address. What your server, your database and your payment providers tell us does not have that weakness.",
    selfhost: "You can also run FrondSight on your own server. It is the same code, it costs nothing, and there is no limit on events.",
    support: support ? `Help in the app says what the open page is for and searches the docs. It also begins a mail to ${support} for you, with the site and the page in it.` : "",
  };
}
/** The name of a claim. */
export type Fact = keyof ReturnType<typeof facts>;
