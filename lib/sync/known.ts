/** Which databases a site knows, and whether an address leads to one of them. */
import { sql, type Queryable } from "../core/db.ts";
import { decrypt, hmac } from "../core/secret.ts";
import { readAddress, tenantOf, type Place } from "./address.ts";
import { placeIn, sourceUrl, type Placed } from "./connection.ts";
import { parseMapping, type Mapping } from "./mapping.ts";

/** The same for one database, whoever signs in to it and with whatever password. Nobody can read the address out of it. */
export function hashOf(place: Place): string | undefined {
  try {
    const address = readAddress("address" in place ? place.address : sourceUrl(place.env));
    return hmac(JSON.stringify([address.host, address.port, address.database, tenantOf(address), address.options ?? ""]), "source");
  } catch { return undefined; }
}
export const samePlace = (a: Place, b: Place) => ("env" in a && "env" in b ? a.env === b.env : hashOf(a) !== undefined && hashOf(a) === hashOf(b));
/** Where a connected one is, or nothing when its address cannot be read any more. */
export function placeNow({ url_env, address_enc }: Placed): Place | undefined {
  if (url_env) return { env: url_env };
  const address = decrypt(address_enc);
  return address ? { address } : undefined;
}

/** Asked in a transaction when there is one. */
const ask = async <T>(db: Queryable | undefined, text: string, values: unknown[]): Promise<T[]> => (db ? (await db.query(text, values)).rows : sql<T>(text, values));

/** What a database is called that the site reads from this place already. The one with this `id` does not count. */
export async function connectedAs(siteId: string, place: Place, id: string | null = null, db?: Queryable): Promise<string | undefined> {
  const rows = await ask<Placed & { name: string }>(db, "select name, url_env, address_enc from frondsight.sources where site_id = $1 and id is distinct from $2", [siteId, id]);
  return rows.find(row => { const other = placeNow(row); return other && samePlace(other, place); })?.name;
}

export interface Former { id: string; mapping: unknown; url_env: string | null; place_hash: string | null }
/** The one that was connected in this place before, and left what it brought. */
export async function formerIn(siteId: string, place: Place, db?: Queryable): Promise<Former | undefined> {
  const rows = await ask<Former>(db, "select id, mapping, url_env, place_hash from frondsight.former_sources where site_id = $1 order by left_at desc", [siteId]), hash = hashOf(place);
  return rows.find(row => (row.url_env === null ? row.place_hash === hash : samePlace({ env: row.url_env }, place)));
}
/** What was read from it then. */
export async function formerMapping(siteId: string, place: string | Place): Promise<Mapping | undefined> {
  const row = await formerIn(siteId, placeIn(place));
  try { return row && parseMapping(row.mapping); } catch { return undefined; }
}
