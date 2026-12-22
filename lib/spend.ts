import { createHash } from "node:crypto";
import { sql } from "./core/db.ts";
import { channelNamed, classify, ruleFor, type ChannelRule } from "./ingest/channel.ts";
import { cleanCampaign, cleanTag } from "./ingest/privacy.ts";

/** What was paid for ads. Read from a spreadsheet, an export from an ad platform, or the API. */
export interface Spend { from: string; to: string; channel: string; source: string | null; campaign: string | null; amount: number; id?: string }
export interface SpendDefaults { from?: string; to?: string; channel?: string; source?: string }
/** What has to be known about a site to read its costs. */
export interface SpendSite { currency: string; channel_rules?: ChannelRule[] }
export interface SpendTable { rows: Spend[]; problems: string[] }

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MAX_ROWS = 20_000, MAX_DAYS = 400;

function day(year: number, month: number, date: number): string | null {
  const at = new Date(Date.UTC(year, month - 1, date));
  return year >= 2000 && year < 2100 && at.getUTCMonth() === month - 1 && at.getUTCDate() === date ? at.toISOString().slice(0, 10) : null;
}

/** 2026-12-22, 20261222, 22.12.2026, 22 Dec 2026 and Dec 22, 2026. A date such as 3/4/2026 means two things, so `slashes` has to say which. */
export function readDay(text: string, slashes?: "dmy" | "mdy"): string | null {
  const value = text.trim().replace(/[T ]\d\d:\d\d.*$/, "");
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
  from: /^(day|date|from|start|start date|first day|starts|reporting starts|period start|datum|dag|från|startdatum|rapporteringen börjar)$/,
  to: /^(to|end|end date|last day|ends|reporting ends|period end|till|slutdatum|rapporteringen slutar)$/,
  amount: /^(amount|cost|costs|spend|spent|total spent|amount spent|ad spend|kostnad|belopp|spenderat belopp)( \(?[a-z]{3}\)?)?$/,
  campaign: /^(campaign|campaign name|utm_campaign|kampanj|kampanjnamn|kampanjens namn)$/,
  source: /^(source|utm_source|platform|källa|plattform)$/,
  channel: /^(channel|kanal)$/,
  currency: /^(currency|currency code|account currency|valuta|valutakod)$/,
};

/** The channel an ad belongs to when nobody said. Your own rules come first, the same way they do for a visit. */
function channelOf(site: SpendSite, source: string | null, campaign: string | null): string | null {
  const own = ruleFor(site.channel_rules, { utm_source: source, utm_campaign: campaign }), channel = own ?? classify({ source, medium: "paid", campaign });
  return own ?? (source && channel !== "Other campaign" ? channel : null);
}

export function readSpend(text: string, site: SpendSite, defaults: SpendDefaults = {}): SpendTable {
  const table = readTable(text), problems: string[] = [];
  const heads = (row: string[]) => Object.fromEntries(Object.entries(HEADS).map(([key, test]) => [key, row.findIndex(cell => test.test(cell.toLowerCase().replace(/\s+/g, " ").trim()))])) as Record<string, number>;
  // Exports begin with a title and the period, so the names of the columns can be a few lines down.
  const top = table.slice(0, 12).findIndex(row => heads(row).amount >= 0);
  if (top < 0) return { rows: [], problems: ["There is no column with an amount. The first line should name the columns, such as: date, source, campaign, amount."] };
  const at = heads(table[top]), body = table.slice(top + 1).filter(row => !row.some(cell => /^(total|totalt|summa)\b/i.test(cell)));
  if (body.length > MAX_ROWS) return { rows: [], problems: [`That is ${body.length} rows. Send at most ${MAX_ROWS} at a time.`] };
  const headCurrency = /\(?\b([A-Z]{3})\b\)?$/.exec(table[top][at.amount])?.[1], dates = body.flatMap(row => [row[at.from], row[at.to]]).filter(Boolean).map(cell => /^(\d{1,2})[/-](\d{1,2})[/-]\d{4}$/.exec(cell.trim())).filter(Boolean) as RegExpExecArray[];
  const slashes = dates.some(m => +m[1] > 12) ? "dmy" : dates.some(m => +m[2] > 12) ? "mdy" : undefined;
  if (dates.length && !slashes) return { rows: [], problems: [`Dates such as ${dates[0][0]} can be read two ways. Write them as 2026-12-31.`] };
  const rows = new Map<string, Spend>();
  body.forEach((row, i) => {
    const line = `Line ${top + i + 2}`, cell = (key: string) => (at[key] >= 0 ? (row[at[key]] ?? "") : ""), problem = (what: string) => { if (problems.length < 20) problems.push(`${line}: ${what}`); };
    const amount = readAmount(cell("amount"));
    if (amount === null) { if (cell("amount") || cell("campaign")) problem(`"${cell("amount")}" is not an amount.`); return; }
    if (!amount) return;
    if (amount < 0) return problem("the amount is below zero.");
    const currency = (cell("currency") || headCurrency || site.currency).toUpperCase();
    if (currency !== site.currency) return problem(`the amount is in ${currency}, and this site counts in ${site.currency}. Change it to ${site.currency} first.`);
    const from = cell("from") ? readDay(cell("from"), slashes) : defaults.from, to = cell("to") ? readDay(cell("to"), slashes) : cell("from") ? from : defaults.to;
    const named = cleanCampaign(cell("source")), source = named ?? cleanCampaign(defaults.source), campaign = cleanCampaign(cell("campaign"));
    const channel = channelNamed(cleanTag(cell("channel")), site.channel_rules) ?? channelOf(site, named, campaign) ?? channelNamed(cleanTag(defaults.channel), site.channel_rules) ?? channelOf(site, source, campaign);
    if (!from || !to) return problem(cell("from") ? `"${cell("from")}" is not a date. Write it as 2026-12-31.` : "there is no date. Add a column with dates, or choose the period above.");
    if (!channel) return problem("it does not say which channel this is. Add a column with the source, or choose the channel above.");
    const spend = { from, to, channel, source, campaign, amount }, wrong = check(spend);
    if (wrong) return problem(wrong);
    // One campaign often has several lines per day, one for each ad.
    const key = keyOf(spend), same = rows.get(key);
    if (same) same.amount = Math.round((same.amount + amount) * 100) / 100; else rows.set(key, spend);
  });
  return { rows: [...rows.values()], problems };
}

