import { HISTORY_MONTHS } from "../billing/plans.ts";

/** What the public pages and the legal texts claim, by name. A number in a claim comes from the constant or setting that enforces it. Stub: the public pages write them. */
export const facts = (): Record<string, string> => ({ history: `Visits and events are kept for ${HISTORY_MONTHS} months at most.` });
