import { one } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { fetchRates } from "../money/rates.ts";
import type { Chore } from "./types.ts";

/** On an install of your own the bank is asked only once somebody has switched on, for a site, that other currencies are converted. */
export const ratesWanted = async (): Promise<boolean> => hosted() || !!(await one("select 1 from frondsight.sites where convert and closed_at is null limit 1"));

/** The rates of the European Central Bank, for the whole install. It looks twice an hour whether something is missing, and asks the bank once on each of its working days. */
export const rates: Chore = {
  id: "rates", everyMinutes: 30, outside: true, sites: null,
  async run(_, { now, signal }) {
    if (await ratesWanted()) await fetchRates({ now, signal });
  },
};
