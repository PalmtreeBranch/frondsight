import { COUNTRIES } from "../accounts/countries.ts";
import { isUuid, one, sql, tx } from "../core/db.ts";
import { legalTexts } from "../legal/texts.ts";
import { supportEmail } from "../operator.ts";
import { checkParty, type Party } from "./workspaces.ts";

/** Who the agreement of a workspace is with, and when and by whom it was accepted. */
export interface Agreement { id: string; company: string; country: string; address: string | null; company_number: string | null; accepted_by: string; accepted_at: Date }
/** The newest one first, which is the one that counts. Their texts are long, so they come one by one. */
export const agreementsOf = (workspaceId: string) => sql<Agreement>("select id, company, country, address, company_number, accepted_by, accepted_at from frondsight.agreements where workspace_id = $1 order by accepted_at desc, id", [workspaceId]);
/** What was accepted, word for word. */
export const acceptedTexts = async (workspaceId: string, id: string) => (isUuid(id) ? one<{ terms: string; dpa: string; accepted_at: Date }>("select terms, dpa, accepted_at from frondsight.agreements where workspace_id = $1 and id = $2", [workspaceId, id]) : undefined);

/** Each one keeps both texts for years. */
const MOST = 10;
/** Completes or corrects who the customer is. Both texts name it, so a change accepts them anew as they read today, and what was accepted before stays. */
export async function saveCompany(workspaceId: string, given: Party): Promise<void> {
  const party = checkParty(given), { terms, dpa } = legalTexts(party), named = [party.company, party.country, party.address ?? null, party.number ?? null];
  await tx(async db => {
    // Two at once wait for each other here, or both would find that there is still room.
    await db.query("select 1 from frondsight.workspaces where id = $1 for no key update", [workspaceId]);
    const { rows } = await db.query("select company, country, address, company_number from frondsight.agreements where workspace_id = $1 order by accepted_at desc, id", [workspaceId]), last = rows[0];
    if (last && named.every((value, i) => value === [last.company, last.country, last.address, last.company_number][i])) return;
    // A name that stands there already may have left the list since. Countries get new names.
    if (!COUNTRIES.includes(party.country) && party.country !== last?.country) throw new Error("Choose the country of your company.");
    if (rows.length >= MOST) throw new Error(`These details have been changed ${MOST - 1} times. ${supportEmail() ? `Write to ${supportEmail()} to change them again.` : "They cannot be changed again."}`);
    await db.query("insert into frondsight.agreements (workspace_id, company, country, address, company_number, accepted_by, terms, dpa, accepted_at) values ($1, $2, $3, $4, $5, $6, $7, $8, clock_timestamp())", [workspaceId, ...named, party.acceptedBy, terms, dpa]);
  });
}
