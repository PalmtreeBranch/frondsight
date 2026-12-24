/**
 * The addresses that take data, with a sentence for every field of a request and of its answer. The pages of the API and its
 * description for programs are made from this. A test sends each example to the real address and holds the answer against it.
 */
import { RIGHTS, type Right } from "../auth/roles.ts";
import { day, free, group, list, maybe, moment, number, sometimes, text, yes, type Field, type Fields } from "./answers.ts";

export interface Taking {
  title: string; /** For the list of all addresses. */ about: string; /** The first sentences of its page, without links. */ says: string; /** What else to read, as Markdown. */ more: string;
  /** Which key it wants. */ key: string; /** How much goes into one request, and how many may come. */ much: string;
  /** What stands in the body, and the name under which a list of them may come. */ body: Fields; several?: string; /** In the address, behind a question mark. */ query?: Fields;
  send: Record<string, unknown>; answer: Fields; given: Record<string, unknown>;
  /** Answers that only this address gives, beside those that all have in common. */ errors?: [status: number, means: string][];
}

const needed = (one: Field): Field => ({ ...one, needed: true });
const DROPPED = list("Properties that were left out, because they looked like personal data or there were more than 30 of them.", "text");
const WRONG = (what: string) => list(`What was wrong with single ${what}. The others are stored.`, { index: number("Which one it was, counted from 0."), message: text("What was wrong with it.") });
const IGNORED = list("Fields that were thrown away unread, such as `email`.", "text"), HINT = sometimes(text("What would make it better, such as sending the visit."));
const COUNTS = (what: string): Fields => ({
  accepted: number("How many were stored."), duplicates: number("How many were there already, by their `id`, with nothing new."), erased: number("How many were left out, because their account, person or payment was erased or taken out."), unknownVisits: number("How many named a visit that is not here. They are stored all the same."),
  errors: list(`What was wrong with single ${what}. The others are stored.`, { index: number("Which one it was, counted from 0."), field: text("The field. Empty when it is about all of it."), message: text("What was wrong with it.") }), droppedProps: DROPPED, error: sometimes(text("The first of `errors`, when nothing was stored.")),
});
const PROPS_IN = "Up to 30 properties: text up to 200 characters, numbers, and true or false. A list or an object in it is left out.";
const ORIGIN: Fields = {
  utm_source: sometimes(text("The tags of the link.")), utm_medium: sometimes(text("The tags of the link.")), utm_campaign: sometimes(text("The tags of the link.")), utm_content: sometimes(text("The tags of the link.")), utm_term: sometimes(text("The tags of the link.")),
  referrer: sometimes(text("The site that the link stood on, as an address or as a domain.")), landing_path: sometimes(text("The first page.")), channel: sometimes(text("The channel, when you know it better than the tags do.")),
};
const needs = (right: Right) => `One that may do this: ${RIGHTS[right].label.toLowerCase()}. The set Server can.`;

