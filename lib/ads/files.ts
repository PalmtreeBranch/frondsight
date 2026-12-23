import { cleanCampaignId } from "../ingest/campaign.ts";
import { cleanCampaign } from "../ingest/privacy.ts";
import { readAmount, type Slashes, type SpendDefaults } from "../spend.ts";
import { addUpCosts, channelOf, currencyIn, otherCurrency, PLATFORM, totalOf, type Cost, type CostSite, type Platform } from "./costs.ts";
import { columnsIn, dayIn, headOf, META_AMOUNT, TOTAL, type CostColumn } from "./words.ts";

/** The files that people download at the ad platforms, with costs, times shown and clicks. Whoever has one chooses it, and maps no columns. */
export const LARGEST = 12_000_000;
const MOST_ROWS = 20_000, MOST_DAYS = 400, TOP = 25, SAID = 20, DAY = 86_400_000;

/** The text of a file, whatever it was written in. Excel makes UTF-16 or its old Western letters of a CSV. Throws a sentence for what is no text. */
export function decode(bytes: Uint8Array): string {
  if (bytes.length > LARGEST) throw new Error(`This file is larger than ${LARGEST / 1_000_000} MB. Export a shorter period, or campaigns instead of ads.`);
  const starts = (...signs: number[]) => signs.every((sign, i) => bytes[i] === sign), by = (name: string, fatal = false) => new TextDecoder(name, { fatal }).decode(bytes);
  if (starts(0x50, 0x4b)) throw new Error("This is an .xlsx or a .zip, and neither can be read here. Export a .csv instead. At Microsoft the download above the table of campaigns gives one, and a report does not.");
  if (starts(0xd0, 0xcf, 0x11, 0xe0) || starts(0x1f, 0x8b) || starts(0x25, 0x50, 0x44, 0x46)) throw new Error("This is no table that can be read here. Export a .csv instead.");
  if (starts(0xff, 0xfe) || (bytes.length > 3 && !bytes[1] && !bytes[3])) return by("utf-16le");
  if (starts(0xfe, 0xff) || (bytes.length > 3 && !bytes[0] && !bytes[2])) return by("utf-16be");
  try { return by("utf-8", true); } catch { return by("windows-1252"); }
}

interface Line { cells: string[]; /** Its number in the file, from 1. */ at: number }
/** No name and no amount is longer, and no table of an ad platform is as wide. Whatever goes beyond is skipped, because somebody can make a file that takes the longest to read. */
const CELL = 2_000, WIDE = 1_000, QUOTED = 20_000;
/** The first `most` lines of a table that have something in them. A cell in quotes can hold the separator, a quote written twice, and a new line. */
function linesOf(text: string, separator: string, most: number): Line[] {
  const lines: Line[] = [], length = text.length, sign = separator.charCodeAt(0);
  const end = (from: number) => { let i = from; for (; i < length; i++) { const code = text.charCodeAt(i); if (code === sign || code === 10) break; } return i; };
  /** What stands in quotes. A quote that nobody closes, or not for a long time, is only a sign. Otherwise it would swallow the rest of the file. */
  const quoted = (from: number): { cell: string; next: number } | null => {
    for (let cell = "", next = from + 1; ;) {
      const quote = text.indexOf('"', next);
      if (quote < 0 || quote - from > QUOTED) return null;
      cell += text.slice(next, quote); next = quote + 1;
      if (text[next] !== '"') return { cell, next };
      cell += '"'; next++;
    }
  };
  let cells: string[] = [], line = 1, began = 1;
  for (let i = 0; i <= length && lines.length < most; i++) {
    // A spreadsheet can write a million lines with nothing but separators.
    if (!cells.length) { let next = i; while (text.charCodeAt(next) === sign || text.charCodeAt(next) === 32) next++; if (text.charCodeAt(next) === 10) { i = next; began = ++line; continue; } }
    let from = i;
    while (text.charCodeAt(from) === 32) from++;
    const inside = text[from] === '"' ? quoted(from) : null, begin = inside?.next ?? i;
    let stop = end(begin);
    const cell = (inside?.cell ?? "") + text.slice(begin, Math.min(stop, begin + CELL));
    if (inside) for (let n = cell.indexOf("\n"); n >= 0; n = cell.indexOf("\n", n + 1)) line++;
    cells.push(cell.slice(0, CELL).trim());
    if (cells.length >= WIDE) { stop = text.indexOf("\n", stop); if (stop < 0) stop = length; }
    i = stop;
    if (i >= length || text.charCodeAt(i) === 10) { if (cells.some(Boolean)) lines.push({ cells, at: began }); cells = []; began = ++line; }
  }
  return lines;
}

