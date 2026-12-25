/**
 * What a program can change over HTTP: an example, and a sentence for every field of the answer. The fields that go in come from
 * the list of changes itself. The pages of the API and its description for programs are made from this, and a test sends each example.
 */
import { ANSWERS, BOT_SETTINGS, day, free, FUNNEL, group, list, maybe, moment, number, sometimes, STEP, text, yes, type Fields } from "./answers.ts";

export interface Changing { /** For the list of all addresses. */ about: string; /** What else to read, as Markdown. */ more: string; send: Record<string, unknown>; answer: Fields; given: Record<string, unknown> }

const DRY = sometimes(yes("True when it was only tried, with `dry`.")), GUIDE = "[Alerts and summaries](../alerts.md#from-a-program)", ID = "6f22e18d-5ecb-4574-b065-12a7159ee084", SEGMENTS = "[Segments](../filters.md#segments)", NORDICS = { country: ["SE", "NO", "DK", "FI"] };
const EVENTS = "[Events](../events.md#name-note-and-colour)", FUNNELS = "[Funnels](../funnels.md#from-outside)", OTHER = "0d5a4c1b-93f7-4a86-8a52-6f0c2e7b91d4", STEPS = [{ page: "/pricing" }, { event: "signup_completed" }, { event: "paid" }];
const EVENT: Fields = { event: group("As it is shown now, or as it would be with `dry`.", { name: text("The name that it is sent with. It never changes."), title: maybe(text("What people read. Null while nobody gave it a name.")), note: maybe(text("What people here wrote about it.")), color: maybe(text("The colour of its line in charts. Null leaves the choice to FrondSight.")), hidden: yes("Whether it is out of lists and menus.") }) };
const SAVED: Fields = { funnel: group("As it is kept, or as it would be with `dry`.", { id: sometimes(text("Its id. A new one that was only tried has none.")), name: text("Its name."), ...FUNNEL, ordering: text("`sequential` when the order of the steps matters, and `any` when it does not."), steps: list("The steps, first to last.", STEP), off: yes("Whether it is switched off.") }) };
const PRICING = { id: ID, name: "Pricing to payment", counts: "mixed", ordering: "sequential", window_hours: 720, steps: STEPS, off: false };
const LEAVING = "[Leave your own visits out](../tracking.md#leave-your-own-visits-out)", REMOVING = "[Remove visits that were counted](../tracking.md#remove-visits-that-were-counted)";
const REMOVED: Fields = { found: text("How much fits."), what: text("What was asked for, in words."), removing: yes("Whether it is going now. [`list_exclusions`](list_exclusions.md) says how far it is. False with `dry`.") };
const NOTES = "[Notes](../notes.md)", NOTE: Fields = { id: number("Its id."), day: day("The day it belongs to."), at: sometimes(moment("The moment, when it is known.")), kind: text("What it is, such as `release`."), text: text("What it says."), link: sometimes(text("Where it leads.")) }, GIVEN = { link: "https://example.com/changes", id: 12, day: "2026-12-24", at: "2026-12-24T09:30:00.000Z", kind: "release" };
const SETTINGS: Fields = { name: text("Its name."), domains: list("Its domains.", "text"), timezone: text("Its time zone."), currency: text("Its currency."), convert: yes("Whether amounts in others are converted into it. When not, they are in no sum."), aim: maybe(text("What it is there for.")) };
const SHARING = "[Share from a program](../sharing.md#from-a-program)", PAGE_ID = "k3Jx0PqLm9Tz7WvB2nRc4a", PAGE: Fields = { name: text("What your team calls it."), shows: list("What it shows.", "text"), password: yes("Whether it asks for a password.") };
const PROGRAM = "../payments.md#from-a-program", DID: Fields = { did: sometimes(text("What was done, in words.")), dry: DRY, would: sometimes(text("With `dry`, what would be done, in words.")) };
export const CHANGES: Record<string, Changing> = {
  save_alert: {
    about: "Adds an alert or changes one, so that a script can run again.", more: `${GUIDE} has the other changes.`,
    send: { name: "Large payments", kind: "payment", conditions: { from: 500 }, text: "{{account}} paid {{amount}}." },
    answer: {
      id: maybe(text("The alert. Null for a new one that was only tried.")), added: sometimes(yes("True for a new one, false for one that was changed.")), name: text("Its name."), rule: text("What it looks for, in words."), enabled: yes("Whether it is switched on."),
      open: sometimes(text("Its page.")), dry: DRY, would: sometimes(text("With `dry`: `add` or `change`.")),
    },
    given: { id: ID, added: true, name: "Large payments", rule: "Every payment from EUR 500", enabled: true, open: `https://analytics.example.com/your-site-id/alerts/${ID}` },
  },
  switch_alert: {
    about: "Pauses an alert, or lets it go on.", more: `${GUIDE} has the other changes.`, send: { name: "Large payments", on: false },
    answer: { id: text("The alert."), name: text("Its name."), enabled: yes("Whether it is switched on now."), changed: yes("False when it was like that already."), dry: DRY }, given: { id: ID, name: "Large payments", enabled: false, changed: true },
  },
  delete_alert: {
    about: "Deletes an alert. What it has sent stays in the list of messages.", more: `${GUIDE} has the other changes.`, send: { name: "Large payments" },
    answer: { id: text("The alert."), name: text("Its name."), deleted: yes("False when it was only tried."), dry: DRY }, given: { id: ID, name: "Large payments", deleted: true },
  },
  save_weekly: {
    about: "Switches the summary of each week and of each month on or off.", more: "[Summaries](../alerts.md#summaries) says what stands in them.", send: { week: true, month: false },
    answer: { week: yes("Whether the summary of each week comes."), month: yes("Whether the summary of each month comes."), dry: DRY }, given: { week: true, month: false },
  },
  save_segment: {
    about: "Keeps filters under a name, or changes a segment that is there.", more: `${SEGMENTS} says what one is for, and [Filters](../api.md#filters) how each filter is written.`, send: { name: "Nordics", filters: NORDICS },
    answer: { segment: group("As it is kept, or as it would be with `dry`.", { id: text("Its id. Every report with filters takes it as `segment`, and the name as well."), name: text("Its name."), filters: free("Its filters.") }) },
    given: { segment: { id: ID, name: "Nordics", filters: NORDICS } },
  },
  delete_segment: {
    about: "Deletes a segment, for everybody who can open the site.", more: `${SEGMENTS} says what one is for.`, send: { segment: "Nordics" },
    answer: { deleted: group("Which one it was, or would be with `dry`.", { id: text("Its id."), name: text("Its name.") }) }, given: { deleted: { id: ID, name: "Nordics" } },
  },
  name_event: {
    about: "Gives an event a name for people to read, a note and a colour.", more: `${EVENTS} says where it shows.`, send: { event: "demo_booked", title: "Booked a demo", note: "Sent when the form on /demo is saved", color: "teal" },
    answer: EVENT, given: { event: { name: "demo_booked", title: "Booked a demo", note: "Sent when the form on /demo is saved", color: "teal", hidden: false } },
  },
  hide_event: {
    about: "Takes an event out of lists and menus, or brings it back.", more: "[Events](../events.md#hide-one) says what goes on with a hidden one.", send: { event: "demo_booked" },
    answer: EVENT, given: { event: { name: "demo_booked", title: "Booked a demo", note: "Sent when the form on /demo is saved", color: "teal", hidden: true } },
  },
  save_bots: {
    about: "Changes which visits of bots are counted, and what the page Bots shows.", more: "[Visits of bots](../bots.md) says what each purpose is.", send: { off: ["class:training"] },
    answer: { settings: group("As they are now, or as they would be with `dry`.", BOT_SETTINGS), noLongerCounted: sometimes(list("What is not counted from now on, by name.", "text")), countedAgain: sometimes(list("What is counted again, by name.", "text")), dry: DRY },
    given: { settings: { off: ["class:training"], proven: false, hidden: false, unseen: [] }, noLongerCounted: ["Training"] },
  },
  leave_out: {
    about: "Changes which pages, hosts, addresses or countries are not counted.", more: `${LEAVING} says what each list does.`, send: { kind: "pages", add: ["/admin/*"] },
    answer: { kind: text("The list."), holds: number("How many entries are on it now, or would be with `dry`."), entries: maybe(list("The entries. Null for addresses, which only the page of the settings shows.", "text")) }, given: { kind: "pages", holds: 1, entries: ["/admin/*"] },
  },
  remove_visits: {
    about: "Removes visits that should never have been counted, for good.", more: `${REMOVING} says what goes and what stays.`, send: { from: "2026-05-04", to: "2026-05-04", filters: { service: "spam.example" }, confirm: "Acme" },
    answer: REMOVED, given: { found: "1 visit with 1 event", what: "Visits, 2026-05-04, source spam.example", removing: true },
  },
  delete_events: {
    about: "Deletes one event between two days, for good.", more: "[Events](../events.md#delete-one) says for which events it is.", send: { from: "2026-05-04", to: "2026-05-04", event: "button_tested", confirm: "button_tested" },
    answer: REMOVED, given: { found: "1 event", what: "button_tested, 2026-05-04", removing: true },
  },
  delete_payments: {
    about: "Takes one payment out of every number, or many at once, with their refunds.", more: "[Take payments out](../payments.md#take-payments-out) says what becomes of them, and how they count again.", send: { from: "2026-05-04", to: "2026-05-04", source: "server", confirm: "Acme" },
    answer: REMOVED, given: { found: "1 payment, EUR 20", what: "Payments, 2026-05-04, from your server", removing: true },
  },
  save_funnel: {
    about: "Saves a funnel, or changes one that is there.", more: `${FUNNELS} says what a step can hold.`, send: { name: "Pricing to payment", counts: "mixed", steps: STEPS },
    answer: SAVED, given: { funnel: PRICING },
  },
  switch_funnel: {
    about: "Switches a funnel off without losing it, or on again.", more: "[Funnels](../funnels.md#order-and-switching-off) says what that changes.", send: { id: ID, on: false },
    answer: SAVED, given: { funnel: { ...PRICING, off: true } },
  },
  order_funnels: {
    about: "Puts the funnels in an order. The first one that is on is the main one.", more: "[Funnels](../funnels.md#order-and-switching-off) says what the main funnel is for.", send: { ids: [OTHER, ID] },
    answer: { ids: list("Every funnel of the site in its new order, or in the one it would have with `dry`.", "text") }, given: { ids: [OTHER, ID] },
  },
  delete_funnel: {
    about: "Deletes a funnel. The events behind it stay.", more: `${FUNNELS} has the other changes.`, send: { id: ID },
    answer: { deleted: group("Which one it was, or would be with `dry`.", { id: text("Its id."), name: text("Its name.") }) }, given: { deleted: { id: ID, name: "Pricing to payment" } },
  },
  add_note: {
    about: "Writes on the chart what happened on a day.", more: `${NOTES} says how they look. To send many at once, there is [an address of its own](notes.md).`, send: { text: "Version 2.4", kind: "release", link: "https://example.com/changes", key: "v2.4" },
    answer: { note: sometimes(maybe(group("The note. Null when somebody deleted the one with this key.", NOTE))), added: sometimes(yes("False when it was there already.")), dry: DRY, would: sometimes(text("With `dry`: `add`.")) }, given: { note: { ...GIVEN, text: "Version 2.4" }, added: true },
  },
  change_note: {
    about: "Changes the words, the day, the link or the kind of a note.", more: `${NOTES} says how they look. [list_notes](list_notes.md) gives the ids.`, send: { id: 12, text: "Version 2.4, with the new checkout" },
    answer: { note: group("The note as it is now, or as it was with `dry`.", NOTE), dry: DRY, would: sometimes(text("With `dry`: `change`.")) }, given: { note: { ...GIVEN, text: "Version 2.4, with the new checkout" } },
  },
  delete_note: {
    about: "Takes a note off every chart.", more: `${NOTES} says how they look. [list_notes](list_notes.md) gives the ids.`, send: { id: 12 },
    answer: { deleted: group("The note that went, or would go with `dry`.", NOTE), hidden: sometimes(yes("True when an assistant did it. Somebody can bring it back on the page of all notes.")), dry: DRY }, given: { deleted: { ...GIVEN, text: "Version 2.4" } },
  },
  change_site: {
    about: "Changes the name, domains, time zone, currency or aim of a site, and whether it converts other currencies.", more: "`domains` replaces the whole list, so send the old ones along. [list_sites](list_sites.md) has them.", send: { domains: ["example.com", "shop.example.com"], timezone: "Europe/Stockholm" },
    answer: { changed: list("Which of them are another one now.", "text"), ...SETTINGS, dry: DRY, would: sometimes(text("With `dry`: `change` or `nothing`.")) }, given: { changed: ["domains"], name: "Acme", domains: ["example.com", "shop.example.com"], timezone: "Europe/Stockholm", currency: "EUR", convert: true, aim: null },
  },
  delete_site: {
    about: "Deletes a site with everything that was counted there.", more: "It works also while a plan has ended. A key for this needs a right of its own.", send: { confirm: "Acme" },
    answer: { deleted: group("The site that went, or would go with `dry`.", { id: text("Its id."), name: text("Its name.") }), goneAfterDays: number("After how many days its data is gone for good. 0 on an install of your own."), dry: DRY }, given: { deleted: { id: "your-site-id", name: "Acme" }, goneAfterDays: 7 },
  },
  add_name: {
    about: "Lets the script load from a name of the site's own.", more: "[Visits through your own domain](../own-domain.md) explains the record. [get_domain](get_domain.md) says how it goes on.", send: { name: "stats.example.com" },
    answer: {
      name: text("The name, as it is written now."), state: sometimes(text("How it stands, as in [get_domain](get_domain.md).")), says: sometimes(text("How it stands and what to do next, in words.")), warning: sometimes(maybe(text("What is not right although it still works."))),
      records: sometimes(list("The records that your domain needs for it.", { type: text("`CNAME` or `TXT`."), name: text("The whole name of the record."), value: text("What it holds.") })), certificateUntil: sometimes(maybe(moment("Until when its certificate holds."))), lastVisit: sometimes(maybe(moment("When a visit last came through it."))),
      dry: DRY, would: sometimes(text("With `dry`, the word `add`.")),
    },
    given: { name: "stats.example.com", state: "waiting", says: "Add this record where you manage your domain.", warning: null, records: [{ type: "CNAME", name: "stats.example.com", value: "names.example.net" }], certificateUntil: null, lastVisit: null },
  },
  remove_name: {
    about: "Takes a name off the list of a site.", more: "Pages whose script still loads from it send nothing any more, so change the tag first.", send: { name: "stats.example.com" }, answer: { removed: text("The name that went, or would go with `dry`."), dry: DRY }, given: { removed: "stats.example.com" },
  },
  make_share: {
    about: "Makes a page with the numbers of a site for people without an account.", more: `${SHARING} says what each part shows.`, send: { name: "Investors", shows: ["web", "sources"], days: 90 },
    answer: { id: sometimes(text("The id of the page.")), address: sometimes(text("Its address. Whoever has it sees the page.")), ...PAGE, endsAt: sometimes(maybe(moment("Until when it works. Null until somebody ends it."))), dry: DRY, would: sometimes(text("With `dry`, the word `add`.")) },
    given: { id: PAGE_ID, address: `https://analytics.example.com/share/${PAGE_ID}`, name: "Investors", shows: ["web", "sources"], password: false, endsAt: "2027-03-24T09:30:00.000Z" },
  },
  change_share: {
    about: "Changes what a shared page shows, its name, its password or how long it works.", more: `${SHARING} says what each part shows. The address stays the same.`, send: { id: PAGE_ID, password: "a-long-password" },
    answer: { endsAt: sometimes(maybe(moment("Until when it works. Null until somebody ends it."))), id: text("The page."), address: text("Its address."), ...PAGE, dry: DRY, would: sometimes(text("With `dry`, the word `change`.")) },
    given: { endsAt: null, id: PAGE_ID, address: `https://analytics.example.com/share/${PAGE_ID}`, name: "Investors", shows: ["web", "sources"], password: true },
  },
  end_share: {
    about: "Ends a shared page at once.", more: `${SHARING} has the other changes.`, send: { id: PAGE_ID },
    answer: { ended: group("The page that went, or would go with `dry`.", { id: text("Its id."), name: text("Its name.") }), dry: DRY }, given: { ended: { id: PAGE_ID, name: "Investors" } },
  },
  save_delivery: {
    about: "Chooses who gets the alerts and summaries of a site by mail.", more: "[`save_weekly`](save_weekly.md) says whether the summaries come, and [`get_delivery`](get_delivery.md) who could get them.", send: { to: ["anna@example.com"] },
    answer: { to: list("Who gets them now.", "text"), dry: DRY, would: sometimes(text("With `dry`, the word `change`.")) }, given: { to: ["anna@example.com"] },
  },
  connect_payments: {
    about: "Connects a payment provider, or gives it another key.", more: `[Payment providers](../payments.md#connect-one) says what each of them needs, and [From a program](${PROGRAM}) what happens when the key belongs to another account.`, send: { provider: "stripe", key: "rk_live_your_restricted_key" },
    answer: { ...DID, connection: sometimes(group("How the provider is doing now, as in [get_payment_connections](get_payment_connections.md).", ANSWERS.get_payment_connections.answer.providers.of!)) },
    given: {
      did: "Stripe is connected. What it brings in is read in the background.",
      connection: {
        provider: "stripe", name: "Stripe", state: "reading", says: "Everything since the first day is being read, so sums are too low until that is done.", warnings: [], key: { endsWith: "_key", endsAt: null, sandbox: false }, askedAt: null, readUntil: null, webhook: { state: "none", lastMessageAt: null },
        subscriptions: { running: 0, ended: 0 }, payments: 0, lastPaymentAt: null, refunds: 0, withoutVisit: 0, paidThroughStripe: 0,
      },
    },
  },
  disconnect_payments: {
    about: "Disconnects a payment provider. Its payments stay.", more: "[Disconnect](../payments.md#disconnect) says what stays and what leaves. It works also while a plan has ended.", send: { provider: "stripe" },
    answer: DID, given: { did: "Stripe is disconnected. 3 payments stay. 1 subscription has left, because nobody would say any more when one ends." },
  },
  read_payments_again: {
    about: "Reads everything of a payment provider once more.", more: "It works once an hour, for when a total does not look right. [get_payment_connections](get_payment_connections.md) says when it is done.", send: { provider: "stripe" },
    answer: DID, given: { did: "Everything from Stripe is read once more, in the background. Nothing counts twice." },
  },
  count_payments_once: {
    about: "Counts payments once that a provider and you both tell of.", more: "[Counted twice?](../attribution.md#counted-twice) says how they are found, and [get_payment_connections](get_payment_connections.md) how many there are.", send: { once: true },
    answer: DID, given: { did: "Only payments from Stripe count from now on. The amount is taken off 3 payments from your server, so revenue is EUR 147 lower." },
  },
};
