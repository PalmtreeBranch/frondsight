import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Stop } from "./stop.ts";
import type { Known } from "./commands.ts";

/** The one connection there is. A second one is where tokens go to the wrong address. */
export interface Connection {
  address: string; /** An app was let in with a browser, a key was made in Settings. */ kind: "app" | "key"; token: string;
  /** Only an app: what it is called at the server, what renews the token, and when that is due. */ client?: string; renewal?: string; endsAt?: number;
  /** Which site commands are about, from `frondsight use`. */ site?: string;
}
type Env = Record<string, string | undefined>;

const NOWHERE = "There is no folder to keep the connection in. Set FRONDSIGHT_URL and FRONDSIGHT_TOKEN.";
/** The folder where it stands, or nothing for somebody without a home. */
export function folder(env: Env = process.env): string | undefined {
  const own = process.platform === "win32" ? env.APPDATA : env.XDG_CONFIG_HOME?.startsWith("/") ? env.XDG_CONFIG_HOME : undefined; if (own) return join(own, "frondsight");
  let home = ""; try { home = env.HOME ?? homedir(); } catch { /* Whoever runs this stands in no list of users. */ }
  return home && home !== "/" && home !== "/nonexistent" ? join(home, ".config", "frondsight") : undefined;
}
const place = (): string => { const at = folder(); if (!at) throw new Stop(2, NOWHERE); return at; };
const why = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "unknown";

function read<T>(name: string): T | undefined {
  const at = folder(); if (!at) return undefined;
  let text: string; try { text = readFileSync(join(at, name), "utf8"); } catch (error) { if (["ENOENT", "ENOTDIR"].includes(why(error))) return undefined; throw new Stop(2, `${join(at, name)} cannot be read (${why(error)}).`); }
  try { const said = JSON.parse(text); return said && typeof said === "object" ? said as T : undefined; } catch { return undefined; }
}
/** Written beside and then moved into its place, so whoever reads at that moment finds the old one or the new one, and never half of it. */
export function writeAside(at: string, text: string): void {
  const aside = `${at}.${process.pid}.new`;
  try { writeFileSync(aside, text, { mode: 0o600, flag: "wx" }); renameSync(aside, at); } catch (error) { rmSync(aside, { force: true }); throw error; }
}
function write(name: string, value: unknown): void {
  const at = place();
  try { mkdirSync(at, { recursive: true, mode: 0o700 }); chmodSync(at, 0o700); writeAside(join(at, name), `${JSON.stringify(value, null, 2)}\n`); }
  catch (error) { throw new Stop(2, `Nothing can be written to ${at} (${why(error)}). Make that folder yours, or set FRONDSIGHT_URL and FRONDSIGHT_TOKEN.`); }
}

export const connection = (): Connection | undefined => { const kept = read<Connection>("config.json"); return kept && typeof kept.address === "string" && typeof kept.token === "string" ? kept : undefined; };
export const keep = (now: Connection): void => write("config.json", now);
/** Whether anything can be kept, before somebody goes through a browser for it. */
export function canKeep(): void { write("try.json", {}); rmSync(join(place(), "try.json"), { force: true }); }
export function forget(): void { const at = folder(); if (at) for (const name of ["config.json", "commands.json"]) rmSync(join(at, name), { force: true }); }

/** What the server can be asked, as it said last, for the address and the connection that it was said to. */
export const known = (of: string): Known | undefined => { let kept: (Known & { of: string }) | undefined; try { kept = read("commands.json"); } catch { /* It is asked for again. */ } return kept?.of === of && Array.isArray(kept.commands) ? kept : undefined; };
/** Without it every command asks once more, so nothing is said when it cannot be written. */
export const remember = (of: string, now: Known): void => { try { write("commands.json", { of, ...now }); } catch { /* See above. */ } };

const STALE = 60_000, pause = (ms: number) => new Promise(done => setTimeout(done, ms));
/**
 * One at a time, over all programs that run here. A token for renewing works once: when two commands use it, the server sees two
 * parties with one token and ends the connection. Whoever dies on the way leaves the lock, so an old one counts no more.
 */
export async function alone<T>(work: () => Promise<T>): Promise<T> {
  const at = join(place(), "renewing");
  for (;;) {
    try { closeSync(openSync(at, "wx", 0o600)); break; } catch (error) {
      if (why(error) !== "EEXIST") throw new Stop(2, `Your sign-in has to be renewed, and nothing can be written to ${place()} (${why(error)}).`);
      let old = false; try { old = Math.abs(Date.now() - statSync(at).mtimeMs) > STALE; } catch { continue; }
      if (old) rmSync(at, { force: true }); else await pause(100);
    }
  }
  // Ctrl+C between the answer and the file would lose the only token there is, so it waits for the moment that this takes.
  let stopped = false; const wait = () => { stopped = true; }; process.on("SIGINT", wait); process.on("SIGTERM", wait);
  try { return await work(); } finally { rmSync(at, { force: true }); process.off("SIGINT", wait); process.off("SIGTERM", wait); if (stopped) process.exit(130); }
}
