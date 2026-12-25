import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import type { Block, Item, Part, Text, Words } from "../lib/legal/shape.ts";
import type { TextName } from "../lib/legal/texts.ts";
import { at, hostedOn, insert, reset, sql, stop } from "./helpers.ts";

const { chosen, OFFICIAL } = await import("../lib/legal/clauses.ts");
const { EVENT_KB, facts, NO_BACKUPS } = await import("../lib/legal/facts.ts");
const { plain, plainText } = await import("../lib/legal/shape.ts");
const { CHANGED, legalFile, legalText, legalTexts, NOT_READY } = await import("../lib/legal/texts.ts");
const { LegalPage, legalMetadata } = await import("../components/public/legal.tsx");
const { plans } = await import("../lib/billing/plans.ts");
const { checkPassword } = await import("../lib/auth/rules.ts");
const { cleanId, cleanProps } = await import("../lib/ingest/privacy.ts");
const { dropOldSalts } = await import("../lib/ingest/identity.ts");
const { migrations } = await import("../lib/core/migrations.ts");
const { freshCheckout } = await import("../lib/payments/checkouts.ts");
afterAll(stop);
let off = () => {};
afterEach(() => { off(); off = () => {}; vi.resetModules(); for (const file of ["../lib/billing/plans.ts", "../lib/workspace/caps.ts"]) vi.doUnmock(file); });
const service = (over: Record<string, string | undefined> = {}) => { off(); off = hostedOn(over); };