export const TAKES: Record<string, Taking> = {
  events: {
    title: "Send events", about: "What somebody did, told by your server, with a revenue when it was a payment.", key: needs("send"), much: "Up to 100 events and 1 MB in one request, and 1,200 requests a minute.",
    says: "Tells of one event, or of up to 100 as a list or in `events`. An event belongs to an account, a person or a visit.", several: "events",
    more: "[Send events from your server](../server.md) has a small library for JavaScript that puts events together and tries again by itself. [Events](../events.md) says which ones are worth sending.",
    body: {
      event: needed(text("The name, up to 80 characters. Lowercase words with underscores work best.")), accountId: text("Your own id for the account. One of `accountId`, `userId` and `visit` is needed."), userId: text("Your own id for the person."),
      id: text("Your own id for the event. The same id is stored once, so a request can be sent again."), timestamp: moment("When it happened, as ISO 8601 or in seconds since 1970. Left out, it is now."), props: free(PROPS_IN),
      revenue: number("An amount in whole units, so 49 and not 4900. A refund is below zero, or goes to `/api/v1/payments`. Leave it out when a payment provider tells of the same payment, or it counts twice."), currency: text("Three letters. Left out, it is the currency of the site."), renewal: yes("With `revenue`: whether a subscription goes on by it."), refunded: yes("Only beside a `revenue` below zero. With one above zero it is refused."), path: text("The page it happened on."), visit: text("`frondsight.visit` from the page. The event belongs to that visit then. With an account or a person beside it, the visit and the source it came from belong to them."),
    },
    send: { events: [{ event: "signup_completed", accountId: "org_1", userId: "user_7", id: "signup:org_1" }, { event: "invoice_paid", accountId: "org_1", revenue: 49, currency: "EUR", id: "invoice:2041" }] },
    answer: { accepted: number("How many were stored."), duplicates: number("How many were there already, by their `id`."), erased: number("How many were left out, because their account or person was erased."), unknownVisits: number("How many named a visit that is not here, for example because an ad blocker stopped the script. They are stored all the same when they have an `accountId` or a `userId`."), errors: WRONG("events"), droppedProps: DROPPED },
    given: { accepted: 2, duplicates: 0, erased: 0, unknownVisits: 0, errors: [], droppedProps: [] },
  },
  payments: {
    title: "Send payments", about: "Payments, refunds and trials from any provider, told by your server, with or without an account.", key: `${needs("send")} Taking payments out needs the right "${RIGHTS.remove.label}".`, much: "Up to 100 payments and 1 MB in one request. Payments share the 1,200 requests a minute with events.",
    says: "Tells of one payment, or of up to 100 as a list or in `payments`. The same `id` counts once, so a request can be sent again. Nobody has to be named: a payment without a visit or an account is money without a source. Names and email addresses are thrown away unread.", several: "payments",
    more: "[From your own server](../payments.md#from-your-own-server) says how to refund, how to keep the visit until somebody pays, and how to take a payment out again with `DELETE` at the same address. A call that was written for DataFast works here as it is.",
    body: {
      id: needed(text("The number of the payment where it was taken. `transaction_id` is the same.")), amount: number("What was paid, in whole units, so 29.99 and not 2999. A refund without it gives back all that is left, and 0 begins a free trial."), currency: text("Three letters. Left out, it is the currency of the site, and for a refund that of its payment."),
      visit: text("`frondsight.visit` from the page. It gives the payment its source."), accountId: text("Your own id for the account."), userId: text("Your own id for the person."), customer: text("The number of the customer where the payment was taken. `customer_id` is the same. What they pay later finds the same account."),
      renewal: yes("Whether a subscription goes on by it. Such a payment brings no new customer."), refunded: yes("Whether the money went back."), of: text("For a refund with an `id` of its own: the `id` of the payment that it gives back. Without it, `id` is that of the payment."), is_free_trial: yes("Whether a free trial begins, with nothing paid yet."),
      timestamp: moment("When it was paid, as ISO 8601 or in seconds since 1970. Left out, it is now."), plan: text("What was bought, as reports call it."), props: free(PROPS_IN),
    },
    send: { payments: [{ id: "PAY-4711", amount: 29.99, currency: "EUR", customer: "8841" }, { id: "REF-12", refunded: true, of: "PAY-4711", amount: 10 }] },
    answer: { ...COUNTS("payments"), ignored: IGNORED, hint: HINT },
    given: { accepted: 2, duplicates: 0, erased: 0, unknownVisits: 0, ignored: [], droppedProps: [], errors: [] },
  },
  subscriptions: {
    title: "Send subscriptions", about: "How a subscription stands now, for recurring revenue, trials and who left.", key: `${needs("send")} Taking one out needs the right "${RIGHTS.remove.label}".`, much: "Up to 100 subscriptions and 1 MB in one request. They share the 1,200 requests a minute with events.",
    says: "Tells how one subscription stands now, or up to 100 as a list or in `subscriptions`. Send it when something changes, or all of them once a night: what is the same changes nothing. What came in stands apart from it, so send the payments as well.", several: "subscriptions",
    more: "[From your own server](../payments.md#subscriptions) has an example. `DELETE` at the same address with `?id=` takes one out.",
    body: {
      id: needed(text("The number of the subscription, the same each time.")), status: needed(text("`trial`, `active`, `late`, `paused` or `ended`.")), accountId: text("Your own id for the account. One of `accountId`, `userId`, `customer` and `visit` is needed."), userId: text("Your own id for the person."), customer: text("The number of the customer where they pay."), visit: text("`frondsight.visit` from the page."),
      monthly: number("What it is worth a month, without tax. This, or `amount` and `interval`."), amount: number("What is paid each time."), interval: text("How often: `week`, `month`, `quarter` or `year`."), currency: text("Three letters. Left out, it is the currency of the site."), plan: text("The name of the plan."),
      startedAt: moment("When it began. Left out, it is the time of the first call."), trialEndsAt: moment("When the trial ends."), endsAt: moment("When it ends, for one that was cancelled and still runs."), endedAt: moment("When it ended."), timestamp: moment("When it stood like this. Something older than what is known is refused. Left out, it is now."),
    },
    send: { id: "sub-81", accountId: "org_1", status: "active", plan: "Pro", amount: 290, interval: "year", currency: "EUR" },
    answer: { ...COUNTS("subscriptions"), ignored: IGNORED },
    given: { accepted: 1, duplicates: 0, erased: 0, unknownVisits: 0, ignored: [], droppedProps: [], errors: [] },
  },
  identify: {
    title: "Describe an account", about: "The plan of an account, its size, or where it came from, without counting as something it did.", key: needs("send"), much: "One account or person and 100 kB in one request, and 1,200 requests a minute.",
    says: "Sets properties of an account or a person. What you send replaces what was there under the same name, and what you leave out stays. It does not count as activity.",
    more: "[Accounts](../accounts.md) shows what becomes of them. A property of an account can split a funnel and most reports.",
    body: {
      accountId: text("Your own id for the account. This or `userId` is needed."), userId: text("Your own id for the person."), accountProps: free(`About the account, such as its plan. ${PROPS_IN}`), userProps: free("The same about the person."),
      accountCreatedAt: moment("When the account was created, if that was before you began to send."), visit: text("`frondsight.visit` from the page where they signed up. It ties that visit to the account."), attribution: group("Where the account came from, when you noted that yourself. It wins over the visits.", ORIGIN),
    },
    send: { accountId: "org_1", accountProps: { plan: "pro", seats: 12 }, accountCreatedAt: "2026-03-01T09:00:00Z", attribution: { utm_source: "newsletter", utm_medium: "email", referrer: "https://example.org" } },
    answer: {
      ok: yes("Always true. What went wrong comes with another status."), account: maybe(text("The id of the account it was stored under. Null when you named only a person and nobody has said yet which account they are in. What you sent about the account is not kept then.")), user: maybe(text("The id of the person. Null when you named none.")),
      visit: maybe(text("`joined` when the visit is theirs now, `unknown` when it is not here, and `taken` when it belongs to somebody else already. Null when you named none.")), created: yes("Whether the account is new here."), droppedProps: DROPPED,
    },
    given: { ok: true, account: "org_1", user: null, visit: null, created: true, droppedProps: [] },
  },
  leads: {
    title: "Send leads", about: "Who asked for something, and later what became of it, also for calls and bookings.", key: needs("send"), much: "Up to 100 leads and 1 MB in one request. Leads share the 1,200 requests a minute with events.",
    says: "Tells of one lead, or of up to 100 as a list or in `leads`. Send the same `id` again when something changed: what you send replaces what was there, and what you leave out stays.", several: "leads",
    more: "[Leads from your server](../server.md#leads) says how a form and your server talk about the same lead.",
    body: {
      id: text("Your own id for the request, the call or the booking. One of `id`, `kind` and `visit` is needed."), kind: text("What they asked for, in your own words, such as `Demo request`."), status: text("How far it got, in your own words, such as `called` or `won`."),
      visit: text("`frondsight.visit` from the page, or what the hidden field `frondsight_visit` held."), accountId: text("The account that the lead became."), userId: text("The person that the lead became."), timestamp: moment("When they asked, as ISO 8601 or in seconds since 1970. Left out, it is now."),
      path: text("The page they asked on."), props: free(PROPS_IN), attribution: group("Where a lead without a visit came from, such as a call to a number that stands in one ad.", ORIGIN),
    },
    send: { id: "call_81", kind: "Phone call", status: "new", props: { minutes: 4 }, attribution: { utm_source: "facebook", utm_medium: "paid_social", utm_campaign: "autumn-video" } },
    answer: { added: number("How many are new."), updated: number("How many were there already, and are changed now."), erased: number("How many were left out, because their account or person was erased."), errors: WRONG("leads"), droppedProps: DROPPED },
    given: { added: 1, updated: 0, erased: 0, errors: [], droppedProps: [] },
  },
  spend: {
    title: "Send what ads cost", about: "The cost of a day and a campaign, so that reports can hold it against what it brought.", key: "One that may do this: send ad costs. The sets Costs only and Server can.", much: "Up to 1,000 rows and 1 MB in one request, and 60 requests a minute.",
    says: "Saves costs, one row for each day and campaign. The same day and campaign again replaces the amount, so a program can send the last week every day. An amount of 0 takes away what was there.", several: "rows",
    more: "[What ads cost](../ads.md) has ready scripts for Google and others. A program that found nothing to send can say `{\"source\": \"google\", \"rows\": []}`, so that nobody is told it has stopped.",
    body: {
      date: day("The day. This, or `from` and `to`, is needed."), from: day("The first day, for a longer period."), to: day("The last day."), amount: needed(number("What was paid, in whole units. 0 takes away what was there.")), currency: text("Three letters, when the site counts other currencies as well. Left out, it is the one of the site."),
      source: text("The `utm_source` of the ads, such as `google`. This or `channel` is needed."), campaign: text("The name of the campaign."), campaignId: text("Its number in the ad account, in quotes. With it a cost finds its campaign after a new name too."), channel: text("The channel, such as `Paid search`."),
      clicks: number("How often the ads were clicked."), impressions: number("How often they were shown."), id: text("Your own id for the row. The same id replaces the row, whatever else is in it."),
    },
    send: { rows: [{ date: "2026-12-01", source: "google", campaign: "spring-launch", campaignId: "21837465910", amount: 250, clicks: 120, impressions: 4100 }] },
    answer: {
      saved: number("How many rows are saved, also those that were right already."), removed: sometimes(number("How many were taken away by an amount of 0.")), errors: list("What was wrong with single rows. The others are saved.", { index: number("Which one it was, counted from 0."), error: text("What was wrong with it.") }),
      notes: sometimes(list("What else there is to say.", "text")),
      overlaps: sometimes(list("Costs that were saved before for some of the same days and ads, and that these rows do not replace. Both count.", { channel: text("The channel."), source: maybe(text("The source.")), campaign: maybe(text("The campaign.")), from: day("The first day."), to: day("The last day."), amount: maybe(number("What they add up to. Null when that is too much to add up.")) })),
    },
    given: { saved: 1, errors: [] },
  },
  notes: {
    title: "Write a note", about: "What happened on a day, such as a release, so that it stands on the chart.", key: needs("notes"), much: "Up to 100 notes and 1 MB in one request. Notes share 60 requests a minute with costs.",
    says: "Writes one note, or up to 100 as a list. With a `key` of your own the same note is written once, so a build can run again.",
    more: "[Notes](../notes.md) shows where they appear, and how releases come from GitHub or GitLab by themselves.",
    body: {
      text: text("What happened, up to 500 characters. This or `link` is needed."), link: text("An address that begins with https."), kind: text("`note`, `release`, `commit` or `mention`. Left out, a link to a post is a mention and everything else a note."),
      day: day("The day, in the time zone of the site."), time: text("The time on that day, such as `09:30`."), at: moment("The moment, in place of `day` and `time`. Without any of them it is now."), key: text("Up to 128 characters that you make up. The same key twice makes one note."),
    },
    send: { text: "Version 2.4", kind: "release", key: "v2.4" },
    answer: { notes: list("One for each note that you sent, in the same order.", { id: maybe(number("The note. Null for one that somebody has deleted.")), added: yes("False when it was there already.") }) }, given: { notes: [{ id: 812, added: true }] },
  },
  crawls: {
    title: "Send visits of bots", about: "Which bots fetched which page, told by your server or the network in front of it.", key: "One that may do this: send visits of bots. The sets Bots only, Plugin and Server can.", much: "Up to 10 MB in one request, plain or packed with gzip, and 1,200 requests a minute. A list in JSON may have 1 MB, and one record a line has no such limit.",
    says: "Tells of one request that a bot made to your site, of several as a list, or of many with one JSON object a line. Lines from the log of Nginx or Apache are read too. Requests by people are left out and not stored.",
    more: "[Visits of bots](../bots.md) has ready files for Cloudflare, Next.js, WordPress, Nginx and others.",
    query: { site: text("The address of your site, for lines of a log that do not name it.") },
    body: {
      url: needed(text("The whole address that was fetched.")), ua: needed(text("The user agent of the request.")), ip: text("The address that the request came from. It is held against the addresses of the bot's maker and then forgotten. Without it no visit is confirmed."), method: text("`GET` or `HEAD`. Others are left out."),
      status: number("What your server answered, such as 200."), time: moment("When it was, as ISO 8601 or in seconds since 1970. Left out, it is now."), id: text("Your own id for the request. Two records with the same id in one body are one visit."),
    },
    send: { url: "https://example.com/pricing", method: "GET", status: 200, ua: "GPTBot/1.4 (+https://openai.com/gptbot)", ip: "203.0.113.7" },
    answer: {
      visits: number("How many visits of bots were in it."), left: free("How many records were left out, by the reason: `not_a_bot`, `left_out` in your settings, `method`, `other_host`, `file`, `time`, `twice`, `unproven` or `unreadable`."),
      hint: sometimes(text("What to change, when lines could not be read.")),
    },
    given: { visits: 1, left: {} }, errors: [[415, "The body is packed in another way than gzip."]],
  },
  erase: {
    title: "Erase an account or a person", about: "Everything about one account, one person or one visitor who agreed to be recognised, removed for good.", key: needs("erase"), much: "One id in one request, and 60 requests a minute.",
    says: "Removes an account with its people, visits, events, leads and payments, or one person, or what was seen of one visitor who agreed to be recognised. It cannot be undone. Call it when somebody asks you to delete their data. It also works after a plan has ended.",
    more: "[What is deleted](../privacy.md#delete-someone), and what stays so that it cannot come back.",
    body: { accountId: text("Your own id for the account. One of these three is needed, and only one."), userId: text("Your own id for the person."), visitorId: text("The id that [a visitor who agreed](../privacy.md#a-visitor-who-agreed) has in their browser.") }, send: { accountId: "org_1" },
    answer: { ok: yes("Always true. What went wrong comes with another status."), found: yes("False when nothing was stored under this id."), eventsDeleted: number("How many events went with it."), visitsDeleted: sometimes(number("How many visits went with it. Only with a `visitorId`.")) }, given: { ok: true, found: true, eventsDeleted: 214 },
  },
};
