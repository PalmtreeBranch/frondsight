import { readDay, type Slashes } from "../spend.ts";

/**
 * What the ad platforms call their columns, in the languages that people have their accounts in. The English and the Swedish names
 * come from files and from guides. The others are the words of the platforms' own pages. No real file in those languages was tried.
 *
 * The first name that a file has counts, so what is meant best stands first. A file in a language that is missing still works
 * when somebody says which column is which.
 */
export type CostColumn = "day" | "from" | "to" | "campaign" | "group" | "part" | "id" | "groupId" | "partId" | "amount" | "currency" | "impressions" | "clicks" | "source" | "channel" | "address" | "time";
const WORDS: Record<CostColumn, string> = {
  day: "day|by day|date|gregorian date|time period|dag|datum|tag|jour|día|fecha|giorno|data|dia|dato|päivä|päivämäärä|dzień",
  from: `from|start|start date|first day|starts|reporting starts|period start|från|startdatum|rapporteringen börjar|rapporteringsstart|berichtsstart|anfangsdatum|date de début|début des rapports|fecha de inicio|inicio del informe|begindatum|begin rapportage
    |data di inizio|inizio report|data de início|início dos relatórios|fra|startdato|aloituspäivä|raportointi alkaa|data rozpoczęcia|początek raportowania`,
  to: `to|end|end date|last day|ends|reporting ends|period end|till|slutdatum|rapporteringen slutar|rapporteringsslut|berichtsende|enddatum|date de fin|fin des rapports|fecha de finalización|fin del informe|einddatum|einde rapportage
    |data di fine|fine report|data de término|encerramento dos relatórios|til|slutdato|sluttdato|rapporteringsslutning|rapporteringsslutt|päättymispäivä|raportointi päättyy|data zakończenia|koniec raportowania`,
  campaign: `campaign|campaign name|utm campaign|kampanj|kampanjnamn|kampanjens namn|kampagne|kampagnenname|name der kampagne|campagne|nom de la campagne|nom de campagne|campaña|nombre de la campaña|nombre de campaña|campagnenaam|naam campagne|naam van campagne
    |campagna|nome campagna|nome della campagna|campanha|nome da campanha|kampagnenavn|kampagnens navn|kampanje|kampanjenavn|kampanjens navn|navn på kampanje|kampanja|kampanjan nimi|kampania|nazwa kampanii`,
  // LinkedIn called a campaign a campaign group until October 2025, and an ad set a campaign.
  group: "campaign group|campaign group name|kampanjgrupp|kampanjgruppens namn|kampagnengruppe|name der kampagnengruppe|groupe de campagnes|nom du groupe de campagnes|grupo de campañas|nombre del grupo de campañas|campagnegroep|naam campagnegroep|gruppo di campagne|nome gruppo di campagne|grupo de campanhas|nome do grupo de campanhas",
  part: "ad set name|ad set|ad group name|ad group|adset name|adgroup name|annonsuppsättning|annonsuppsättningens namn|annonsgrupp|anzeigengruppe|anzeigengruppenname|name der anzeigengruppe|ensemble de publicités|groupe d'annonces|conjunto de anuncios|grupo de anuncios|advertentieset|advertentiegroep|gruppo di inserzioni|gruppo di annunci",
  id: `campaign id|utm id|kampanj-id|kampanjens id|kampagnen-id|id der kampagne|id de campagne|id de la campagne|identifiant de la campagne|id de campaña|id de la campaña|identificador de la campaña|campagne-id|campagne id|id campagna|id della campagna
    |id da campanha|código da campanha|kampagne-id|kampagnens id|kampanje-id|kampanjan tunnus|kampanjatunnus|identyfikator kampanii`,
  groupId: "campaign group id|kampanjgrupp-id|kampagnengruppen-id|id du groupe de campagnes|id del grupo de campañas|campagnegroep-id|id gruppo di campagne|id do grupo de campanhas",
  partId: "ad set id|adset id|ad group id|adgroup id",
  amount: `cost|costs|spend|spent|amount spent|total spent|total cost|total spend|total amount spent|ad spend|amount|total amount|kostnad|spenderat belopp|totalt spenderat|belopp|kosten|ausgegebener betrag|ausgaben|gesamtausgaben|insgesamt ausgegeben|betrag|coût|montant dépensé|total dépensé|montant total dépensé|dépenses|montant
    |coste|costo|importe gastado|total gastado|gasto|importe|besteed bedrag|totaal besteed|uitgaven|bedrag|importo speso|totale speso|spesa|importo|custo|valor usado|montante gasto|total gasto|valor gasto|valor|omkostninger|omkostning|brugt beløb|forbrugt beløb|beløp brukt|brukt beløp|beløp|beløb
    |kustannus|hinta|käytetty summa|summa|koszt|wydana kwota|wydatki|kwota`,
  currency: "currency|currency code|account currency|valuta|valutakod|währung|währungscode|devise|code devise|code de la devise|code de devise|moneda|código de moneda|valutacode|codice valuta|moeda|código da moeda|valutakode|valuutta|valuuttakoodi|waluta|kod waluty",
  impressions: "impressions|impr.|impr|paid impressions|exponeringar|visningar|visn.|impressionen|impresiones|vertoningen|weergaven|vert.|impressioni|impressões|eksponeringer|visninger|eksp.|näyttökerrat|näyttök.|wyświetlenia|wyśw.",
  // The clicks that led to the site, when a file has those and all others as well.
  clicks: `link clicks|clicks to landing page|clicks (destination)|destination clicks|länkklick|klick på länk|link-klicks|clics sur un lien|clics en el enlace|klikken op link|linkklikken|clic sul link|cliques no link|klik på link|linkklik|klikk på lenke|lenkeklikk|linkin klikkaukset|kliknięcia linku
    |clicks|clicks (all)|klick|klick (alla)|klickningar|klicks|klicks (alle)|clics|clics (tous)|clics (todos)|klikken|klikken (alle)|kliks|clic|clic (tutti)|cliques|cliques (todos)|klik|klik (alle)|klikk|klikk (alle)|klikkaukset|klikkaukset (kaikki)|kliknięcia|kliknięcia (wszystkie)`,
  source: "source|utm source|platform|källa|plattform|quelle|origine|fuente|plataforma|bron|piattaforma|origem|kilde|lähde|źródło",
  channel: "channel|kanal|canal|kanaal|canale|kanava|kanał",
  // Only X has these two, and its day stands under "Time".
  address: "campaign url", time: "time",
};
const NAMES = Object.entries(WORDS).map(([column, words]) => [column as CostColumn, words.split("|").map(word => word.trim())] as const);
export const COLUMNS = Object.keys(WORDS) as CostColumn[];
const CURRENCIES = new Set(Intl.supportedValuesOf("currency")), AMOUNTS = new Set(NAMES.find(([column]) => column === "amount")![1]);
/** The name of a column without what a file adds to it, and the currency that stands in it: "Amount spent (SEK)", "Start Date (in UTC)", "campaign_name". */
export function headOf(cell: string): { name: string; currency: string | null } {
  const name = cell.normalize("NFC").toLowerCase().replace(/[\u2010-\u2013]/g, "-").replace(/[\s_]+/g, " ").trim().replace(/ in account currency$/, "").replace(/ \((in )?(utc|gmt)\)$/, "");
  // "Cost SEK" names one, and "Cost all" does not, although ALL is the money of Albania.
  const [, bare] = /^(.+?) \(?[a-z]{3}\)?$/.exec(name) ?? [], currency = /\(([a-z]{3})\)\s*$/i.exec(cell)?.[1].toUpperCase() ?? /\s([A-Z]{3})\s*$/.exec(cell)?.[1];
  return currency && CURRENCIES.has(currency) && AMOUNTS.has(bare) ? { name: bare, currency } : { name, currency: null };
}
/** Where each column stands in a line. Empty when the line names none. */
export function columnsIn(cells: readonly string[]): Partial<Record<CostColumn, number>> {
  const places = new Map<string, number>(), found: Partial<Record<CostColumn, number>> = {};
  cells.forEach((cell, i) => { const { name } = headOf(cell); if (name && !places.has(name)) places.set(name, i); });
  for (const [column, names] of NAMES) { const name = names.find(word => places.has(word)); if (name) found[column] = places.get(name); }
  return found;
}
/** What Meta calls the amount in each language. No other platform says it like this and puts the currency behind it. */
export const META_AMOUNT = new Set("amount spent|spenderat belopp|ausgegebener betrag|montant dépensé|importe gastado|besteed bedrag|importo speso|valor usado|montante gasto|brugt beløb|beløp brukt|käytetty summa|wydana kwota".split("|"));