const NAMES: TextName[] = ["terms", "privacy", "dpa"];
const FREE = { BILLING_STRIPE_KEY: "none", BILLING_STRIPE_WEBHOOK_SECRET: undefined }, GOOGLE = { GOOGLE_CLIENT_ID: "1-a.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "made-up" };
/** The settings that change what the texts say, one kind of install a line. */
const INSTALLS: Record<string, Record<string, string | undefined>> = {
  "Stripe sells": {},
  "we sell and Stripe works out the VAT": { BILLING_TAX: "automatic" },
  "we sell without VAT": { BILLING_TAX: "off" },
  "nothing to buy": FREE,
  "none wherever it is allowed": { OPERATOR_NUMBER: "none", OPERATOR_VAT: "none", DATA_REGION: "none", SUBPROCESSORS: "none" },
  "none, no backups and nothing to buy": { ...FREE, OPERATOR_NUMBER: "none", OPERATOR_VAT: "none", DATA_REGION: "none", SUBPROCESSORS: "none", BACKUP_DAYS: "0" },
  "backups for a day, and a site of its own": { BACKUP_DAYS: "1", OWN_SITE: "abcdefghijkl" },
  "no names of customers": { OWN_DOMAIN_TARGET: "off" },
  "people sign in with Google": GOOGLE,
  "companies inside and outside the EEA": { SUBPROCESSORS: "Example Hosting GmbH | Germany | Servers and backups; Example Mail Inc. | United States | Email. | Standard contractual clauses, Decision (EU) 2021/914; Example Hosting GmbH | Finland | A second copy of the backups" },
};
const party = { company: "Acme A/S", country: "Denmark", address: "Example Road 2, 1000 Copenhagen", number: "12 34 56 78", acceptedBy: "jo@example.com" };
const PARTIES = { "nobody yet": undefined, "a party": party, "a party without an address": { company: "Acme A/S", country: "Denmark", acceptedBy: "jo@example.com" } };
/** Every text on every kind of install, for nobody and for a customer. */
function everywhere(look: (text: Text, about: { name: TextName; where: string; settings: Record<string, string | undefined> }) => void) {
  for (const [install, settings] of Object.entries(INSTALLS)) {
    service(settings);
    for (const [who, party] of Object.entries(PARTIES)) for (const name of NAMES) look(legalText(name, party, at("2027-01-05T12:00:00Z"))!, { name, where: `${name}, ${install}, ${who}`, settings });
  }
}

const inItems = (items: Item[]): Words[] => items.flatMap(({ mark, label, words, list }) => [mark, label, words, ...inItems(list ?? [])].filter(there => there !== undefined));
const inBlock = (block: Block): Words[] => (typeof block === "string" || Array.isArray(block) ? [block] : "list" in block ? inItems(block.list) : [...block.head, ...block.rows.flat()]);
const parts = (all: Part[]): Part[] => all.flatMap(part => [part, ...parts(part.parts ?? [])]);
/** Every piece of a text in the order in which it is read. */
const pieces = (text: Text): Words[] => [text.title, ...text.blocks.flatMap(inBlock), ...parts(text.parts).flatMap(({ number, title, blocks }) => [number, title, ...blocks.flatMap(inBlock)].filter((there): there is Words => !!there))];
const links = (text: Text) => pieces(text).flatMap(words => (typeof words === "string" ? [] : words.filter(word => typeof word !== "string")));
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
/** What a reader sees of some markup. */
const seen = (html: string) => flat(html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, "\"").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
const page = (name: TextName) => renderToStaticMarkup(createElement(LegalPage, { name }));

test("the clauses are those of the Commission, word for word", () => {
  // Decision (EU) 2021/915, from Section I to Annex I, with all its options. Taken from the copy of the EU Publications Office.
  expect(sha(flat(OFFICIAL))).toBe("53a7f315b8e63ebf7d401907b90b19d566e99b820516e761568236e3239a10e7");
  const words = (text: string) => text.split(/[^\p{L}\p{N}]+/u);
  everywhere((text, { name, where }) => {
    if (name !== "dpa") return;
    // What is given out is the official text with our four choices, and nothing else is different.
    const given = plainText(text), clauses = given.slice(given.indexOf("SECTION I\n"), given.indexOf("ANNEX I\n"));
    expect(sha(flat(clauses)), where).toBe("a75aa796d2538f7aa2a8ad8a660581758501966df3618bec9e5fa3436609a89b");
    expect(clauses, where).not.toMatch(/OPTION|SPECIFY|[[\]]/);
  });
  // The words that were left out are the options we did not take, and the one that came in is the number of days.
  const [before, after] = [words(OFFICIAL), words(chosen)];
  expect(before.length - after.length).toBeGreaterThan(100);
  expect(after.filter(word => !before.includes(word))).toEqual(["30", "days"]);
  expect(chosen).toContain("ensure compliance with Article 28(3) and (4) of Regulation (EU) 2016/679");
  expect(chosen).toContain("GENERAL WRITTEN AUTHORISATION: The processor has the controller’s general authorisation");
  expect(chosen).toContain("at least 30 days in advance");
  expect(chosen).toContain("Docking clause");
  for (const article of ["32", "33(3)", "34", "33 and 34"]) expect(chosen).toMatch(new RegExp(`Articles? ${article.replace(/[()]/g, "\\$&")} (of|and)`));
});

test("the page, the file and what is stored with an agreement have the same words in the same order", async () => {
  const squash = (text: string) => text.replace(/\s+/g, "");
  everywhere((text, { name, where }) => {
    // Plain text adds dashes to lists, and names the column in front of each cell of a table.
    const whole = plainText(text), columns = [...text.blocks, ...parts(text.parts).flatMap(part => part.blocks)].flatMap(block => (typeof block === "object" && "head" in block ? block.head : []));
    let last = 0;
    for (const words of pieces(text)) if (!columns.includes(words as string)) { last = whole.indexOf(plain(words), last); expect(last, `${where}: ${plain(words)}`).toBeGreaterThanOrEqual(0); }
    expect(whole.endsWith("\n") && !whole.endsWith("\n\n"), where).toBe(true);
    if (name === "privacy") return;
    expect(legalTexts(where.endsWith("nobody yet") ? undefined : where.endsWith("a party") ? party : PARTIES["a party without an address"], at("2027-01-05T12:00:00Z"))[name], where).toBe(whole);
  });
  for (const [install, settings] of Object.entries(INSTALLS)) {
    service(settings);
    for (const name of NAMES) {
      const text = legalText(name)!, html = page(name), body = html.slice(html.lastIndexOf("</nav>")), head = html.slice(0, html.indexOf("<nav"));
      expect(squash(seen(body)), `${name}, ${install}`).toBe(squash(pieces({ ...text, title: "", blocks: [] }).map(plain).join("")));
      expect(squash(seen(head)), `${name}, ${install}`).toBe(squash(`${pieces({ ...text, parts: [] }).map(plain).join("")}Save as a text file`));
      const file = legalFile(name);
      expect([file.status, file.headers.get("content-type"), file.headers.get("content-disposition")]).toEqual([200, "text/plain; charset=utf-8", `attachment; filename="${text.title.toLowerCase().replaceAll(" ", "-")}-${CHANGED}.txt"`]);
      expect(await file.text()).toBe(plainText(text));
    }
  }
});

test("a table scrolls in a box of its own, by keyboard too, and a number is a word apart from its heading", () => {
  service();
  const html = page("terms");
  expect(html.match(/<table>/g)).toHaveLength(1); expect(html).toMatch(/<div class="[^"]*tableScroll[^"]*" tabindex="0" role="region" aria-label="Plans and prices"><table>/);
  // As the server sends it: React parts two texts next to each other with a comment, and after one of those a browser forgets the space in the name of a heading.
  for (const name of NAMES) {
    const headings = [...renderToString(createElement(LegalPage, { name })).matchAll(/<h[2-4] id="[^"]*"><a href="[^"]*">(.*?)<\/a>/g)].map(match => match[1]).filter(heading => heading.startsWith("<span>"));
    expect(headings.length).toBeGreaterThan(5); expect(headings.filter(heading => !/^<span>[^<>]+( <\/span>\S|<\/span>$)/.test(heading))).toEqual([]);
  }
});

test("no setting leaves a hole, a wrong link or an anchor that leads nowhere", () => {
  everywhere((text, { name, where, settings }) => {
    const all = pieces(text), ids = parts(text.parts).map(part => part.id), own = parts(text.parts.filter(part => !part.id.startsWith("section-")));
    for (const words of all) {
      const said = plain(words);
      expect(said, where).toMatch(/\S/);
      expect(said, where).not.toMatch(/undefined|null|NaN|\[object|\$\{|\s\s|^\s|\s$|\s[.,;:)]|\.\.|,,/);
    }
    for (const { id, blocks } of own) {
      expect(blocks.length + (text.parts.find(part => part.id === id)?.parts?.length ?? 0), `${where}: ${id}`).toBeGreaterThan(0);
      for (const block of blocks) if (typeof block === "string" || Array.isArray(block)) expect(plain(block), where).toMatch(/[.:]$/);
      for (const block of blocks) if (typeof block === "object" && "list" in block) expect(block.list.length, `${where}: ${id}`).toBeGreaterThan(0);
      // Our own words keep to the voice of the product.
      expect(blocks.flatMap(inBlock).map(plain).join(" "), where).not.toMatch(/[—!]/);
    }
    expect(new Set(ids).size, where).toBe(ids.length);
    const to = links(text).map(link => link.to);
    expect(to, where).toContain("mailto:support@example.com");
    for (const link of to) {
      const [path, anchor] = link.split("#"), other = path.slice(1).split("?")[0] as TextName;
      if (/^mailto:/.test(link)) expect(link).toBe("mailto:support@example.com");
      else if (/^https:/.test(link)) expect(["https://stripe.com/privacy", "https://policies.google.com/privacy"]).toContain(link);
      else {
        if (path) expect(NAMES, `${where}: ${link}`).toContain(other);
        if (anchor) expect(path ? parts(legalText(other)!.parts).map(part => part.id) : ids, `${where}: ${link}`).toContain(anchor);
      }
    }
    // "none" says that there is nothing to name, and is never shown as if it were a name.
    if (settings.OPERATOR_VAT === "none") expect(plainText(text), where).not.toMatch(/: none$|VAT number/im);
  });
});

test("each text follows who sells, what is counted and whether there are backups", () => {
  const say = (name: TextName) => plainText(legalText(name)!);
  service();
  expect(say("terms")).toMatch(/Stripe sells the plans in its own name, through its service Link\. LINK\.COM stands on your card statement/);
  expect(say("privacy")).toMatch(/Stripe is the seller and is responsible/);
  for (const name of NAMES) expect(say(name)).toContain("Acme AB");
  service({ BILLING_TAX: "automatic" });
  expect(say("terms")).toMatch(/You buy from Acme AB\. Stripe takes the payment\./);
  expect(say("terms")).toMatch(/Where VAT applies, it is added at checkout/);
  for (const name of NAMES) expect(say(name)).not.toMatch(/LINK\.COM|through its service Link|is the seller/);
  service({ BILLING_TAX: "off" });
  expect(say("terms")).toMatch(/No VAT is added/);
  expect(say("terms") + say("privacy")).not.toMatch(/LINK\.COM|Where VAT applies|the VAT number and/);
  // Without billing there is nothing to buy, to renew or to lose for not paying.
  service(FREE);
  for (const name of NAMES) expect(say(name), name).not.toMatch(/€|\b[Tt]rial\b|Stripe takes|service Link|[Ii]nvoice|[Cc]heckout|\b[Pp]rices?\b|Plan tab/);
  // Where there are no backups, nothing speaks of them as if there were, and the two texts that somebody accepts say so.
  service({ BACKUP_DAYS: "0" });
  for (const name of NAMES) expect(say(name).replace(NO_BACKUPS, "").replace(/is in no backup|Servers and backups/g, ""), name).not.toMatch(/back(ed|s)? ?up|back the data up|\b0 days/i);
  for (const name of ["terms", "dpa"] as const) expect(say(name), name).toContain(NO_BACKUPS);
  expect(say("dpa")).toContain("What is deleted is in no backup.");
  service();
  for (const name of NAMES) { expect(say(name), name).toMatch(/gone from our backups/); expect(say(name), name).not.toContain(NO_BACKUPS); }
  service({ SUBPROCESSORS: "none" });
  expect(say("dpa")).toMatch(/ANNEX IV\nList of sub-processors\n\nThere are none\./);
  service({ OWN_SITE: "abcdefghijkl" });
  expect(say("privacy")).toMatch(/stats\.example\.com\/privacy\?frondsight=ignore/);
  service();
  expect(say("privacy")).not.toMatch(/frondsight=ignore|We count the visits/);
});

test("the agreement names the customer and the operator, whatever somebody typed", () => {
  service();
  const odd = { company: "<b>[OPTION 1] & Söhne</b> $1 $&", country: "Åland", address: "1 \"Quoted\" Street", number: "[SPECIFY TIME PERIOD]", acceptedBy: "jo@example.com" }, { terms, dpa } = legalTexts(odd, at("2027-01-05T23:59:59Z"));
  for (const text of [terms, dpa]) { expect(text).toContain(odd.company); expect(text).toContain(odd.number); expect(text).toContain("5 January 2027"); }
  expect(dpa).toContain("Address: 1 \"Quoted\" Street, Åland\n");
  expect(flat(dpa)).toContain(flat(chosen));
  expect(dpa).toMatch(/Controller\(s\):\n\nName: <b>.*\n[^]*Processor\(s\):\n\nName: Acme AB\n/);
  service({ OPERATOR_NAME: "Acme & <i>Sons</i>" });
  expect(page("terms")).toContain("Acme &amp; &lt;i&gt;Sons&lt;/i&gt;");
});

test("every number comes from what enforces it", async () => {
  // Another set of numbers has to change every sentence that names one of them.
  const odd = { TRIAL_DAYS: 11, TRIAL_EVENTS: 2_345_678, CEILING: 5, LIFTED: 14, LAUNCH_MONTHS: 10, LAUNCH_EVENTS: 12_345_678, HISTORY_MONTHS: 27, PAST_DUE_DAYS: 19, COLLECT_DAYS: 17, KEEP_DAYS: 83, WARN_DAYS: 6, CLOSE_DAYS: 9, ALONE_DAYS: 95, AGREEMENT_YEARS: 12, TRIALS_MONTHS: 29, SESSION_DAYS: 33, LINK_HOURS: 23, CODE_MINUTES: 16, GOOGLE_MINUTES: 9, KNOWN_MONTHS: 13, KNOWN_PEOPLE: 7, INVITE_DAYS: 8 };
  const others = [{ id: "starter", events: 111_000, month: 6, year: 66 }, { id: "growth", events: 555_000, month: 13, year: 143 }, { id: "scale", events: 1_111_000, month: 21, year: 231 }];
  const all = (name: TextName, texts: { legalText: typeof legalText }) => pieces({ ...texts.legalText(name, undefined, at("2027-01-05T12:00:00Z"))!, parts: texts.legalText(name)!.parts.filter(part => !part.id.startsWith("section-")) }).map(plain);
  service({ OWN_SITE: "abcdefghijkl", BACKUP_DAYS: "41", ...GOOGLE });
  const before = Object.fromEntries(NAMES.map(name => [name, all(name, { legalText })])), saidBefore = Object.values(facts());
  vi.resetModules();
  vi.doMock("../lib/billing/plans.ts", async original => ({ ...(await original<object>()), ...odd, plans: others }));
  vi.doMock("../lib/workspace/caps.ts", async original => ({ ...(await original<object>()), PER_WORKSPACE: { sites: 61, people: 62, databases: 13, alerts: 230 }, IN_TRIAL: { databases: 3, alerts: 24 }, PER_SITE: { databases: 7, alerts: 56 } }));
  const changed = await import("../lib/legal/texts.ts"), said = Object.values((await import("../lib/legal/facts.ts")).facts());
  // Amounts of money, and numbers with a unit behind them. "After 60" stands without one, right behind days.
  const AMOUNTS = /€[\d,.]*\d|(?:\b\d[\d,]*|\b(?:one|two|three|four|five|ten|eleven|twelve)) (?:days?|months?|hours?|years?|weeks?|minutes?|times|events?|sites|people|databases|alerts|characters|properties|kB)\b|\d+(?= and \d+ for one site)|\d+(?= for one site)|(?:after|for) \d+(?=[.,])/g, fixed = new Set<string>();
  const compare = (was: string[], is: string[], where: string) => {
    expect(is.length, where).toBe(was.length);
    was.forEach((text, i) => { const [a, b] = [text, is[i]].map(text => text.match(AMOUNTS) ?? []); expect(b.length, text).toBe(a.length); a.forEach((amount, n) => { if (amount === b[n]) fixed.add(amount); }); });
  };
  for (const name of NAMES) compare(before[name], all(name, changed), name);
  compare(saidBefore, said, "facts");
  // Held by the next test, by BACKUP_DAYS (41, and a week more), by the contract (90 days for notes to the operator, two days before the end of a trial), or a matter of the contract itself: 30 days before a change, and a year of damage.
  expect([...fixed].sort()).toEqual(["10 characters", "2 kB", "255 characters", "30 days", "30 properties", "41 days", "48 days", "90 days", "one day", "one year", "three days", "twelve months", "two days"]);
});

test("the numbers that stand in other files are the ones we name", async () => {
  const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  // A month is full by size as well. The meter has the number since the commit "Count what is stored where it is written".
  const room = /EVENT_BYTES = ([\d_]+)/.exec(read("lib/usage/meter.ts"))?.[1];
  if (room) expect(Number(room.replaceAll("_", ""))).toBe(EVENT_KB * 1_000);
  expect(() => checkPassword("123456789")).toThrow("at least 10 characters");
  expect(checkPassword("1234567890")).toBe("1234567890");
  expect(Object.keys(cleanProps(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`p${i}`, i]))).props)).toHaveLength(30);
  expect(cleanProps({ fits: "a ".repeat(127), long: "a ".repeat(128), mail: "jo@example.com", phone: "+46 70 123 45 67", email: "x", message: "x" }).props).toEqual({ fits: "a ".repeat(127) });
  expect(cleanId("jo@example.com")).toEqual({ id: null, rejected: true });
  // Two days after the day of a salt nothing can be worked out from it any more.
  await reset();
  for (const day of ["2027-01-03", "2027-01-04", "2027-01-05"]) await insert("daily_salts", { day, salt: day });
  await dropOldSalts(Date.parse("2027-01-05T00:01:00Z"));
  expect((await sql("select day::text from frondsight.daily_salts order by day")).map(row => row.day)).toEqual(["2027-01-04", "2027-01-05"]);
  // The number under which a purchase began is taken for three days, and goes after three.
  const number = `cs_live_${"a".repeat(20)}`, bought = at("2027-01-02T00:00:00Z"); expect(freshCheckout(number, bought, at("2027-01-04T23:59:00Z"))).toBe(number); expect(freshCheckout(number, bought, at("2027-01-05T00:00:00Z"))).toBeNull();
  expect(read("lib/chores/tidy.ts")).toContain(`["checkouts", "at < now() - interval '3 days'"]`);
  // One sentence says how a year is priced, for every plan.
  expect(new Set(plans.map(plan => plan.year / plan.month)).size).toBe(1);
  service();
  expect(facts().yearly).toBe("A year costs as much as ten months.");
});

