import { sql, tx, type Queryable } from "./core/db.ts";
import { hosted } from "./core/env.ts";
import { sorted, sortSpend, unsort, type Note } from "./core/rules.ts";
import { siteById, type Site } from "./core/sites.ts";
import { cleanCampaignId, learnNames, nameCampaign, nameCosts, roomForNames, spread, tagsOf } from "./ingest/campaign.ts";
import { channelNamed, classify, ruleFor, type ChannelRule } from "./ingest/channel.ts";
import { cleanCampaign, cleanTag } from "./ingest/privacy.ts";
import { alone } from "./query/ask.ts";
import { sizeOf, storing, tallyRoom } from "./usage/meter.ts";

/**
 * What was paid for ads. Read from a spreadsheet, an export from an ad platform, or the API. `campaign` is the name in the ad
 * account and `campaignId` its number there. `auto` is the channel without your own rules, given only when a rule changed it.
 */
export interface Spend { from: string; to: string; channel: string; source: string | null; campaign: string | null; amount: number; campaignId?: string; auto?: string; id?: string }
/** What counts for rows that do not say it themselves. `slashes` says what comes first in 3/4/2026, the day or the month. */
export interface SpendDefaults { from?: string; to?: string; channel?: string; source?: string; slashes?: Slashes }
export type Slashes = "dmy" | "mdy";
/** What has to be known about a site to read its costs. */
export interface SpendSite { currency: string; channel_rules?: ChannelRule[] }
/** `notes` are about rows that were kept. `ask` is a date that can be read two ways, and what each way makes of it. */
export interface SpendTable { rows: Spend[]; problems: string[]; notes?: string[]; ask?: { text: string } & Record<Slashes, string> }

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MAX_ROWS = 20_000, MAX_DAYS = 400;

function day(year: number, month: number, date: number): string | null {
  const at = new Date(Date.UTC(year, month - 1, date));
  return year >= 2000 && year < 2100 && at.getUTCMonth() === month - 1 && at.getUTCDate() === date ? at.toISOString().slice(0, 10) : null;
}

const withoutTime = (text: string) => text.trim().replace(/[T ]\d\d?:\d\d.*$/, "");
/** 2026-12-22, 20261222, 22.12.2026, 22 Dec 2026 and Dec 22, 2026. A date such as 3/4/2026 means two things, so `slashes` has to say which. */
export function readDay(text: string, slashes?: Slashes): string | null {
  const value = withoutTime(text);
  let m = /^(\d{4})[-/.]?(\d{2})[-/.]?(\d{2})$/.exec(value);
  if (m) return day(+m[1], +m[2], +m[3]);
  if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value))) return day(+m[3], +m[2], +m[1]);
  if ((m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(value))) return slashes === "dmy" ? day(+m[3], +m[2], +m[1]) : slashes === "mdy" ? day(+m[3], +m[1], +m[2]) : null;
  if ((m = /^(\d{1,2})\.? ([a-zåäö]{3})[a-zåäö]*\.?,? (\d{4})$/i.exec(value))) return month(m[2], +m[3], +m[1]);
  if ((m = /^([a-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})$/i.exec(value))) return month(m[1], +m[3], +m[2]);
  return null;
}
const month = (name: string, year: number, date: number) => { const key = name.toLowerCase().replace("maj", "may").replace("okt", "oct"), index = MONTHS.indexOf(key); return index < 0 ? null : day(year, index + 1, date); };

/** "1 234,50 kr", "SEK 1,234.50" and "1234.5" are the same amount. */
export function readAmount(text: string): number | null {
  let value = text.replace(/[^\d.,-]/g, "").replace(/^[.,]+|[.,]+$/g, "");
  if (!/\d/.test(value) || value.lastIndexOf("-") > 0) return null;
  const comma = value.lastIndexOf(","), dot = value.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) value = comma > dot ? value.replace(/\./g, "").replace(",", ".") : value.replace(/,/g, "");
  else if (comma >= 0) value = value.split(",").length === 2 && !/,\d{3}$/.test(value) ? value.replace(",", ".") : value.replace(/,/g, "");
  else if (value.split(".").length > 2) value = value.replace(/\./g, "");
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : null;
}