/** "Total", "Total: Account" and "Gesamt: Konto", and not a campaign called "Total makeover". */
export const TOTAL = /^(grand total|sub ?total|totals?|totalt|totaal|totale|gesamt|gesamtsumme|summe|summa|somme|suma|i alt|ialt|sum|yhteensä|łącznie|razem)(\s*[:(–-].*)?$/i;

const MONTHS: [RegExp, string][] = ([
  // Marraskuu is November in Finnish.
  ["no|lis|marr", "Nov"], ["ja|jän|ene|gen|tam|sty", "Jan"], ["fe|fév|hel|lut", "Feb"], ["mar|mär|mrt|maa", "Mar"], ["ap|avr|abr|huh|kwi", "Apr"], ["mai|maj|may|mei|mag|tou", "May"], ["jun|juin|giu|kes|cze", "Jun"],
  ["jul|juil|lug|hei|lip", "Jul"], ["au|aoû|ago|elo|sie", "Aug"], ["se|syy|wrz", "Sep"], ["ok|oc|ott|out|lok|paź", "Oct"], ["de|dé|dic|dez|jou|gru", "Dec"],
] as const).map(([names, month]) => [new RegExp(`^(${names})`), month]);
/** A day as a file has it, also as "21. Dezember 2026", "21 de diciembre de 2026" and "21 grudnia 2026". Null when it is none, or when it means two days. */
export function dayIn(text: string, slashes?: Slashes): string | null {
  // Before the reader of lib/spend.ts, which goes by the first three letters and knows only English and Swedish.
  const [, date, name, year] = /^(\d{1,2})\.?º? (?:de )?(\p{L}{3,})\.?,? (?:de )?(\d{4})$/u.exec(text.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase()) ?? [], month = name && MONTHS.find(([test]) => test.test(name))?.[1];
  return readDay(month ? `${date} ${month} ${year}` : text, slashes);
}
