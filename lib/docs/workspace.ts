import { snippet } from "../snippet.ts";
import { list, maybe, moment, number, sometimes, text, yes, group, type Answered, type Fields } from "./answers.ts";
import type { Changing } from "./changing.ts";

/**
 * What is said about the reports and changes that are about a workspace and not about one site. The made-up site has no workspace
 * of its own to look into, so their examples stand here, and a test holds real answers against the same sentences.
 */
const SITE = "your-site-id", KEY = "6f22e18d-5ecb-4574-b065-12a7159ee084", TAG = snippet("https://analytics.example.com", SITE);
const KEYS = "[Keys](../api.md#get-a-key) says what each right means.", DRY = sometimes(yes("True when it was only tried, with `dry`.")), would = (word: string) => sometimes(text(`With \`dry\`, the word \`${word}\`.`));
const RIGHTS_FIELD = list("What it may do, in the words of the table of rights.", "text"), OPENS = maybe(list("The ids of the sites it opens. Null for every site.", "text")), ENDS = maybe(moment("When it ends. Null for never.")), SECRET = text("The key. It is shown this once, so store it now.");
const NAMED: Fields = { id: text("Its id."), name: text("Its name.") };

export const PLACES: Record<string, Answered & { given: unknown }> = {
  whoami: {
    part: "Everything else", about: "What this key may do, which sites it opens, and when it ends.", ask: {}, more: `${KEYS} Any key may ask this.`,
    answer: {
      kind: text("`key`, or `app` for an assistant that somebody connected."), id: text("Its id, as `list_keys` has it."), name: text("What somebody called it."), rights: list("Everything it may do.", { right: text("The word for it, such as `read`."), means: text("The same as in the settings.") }),
      everySite: yes("Whether it opens every site of the workspace, also new ones."), sites: list("The sites it opens now.", NAMED), endsAt: maybe(moment("When it ends. Null for never.")),
      workspace: group("Where it belongs.", { id: text("The id of the workspace."), name: maybe(text("Its name.")) }),
    },
    given: { kind: "key", id: KEY, name: "Reports", rights: [{ right: "read", means: "Read sums" }], everySite: false, sites: [{ id: SITE, name: "Acme" }], endsAt: null, workspace: { id: "0d1c9ad2-3ad4-4f0c-9a26-6f2a4a4b1d11", name: "Acme" } },
  },
  list_sites: {
    part: "Everything else", about: "Every site that this key opens, with its settings and its tag.", ask: {}, list: true, more: "`GET /api/v1/sites` answers the same.",
    answer: {
      ...NAMED, domains: list("Its domains, the first one first.", "text"), timezone: text("Where its days begin and end."), currency: text("Three letters, such as EUR."), aim: maybe(text("What it is there for, as `change_site` takes it.")), aimSaid: maybe(text("The same in words.")),
      weeklySummary: yes("Whether a summary goes out every Monday."), added: moment("When it was added."), tag: text("The tag for its pages."), open: text("Its page in the app."),
    },
    given: [{ id: SITE, name: "Acme", domains: ["example.com"], timezone: "Europe/Stockholm", currency: "EUR", aim: "signups", aimSaid: "New accounts", weeklySummary: true, added: "2026-10-01T08:00:00.000Z", tag: TAG, open: `https://analytics.example.com/${SITE}` }],
  },
  get_plan: {
    part: "Everything else", about: "Which plan a workspace has, and how much of this month is used.", ask: {}, more: "Only a service has plans. On an install of your own this address does not exist.",
    answer: {
      state: text("How the workspace stands, such as `trial`, `active` or `past_due`."), plan: maybe(text("What the plan is called, which is how many events it holds. Null in a trial.")), free: yes("Whether it was given free of charge."), until: maybe(moment("When the time ends that is paid for, or the trial.")), renews: yes("Whether it goes on by itself then."),
      reports: yes("Whether the reports can be read."), collects: yes("Whether visits are taken in."), month: text("Which month is counted, such as `2026-12`, in UTC."),
      events: group("Page views and events of your own.", { used: number("How many came in this month."), inPlan: number("How many are in the plan."), stopsAt: maybe(number("Where nothing more is taken in until the month is over. Null for nowhere.")), refused: number("How many were turned away this month.") }),
      bots: group("Visits of bots, which take nothing from the events.", { used: number("How many were counted this month."), room: maybe(number("How many a month takes in. Null for no limit.")), refused: number("How many came when the room was full. They are not counted."), month: text("Which month, by the clock of UTC.") }),
      sites: group("The sites of the workspace.", { used: number("How many there are."), room: number("How many there can be.") }),
    },
    given: { state: "active", plan: "500,000 events a month", free: false, until: "2027-01-14T09:30:00.000Z", renews: true, reports: true, collects: true, month: "2026-12", events: { used: 214310, inPlan: 500000, stopsAt: 1500000, refused: 0 }, bots: { used: 48210, room: 500000, refused: 0, month: "2026-12" }, sites: { used: 2, room: 50 } },
  },
  list_keys: {
    part: "Everything else", about: "Every key of a workspace, and when each was used last.", ask: {}, list: true, more: KEYS,
    answer: {
      ...NAMED, startsWith: text("Its first letters, to recognise it by. The rest is shown only when it is made."), rights: RIGHTS_FIELD, sites: maybe(list("The ids of the sites it opens. Null for every site.", "text")), made: moment("When it was made."), lastUsed: maybe(moment("When somebody last asked with it.")),
      uses: number("How often it was used."), endsAt: ENDS, over: yes("True when it opens nothing any more."), oldUntil: maybe(moment("Until when the one before it goes on working, after it was renewed.")), self: yes("Whether it is the key that asks."),
    },
    given: [{ id: KEY, name: "Reports", startsWith: "fs_token_a1b2", rights: ["read"], sites: null, made: "2026-10-01T08:00:00.000Z", lastUsed: "2026-12-24T09:30:00.000Z", uses: 1204, endsAt: null, over: false, oldUntil: null, self: false }],
  },
};
export const PLACE_CHANGES: Record<string, Changing> = {
  create_site: {
    about: "Adds a site to the workspace, and answers with its tag.", more: "Put the `tag` on every page. [Install the script](../install.md) has the steps for each platform.",
    send: { name: "Acme", domains: ["example.com"], timezone: "Europe/Stockholm", currency: "EUR" },
    answer: { id: sometimes(text("The id of the new site.")), name: text("Its name."), domains: list("Its domains, as browsers write them.", "text"), timezone: text("Its time zone."), currency: text("Its currency."), tag: sometimes(text("The tag for its pages.")), open: sometimes(text("Its settings.")), dry: DRY, would: would("add") },
    given: { id: SITE, name: "Acme", timezone: "Europe/Stockholm", currency: "EUR", domains: ["example.com"], tag: TAG, open: `https://analytics.example.com/${SITE}/settings?tab=install` },
  },
  create_key: {
    about: "Makes a key that may do no more than the one that asks.", more: KEYS, send: { name: "Dashboard", rights: ["read"], sites: null, ends: "never" },
    answer: { id: sometimes(text("The id of the new key.")), key: sometimes(SECRET), name: text("Its name."), rights: RIGHTS_FIELD, sites: OPENS, endsAt: ENDS, dry: DRY, would: would("add") },
    given: { id: KEY, key: "fs_...", name: "Dashboard", rights: ["read"], sites: null, endsAt: null },
  },
  change_key: {
    about: "Gives a key that was made with yours another name, other rights, sites or another end.", more: KEYS, send: { id: KEY, rights: ["read", "visits"] },
    answer: { id: text("The key."), name: text("Its name now."), rights: RIGHTS_FIELD, sites: OPENS, endsAt: ENDS, dry: DRY, would: would("change") }, given: { id: KEY, name: "Dashboard", rights: ["read", "visits"], sites: null, endsAt: null },
  },
  renew_key: {
    about: "Gives a key that was made with yours a new secret with the same rights.", more: KEYS, send: { id: KEY, old: "day" },
    answer: { id: text("The key."), name: text("Its name."), key: sometimes(SECRET), oldUntil: sometimes(maybe(moment("Until when the old one goes on working. Null when it ended at once."))), dry: DRY, would: would("renew") }, given: { id: KEY, name: "Dashboard", key: "fs_...", oldUntil: "2026-12-25T09:30:00.000Z" },
  },
  delete_key: {
    about: "Ends a key at once, and every key that was made with it.", more: KEYS, send: { id: KEY },
    answer: { deleted: group("The key that went, or would go with `dry`.", NAMED), withIt: number("How many keys that were made with it went too."), dry: DRY }, given: { deleted: { id: KEY, name: "Dashboard" }, withIt: 0 },
  },
};
