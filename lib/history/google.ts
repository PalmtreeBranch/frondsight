import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { classify } from "../ingest/channel.ts";
import { VERSION } from "../version.ts";
import { senderOf } from "./clean.ts";
import { lookOf, type DayLook, type Look } from "./look.ts";
import { askOutside, countOf, listIn, objectIn, Pause, wordsOf, type Asking, type Choice, type Given, type Read, type Reader } from "./reader.ts";
import { isDay, moveDay, shared, type Days, type Kind, type Line } from "./rows.ts";

/**
 * Google Analytics 4, through its Data API and with a service account of the customer's own. It gives numbers by day and nothing
 * about a single person. It was written from Google's documentation and from answers that others published. No real property ever
 * answered it.
 */
const WHO = "Google", TOKEN = "https://oauth2.googleapis.com/token", DATA = "https://analyticsdata.googleapis.com/v1beta", ADMIN = "https://analyticsadmin.googleapis.com/v1beta";
const SCOPE = "https://www.googleapis.com/auth/analytics.readonly", HOSTS = ["oauth2.googleapis.com", "analyticsdata.googleapis.com", "analyticsadmin.googleapis.com"];
/** Google packs its answers only for a program that has this word in its name. */
const NAME = { "user-agent": `FrondSight/${VERSION} (gzip)` };

interface Key { email: string; key: string; kid: string | null; property: string }
/** Reads the file of a key. Of everything in it only who signs and what with is kept. The address for signing in that it names is never called, because a stranger could have written it. */
function keyOf({ key: text, website = "" }: Given): string {
  if (text.length > 64 * 1024) throw new Error("This is too long for a key. Paste the file that Google Cloud gave you, and nothing else.");
  let file: Record<string, unknown> | null = null, key: KeyObject | undefined;
  try { file = JSON.parse(text); } catch { /* said below */ }
  if (!file || typeof file !== "object") throw new Error("This is not a key of a service account. Open the JSON file that Google Cloud gave you, and paste everything in it, from the first bracket to the last.");
  if (file.type !== "service_account") throw new Error("This is not the key of a service account. In Google Cloud, open Service accounts, choose yours, then Keys, Add key, and take JSON.");
  const email = String(file.client_email ?? ""), kid = String(file.private_key_id ?? ""), property = /^(?:properties\/)?(\d{1,20})$/.exec(website.trim())?.[1] ?? "";
  if (!/^[a-z0-9._-]{1,100}@[a-z0-9.-]{1,150}\.gserviceaccount\.com$/i.test(email)) throw new Error("There is no address of a service account in this file. Download the key once more.");
  try { key = createPrivateKey(String(file.private_key ?? "")); } catch { /* said below */ }
  if (key?.asymmetricKeyType !== "rsa" || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2_048) throw new Error("The private key in this file cannot be used. Download the key once more, and paste the file as it is.");
  if (website.trim() && !property) throw new Error("The property is a number, such as 123456789. It stands in Google Analytics under Admin, Property details. A number that begins with G- is another one.");
  return JSON.stringify({ email, key: key.export({ type: "pkcs8", format: "pem" }), kid: /^[\w-]{1,200}$/.test(kid) ? kid : null, property } satisfies Record<keyof Key, unknown>);
}
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
/** What a service account signs to say who it is. `at` is in seconds. */
export function assertionOf({ email, key, kid }: Omit<Key, "property">, at: number): string {
  const input = `${part({ alg: "RS256", typ: "JWT", ...(kid ? { kid } : {}) })}.${part({ iss: email, scope: SCOPE, aud: TOKEN, iat: at, exp: at + 3_600 })}`;
  return `${input}.${sign("RSA-SHA256", Buffer.from(input), createPrivateKey(key)).toString("base64url")}`;
}

/** The right to ask for an hour. */
async function tokenFor(key: Key, { memory, now, signal }: Asking): Promise<string> {
  const there = memory.get("token");
  if (typeof there === "string") return there;
  // Half a minute back, because a clock that is a little fast would sign for a time that has not come yet.
  const body = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: assertionOf(key, Math.floor(now.getTime() / 1_000) - 30) }).toString();
  const answer = await askOutside(WHO, TOKEN, HOSTS, { method: "POST", headers: { ...NAME, "content-type": "application/x-www-form-urlencoded" }, body, most: 100_000, signal });
  if (answer.status === 429 || answer.status >= 500) throw new Pause(`${WHO} does not answer right now.`, 10, true);
  const said = objectIn(WHO, answer), token = said.access_token, more = String(said.error_description ?? "");
  if (/short-lived|iat and exp/i.test(more)) throw new Pause("The clock of this server is wrong, so Google does not accept what it signs. Whoever runs FrondSight has to set it.");
  // A service account that was made a moment ago is not known everywhere at Google yet.
  if (!answer.ok && /account not found/i.test(more)) throw new Pause("Google does not know this service account. When you made it only just now, wait a few minutes and try again. Otherwise make a new key.");
  if (!answer.ok) throw new Pause("Google does not accept this key any more. Make a new one in Google Cloud, and paste it here.");
  if (typeof token !== "string" || !/^[\x21-\x7e]{1,8192}$/.test(token)) throw new Pause(`${WHO} answered with something that cannot be read.`, 10, true);
  memory.set("token", token);
  return token;
}

