import { lookAtTraffic, type Seen } from "../alerts/traffic.ts";
import type { Chore } from "./types.ts";

/** Whether many more people come than usual, or nobody at all, for the sites that want to hear about it. */
export const traffic: Chore<Seen & Record<string, unknown>> = {
  id: "traffic", everyMinutes: 10, sites: "select site_id from frondsight.alert_rules where kind = 'traffic' and enabled",
  run: async (site, { state, now }) => ({ state: { ...await lookAtTraffic(site!, state, now) } }),
};