test("the front page and the agreement name the same things about a visit", () => {
  service();
  const visits = /^Visits: .*$/m.exec(plainText(legalText("dpa")!))![0], { visit } = facts();
  for (const kept of [/\btime\b/, /\bpages?\b/, /\bcame from\b/, /\bcampaign\b/, /\bthe kind of ad click\b/, /\bcountry\b/, /\bregion\b/, /\bcity\b/, /\bdevice\b/, /\bbrowser\b/, /\bsystem\b/, /\bperson\b/, /\baccount\b/, /\bonce your site says who is signed in\b/i]) { expect(visits).toMatch(kept); expect(visit).toMatch(kept); }
});

/** Where people read about each table that keeps something about them, the words there, and all its columns. */
const TOLD: Record<string, [text: TextName, words: string, columns: string]> = {
  // What customers send us about their visitors and customers.
  sessions: ["dpa", "Visits: The time, the path of each page", "id site_id visitor_id user_id account_id started_at last_at pageviews custom_events entry_path exit_path channel auto_channel referrer_host utm_source utm_medium utm_campaign utm_content utm_term click_id campaign_id auto_campaign hostname country region city lat lon device browser os ended"],
  events: ["dpa", "Events: What you track", "id site_id ts received_at name source visitor_id session_id user_id account_id path hostname channel country device props revenue currency was_currency dedupe_key"],
  accounts: ["dpa", "Accounts: The id that you give a customer", "site_id id props created_at first_seen_at last_seen_at excluded excluded_by channel auto_channel referrer_host utm_source utm_medium utm_campaign utm_content utm_term landing_path attributed_by trusted_keys made_by campaign_id score score_why country region device browser os hostname is_user"],
  users: ["dpa", "People: The id that you give a person", "site_id id account_id props first_seen_at last_seen_at"],
  leads: ["dpa", "Leads: An id, the kind, the time", "site_id id source at kind kind_key visitor_id session_id user_id account_id path status props channel auto_channel referrer_host utm_source utm_medium utm_campaign utm_content utm_term landing_path campaign_id told"],
  subscriptions: ["dpa", "From your payment providers: If you connect Stripe, Polar, Paddle, Dodo Payments, Creem, WooCommerce or Shopify: payments, refunds and subscriptions", "site_id id source account_id customer_id plan status currency monthly started_at trial_ends_at canceled_at ends_at ended_at props lasting line told was_monthly was_currency told_at kept"],
  subscription_changes: ["dpa", "the first one, a renewal or a change", "site_id subscription_id at monthly was_monthly was_currency plan how"],
  checkouts: ["dpa", "The number under which a purchase began, as a hash and for three days, so that the payment finds the visit it came from", "site_id key visit customer_id user_id named at"],
  stripe_customers: ["dpa", "Which customer there is which account of yours", "site_id customer_id account_id made_by free"],
  spend: ["dpa", "Ad spend: Days, channel, campaign and amount", "id site_id first_day last_day channel auto_channel utm_source utm_campaign title campaign_id amount external_id created_at was_currency impressions clicks"],
  notes: ["dpa", "Notes: What somebody of yours writes about a day, with a link if they like", "id site_id day at kind body link key source_id made_by member_id hidden created_at link_id word"],
  seen_hosts: ["dpa", "Which sites have sent you visitors, so that a new one can be told", "site_id host first_day"],
  imported: ["dpa", "History from another tool: If you bring it along: how many visitors, visits, page views and bounces there were on each day", "id import_id site_id day kind value rest channel auto_channel referrer_host utm_source utm_medium utm_campaign utm_content utm_term visitors visits pageviews bounces seconds events seen_by"],
  alert_firings: ["dpa", "Alerts: Which rule went off, when and for which account", "id rule_id site_id account_id dedupe since fired_at delivered_at attempts last_error tried_at"],
  erased: ["dpa", "Marks of what you erased: A hash of each erased id", "site_id kind hash erased_at"],
  segments: ["dpa", "Filters that you give a name, with the values that you chose", "id site_id name filters position created_by created_at"],
  signals: ["dpa", "how your database and your payment providers are read", "site_id kind detail last_at"],
  skipped: ["dpa", "Domains that send something and are not on your list, and the names of properties that were left out, with how often that happened on a day", "site_id day why hits"],
  daily_salts: ["dpa", "is deleted after two days and is in no backup", "day salt"],
  // What we know about our own customers and their people.
  sent: ["dpa", "what the message said and where it went. The words are deleted after 30 days", "id site_id rule_id rule kind key place account_id event_id events about at delivered_at attempts try_at last_error"],
  push_devices: ["privacy", "If you switch on messages for a device, we keep its name, the address that the maker of its browser gave us, and when it last took a message", "id member_id endpoint_hash address_enc name short created_at ok_at failed_since"],
  mail_stops: ["privacy", "When you stop a kind of mail by the link in it, we keep a hash of your address with the site and the kind", "site_id kind address_hash at"],
  mornings: ["privacy", "at what hour and about which sites you want the numbers of the day before", "member_id hour timezone sites way next_at sent_at last_error"],
  shares: ["privacy", "which links to the numbers of a site you made", "id site_id kind name shows settings password_hash expires_at created_by created_at seen_at views"],
  hooks: ["privacy", "which addresses for messages you added", "id site_id name url_enc secret_enc enabled failing_since last_at last_error created_by created_at erased"],
  members: ["privacy", "Your email address, your password as a hash", "id email password_hash role session_epoch created_at alone_since prefs"],
  workspace_members: ["privacy", "your workspaces with your role and your sites in each and since when", "workspace_id member_id role only_sites created_at"],
  api_keys: ["privacy", "which keys you made, what you allowed them, when they were last used and how often", "id site_id workspace_id name kind prefix hash old_hash old_until expires_at made_with created_at last_used_at uses created_by rights sites"],
  oauth_grants: ["privacy", "which apps you connected", "id client_id member_id site_id sites rights workspace_id code_hash code_expires_at code_challenge redirect_uri access_hash access_expires_at refresh_hash refresh_expires_at old_refresh_hash created_at last_used_at turn turned_at used"],
  payment_connections: ["privacy", "which payment providers you connected", "id site_id provider name key_enc key_end key_until secret_enc settings test connected_at asked_at ok_at error without stage after_id since counts heard_at heard full_at created_by again_at chosen sold"],
  outside_answers: ["dpa", "how often Google showed your site and how often it was clicked", "site_id service question answer at"],
  outside: ["dpa", "of your ad account at Meta, of Google Search Console", "site_id service kind secret_enc settings key_until created_by created_at asked_at ok_at error"],
  site_names: ["privacy", "If you enter a name of your own for a site, such as stats.example.com, we keep the name and that you entered it", "site_id name state error certificate_until good_until checked_at try_at created_by created_at gone_at found absent_at asked_at waits misses seen_at"],
  note_sources: ["privacy", "which sources of notes you added", "id site_id kind settings secret_enc enabled last_at created_by created_at asked_at ok_at error state"],
  imports: ["privacy", "which history you brought along", "id site_id source first_day last_day ready pieces created_by created_at days rows timezone secret_enc state error redo_from"],
  oauth_clients: ["privacy", "which apps you connected", "id name redirect_uris created_at used_at"],
  sites: ["privacy", "whether you get alerts and summaries", "keep_totals gone_until lost_until joined left_out score own_accounts accounts_fixed own_payments shield_since usual removing id name hostnames timezone currency privacy_guard signup_event aim account_noun account_label_prop account_link_template slack_webhook_enc stripe_secret_enc alert_emails weekly_summary last_weekly_on created_at retention_months setup_hidden short_days shield shield_until workspace_id closed_at delete_after unsorted_at bots new_sites monthly_summary last_monthly_on summaries_ended_at"],
  mail_links: ["privacy", "The links and digits that we send for signing up, for signing in, for a new password, for a new address or to ask whether it is you", "id kind email member_id token_hash created_at expires_at about browser_hash"],
  member_logins: ["privacy", "the number of a Google account that signs you in and since when it does", "provider subject member_id created_at"],
  invitations: ["privacy", "Your email address, the workspace, the role and the sites you would have, the page that the invitation leads to, and who invites you", "id workspace_id email role only_sites token_hash invited_by created_at expires_at opens"],
  agreements: ["privacy", "The name, the country, the address and the registration number of the company, your email address, when you accepted, and the texts", "id workspace_id company country address company_number accepted_by accepted_at terms dpa workspace_deleted_at"],
  trials: ["privacy", "For the trial we also keep a hash of your email address", "address_hash used_at"],
  billing: ["privacy", "the number under which Stripe knows you", "workspace_id customer_id subscription_id checkout_id plan interval events status period_end cancel_at past_due_since checked_at"],
  workspaces: ["privacy", "If we suspend a workspace, the reason is kept with it", "id name created_at trial_ends_at gift_plan gift_until lifted_until self_lifted_at suspended_at suspended_for ended_at closed_at delete_after owner_id"],
  operator_notes: ["privacy", "It can name a workspace or an email address", "key text noted_at sent_at"],
  removed: ["privacy", "we keep its random id and the day", "kind id at"],
};
/** Settings, sums and dates. There is nothing about people in them, or only what somebody wrote into a name. */
const NOBODY = "alert_queue alert_rules campaigns channel_rules chores crawl_ids crawls event_names former_sources funnels leases links migrations notices rates site_icons source_cursors sources stripe_connections usage usage_sites".split(" ");
/** Columns that the migration 012_parity brings and that no feature uses yet. The test cannot see that by itself, because these words stand in the code for other reasons. Whoever builds the feature names them in the text, and moves them up to their table. */
const NOT_YET = "alert_firings.about alert_firings.sent events.was sessions.click_ids sites.color sites.convert sites.keep_click_ids sites.single_visits spend.was".split(" ");

