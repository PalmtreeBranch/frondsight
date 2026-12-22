import { operator } from "../operator.ts";
import type { Party } from "../workspace/workspaces.ts";

/** The full terms and the data processing agreement as plain text, which is what the pages show and what `agreements` keeps. Stub: the public pages write them. */
export function legalTexts(party?: Party): { terms: string; dpa: string } {
  const between = `Between ${operator()?.name ?? "the operator of this service"} and ${party ? [party.company, party.number, party.address, party.country].filter(Boolean).join(", ") : "the customer"}.`;
  return { terms: `Terms of service. ${between}`, dpa: `Data processing agreement. ${between}` };
}