/** Asks with a token, and once more with a new one when that has ended. */
async function ask(key: Key, address: string, at: Asking, body?: object): Promise<Record<string, any>> {
  for (let again = false; ; again = true) {
    const answer = await askOutside(WHO, `${address}${address.includes("?") ? "&" : "?"}prettyPrint=false`, HOSTS, {
      method: body ? "POST" : "GET", headers: { ...NAME, authorization: `Bearer ${await tokenFor(key, at)}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, most: 40_000_000, timeout: 18_000, signal: at.signal });
    if (answer.ok) return objectIn(WHO, answer);
    if (answer.status === 401 && !again) { at.memory.delete("token"); continue; }
    // After ten faults of its own within an hour Google asks for a longer rest, so nobody asks again at once.
    if (answer.status >= 500) throw new Pause(`${WHO} does not answer right now.`, 10, true);
    const error = objectIn(WHO, answer).error ?? {}, message = String(error.message ?? ""), reason = String(listIn(error.details).find(detail => typeof detail?.reason === "string")?.reason ?? listIn(error.errors)[0]?.reason ?? "");
    if (answer.status === 429) throw new Pause("Google wants no more questions about this property for now. Its hourly share is used up.", 65);
    if (answer.status === 401) throw new Pause("Google does not accept this key any more. Make a new one in Google Cloud, and paste it here.");
    if (/^(accessNotConfigured|SERVICE_DISABLED)$/.test(reason) || /has not been used in project/.test(message)) {
      const link = URL.parse(/https:\/\/console\.(?:developers|cloud)\.google\.com\/[^\s"'<>]+/.exec(message)?.[0] ?? "")?.href, name = address.startsWith(ADMIN) ? "Google Analytics Admin API" : "Google Analytics Data API";
      throw new Pause(`The ${name} is switched off in the Google Cloud project of this key. Switch it on${link ? ` at ${link}` : " there"}, wait a few minutes and try again.`);
    }
    if (answer.status === 403 || answer.status === 404) throw new Pause("This service account may not read the property. In Google Analytics, open Admin, then Property access management, and add the address of the service account as a Viewer.");
    throw new Pause(`Google did not understand the question. ${wordsOf(message)}`.trim());
  }
}

interface Metric { name: string; expression?: string }
/** Google calls a visit a session. One that is engaged was longer than ten seconds, had a key event or two pages. */
const VISITS: Metric[] = [{ name: "totalUsers" }, { name: "sessions" }, { name: "screenPageViews" }, { name: "bounces", expression: "sessions - engagedSessions" }, { name: "averageSessionDuration" }], PAGES = VISITS.slice(0, 3);
/** Nine lists and the total. There are no last pages at Google. People are counted once in each row, so a list asks for one thing and nothing more. */
const REPORTS: { kind: Kind; names: string[]; metrics: Metric[] }[] = [
  { kind: "all", names: [], metrics: VISITS }, { kind: "country", names: ["countryId"], metrics: VISITS }, { kind: "device", names: ["deviceCategory"], metrics: VISITS }, { kind: "browser", names: ["browser"], metrics: VISITS }, { kind: "os", names: ["operatingSystem"], metrics: VISITS },
  { kind: "source", names: ["sessionSource", "sessionMedium", "sessionCampaignName", "sessionManualAdContent", "sessionGoogleAdsKeyword"], metrics: VISITS }, { kind: "entry", names: ["landingPage"], metrics: VISITS },
  { kind: "page", names: ["pagePath"], metrics: PAGES }, { kind: "host", names: ["hostName"], metrics: PAGES }, { kind: "event", names: ["eventName"], metrics: [{ name: "totalUsers" }, { name: "eventCount" }] },
];
/** What Google writes down for itself with every visit and every page. */
const ITS_OWN = ["page_view", "session_start", "first_visit", "user_engagement"];
/** What it notes by itself on every site, under the names that the same thing has here. */
const EVENTS: Record<string, string> = { click: "outbound_link_clicked", file_download: "file_downloaded", form_submit: "form_submitted" };

const AT_ONCE = 5, LIMIT = 10_000;
const questionFor = (report: number, first: string, last: string, limit: number, offset: number) => {
  const { kind, names, metrics } = REPORTS[report], order = (dimensionName: string, desc: boolean) => ({ dimension: { dimensionName, orderType: "ALPHANUMERIC" }, desc });
  return {
    dateRanges: [{ startDate: first, endDate: last }], dimensions: ["date", ...names].map(name => ({ name })), metrics, limit, offset,
    // Every name has its place, or a second page could repeat a row of the first one and leave out another.
    orderBys: [order("date", true), ...names.map(name => order(name, false))],
    ...(kind === "event" ? { dimensionFilter: { notExpression: { filter: { fieldName: "eventName", inListFilter: { values: ITS_OWN, caseSensitive: true } } } } } : {}),
  };
};
async function reports(key: Key, at: Asking, asked: [report: number, first: string, last: string, limit: number, offset: number][]): Promise<any[]> {
  const said = listIn((await ask(key, `${DATA}/properties/${key.property}:batchRunReports`, at, { requests: asked.map(one => questionFor(...one)) })).reports);
  if (said.length !== asked.length) throw new Pause(`${WHO} answered with something that cannot be read.`, 10, true);
  return said;
}

const isOther = (text: string) => text === "(other)";
/** One row of a report as a line. Everything in it is a text, and a day looks like 20261101. */
function lineOf(report: number, row: any): Line | null {
  const { kind } = REPORTS[report], [date = "", ...names] = listIn(row?.dimensionValues).map(value => String(value?.value ?? "")), [visitors, ...counts] = listIn(row?.metricValues).map(value => value?.value), day = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}`;
  // Rows that were too many for Google have "(other)" in place of the day.
  if (!isDay(day)) return null;
  if (kind === "event") return { day, kind, value: EVENTS[names[0]] ?? names[0], visitors: countOf(visitors), events: countOf(counts[0]) };
  const visits = countOf(counts[0]), line: Line = { day, kind, visitors: countOf(visitors), visits, pageviews: countOf(counts[1]), bounces: Math.min(visits, countOf(counts[2])), seconds: Math.round((Number(counts[3]) || 0) * visits) };
  if (kind === "all") return line;
  if (names.every(isOther)) return { ...line, rest: true, channel: null };
  if (kind !== "source") return { ...line, value: names[0] };
  const [source, medium, campaign, content, term] = names;
  // Where a link stood without tags, Google notes the host as the source. The medium only says what kind of a host it is.
  if (/^(referral|organic|ai-assistant)$/.test(medium) && /^\(.*\)$|^$/.test(campaign)) return { ...line, value: source, ...(medium === "organic" && classify({ referrerHost: senderOf(source) }) !== "Organic search" ? { utm_medium: medium } : {}) };
  return { ...line, utm_source: source, utm_medium: medium, utm_campaign: campaign, utm_content: content, utm_term: term };
}

/** What Google says about an answer that is not complete. */
function notesOf(said: any[]): string[] {
  const has = (test: (metadata: any) => unknown) => said.some(({ metadata }) => metadata && test(metadata));
  return [
    ...(has(({ subjectToThresholding }) => subjectToThresholding) ? ["Google left out rows with few people in them, so on some days its lists have fewer visits than the day."] : []),
    ...(has(({ dataLossFromOtherRow }) => dataLossFromOtherRow) ? ["Google has put what came rarely into one row, so it stands under \"(others)\" here."] : []),
    ...(has(({ samplingMetadatas }) => listIn(samplingMetadatas).length) ? ["Google worked out some of these numbers from a part of the visits."] : []),
  ];
}

const FIRST = "2015-08-14";
async function look(text: string, at: Asking): Promise<Look> {
  const key: Key = JSON.parse(text);
  if (!key.property) throw new Error("Choose a property.");
  const last = moveDay(at.now.toISOString().slice(0, 10), -1), [whole] = await reports(key, at, [[0, FIRST, last, LIMIT, 0]]);
  const totals = listIn(whole.rows).flatMap(row => { const line = lineOf(0, row); return line && line.visitors! + line.visits! + line.pageviews! > 0 ? [line] : []; });
  if (!totals.length) throw new Error("There is nothing in this property yet.");
  const days = totals.map(({ day }) => day).sort(), others = REPORTS.map((_, i) => i).slice(1), counted: any[] = [];
  for (let i = 0; i < others.length; i += AT_ONCE) counted.push(...await reports(key, at, others.slice(i, i + AT_ONCE).map(report => [report, days[0], days.at(-1)!, 1, 0])));
  const rows = counted.map(({ rowCount }) => countOf(rowCount)), each = 1 + Math.ceil(rows.reduce((sum, n) => sum + n, 0) / days.length), timezone = typeof whole.metadata?.timeZone === "string" ? whole.metadata.timeZone.slice(0, 60) : undefined;
  return lookOf(totals.map(({ day, visitors, visits, pageviews }): DayLook => [day, visitors!, visits!, pageviews!, each]), {
    lists: ["all", ...others.filter((_, i) => rows[i]).map(report => REPORTS[report].kind)], crowded: {}, bad: 0, problems: [], largest: { source: [], page: [] }, without: 0, about: true, mark: markFor(key.property), name: key.property, timezone,
    notes: [...(timezone && timezone !== at.timezone ? [`Google Analytics counts its days in ${timezone}, and this site in ${at.timezone}. So a day can hold some hours of the one before or after it.`] : []), ...notesOf([whole])],
  });
}

interface Cursor { month: string; /** What is still to be asked for in this month, and from which row on. */ todo: [report: number, offset: number][] }
const ALL = REPORTS.map((_, i): [number, number] => [i, 0]), monthOf = (day: string) => day.slice(0, 7);
const daysIn = (days: Days, month: string): Days => shared(days, [[`${month}-01`, moveDay(`${monthOf(moveDay(`${month}-28`, 4))}-01`, -1)]]);
/** The months that have a wanted day in them, the newest first. */
function monthsOf(days: Days): string[] {
  const months: string[] = [];
  if (days.length) for (let month = monthOf(days.at(-1)![1]), first = monthOf(days[0][0]); month >= first; month = monthOf(moveDay(`${month}-01`, -1))) if (daysIn(days, month).length) months.push(month);
  return months;
}
/** One batch of reports. It goes back in time month by month, so whenever it ends, the days that it has are whole. */
async function next(text: string, at: { days: Days; cursor: unknown } & Asking): Promise<Read> {
  const key: Key = JSON.parse(text), months = monthsOf(at.days), before = at.cursor as Cursor | null, place = before ? months.findIndex(month => month <= before.month) : 0;
  if (place < 0 || !months.length) return { lines: [], done: 1, of: 1, whole: at.days[0]?.[0] };
  const month = months[place], todo = before?.month === month ? before.todo : ALL, days = daysIn(at.days, month), first = days[0][0], last = days.at(-1)![1], now = todo.slice(0, AT_ONCE);
  const said = await reports(key, at, now.map(([report, offset]) => [report, first, last, LIMIT, offset])), lines: Line[] = [];
  const more = now.flatMap(([report, offset], i): [number, number][] => {
    for (const row of listIn(said[i].rows)) { const line = lineOf(report, row); if (line) lines.push(line); }
    return offset + LIMIT < countOf(said[i].rowCount) && listIn(said[i].rows).length ? [[report, offset + LIMIT]] : [];
  });
  const left = [...more, ...todo.slice(AT_ONCE)], ended = !left.length, later = months[place + 1], cursor: Cursor | undefined = !ended ? { month, todo: left } : later ? { month: later, todo: ALL } : undefined;
  const whole = ended ? first : place ? daysIn(at.days, months[place - 1])[0][0] : undefined;
  return { lines, cursor, done: place + (ended ? 1 : Math.max(.1, 1 - left.length / REPORTS.length)), of: months.length, notes: notesOf(said), whole, ...(ended ? { full: [first, last] as [string, string] } : {}) };
}

/** The properties that a service account may read. It needs the Admin API to be switched on too, so somebody who does not want that types the number. */
async function choices(text: string, at: Asking): Promise<Choice[]> {
  const key: Key = JSON.parse(text), found: Choice[] = [];
  for (let page = "", i = 0; i < 25; i++) {
    const said = await ask(key, `${ADMIN}/accountSummaries?pageSize=200${page && `&pageToken=${encodeURIComponent(page)}`}`, at);
    for (const account of listIn(said.accountSummaries)) for (const one of listIn(account?.propertySummaries)) {
      const id = /^properties\/(\d{1,20})$/.exec(String(one?.property ?? ""))?.[1];
      if (id) found.push({ id, name: `${String(one.displayName ?? id).slice(0, 100)} (${String(account.displayName ?? "").slice(0, 100) || id})` });
    }
    if (typeof said.nextPageToken !== "string" || !said.nextPageToken) break;
    page = said.nextPageToken;
  }
  return found;
}

const markFor = (property: string) => `google.${property}`;
export const google: Reader = { keyOf, isOpen: key => !(JSON.parse(key) as Key).property, choices, markOf: async key => markFor((JSON.parse(key) as Key).property), look, next };
