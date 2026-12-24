import { one, sql } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { countAgain, FOREIGN, TO_COUNT } from "../money/counted.ts";
import { fetchRates, ratesHere } from "../money/rates.ts";
import type { Chore } from "./types.ts";

/** On an install of your own the bank is asked only once a site that converts has an amount in another currency. Most sell in one, and then nothing is asked at all. */
export const ratesWanted = async (): Promise<boolean> => hosted() || !!(await one(`select 1 from frondsight.sites s where s.convert and s.closed_at is null and ${FOREIGN} limit 1`));

/** The rates of the European Central Bank, for the whole install. It looks twice an hour whether something is missing, and asks the bank once on each of its working days. */
export const rates: Chore = {
  id: "rates", everyMinutes: 30, outside: true, sites: null,
  async run(_, { now, signal }) {
    if (!(await ratesWanted())) return;
    const first = !(await ratesHere());
    await fetchRates({ now, signal });
    // Whoever has just switched it on is waiting for them, and has already been put off to the next time.
    if (first) await sql("update frondsight.chores set next_at = least(next_at, now()) where id = 'money'");
  },
};

/**
 * Counts amounts again by the settings of now and the rates that have come since. A site that converts keeps its line also when
 * nothing is left to do, because it says how far everything is. Without it, all would be counted from the start each time.
 */
export const money: Chore = {
  id: "money", everyMinutes: 30, sites: `select id from frondsight.sites where convert union ${TO_COUNT}`,
  run: (site, { now, signal }) => countAgain(site!.id, { now, signal }),
};