type Places = Partial<Record<CostColumn, number>>;
/** What the lines are separated by, and which of them names the columns. The names decide, because amounts have commas of their own. */
function layoutOf(text: string): { separator: string; head: number; places: Places } {
  const tries = ["\t", ";", ","].map(separator => {
    const lines = linesOf(text, separator, TOP).map(({ cells }) => ({ cells, places: columnsIn(cells) }));
    const known = lines.map(({ places }) => (places.amount === undefined ? 0 : Object.keys(places).length)), widest = lines.map(({ cells }) => cells.filter(Boolean).length), most = Math.max(0, ...known);
    const head = most ? known.indexOf(most) : widest.indexOf(Math.max(...widest));
    return { separator, head, places: lines[head]?.places ?? {}, known: most, width: widest[head] ?? 0 };
  });
  return tries.sort((a, b) => b.known - a.known || b.width - a.width)[0];
}

const SHORT = new Set("campaign|kampanj|kampagne|campagne|campaña|campagna|campanha|kampanje|kampanja|kampania".split("|")), COST = new Set("cost|kostnad|kosten|coût|coste|costo|custo|omkostninger|omkostning|kustannus|koszt".split("|"));
const LINKEDIN = new Set("total spent|totalt spenderat|insgesamt ausgegeben|total dépensé|total gastado|totaal besteed|totale speso|total gasto".split("|"));
/** Which platform a file is from, by what it calls the campaign and the amount. Two platforms never use the same two words. A table of somebody's own can look like one, so the page shows what was recognised and lets people change it. */
export function platformIn(heads: readonly string[]): Platform | null {
  const { address, amount, campaign, source, channel } = columnsIn(heads);
  if (amount === undefined) return null;
  const cost = headOf(heads[amount]), named = campaign === undefined ? null : headOf(heads[campaign]).name;
  if (address !== undefined) return "x";
  if (cost.currency && META_AMOUNT.has(cost.name)) return "meta";
  if (LINKEDIN.has(cost.name)) return "linkedin";
  if (!named || source !== undefined || channel !== undefined) return null;
  if (cost.name === "spend" && named === "campaign") return "microsoft";
  return COST.has(cost.name) ? (SHORT.has(named) ? "google" : "tiktok") : null;
}

