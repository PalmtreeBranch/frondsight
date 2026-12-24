/** Time zones by the currency that is used there, as `homeMoney()` makes them: names with a space between. */
export type HomeMoney = Record<string, string>;
/** What software is mostly paid in where nothing else is known: in Europe EUR, elsewhere USD. A browser that says no place, only UTC, leaves it at EUR. */
export const usual = (zone: string): string => (zone.includes("/") && !/^(Europe|Etc)\//.test(zone) ? "USD" : "EUR");
/** The currency that a site begins with. */
export const currencyAt = (zone: string, money: HomeMoney): string => Object.keys(money).find(currency => money[currency].split(" ").includes(zone)) ?? usual(zone);
