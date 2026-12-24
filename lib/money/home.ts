import { ZONES } from "../places/zones.ts";
import { usual, type HomeMoney } from "./guess.ts";

/**
 * The currency of each country, as a first guess for a new site. Only those stand here that the European Central Bank has a
 * rate for: with any other as its own, a site could count nothing else beside it.
 */
export const COUNTRIES: Record<string, string> = {
  EUR: "AD AT AX BE BG BL CY DE EE ES FI FR GF GP GR HR IE IT LT LU LV MC ME MF MQ MT NL PM PT RE SI SK SM TF VA YT",
  USD: "AS BQ EC FM GU MH MP PA PR PW SV TC TL UM US VG VI",
  GBP: "GB GG IM JE", CHF: "CH LI", SEK: "SE", NOK: "NO SJ", DKK: "DK FO GL", ISK: "IS", PLN: "PL", CZK: "CZ", HUF: "HU", RON: "RO", TRY: "TR",
  CAD: "CA", MXN: "MX", BRL: "BR", AUD: "AU CC CX KI NF NR TV", NZD: "CK NU NZ PN TK", JPY: "JP", CNY: "CN", HKD: "HK", KRW: "KR", INR: "IN", IDR: "ID", ILS: "IL", MYR: "MY", PHP: "PH", SGD: "SG", THB: "TH", ZAR: "ZA",
};

/** The time zones where another currency is used than one would think by the continent. Only the browser knows where it is, and this is short enough to go along with the page. */
export function homeMoney(): HomeMoney {
  const zones = Object.entries(COUNTRIES).map(([currency, countries]) => [currency, countries.split(" ").flatMap(country => ZONES[country]?.split(" ") ?? []).filter(zone => usual(zone) !== currency).join(" ")] as const);
  return Object.fromEntries(zones.filter(([, names]) => names));
}