test("every table is told about, and every column of those that keep something about people", async () => {
  await reset(); service();
  // A table can be there long before the feature that fills it, and the texts say only what we do. So a table counts from the day on which something writes into it, and a column from the day on which a file with its table names it.
  // Code counts when something leads to it that runs by itself or that somebody can open. The parts of a feature that nobody can use yet stand there without one.
  const root = new URL("..", import.meta.url), reached = new Map<string, string>(), follow = (file: string) => {
    if (reached.has(file)) return;
    const text = readFileSync(new URL(file, root), "utf8"); reached.set(file, text);
    for (const [, from] of text.matchAll(/(?:from|import)\s*\(?\s*"([.@][^"]+)"/g)) { const { href } = from.startsWith("@/") ? new URL(from.slice(2), root) : new URL(from, new URL(file, root)), found = ["", ".tsx", ".ts"].map(end => href + end).find(url => /\.tsx?$/.test(url) && existsSync(new URL(url))); if (found) follow(decodeURIComponent(found.slice(root.href.length))); }
  };
  for (const dir of ["app", "scripts"]) for (const file of readdirSync(new URL(dir, root), { recursive: true, encoding: "utf8" })) if (/\.tsx?$/.test(file)) follow(`${dir}/${file}`);
  for (const file of ["instrumentation.ts", "proxy.ts"]) if (existsSync(new URL(file, root))) follow(file);
  expect(reached.has("lib/core/scheduler.ts"), "This test no longer finds its way through the code.").toBe(true);
  const code = [...reached].filter(([file]) => !["migrations.ts", "chores/tidy.ts", "removals.ts"].some(end => file.endsWith(end))).map(([, text]) => text);
  // What tidies up, and what takes away again after a restore, touches every table and fills none.
  code.push(...migrations.flatMap(({ sql }) => sql.match(/(?:insert into|update) frondsight\.[^;]*/g) ?? []));
  const written = (table: string) => code.some(text => new RegExp(`(?:insert into|update) frondsight\\.${table}\\b`).test(text));
  const named = (table: string, column: string) => code.some(text => new RegExp(`frondsight\\.${table}\\b`).test(text) && new RegExp(`\\b${column}\\b`).test(text));
  expect(["sessions", "events", "members"].filter(table => !written(table)), "This test no longer sees how the code writes into a table.").toEqual([]);
  const tables = await sql<{ name: string; columns: string[] }>("select table_name as name, array_agg(column_name::text order by ordinal_position) as columns from information_schema.columns where table_schema = 'frondsight' group by 1");
  const there = tables.map(table => table.name), known = [...Object.keys(TOLD), ...NOBODY];
  expect({ added: there.filter(name => !known.includes(name) && written(name)), gone: known.filter(name => !there.includes(name)) }, "If a new table keeps something about people, annex II in lib/legal/dpa.ts has to name it, or lib/legal/privacy.ts when they are our own customers. Then write it down here.").toEqual({ added: [], gone: [] });
  for (const [name, [text, words]] of Object.entries(TOLD)) expect(plainText(legalText(text)!), name).toContain(words);
  expect(plainText(legalText("privacy")!), "members.prefs").toContain("how you last looked at each site, such as the period");
  const added = tables.flatMap(({ name, columns }) => (TOLD[name] ? columns.filter(column => !TOLD[name][2].split(" ").includes(column) && named(name, column)).map(column => `${name}.${column}`) : [])).filter(column => !NOT_YET.includes(column));
  expect(added, "These columns are new. If one keeps something about people, the words that stand here for its table have to name it, in lib/legal. Then write it down here.").toEqual([]);
});

test("the terms name every file that can be downloaded, and no other", async () => {
  service();
  const [, list] = /There is one for each of these: (.*)\./.exec(plainText(legalText("terms")!))!, named = list.toLowerCase().split(/, (?:and )?/), files = new URL("../lib/workspace/download.ts", import.meta.url);
  expect(new Set(named).size).toBe(named.length);
  // The files themselves are made on another branch, and this list was written from there.
  if (!existsSync(files)) return;
  const { FILES } = await import(files.href) as { FILES: { title: string }[] };
  expect(named).toHaveLength(FILES.length);
  for (const { title } of FILES) expect(named.filter(name => name.includes(title.toLowerCase())), title).not.toEqual([]);
});

test("no page, fact or text says what we do not do", () => {
  // Words that promise more than the law allows us to, or that are not true of this code.
  const NEVER = /anonymous|GDPR[- ]compliant|no personal data|no consent|cookie banner|never stored|for good\b/i;
  everywhere((text, { where }) => { expect(plainText(text), where).not.toMatch(NEVER); for (const [name, text] of Object.entries(facts())) expect(text, name).not.toMatch(NEVER); });
  // Nothing says or suggests that a lawyer has looked at them.
  everywhere((text, { where }) => expect(plainText(text), where).not.toMatch(/lawyer|legal advice|certified|audited|approved by/i));
  const files = readdirSync(new URL("../components/public", import.meta.url), { recursive: true, encoding: "utf8" }).filter(file => /\.tsx?$/.test(file));
  expect(files).toContain("legal.tsx");
  // Asking about a cookie banner promises nothing. The answer to it may not use the words either.
  for (const file of files) expect(readFileSync(new URL(`../components/public/${file}`, import.meta.url), "utf8").replace('"Do I need a cookie banner?"', ""), file).not.toMatch(NEVER);
});

test("the privacy notice names every cookie that we set, and no other", () => {
  const sources = ["app", "components", "lib"].flatMap(folder => readdirSync(new URL(`../${folder}`, import.meta.url), { recursive: true, encoding: "utf8" }).filter(file => /\.tsx?$/.test(file)).map(file => readFileSync(new URL(`../${folder}/${file}`, import.meta.url), "utf8"))).join("\n");
  // Those of the pages to sign in on stand in one list, WHERE in lib/auth/browser.ts, and are set from it under the word `name`.
  const [list] = /const WHERE: .*\{\n.*\n\};/.exec(sources)!, set = [...sources.matchAll(/cookies\(\)\)\.set\((\w+)/g)].flatMap(([, name]) => (name === "name" ? [...new Set([...list.matchAll(/\["([^"]+)", /g)].map(([, one]) => one))] : [new RegExp(`\\b${name} = "([^"]+)"`).exec(sources)?.[1]]));
  expect(set).toHaveLength(5); expect(set).not.toContain(undefined);
  everywhere((text, { name, where, settings }) => { if (name === "privacy") expect(plainText(text).replace(/\s+/g, " ").match(/(?<=a cookie with the name )[\w-]+/g)?.sort(), where).toEqual(set.filter(one => one !== "frondsight_google" || settings.GOOGLE_CLIENT_ID).sort()); });
});

test("the privacy notice says what the cookies of the pages to sign in on hold, and that a page renews the session", () => {
  const source = readFileSync(new URL("../lib/auth/browser.ts", import.meta.url), "utf8"), fields = (name: string) => [...new RegExp(`interface ${name} \\{([^}]*)\\}`).exec(source)![1].replace(/\/\*\*.*?\*\//g, "").matchAll(/(\w+)\??:/g)].map(([, field]) => field);
  // What only proves that it is the same browser is named by what it is good for. A new field needs words of its own, here and in the notice.
  const WORDS: Record<string, RegExp> = { email: /the address/, site: /the website that you named/, next: /where you were going/, google: /the number of a Google account that you came with/, subject: /the number of your Google account/ }, PROOF = ["browser", "at", "unproven", "state", "nonce", "verifier", "join", "password"];
  everywhere((text, { name, where, settings }) => {
    if (name !== "privacy") return;
    const told = plainText(text).replace(/\s+/g, " "), about = (cookie: string) => new RegExp(`with the name ${cookie}, for .*?(?=your browser gets a cookie|If you switch on messages)`).exec(told)?.[0] ?? "";
    for (const [cookie, of] of [["frondsight_ask", ["Ask"]], ...(settings.GOOGLE_CLIENT_ID ? [["frondsight_google", ["Away", "Back"]]] : [])] as [string, string[]][]) for (const field of of.flatMap(fields)) if (!PROOF.includes(field) && (field !== "google" || settings.GOOGLE_CLIENT_ID)) { expect(WORDS[field], field).toBeDefined(); expect(about(cookie), `${field} in ${cookie}, ${where}`).toMatch(WORDS[field]); }
    // proxy.ts gives whoever is signed in their days anew on every page, also on those that are open to everybody.
    expect(told, where).toContain("These pages set no cookies unless you sign up or sign in");
  });
});

test("facts are whole sentences, and empty where there is nothing to say", () => {
  for (const [install, settings] of Object.entries(INSTALLS)) {
    service(settings);
    for (const [name, text] of Object.entries(facts())) if (text) { expect(text, `${name}, ${install}`).toMatch(/^[A-Z][^—!]*\.$/); expect(text, `${name}, ${install}`).not.toMatch(/undefined|null|NaN|\s\s/); }
  }
  service(FREE);
  const { price, over, ...rest } = facts();
  expect({ price, over }).toEqual({ price: "There are no plans here, and nothing to pay.", over: "There is no monthly limit on events." });
  // Where nothing is sold, no other fact speaks of plans, of trials or of paying us.
  for (const [name, text] of Object.entries(rest)) expect(text, name).not.toMatch(/\b(plans?|trials?|renews?|cancel|VAT|checkout|charged|euros)\b|LINK\.COM/i);
});

test("while nobody has said who runs the service there is no text, and never one with a gap", async () => {
  for (const missing of ["OPERATOR_NAME", "OPERATOR_ADDRESS", "OPERATOR_NUMBER", "OPERATOR_LAW", "SUPPORT_EMAIL", "DATA_REGION", "SUBPROCESSORS", "BACKUP_DAYS"]) {
    service({ [missing]: undefined });
    expect(() => legalTexts(party), missing).toThrow(NOT_READY);
    for (const name of NAMES) {
      expect(legalText(name)).toBeUndefined();
      expect(seen(page(name))).toBe(`Not ready yet ${NOT_READY}`);
      expect(legalMetadata(name)).toEqual({ title: "Not ready yet" });
      expect([legalFile(name).status, await legalFile(name).text()]).toEqual([503, NOT_READY]);
    }
  }
  service();
  expect(legalMetadata("terms")).toMatchObject({ title: "Terms of service", robots: { index: true, follow: true } });
});

test("an install that somebody runs for themselves has none of these pages", async () => {
  service(); off(); off = () => {};
  for (const name of NAMES) {
    expect(() => page(name)).toThrow(expect.objectContaining({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }));
    expect(() => legalMetadata(name)).toThrow(expect.objectContaining({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }));
    expect(legalFile(name).status).toBe(404);
    for (const file of [`${name}/page.tsx`, `${name}/text/route.ts`]) expect(readFileSync(new URL(`../app/(public)/${file}`, import.meta.url), "utf8"), file).toMatch(/^export const dynamic = "force-dynamic";$/m);
  }
});

test("plain Node gives the same texts, so the commands for the operator can use them", () => {
  service();
  const code = `const { legalTexts } = await import("./lib/legal/texts.ts"); process.stdout.write(JSON.stringify(legalTexts(${JSON.stringify(party)}, new Date("2027-01-05T12:00:00Z"))));`;
  expect(JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", code], { cwd: fileURLToPath(new URL("..", import.meta.url)), env: process.env, encoding: "utf8" }))).toEqual(legalTexts(party, at("2027-01-05T12:00:00Z")));
});

test("the date at the top belongs to these words", () => {
  const words: string[] = [];
  everywhere(text => words.push(plainText(text)));
  expect(sha(words.join("\n")), `The words of the terms, the privacy notice or the agreement have changed. Set CHANGED in lib/legal/texts.ts to the day from which they count, write the new hash here, and tell customers 30 days before that day, unless no customer has seen the old words yet. The hash is ${sha(words.join("\n"))}.`).toBe("9ecb81233efca12915be633b2dcb4ffefb1146fbc20bac1c5747dedce53f1259");
  expect(CHANGED).toMatch(/^\d{4}-\d\d-\d\d$/);
});
