import { connect, travelsOpen } from "../core/connect.ts";
import { hosted } from "../core/env.ts";
import { READER } from "./mapping.ts";

/** The address of the source database is read from an environment variable, so it is never stored or shown. */
export function sourceUrl(name: string): string {
  if (!/^SOURCE_[A-Z0-9_]*URL$/.test(name)) throw new Error("The variable name must look like SOURCE_DATABASE_URL: it starts with SOURCE_ and ends with URL.");
  const url = process.env[name];
  if (!url) throw new Error(`${name} is not set on the server. Add it to .env and start the app again, with "docker compose up -d" if you use Docker.`);
  return url;
}

/** The user name to put in the address once the setup SQL has run. Some poolers want the project after it, as in "postgres.abcd". */
export function readerLogin(name: string): string {
  try { const user = decodeURIComponent(new URL(sourceUrl(name)).username), dot = user.indexOf("."); return READER + (dot > 0 ? user.slice(dot) : ""); } catch { return READER; }
}

/** The names of the source databases this server knows, so nobody has to remember how they were spelled. With many customers they are nobody's business. */
export const sourceNames = () => hosted() ? [] : Object.keys(process.env).filter(name => /^SOURCE_[A-Z0-9_]*URL$/.test(name) && process.env[name]).sort();

export type Read = <T = Record<string, any>>(text: string, values?: unknown[]) => Promise<T[]>;
/** A connection that can only look. */
export interface Reader {
  /** Several questions in one read-only transaction. */
  look<T>(run: (read: Read) => Promise<T>): Promise<T>;
  read: Read;
  end(): Promise<void>;
  /** The rows cross the internet unencrypted, because the database does not offer anything else. */
  open: boolean;
}

/**
 * Reads only inside transactions that say so. Making the whole session read-only would be shorter, but behind a connection
 * pooler that session is handed to somebody else afterwards, and then your own app could not write any more.
 */
export async function openSource(name: string, limit = 55_000): Promise<Reader> {
  const { client, address } = await connect(sourceUrl(name), { connectionTimeoutMillis: 10_000, query_timeout: limit + 5_000, application_name: "frondsight", types: { getTypeParser: (() => (value: string) => value) as any } });
  const look: Reader["look"] = async run => {
    await client.query(`begin read only; set local statement_timeout = ${limit}`);
    try {
      const result = await run(async (text, values = []) => (await client.query(text, values)).rows as any[]);
      await client.query("commit");
      return result;
    } catch (error) { await client.query("rollback").catch(() => {}); throw error; }
  };
  return { look, read: (text, values) => look(read => read(text, values)) as any, open: travelsOpen(address), end: () => client.end().catch(() => {}) };
}
