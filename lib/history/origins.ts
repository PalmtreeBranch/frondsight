import { cleanId, scrubPath } from "../ingest/privacy.ts";
import { TAGS, type Tag } from "../links.ts";
import { senderOf, tidy } from "./clean.ts";
import { rowsOf, rowText } from "./csv.ts";
import { dayIn, slashesOf, tidyNames, type Chosen } from "./files.ts";
import { isDay } from "./rows.ts";
import { bytesOf } from "./zip.ts";

/**
 * Where customers came from, as another tool or a list of one's own has it. Nothing is stored here: whoever does so finds the
 * account first, and gives `origin` to `setAttribution` in lib/ingest/origin.ts. A page reads the file, so the file itself never
 * leaves the browser, and the server looks at what the page sends once more.
 */
export type CameFrom = Partial<Record<Tag | "referrer" | "landing_path" | "channel", string>>;
export interface Came {
  /** Your id for the account, or the customer's number at the payment company. From DataFast it is what `visitorKey` makes of a visitor. */ who: string;
  /** The day of the first visit. */ first: string | null; /** Null when nobody said where that visit came from. */ origin: CameFrom | null;
}

const words = (value: unknown): string => (typeof value === "string" ? value.slice(0, 2_000).trim() : "");
const isDirect = (text: string) => /^\(?direct\)?( ?\/ ?\(?none\)?)?$/i.test(text);
/**
 * One origin with every text through the same guard as a visit. `referrer` is a host, an address or a name such as "Google". The
 * same comes out when it is given what it gave. Null when it says nothing, because that is no proof of a direct visit: only the
 * word is.
 */
export function originFrom(given: Partial<Record<Tag | "referrer" | "landing_path" | "channel", unknown>>): CameFrom | null {
  const referrer = words(given.referrer), landing = words(given.landing_path), tags = Object.fromEntries(TAGS.map(tag => [tag, words(given[tag]) || null]));
  const line = tidy({ day: "2000-01-01", kind: "source", value: referrer || null, ...tags, visits: 1 })!, found: CameFrom = {};
  if (line.value) found.referrer = line.value;
  for (const tag of TAGS) if (line[tag]) found[tag] = line[tag]!;
  if (!Object.keys(found).length) { if (![referrer, words(given.channel), words(given.utm_source)].some(isDirect)) return null; found.channel = "Direct"; }
  if (landing) found.landing_path = scrubPath(landing);
  return found;
}

/** What a list of customers has. Only `customer` is needed, and something about where they came from or since when they are known. */
export const CUSTOMER_COLUMNS = ["customer", "source", "medium", "campaign", "referrer", "landing_page", "first_seen"] as const;
type Column = (typeof CUSTOMER_COLUMNS)[number];
/** Other names that a column can have. */
const ALSO: Record<Column, string[]> = {
  customer: ["customer_id", "account", "account_id", "id"], source: ["utm_source"], medium: ["utm_medium"], campaign: ["utm_campaign"], referrer: ["referer", "referring_site"], landing_page: ["landing_path", "first_page"], first_seen: ["first_visit", "date"],
};
/** So many customers fit into one list, and the file can have so many bytes. */
export const MOST_CUSTOMERS = 20_000;
const MOST = 20_000_000;
export const CUSTOMERS_FILE = "customers.csv";
/** The list to download and fill in. */
export const CUSTOMERS_TEMPLATE = [CUSTOMER_COLUMNS, ["acc_1042", "google", "cpc", "spring-sale", "", "/pricing", "2025-03-01"], ["cus_example", "", "", "", "news.example.org", "/", "2025-03-02"], ["acc_1043", "newsletter", "email", "", "", "", ""]].map(rowText).join("");

const ADDRESS = "Send your own id or the customer's number, not an email address.";
/** One customer, or the sentence that says what is wrong with it. */
function cameOf({ who, first, origin }: { who: unknown; first: string | null; origin: CameFrom | null }, guard: boolean): Came | string {
  const { id, rejected } = cleanId(who, guard);
  if (!id) return rejected ? ADDRESS : "There is no id in it.";
  return first || origin ? { who: id, first, origin } : "It does not say where this customer came from.";
}

/**
 * The customers in a file that somebody chose. What cannot be read is counted and left out, with the first few in words. It
 * throws a sentence for the page when nothing in it can be used. `guard` is `site.privacy_guard`.
 */
export async function customersIn({ blob }: Pick<Chosen, "blob">, guard = true): Promise<{ rows: Came[]; bad: number; problems: string[] }> {
  if (blob.size > MOST) throw new Error("This file is too large for a list of customers.");
  const all: string[][] = [];
  for await (const { rows } of rowsOf(bytesOf(blob))) { all.push(...rows); if (all.length > MOST_CUSTOMERS + 1) throw new Error(`A list has room for ${MOST_CUSTOMERS.toLocaleString("en")} customers. Make two of it.`); }
  const names = tidyNames(all[0] ?? []), at = Object.fromEntries(CUSTOMER_COLUMNS.map(column => [column, [column, ...ALSO[column]].map(name => names.indexOf(name)).find(index => index >= 0) ?? -1])) as Record<Column, number>;
  if (at.customer < 0) throw new Error('The list needs a line of names at the top, with "customer" among them. Download the template to see how it looks.');
  const cell = (row: string[], column: Column) => (row[at[column]] ?? "").trim(), slashes = slashesOf(all.slice(1).map(row => cell(row, "first_seen")));
  const found = new Map<string, Came>(), problems: string[] = [], wrong = new Set<string>();
  let bad = 0;
  all.slice(1).forEach((row, i) => {
    const say = (text: string) => { bad++; wrong.add(text); if (problems.length < 5) problems.push(`Row ${(i + 2).toLocaleString("en")}: ${text}`); };
    const given = cell(row, "first_seen"), first = given ? dayIn(given, slashes) : null, [source, medium, campaign, referrer] = (["source", "medium", "campaign", "referrer"] as const).map(column => cell(row, column));
    if (given && !first) return say(`"${given.slice(0, 40)}" is not a day.`);
    // A source alone is as often the name of a site as it is a tag, and "direct" says that there was none.
    const alone = !medium && !campaign && !referrer && senderOf(source) !== undefined, one = cameOf({ who: cell(row, "customer"), first, origin: originFrom({ ...(alone ? { referrer: source } : { utm_source: source, utm_medium: medium, utm_campaign: campaign, referrer }), landing_path: cell(row, "landing_page") }) }, guard);
    if (typeof one === "string") return say(one);
    if (found.has(one.who)) return say("This customer stands further up already.");
    found.set(one.who, one);
  });
  if (!found.size) throw new Error(wrong.size === 1 ? [...wrong][0] : "There is no customer in this list that could be read.");
  return { rows: [...found.values()], bad, problems };
}

/** The same rows on the server, as a page sent them: nothing about them is taken for granted. Whatever is wrong is left out. */
export function cameIn(sent: unknown, guard = true): Came[] {
  if (!Array.isArray(sent) || sent.length > MOST_CUSTOMERS) throw new Error("This is no list of customers.");
  return sent.flatMap(row => {
    const { who, first, origin } = (row && typeof row === "object" ? row : {}) as Record<string, unknown>, one = cameOf({ who, first: isDay(first) ? first : null, origin: origin && typeof origin === "object" ? originFrom(origin) : null }, guard);
    return typeof one === "string" ? [] : [one];
  });
}