/** Nothing, or what the platforms write for it. */
const blank = (cell: string) => /^[\s\-–—]*$/.test(cell);
/** "1,861", "1 861" and "1.861" are the same number, because nobody is shown an ad for a part of a time. */
export function readCount(cell: string): number | null {
  const text = cell.replace(/[\s'’]/g, "");
  if (!/^\d+([.,]\d+)*$/.test(text)) return null;
  const whole = /^(\d+)[.,]0{1,2}$/.exec(text)?.[1] ?? (/^\d{1,3}([.,]\d{3})+$/.test(text) ? text.replace(/[.,]/g, "") : text), count = Number(whole);
  return Number.isSafeInteger(count) ? count : null;
}
const SIGNS: [RegExp, string[]][] = [[/€/, ["EUR"]], [/£/, ["GBP"]], [/US\$/, ["USD"]], [/CA?\$/, ["CAD"]], [/A\$/, ["AUD"]], [/R\$/, ["BRL"]], [/\$/, ["USD", "CAD", "AUD", "NZD", "SGD", "HKD", "MXN", "BRL", "TWD", "CLP", "ARS", "COP"]], [/¥|￥/, ["JPY", "CNY"]], [/(?<![a-z])kr(?![a-z])/i, ["SEK", "NOK", "DKK", "ISK"]], [/zł/i, ["PLN"]], [/₹/, ["INR"]]];
/** The currency that an amount itself names: "USD 12.50", "12,50 €". A sign that several have means the one that is expected, when it is among them. */
function currencyOn(cell: string, expected: string): string | null {
  const code = currencyIn(/(?:^|[^a-z])([A-Z]{3})(?:$|[^a-z])/.exec(cell)?.[1]);
  if (code) return code;
  const signs = SIGNS.find(([sign]) => sign.test(cell))?.[1];
  return signs ? (signs.includes(expected) ? expected : signs[0]) : null;
}
/** Some files put letters before the number, such as c:123, and some wrap it so that a spreadsheet leaves it alone. */
const readId = (cell: string) => cleanCampaignId(cell.replace(/^=/, "").replace(/["']/g, "").trim().replace(/^[a-z]{1,3}:/i, ""));
/** What a spreadsheet program makes of a long number. The last digits are gone. */
const SHORTENED = /^\d([.,]\d+)?e\+?\d+$/i;

/** What counts for a file that does not say it itself, or that somebody corrects in the form. */
export interface CostDefaults extends SpendDefaults {
  /** What was recognised comes back as `platform`. Give another one here when that is wrong. */ platform?: Platform;
  /** What the amounts are in when the file does not say. */ currency?: string;
  /** Which column is which, by its place from 0, when the names say nothing. */ columns?: Places;
}
export interface CostFile {
  /** Rows with 0 are among them: they take away what was there before. */ rows: Cost[];
  problems: string[]; /** About rows that were kept. */ notes: string[];
  /** A date that can be read two ways, and what each way makes of it. Nothing is read before that is answered with `slashes`. */ ask: ({ text: string } & Record<Slashes, string>) | null;
  platform: Platform | null; /** The currency that was taken because the file names none. */ assumed: string | null;
  /** What the columns are called, and which of them were used, for a form that lets people choose. */ heads: string[]; columns: Places;
  /** The first and the last day. */ from: string | null; to: string | null;
}

const DATE = /\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4}/g, SLASHED = /^(\d{1,2})[/-](\d{1,2})[/-]\d{4}\b/;
/** A line above the columns as one text. A period fits into the beginning. */
const spoken = ({ cells }: Line) => cells.filter(Boolean).join(", ").slice(0, 300);
/** The period that stands above the columns: "December 21, 2026 - December 22, 2026" or "Report Time: 12/21/2026, 12/22/2026". */
function periodIn(above: readonly Line[], slashes?: Slashes): [from: string, to: string] | null {
  for (const text of above.map(spoken)) {
    for (const halves of [text.split(/\s+-\s+|\s*[–—]\s*/), text.match(DATE) ?? []]) {
      const [from, to] = halves.map(half => dayIn(half, slashes));
      if (halves.length === 2 && from && to && from <= to) return [from, to];
    }
  }
  return null;
}

/** Reads a file with costs. Whatever is wrong in it comes back as a sentence, and nothing is saved here: that is `saveCosts`. */
export function readCostFile(file: Uint8Array | string, site: CostSite, defaults: CostDefaults = {}, now = new Date()): CostFile {
  const result: CostFile = { rows: [], problems: [], notes: [], ask: null, platform: defaults.platform ?? null, assumed: null, heads: [], columns: {}, from: null, to: null };
  let text: string;
  try { text = typeof file === "string" ? file : decode(file); } catch (error) { return { ...result, problems: [(error as Error).message] }; }
  text = text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  const layout = layoutOf(text), lines = linesOf(text, layout.separator, layout.head + MOST_ROWS + 2), top = lines[layout.head], places: Places = { ...layout.places, ...defaults.columns };
  if (!top) return { ...result, problems: ["This file is empty."] };
  const heads = top.cells, platform = defaults.platform ?? platformIn(heads), notes = new Set<string>();
  Object.assign(result, { heads, platform });
  if (platform === "x") {
    places.day ??= places.time;
    const id = heads.findIndex(cell => headOf(cell).name === "id");
    if (id >= 0) places.id ??= id;
  }
  if (platform === "linkedin" && places.group !== undefined && defaults.columns?.campaign === undefined) {
    Object.assign(places, { campaign: places.group, id: places.groupId });
    notes.add("This file is from the time when LinkedIn called a campaign a campaign group, so the costs stand under the campaign group.");
  } else if (places.campaign === undefined && places.part !== undefined) notes.add("This file names ad sets and no campaigns, so the costs were only added up by day. Export the campaigns to see what each of them cost.");
  // A file with a line for each day can name the whole period beside it. Then only the day counts.
  if (places.day !== undefined) { places.from = places.day; delete places.to; }
  for (const column of Object.keys(places) as CostColumn[]) if (places[column] === undefined || places[column]! < 0) delete places[column];
  result.columns = { ...places };
  for (const column of ["group", "part", "groupId", "partId", "address", "time", ...(places.day === undefined ? [] : ["from" as const])] as const) delete result.columns[column];
  if (places.amount === undefined) return { ...result, problems: ["There is no column with an amount. The first line should name the columns, such as: date, source, campaign, amount."] };
  // A cell with a dash in it says as little as an empty one.
  const body = lines.slice(layout.head + 1), above = lines.slice(0, layout.head), of = ({ cells }: Line, column: CostColumn) => { const cell = places[column] === undefined ? "" : cells[places[column]] ?? ""; return blank(cell) ? "" : cell; };
  if (body.length > MOST_ROWS) return { ...result, problems: [`This file has more than ${MOST_ROWS.toLocaleString("en")} lines. Bring in a shorter period, or campaigns instead of ads.`] };

  // 3/4/2026 means two days. Another date in the same file can say which, and so can today, because nobody has paid for tomorrow.
  const slashed = [...body.flatMap(line => [of(line, "from"), of(line, "to")]), ...above.flatMap(line => spoken(line).match(DATE) ?? [])].map(cell => SLASHED.exec(cell)).filter(found => !!found);
  const unclear = slashed.find(([, a, b]) => +a !== +b), latest = new Date(now.getTime() + DAY).toISOString().slice(0, 10), past = (way: Slashes) => slashed.every(([cell]) => (dayIn(cell, way) ?? "9") <= latest);
  const ways = (["dmy", "mdy"] as const).filter(way => slashed.every(([, a, b]) => +(way === "dmy" ? b : a) <= 12)), left = ways.filter(past), slashes = !unclear ? "dmy" : defaults.slashes ?? (ways.length === 1 ? ways[0] : left.length === 1 ? left[0] : undefined);
  if (unclear && !slashes) return { ...result, ask: { text: unclear[0], dmy: dayIn(unclear[0], "dmy") ?? "", mdy: dayIn(unclear[0], "mdy") ?? "" } };
  const [first, last] = [defaults.from, defaults.to].map(day => (day ? dayIn(day) : null)), period = periodIn(above, slashes) ?? (first && last ? [first, last] : null);
  if (places.from === undefined && !period) return { ...result, problems: ["There is no date in this file. Export it with a line for each day, or choose the period above."] };
  if (!platform && places.source === undefined && places.channel === undefined && !defaults.source && !defaults.channel) return { ...result, problems: ["This file does not say where the ads ran. Choose the platform above."] };

  const wanted = currencyIn(defaults.currency) ?? site.currency, inHead = headOf(heads[places.amount] ?? "").currency, rows: Cost[] = [], unnamed: Cost[] = [], foreign = new Map<string, number>();
  let sums = 0, wrong = 0;
  for (const line of body) {
    const cell = (column: CostColumn) => of(line, column), problem = (what: string) => { if (++wrong <= SAID) result.problems.push(`Line ${line.at}: ${what}`); };
    const name = cell("campaign"), number = cell("id"), money = cell("amount");
    if (!number && line.cells.some(text => TOTAL.test(text))) { sums++; continue; }
    const amount = money ? readAmount(money) : null, impressions = readCount(cell("impressions")), clicks = readCount(cell("clicks"));
    if (amount === null && money) { problem(`"${money.slice(0, 40)}" is not an amount.`); continue; }
    // Meta leaves the amount empty on a day on which nothing ran, and Microsoft ends with a line about its rights.
    if (amount === null && !impressions && !clicks) continue;
    if (places.campaign !== undefined && !name && !number && !cell("part") && places.day !== undefined && !cell("day")) { sums++; continue; }
    if (amount !== null && amount < 0) { problem("the amount is below zero."); continue; }
    const said = currencyIn(cell("currency")) ?? inHead ?? currencyOn(money, wanted), currency = said ?? wanted;
    if (currency !== site.currency && !site.convert) { foreign.set(currency, (foreign.get(currency) ?? 0) + 1); continue; }
    const from = cell("from") ? dayIn(cell("from"), slashes) : period?.[0] ?? null, to = cell("to") ? dayIn(cell("to"), slashes) : cell("from") ? from : period?.[1] ?? null;
    if (!from || !to) { const day = [cell("from"), cell("to")].find(text => text && !dayIn(text, slashes)); problem(day ? `"${day.slice(0, 40)}" is not a date. Write it as 2026-12-31.` : "there is no date. Add a column with dates, or choose the period above."); continue; }
    // Meta can split by where an ad was shown. The visits say one source for all of these places, so the costs do too.
    const named = platform === "meta" ? null : cleanCampaign(cell("source")), source = named ?? cleanCampaign(defaults.source) ?? (platform ? PLATFORM[platform].source : null), campaign = cleanCampaign(name), shortened = SHORTENED.test(number), campaignId = shortened ? null : readId(number);
    if (shortened) notes.add("A spreadsheet program has shortened the campaign ids, so they were left out. Choose the file as the ad platform saved it, without opening it first.");
    const channel = channelOf(site, source, campaign, [cell("channel"), named, defaults.channel]);
    if (!channel) { problem("it does not say which channel this is. Add a column with the source, or choose the channel above."); continue; }
    if (from > to || (Date.parse(to) - Date.parse(from)) / DAY > MOST_DAYS || (amount ?? 0) > 99_999_999) { problem(from > to ? "it ends before it begins." : (amount ?? 0) > 99_999_999 ? "the amount is too large." : "it covers more than a year. Split it up."); continue; }
    if (!said) result.assumed = wanted;
    const row: Cost = { from, to, ...channel, source, campaign, amount: amount ?? 0, ...(campaignId ? { campaignId } : {}), currency, impressions: places.impressions === undefined ? null : impressions ?? 0, clicks: places.clicks === undefined ? null : clicks ?? 0 };
    rows.push(row);
    if (!campaign && !campaignId && !named && !cell("channel") && !cell("part")) unnamed.push(row);
  }
  // Some files have a line with the sum of all others, and nothing in it says so but the missing campaign.
  if (unnamed.length === 1 && rows.length > 1 && Math.abs(2 * unnamed[0].amount - totalOf(rows)) <= .01 * rows.length) { rows.splice(rows.indexOf(unnamed[0]), 1); sums++; }
  if (sums) notes.add(sums === 1 ? "One line holds a total, so it was left out." : `${sums} lines hold totals, so they were left out.`);
  if (result.assumed) notes.add(`The file does not say which currency it is in, so the amounts were read as ${result.assumed}. Choose another one if that is wrong.`);
  for (const [currency, count] of foreign) result.problems.unshift(`${count === 1 ? "One line" : `${count.toLocaleString("en")} lines`} could not be read: ${otherCurrency(currency, site.currency)}`);
  if (wrong > SAID) result.problems.push(`${(wrong - SAID).toLocaleString("en")} more lines could not be read.`);
  result.rows = addUpCosts(rows);
  for (const { from, to } of result.rows) { if (!result.from || from < result.from) result.from = from; if (!result.to || to > result.to) result.to = to; }
  if (!result.rows.length && !result.problems.length) result.problems.push("There is no amount in any line of this file.");
  return { ...result, notes: [...notes] };
}
