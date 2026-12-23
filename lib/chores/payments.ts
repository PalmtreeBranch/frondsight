import { PAYMENTS } from "../payments/names.ts";
import { readProviders, type Told } from "../payments/read.ts";
import type { Chore } from "./types.ts";

/** What customers paid at Polar, Paddle and the others. Stripe has a loop of its own. */
export const payments: Chore<{ told: Told }> = {
  id: PAYMENTS, everyMinutes: 30, outside: true, sites: "select site_id from frondsight.payment_connections",
  run: async (site, { state, now, signal }) => { const { again, told } = await readProviders(site!, { signal, now, told: state.told }); return { again, state: { told } }; },
};
