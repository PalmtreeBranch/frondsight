import { TWICE } from "../payments/names.ts";
import { lookTwice, TO_LOOK } from "../payments/twice.ts";
import type { Chore } from "./types.ts";

/** Whether a payment stands here twice, from the shop itself and from the company that took the money. It only tells, and a person decides. */
export const twice: Chore = { id: TWICE, everyMinutes: 1_440, sites: TO_LOOK, run: (site, { now, signal }) => lookTwice(site!, { now, signal }) };