/** Cells of a table that was pasted or exported, whatever separates them. */
export function readTable(text: string): string[][] {
  const input = text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n"), head = input.split("\n", 12).join("\n");
  const separator = ["\t", ";", ","].map(sign => [sign, head.split(sign).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < input.length; i++) {
    const sign = input[i];
    if (quoted) { if (sign !== '"') cell += sign; else if (input[i + 1] === '"') { cell += sign; i++; } else quoted = false; }
    else if (sign === '"' && !cell.trim()) { quoted = true; cell = ""; }
    else if (sign === separator) { row.push(cell.trim()); cell = ""; }
    else if (sign === "\n") { row.push(cell.trim()); if (row.some(Boolean)) rows.push(row); row = []; cell = ""; }
    else cell += sign;
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

const HEADS: Record<string, RegExp> = {
  day: /^(by )?(day|date|gregorian date|time period|datum|dag)( \(in utc\))?$/,
  from: /^(from|start|start date|first day|starts|reporting starts|period start|från|startdatum|rapporteringen börjar)( \(in utc\))?$/,
  to: /^(to|end|end date|last day|ends|reporting ends|period end|till|slutdatum|rapporteringen slutar)( \(in utc\))?$/,
  amount: /^(total )?(amount|cost|costs|spend|spent|amount spent|ad spend|kostnad|belopp|spenderat belopp)( in account currency)?( \(?[a-z]{3}\)?)?$/,
  id: /^(campaign[ _]?id|utm_id|kampanj[- ]id|kampanjens id)$/,
  campaign: /^(campaign|campaign name|utm_campaign|kampanj|kampanjnamn|kampanjens namn)$/,
  source: /^(source|utm_source|platform|källa|plattform)$/,
  channel: /^(channel|kanal)$/,
  currency: /^(currency|currency code|account currency|valuta|valutakod)$/,
};

/** The channel an ad belongs to. Your own rules come first, the same way they do for a visit, and then what the row or the form says. */
function channelOf(site: SpendSite, source: string | null, campaign: string | null, said: (string | null | undefined)[]): Pick<Spend, "channel" | "auto"> | null {
  const by = (from: string | null) => { const channel = from ? classify({ source: from, medium: "paid", campaign }) : "Other campaign"; return channel === "Other campaign" ? null : channel; };
  const own = ruleFor(site.channel_rules, { utm_source: source, utm_campaign: campaign }), [row, named, form] = said;
  const auto = channelNamed(cleanTag(row), site.channel_rules) ?? by(named ?? null) ?? channelNamed(cleanTag(form), site.channel_rules) ?? by(source) ?? (own ? "Other campaign" : null);
  if (!auto) return null;
  return own && own !== auto ? { channel: own, auto } : { channel: auto };
}

/** Some exports put letters before the number, such as c:123, and some wrap it so that a spreadsheet leaves it alone. */
const readId = (cell: string) => cleanCampaignId(cell.replace(/^=/, "").replace(/["']/g, "").trim().replace(/^[a-z]{1,3}:/i, ""));
/** What a spreadsheet program makes of a long number. The last digits are gone. */
const SHORTENED = /^\d([.,]\d+)?e\+?\d+$/i;
/** "Total" and "Total: Account", and not a campaign called "Total makeover". */
const TOTAL = /^(grand )?(total|totals|totalt|summa)(\s*[:(].*)?$/i;
const add = (rows: Spend[]) => Math.round(rows.reduce((sum, row) => sum + row.amount, 0) * 100) / 100;

export function readSpend(text: string, site: SpendSite, defaults: SpendDefaults = {}): SpendTable {
  const table = readTable(text), problems: string[] = [], [first, last] = [defaults.from, defaults.to].map(day => (day ? readDay(day) : null));
  const heads = (row: string[]) => Object.fromEntries(Object.entries(HEADS).map(([key, test]) => [key, row.findIndex(cell => test.test(cell.toLowerCase().replace(/\s+/g, " ").trim()))])) as Record<string, number>;
  // Exports begin with a title and the period, so the names of the columns can be a few lines down.
  const top = table.slice(0, 12).findIndex(row => heads(row).amount >= 0);
  if (top < 0) return { rows: [], problems: ["There is no column with an amount. The first line should name the columns, such as: date, source, campaign, amount."] };
  const at = heads(table[top]), body = table.slice(top + 1), notes = new Set<string>();
  // A report per day can name the whole period next to it. Then only the day counts.
  if (at.day >= 0) { if (at.from >= 0) at.to = -1; at.from = at.day; }
  if (body.length > MAX_ROWS) return { rows: [], problems: [`That is ${body.length} rows. Send at most ${MAX_ROWS} at a time.`] };
  const headCurrency = /\(?\b([A-Z]{3})\b\)?$/.exec(table[top][at.amount])?.[1], dates = body.flatMap(row => [row[at.from], row[at.to]]).filter(Boolean).map(cell => /^(\d{1,2})[/-](\d{1,2})[/-]\d{4}$/.exec(withoutTime(cell))).filter(Boolean) as RegExpExecArray[];
  const unclear = dates.find(m => +m[1] !== +m[2]), slashes: Slashes | undefined = dates.some(m => +m[1] > 12) ? "dmy" : dates.some(m => +m[2] > 12) ? "mdy" : unclear ? defaults.slashes : "dmy";
  if (unclear && !slashes) return { rows: [], problems: [], ask: { text: unclear[0], dmy: readDay(unclear[0], "dmy")!, mdy: readDay(unclear[0], "mdy")! } };
  // The period above the columns, such as "1 December 2026 - 22 December 2026".
  const period = table.slice(0, top).map(row => row.filter(Boolean).join(", ").split(/\s+-\s+|\s*[–—]\s*/).map(half => readDay(half, slashes))).find(days => days.length === 2 && days[0] && days[1]);
  const rows: Spend[] = [], unnamed: Spend[] = [];
  let sums = 0;
  body.forEach((row, i) => {
    if (row.some(cell => TOTAL.test(cell))) { sums++; return; }
    const line = `Line ${top + i + 2}`, cell = (key: string) => (at[key] >= 0 ? (row[at[key]] ?? "") : ""), problem = (what: string) => { if (problems.length < 20) problems.push(`${line}: ${what}`); };
    const amount = readAmount(cell("amount"));
    if (amount === null) { if (cell("amount") || cell("campaign")) problem(`"${cell("amount")}" is not an amount.`); return; }
    if (!amount) return;
    if (amount < 0) return problem("the amount is below zero.");
    const currency = (cell("currency") || headCurrency || site.currency).toUpperCase();
    if (currency !== site.currency) return problem(`the amount is in ${currency}, and this site counts in ${site.currency}. Change it to ${site.currency} first.`);
    const from = cell("from") ? readDay(cell("from"), slashes) : period?.[0] ?? first, to = cell("to") ? readDay(cell("to"), slashes) : cell("from") ? from : period?.[1] ?? last;
    const named = cleanCampaign(cell("source")), source = named ?? cleanCampaign(defaults.source), campaign = cleanCampaign(cell("campaign")), shortened = SHORTENED.test(cell("id").trim()), campaignId = shortened ? null : readId(cell("id"));
    if (shortened) notes.add("A spreadsheet program has shortened the campaign ids, so they were left out. Choose the file as the ad platform saved it, without opening it first.");
    const channel = channelOf(site, source, campaign, [cell("channel"), named, defaults.channel]);
    if (!from || !to) return problem(cell("from") ? `"${cell("from")}" is not a date. Write it as 2026-12-31.` : "there is no date. Add a column with dates, or choose the period above.");
    if (!channel) return problem("it does not say which channel this is. Add a column with the source, or choose the channel above.");
    const spend: Spend = { from, to, ...channel, source, campaign, amount, ...(campaignId ? { campaignId } : {}) }, wrong = check(spend);
    if (wrong) return problem(wrong);
    rows.push(spend);
    if (!campaign && !campaignId && !named && !cell("channel")) unnamed.push(spend);
  });
  // Some exports have a line with the sum of all others, and nothing in it says so but the missing campaign.
  if (unnamed.length === 1 && rows.length > 1 && Math.abs(2 * unnamed[0].amount - add(rows)) <= .01 * rows.length) { rows.splice(rows.indexOf(unnamed[0]), 1); sums++; }
  if (sums) notes.add(sums === 1 ? "One line holds a total, so it was left out." : `${sums} lines hold totals, so they were left out.`);
  return { rows: addUp(rows), problems, ...(notes.size ? { notes: [...notes] } : {}) };
}

const check = ({ from, to, amount }: Spend) => (from > to ? "it ends before it begins." : (Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_DAYS ? "it covers more than a year. Split it up." : amount > 99_999_999 ? "the amount is too large." : null);
/** What makes two rows the same cost. A campaign that got another name keeps its number. */
const keyOf = (row: Spend) => (row.id ? `api:${row.id}` : JSON.stringify([row.from, row.to, row.auto ?? row.channel, row.source, row.campaignId ? `#${row.campaignId}` : row.campaign]));
/** One campaign can have several rows for the same day, one for each ad. A row with an id of its own stands for itself. */
export function addUp(rows: Spend[]): Spend[] {
  const sums = new Map<string, Spend>();
  for (const row of rows) { const key = keyOf(row), same = sums.get(key); sums.set(key, same && !row.id ? { ...same, amount: Math.round((same.amount + row.amount) * 100) / 100 } : row); }
  return [...sums.values()];
}

/** One row from the API or a form. Throws with a message that says what to change. */
export function parseSpend(input: any, site: SpendSite): Spend {
  if (!input || typeof input !== "object") throw new Error("A row must be an object.");
  const from = readDay(String(input.from ?? input.date ?? input.day ?? "")), to = input.to ? readDay(String(input.to)) : from, amount = typeof input.amount === "number" ? input.amount : readAmount(String(input.amount ?? ""));
  if (!from || !to) throw new Error("Give the day as date, such as 2026-12-31, or a longer period as from and to.");
  if (amount === null || !Number.isFinite(amount) || amount < 0) throw new Error("Give the amount as a number.");
  if (typeof input.campaignId === "number" && !Number.isSafeInteger(input.campaignId)) throw new Error("Send campaignId as text, in quotes. It is too long for a number, and its last digits were lost.");
  if (input.currency && String(input.currency).toUpperCase() !== site.currency) throw new Error(`This site counts in ${site.currency}. Change the amount to ${site.currency} first.`);
  const source = cleanCampaign(input.source), campaign = cleanCampaign(input.campaign), campaignId = cleanCampaignId(input.campaignId), channel = channelOf(site, source, campaign, [input.channel, source]);
  if (!channel) throw new Error("Give a channel, such as Paid search, or a source that says it, such as google.");
  const row: Spend = { from, to, ...channel, source, campaign, amount: Math.round(amount * 100) / 100, ...(campaignId ? { campaignId } : {}), ...(typeof input.id === "string" && input.id ? { id: input.id.slice(0, 200) } : {}) }, wrong = check(row);
  if (wrong) throw new Error(wrong.charAt(0).toUpperCase() + wrong.slice(1));
  return row;
}

/** The same period for the same ads. Without a number on both sides, the name in the ad account has to do. */
const SAME = `s.external_id is null and s.first_day = n.first_day and s.last_day = n.last_day and s.auto_channel = n.channel and s.utm_source is not distinct from n.source
  and (s.campaign_id = n.campaign_id or ((s.campaign_id is null or n.campaign_id is null) and s.title is not distinct from n.title))`;
const ROWS = "jsonb_to_recordset($2::jsonb) as n (first_day date, last_day date, channel text, source text, title text, campaign_id text, amount numeric, external_id text)";

const toJson = (rows: Spend[]) => JSON.stringify(rows.map(row => ({
  first_day: row.from, last_day: row.to, channel: row.auto ?? row.channel, source: row.source, title: row.campaign ?? row.campaignId ?? null, campaign_id: row.campaignId ?? null, amount: row.amount, external_id: row.id ? `api:${row.id}` : null,
})));

/**
 * Sending the same days and campaign again replaces the amount, so an export can be brought in as often as you like. An export
 * with the numbers of the campaigns also tells what they are called, for visits that know only the number. `sort` says that
 * visits got another name which a channel rule looks at, so the rules have to be applied once more.
 */
export async function saveSpend(siteId: string, rows: Spend[]): Promise<{ saved: number; sort: boolean }> {
  const unique = addUp(rows), site = await siteById(siteId, true), titles = new Map<string, string>(), parts: string[] = [];
  if (!site || !unique.length) return { saved: 0, sort: false };
  for (const { campaignId, campaign } of unique) if (campaignId && campaign) titles.set(campaignId, campaign);
  for (let i = 0; i < unique.length; i += 1_000) parts.push(toJson(unique.slice(i, i + 1_000)));
  // A cost is no event, but it takes up room. What it replaces gives its room back.
  const room = hosted() ? `returning ${sizeOf("spend", "s")} as bytes` : "";
  const ids = [...titles.keys()], note = await alone(siteId, () => storing(site, async db => {
    const tags = await tagsOf(db, siteId, ids);
    await roomForNames(db, siteId, ids);
    await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`spend:${siteId}`]);
    let grown = 0;
    const write = async (sign: 1 | -1, text: string, part: string) => { for (const { bytes } of (await db.query(`${text} ${room}`, [siteId, part])).rows) grown += sign * bytes; };
    // Everything old goes before anything new comes, or two rows of one import could take each other's place.
    for (const part of parts) {
      await write(-1, `delete from frondsight.spend s using ${ROWS} where s.site_id = $1 and n.external_id is null and ${SAME}`, part);
      await write(-1, `delete from frondsight.spend s using ${ROWS} where s.site_id = $1 and s.external_id = n.external_id`, part);
    }
    for (const part of parts) await write(1,
      `insert into frondsight.spend as s (site_id, first_day, last_day, channel, auto_channel, utm_source, utm_campaign, title, campaign_id, amount, external_id)
       select $1, first_day, last_day, channel, channel, source, title, title, campaign_id, amount, external_id from ${ROWS}`, part);
    tallyRoom(db, grown);
    return named(db, site, await learnNames(db, siteId, titles, tags));
  }, { slow: true, together: true }));
  return { saved: unique.length, sort: await carryOver(site, ids, note) };
}

type Sorted = Pick<Site, "id" | "channel_rules">;
/** The costs follow a name at once. The visits can be many, so there is a note that they do not yet. */
async function named(db: Queryable, site: Sorted, changed: boolean): Promise<Note | undefined> {
  await nameCosts(db, site.id);
  await sortSpend(db, site.id, site.channel_rules);
  return changed ? unsort(db, site.id) : undefined;
}
/** Brings the names to the visits, the customers and the leads. Says whether the rules have to be applied after that. */
async function carryOver(site: Sorted, ids: string[], note: Note | undefined): Promise<boolean> {
  const renamed = await spread(site.id, ids), sort = (renamed && site.channel_rules.some(rule => rule.field === "utm_campaign")) || note?.alone === false;
  if (note && !sort) await sorted(site.id, note);
  return sort;
}

/** Gives a campaign that is known by a number a name of your own, or takes it back. `sort` as above. */
export async function renameCampaign(siteId: string, id: string, name: string | null): Promise<{ sort: boolean }> {
  const site = await siteById(siteId, true);
  if (!site) return { sort: false };
  const note = await alone(siteId, () => tx(async db => {
    if (name !== null) await roomForNames(db, siteId, [id]);
    return named(db, site, await nameCampaign(db, siteId, id, name));
  }, { slow: true }));
  return { sort: await carryOver(site, [id], note) };
}

/** Without an amount, there was too much to add up. */
export interface Doubled { channel: string; source: string | null; campaign: string | null; from: string; to: string; amount: number | null }
const LOOK = 2_000;
/**
 * Costs that are saved already for some of the same days and the same ads, and that these rows would not replace, such as a
 * sum for the whole month. Both would count.
 */
export async function overlaps(siteId: string, rows: Spend[]): Promise<Doubled[]> {
  if (!rows.length) return [];
  const saved = await sql<Omit<Spend, "campaignId" | "auto"> & { campaignId: string | null; auto: string }>(
    `select first_day::text as "from", last_day::text as "to", channel, auto_channel as auto, utm_source as source, title as campaign, campaign_id as "campaignId", amount::float8 as amount from frondsight.spend s
     where s.site_id = $1 and s.first_day <= $4 and s.last_day >= $3 and not exists (select 1 from ${ROWS} where ${SAME}) order by s.first_day limit ${LOOK}`,
    [siteId, toJson(rows), rows.reduce((min, row) => (row.from < min ? row.from : min), rows[0].from), rows.reduce((max, row) => (row.to > max ? row.to : max), rows[0].to)]);
  const fits = (a: string | null | undefined, b: string | null | undefined) => !a || !b || a === b, found = new Map<string, Doubled>();
  for (const old of saved) {
    const same = rows.some(row => row.from <= old.to && row.to >= old.from && fits(row.source, old.source) && (row.campaignId && old.campaignId ? row.campaignId === old.campaignId : fits(row.campaign, old.campaign))
      && ((row.auto ?? row.channel) === old.auto || !!(row.source && old.source && row.campaign && old.campaign)));
    if (!same) continue;
    const { from, to, channel, source, campaign, amount } = old, key = JSON.stringify([channel, source, campaign]), sum = found.get(key);
    found.set(key, { channel, source, campaign, from: sum?.from ?? from, to: sum && sum.to > to ? sum.to : to, amount: saved.length < LOOK ? Math.round(((sum?.amount ?? 0) + amount) * 100) / 100 : null });
  }
  return [...found.values()].slice(0, 3);
}

/** `title` is what the ad account calls the campaign, when that is another name. */
export interface SpendGroup { channel: string; source: string | null; campaign: string | null; title: string | null; from: string; to: string; amount: number; rows: number; /** Null when nobody said them. */ impressions: number | null; clicks: number | null; /** What the days cost that have clicks. */ clicked: number }
export const listSpend = (siteId: string) => sql<SpendGroup>(
  `select channel, utm_source as source, utm_campaign as campaign, max(title) filter (where title is distinct from utm_campaign) as title, min(first_day)::text as "from", max(last_day)::text as "to", sum(amount)::float8 as amount, count(*) as rows, sum(impressions)::float8 as impressions, sum(clicks)::float8 as clicks, coalesce(sum(amount) filter (where clicks is not null), 0)::float8 as clicked
   from frondsight.spend where site_id = $1 group by 1, 2, 3 order by max(last_day) desc, 6 desc limit 300`, [siteId]);
export const deleteSpend = (siteId: string, { channel, source, campaign }: Pick<SpendGroup, "channel" | "source" | "campaign">) =>
  sql("delete from frondsight.spend where site_id = $1 and channel = $2 and utm_source is not distinct from $3 and utm_campaign is not distinct from $4", [siteId, channel, source, campaign]);
