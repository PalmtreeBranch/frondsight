import pg from "pg";
import { close, connect, cut, travelsOpen } from "../core/connect.ts";
import { isUuid, one } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { Gate } from "../core/gate.ts";
import { explainDatabaseError } from "../core/pg-errors.ts";
import { decrypt } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";
import { limitKey, limits } from "../ingest/ratelimit.ts";
import { printable } from "../operator-notes.ts";
import { refusal } from "../usage/meter.ts";
import { readAddress, tenantOf, type Address, type Place } from "./address.ts";
import { explainFault, faultOf, isFault } from "./faults.ts";
import { reach, type Guard } from "./guard.ts";
import { READER } from "./mapping.ts";

/** The address of the source database is read from an environment variable, so it is never stored or shown. */
export function sourceUrl(name: string): string {
  if (!/^SOURCE_[A-Z0-9_]*URL$/.test(name)) throw new Error("The variable name must look like SOURCE_DATABASE_URL: it starts with SOURCE_ and ends with URL.");
  const url = process.env[name];
  if (!url) throw new Error(`${name} is not set on the server. Add it to .env and start the app again, with "docker compose up -d" if you use Docker.`);
  return url;
}

/** The user name to put in the address once the setup SQL has run. Some poolers want the project after it, as in "postgres.abcd". */
export function readerLogin(place: string | Place): string {
  try {
    const at = placeIn(place);
    if ("address" in at) return READER + tenantOf(readAddress(at.address));
    const user = decodeURIComponent(new URL(sourceUrl(at.env)).username), dot = user.indexOf(".");
    return READER + (dot > 0 ? user.slice(dot) : "");
  } catch { return READER; }
}

/** The names of the source databases this server knows, so nobody has to remember how they were spelled. On a hosted install they belong to whoever runs it. */
export const sourceNames = () => (hosted() ? [] : Object.keys(process.env).filter(name => /^SOURCE_[A-Z0-9_]*URL$/.test(name) && process.env[name]).sort());

/** A name alone is the name of a setting. */
export const placeIn = (place: string | Place): Place => (typeof place === "string" ? { env: place } : place);
/** Whether a database may be added, tested or changed from this place. What a hosted install has among its settings is not for its customers, and an install of your own keeps no addresses. */
export function allowed(place: string | Place): Place {
  const at = placeIn(place);
  if (hosted() && !("address" in at)) throw new Error("Paste the address of your database.");
  if (!hosted() && !("env" in at)) throw new Error("Put the address of the database into .env, such as SOURCE_DATABASE_URL, and give the name of that setting here.");
  return at;
}

export interface Placed { url_env: string | null; address_enc: string | null }
/** Where a database is that is connected already. This can hold a password, so it never goes to a browser. */
export function locate({ url_env, address_enc }: Placed): Place {
  if (url_env) return { env: url_env };
  if (!hosted()) throw new Error("This database was connected by its address, and only a hosted install keeps those. Put the address into .env, such as SOURCE_DATABASE_URL, and choose that setting here.");
  const address = decrypt(address_enc);
  if (!address) throw new Error("The stored address of this database cannot be read any more. Paste it again.");
  return { address };
}
export async function placeOf(siteId: string, id: string): Promise<Place> {
  const row = isUuid(id) ? await one<Placed>("select url_env, address_enc from frondsight.sources where site_id = $1 and id = $2", [siteId, id]) : undefined;
  if (!row) throw new Error("This database was disconnected in the meantime.");
  return locate(row);
}

/** What went wrong with a database, for whoever connected it. */
export function explain(error: unknown, place: Place): string {
  if ("env" in place) return explainDatabaseError(error, place.env);
  if (isFault(error)) return explainFault(error, readAddress(place.address));
  // Whatever comes from there is a fault by now, so this is a mistake of ours.
  console.error("[frondsight] a database of a customer could not be read:", printable(error instanceof Error ? error.stack ?? error.message : String(error)).slice(0, 1_000));
  return "Something went wrong here, and not in your database. It is worth trying again in a minute.";
}

// Pages, routes and the reads in the background each have a copy of this file, and all of them go through one gate.
const holder = globalThis as unknown as { __frondsightSources?: { gate: Gate; waiting: Map<string, number> } };
const shared = (holder.__frondsightSources ??= { gate: new Gate({ each: 1, all: 4, line: 3, lineAll: 40, patience: 20_000 }), waiting: new Map() });
/** Somebody sits in front of a screen and waits for the read of this workspace to make room. */
export const awaited = (site: Site) => shared.waiting.has(limitKey(site));
/** A read in the background, in its turn among everybody who has a database open. */
export const inTurn = <T>(site: Pick<Site, "id" | "workspace_id">, work: () => Promise<T>): Promise<T> => shared.gate.run(limitKey(site), work);

