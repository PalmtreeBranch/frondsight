import { sql } from "../core/db.ts";
import { goneAmong } from "../ingest/erase.ts";
import { attributeAccounts, eachAnAccount } from "../ingest/identity.ts";
import { storing } from "../usage/meter.ts";
import type { Chore } from "./types.ts";

/** Few enough that a visit of one of them hardly waits. */
const STEP = 500;

/**
 * Writes the country, the device and the rest of `BROUGHT` beside the source of an account. New accounts have them from the
 * start. This is for those from before they were kept, and for those that a database told about when their visit was here long
 * before. It goes through all accounts by their key, and begins at the front again a day later.
 */
export const brought: Chore<{ site: string; id: string }> = {
  id: "brought", sites: null, everyMinutes: 1_440,
  async run(_, { state, signal }) {
    let { site = "", id = "" } = state;
    while (!signal.aborted) {
      const found = await sql<{ site: string; id: string; workspace_id: string }>(`select a.site_id as site, a.id, s.workspace_id from frondsight.accounts a join frondsight.sites s on s.id = a.site_id
        where (a.site_id, a.id) > ($1, $2) and a.device is null and a.created_at is not null order by a.site_id, a.id limit ${STEP}`, [site, id]);
      if (!found.length) return { state: { site: "", id: "" } };
      for (const [siteId, rows] of Map.groupBy(found, row => row.site)) await storing({ id: siteId, workspace_id: rows[0].workspace_id }, db => attributeAccounts(db, siteId, rows.map(row => row.id)), { together: true });
      ({ site, id } = found.at(-1)!);
    }
    return { state: { site, id }, again: 0 };
  },
};

/**
 * Where people do not share accounts, each user is one from their next visit on. This is for those who have not come back since
 * that is so, or since somebody chose it in the settings. Without it the signups from before would be missing, and every
 * figure beside the period before would look like a leap. Whoever stays without an account is looked at again a day later.
 */
export const alone: Chore<{ id: string }> = {
  id: "users", everyMinutes: 10, sites: "select s.id from frondsight.sites s where not s.own_accounts and exists (select 1 from frondsight.users u where u.site_id = s.id and u.account_id is null)",
  async run(site, { state, signal }) {
    let { id = "" } = state;
    while (!signal.aborted) {
      const next = await storing(site!, db => eachAnAccount(db, site!.id, id, async ids => { const gone = await goneAmong(db, site!.id, { account: ids, user: ids }); return who => gone("account", who) || gone("user", who); }), { together: true });
      if (next === null) return { state: { id: "" }, again: 1_440 };
      id = next;
    }
    return { state: { id }, again: 0 };
  },
};