const check = ({ from, to, amount }: Spend) => (from > to ? "it ends before it begins." : (Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_DAYS ? "it covers more than a year. Split it up." : amount > 99_999_999 ? "the amount is too large." : null);
const keyOf = (row: Spend) => (row.id ? `api:${row.id}` : createHash("sha256").update(JSON.stringify([row.from, row.to, row.channel, row.source, row.campaign])).digest("hex").slice(0, 32));

/** One row from the API or a form. Throws with a message that says what to change. */
export function parseSpend(input: any, site: SpendSite): Spend {
  if (!input || typeof input !== "object") throw new Error("A row must be an object.");
  const from = readDay(String(input.from ?? input.date ?? input.day ?? "")), to = input.to ? readDay(String(input.to)) : from, amount = typeof input.amount === "number" ? input.amount : readAmount(String(input.amount ?? ""));
  if (!from || !to) throw new Error("Give the day as date, such as 2026-12-31, or a longer period as from and to.");
  if (amount === null || !Number.isFinite(amount) || amount < 0) throw new Error("Give the amount as a number.");
  if (input.currency && String(input.currency).toUpperCase() !== site.currency) throw new Error(`This site counts in ${site.currency}. Change the amount to ${site.currency} first.`);
  const source = cleanCampaign(input.source), campaign = cleanCampaign(input.campaign), channel = channelNamed(cleanTag(input.channel), site.channel_rules) ?? channelOf(site, source, campaign);
  if (!channel) throw new Error("Give a channel, such as Paid search, or a source that says it, such as google.");
  const row: Spend = { from, to, channel, source, campaign, amount: Math.round(amount * 100) / 100, ...(typeof input.id === "string" && input.id ? { id: input.id.slice(0, 200) } : {}) }, wrong = check(row);
  if (wrong) throw new Error(wrong.charAt(0).toUpperCase() + wrong.slice(1));
  return row;
}

/** Sending the same day and campaign again replaces the amount, so an export can be imported as often as you like. */
export async function saveSpend(siteId: string, rows: Spend[]): Promise<number> {
  const unique = [...new Map(rows.map(row => [keyOf(row), row])).entries()];
  for (let i = 0; i < unique.length; i += 1_000) {
    const part = unique.slice(i, i + 1_000), list = (pick: (row: Spend) => unknown) => part.map(([, row]) => pick(row));
    await sql(
      `insert into frondsight.spend (site_id, first_day, last_day, channel, utm_source, utm_campaign, amount, external_id)
       select $1, * from unnest($2::date[], $3::date[], $4::text[], $5::text[], $6::text[], $7::numeric[], $8::text[])
       on conflict (site_id, external_id) where external_id is not null do update set first_day = excluded.first_day, last_day = excluded.last_day, channel = excluded.channel, utm_source = excluded.utm_source, utm_campaign = excluded.utm_campaign, amount = excluded.amount`,
      [siteId, list(row => row.from), list(row => row.to), list(row => row.channel), list(row => row.source), list(row => row.campaign), list(row => row.amount), part.map(([key]) => key)]);
  }
  return unique.length;
}

export interface SpendGroup { channel: string; source: string | null; campaign: string | null; from: string; to: string; amount: number; rows: number }
export const listSpend = (siteId: string) => sql<SpendGroup>(
  `select channel, utm_source as source, utm_campaign as campaign, min(first_day)::text as "from", max(last_day)::text as "to", sum(amount)::float8 as amount, count(*) as rows
   from frondsight.spend where site_id = $1 group by 1, 2, 3 order by max(last_day) desc, 6 desc limit 300`, [siteId]);
export const deleteSpend = (siteId: string, { channel, source, campaign }: Pick<SpendGroup, "channel" | "source" | "campaign">) =>
  sql("delete from frondsight.spend where site_id = $1 and channel = $2 and utm_source is not distinct from $3 and utm_campaign is not distinct from $4", [siteId, channel, source, campaign]);