/** Does something with a database because somebody asked for it. `work` learns by when it has to be done. */
export async function onRequest<T>(place: Place, site: Site | undefined, forMs: number, work: (until?: number) => Promise<T>): Promise<T> {
  if ("env" in place) return work();
  if (!site) throw new Error("The database of a customer is only opened for one of their sites.");
  readAddress(place.address);
  const no = await refusal(site, "database"), key = limitKey(site), { gate, waiting } = shared;
  // A month that is full ends by itself, and until then everything can be set up.
  if (no && no.reason !== "full") throw new Error(no.text);
  if (!limits.connect.allow(key)) throw new Error("Too many tries. Wait a minute and try again.");
  const wait = (more: number) => { const now = (waiting.get(key) ?? 0) + more; if (now > 0) waiting.set(key, now); else waiting.delete(key); };
  let inside = false;
  wait(1);
  try { return await gate.run(key, () => { inside = true; wait(-1); return work(Date.now() + forMs); }); } finally { if (!inside) wait(-1); }
}

export type Read = <T = Record<string, any>>(text: string, values?: unknown[]) => Promise<T[]>;
/** A connection that can only look. */
export interface Reader {
  /** Several questions in one read-only transaction. */
  look<T>(run: (read: Read) => Promise<T>): Promise<T>;
  read: Read;
  end(): Promise<void>;
  /** The rows cross the internet unencrypted, because the database does not offer anything else. */
  open: boolean;
  /** So much has come already that it is time to stop. Only the database of a customer has such a limit. */
  low(): boolean;
}

interface Way { client: pg.Client; guard?: Guard; open: boolean }
const NAME = "frondsight", TO_CONNECT = 10_000, AS_TEXT = { getTypeParser: (() => (value: string) => value) as any };
async function bySetting(name: string, limit: number): Promise<Way> {
  const { client, address } = await connect(sourceUrl(name), { connectionTimeoutMillis: TO_CONNECT, query_timeout: limit + 5_000, application_name: NAME, types: AS_TEXT });
  return { client, open: travelsOpen(address) };
}
async function byAddress(address: Address): Promise<Way> {
  const guard = await reach(address);
  try {
    // All of it is said here, because the driver takes what is left out from the environment of this server.
    const { user, password, host, port, database, binding, options } = address;
    const client = new pg.Client({ user, password, host, port, database, ssl: false, sslnegotiation: "postgres", stream: () => guard, enableChannelBinding: binding !== "disable", connectionTimeoutMillis: TO_CONNECT, types: AS_TEXT } as pg.ClientConfig);
    Object.assign(client, { getStartupConf: () => ({ user, database, application_name: NAME, ...(options ? { options } : {}) }) });
    client.on("error", () => {});
    await client.connect();
    return { client, guard, open: false };
  } catch (error) { guard.destroy(); throw faultOf(error); }
}

/**
 * Reads only inside transactions that say so. Making the whole session read-only would be shorter, but behind a connection
 * pooler that session is handed to somebody else afterwards, and then your own app could not write any more.
 * `limit` is for one question, and `until` for all of them together.
 */
export async function openSource(place: string | Place, limit = 55_000, until = Infinity): Promise<Reader> {
  const at = placeIn(place), { client, guard, open } = "env" in at ? await bySetting(at.env, limit) : await byAddress(readAddress(at.address));
  let broken: unknown;
  const ask = async (text: string, values: unknown[] = [], most = limit + 5_000) => {
    const time = Math.min(most, until - Date.now());
    if (time <= 0) throw new Error("Query read timeout");
    guard?.ask();
    return (await client.query({ text, values, query_timeout: time } as pg.QueryConfig)).rows as any[];
  };
  const look: Reader["look"] = async run => {
    if (broken) throw broken;
    try {
      await ask(`begin read only; set local statement_timeout = ${limit}`);
      const result = await run((text, values) => ask(text, values));
      await ask("commit");
      return result;
    } catch (error) {
      const failed = guard ? faultOf(error) : error, late = (error as Error | undefined)?.message === "Query read timeout";
      // Behind a question that nobody answers, the rollback would wait for as long once more.
      if (late || !(await ask("rollback", [], 5_000).then(() => true, () => false))) { broken = failed; cut(client); }
      throw failed;
    }
  };
  return { look, read: (text, values) => look(read => read(text, values)) as any, open, low: () => !!guard?.low, end: () => close(client) };
}
