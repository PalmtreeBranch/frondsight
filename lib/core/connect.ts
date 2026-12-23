import pg from "pg";

/**
 * How to encrypt a connection to Postgres, with the words meaning what they mean in psql: "require" encrypts, and
 * "verify-full" also checks who answers. Hosted databases often sign their own certificate, which the driver on its own
 * would refuse, and without any word it would send everything in the clear.
 */
type Mode = "verify-full" | "no-verify" | "disable";

const PRIVATE = /^(?:10\.|127\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|\[(?:::1|f[cd][0-9a-f]{2}:|fe80:))|\.(?:local|localhost|internal|lan|home|flycast)$/i;
/** A name without a dot is another container, or this machine. */
export const isNear = (host: string) => !host || PRIVATE.test(host) || (!host.includes(".") && !host.includes(":"));

/** The addresses to try, safest first. An address that says exactly what it wants is used as it is. */
export function waysTo(address: string): string[] {
  let url: URL;
  try { url = new URL(address); } catch { return [address]; }
  const asked = url.searchParams.get("sslmode");
  if (["ssl", "sslrootcert", "sslcert", "sslkey", "sslnegotiation", "uselibpqcompat"].some(name => url.searchParams.has(name))) return [address];
  const modes: Mode[] | undefined = asked === "require" ? ["verify-full", "no-verify"] : asked === "prefer" || asked === "allow" ? ["verify-full", "no-verify", "disable"] : asked ? undefined
    : isNear(url.searchParams.get("host")?.startsWith("/") ? "" : url.hostname) ? ["disable", "no-verify"] : ["verify-full", "no-verify", "disable"];
  return modes?.map(mode => { const way = new URL(url); way.searchParams.set("sslmode", mode); return way.href; }) ?? [address];
}

const codeOf = (error: unknown) => `${(error as { code?: string })?.code ?? ""} ${(error as Error)?.message ?? ""}`;
/** The next way only helps when this one failed over encryption. A wrong password stays wrong. */
function next(ways: string[], at: number, error: unknown): number {
  const text = codeOf(error), find = (mode: Mode) => ways.findIndex((way, i) => i !== at && way.includes(`sslmode=${mode}`) && (i > at || mode !== "verify-full"));
  if (/does not support SSL/i.test(text)) return find("disable");
  if (/CERT|certificate|unable to (?:get|verify)/i.test(text)) return find("no-verify");
  if (/no encryption|(?:SSL|TLS).{0,20}required|require.{0,12}ssl/i.test(text)) return at < ways.findIndex(way => way.includes("sslmode=no-verify")) ? find("no-verify") : -1;
  return -1;
}

/** Drops a connection without a word to the other side. */
export const cut = (client: pg.Client) => { client.connection.stream.destroy(); };
/** Ends a connection. The other side gets two seconds to close it too. One that never does would hold up all that comes after. */
export async function close(client: pg.Client): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([client.end().catch(() => {}), new Promise<void>(done => { timer = setTimeout(() => { cut(client); done(); }, 2_000); })]);
  clearTimeout(timer);
}

const worked = new Map<string, number>();

/** Connects the safest way the server allows, and remembers it, so the detour is made once. */
export async function connect(address: string, options: pg.ClientConfig = {}): Promise<{ client: pg.Client; address: string }> {
  const ways = waysTo(address);
  for (let at = worked.get(address) ?? 0; ;) {
    const client = new pg.Client({ ...options, connectionString: ways[at] });
    // Without a listener, a connection that breaks while nothing runs would stop the whole server.
    client.on("error", () => {});
    try { await client.connect(); worked.set(address, at); return { client, address: ways[at] }; }
    catch (error) {
      await close(client);
      worked.delete(address);
      const following = next(ways, at, error);
      if (following <= at) throw error;
      at = following;
    }
  }
}

/** Whether what travels over this connection can be read on the way, as far as that matters: not inside your own network. */
export function travelsOpen(address: string): boolean {
  try { const url = new URL(address); return url.searchParams.get("sslmode") === "disable" && !isNear(url.hostname); } catch { return false; }
}
