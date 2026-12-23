import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Outside } from "../lib/core/outside.ts";
import type { Chore } from "../lib/chores/types.ts";
import type { Site } from "../lib/core/sites.ts";

/** Everybody whom notes ask, made up and on this machine. A host without an answer here is down, so no test ever calls anybody. */
export interface Reply { status?: number; body?: unknown; headers?: Record<string, string> }
type Serve = (url: URL, request: IncomingMessage, response: ServerResponse) => Reply | void | Promise<Reply | void>;
const holder = globalThis as unknown as { __frondsightOutside?: Outside };
/** The answers by host, and every address that was asked for. */
export const hosts: Record<string, Serve> = {};
export const called: string[] = [];

let server: Server | undefined;
export async function openWorld() {
  server = createServer(async (request, response) => {
    const [, host] = request.url!.split("/"), url = new URL(`https://${host}${request.url!.slice(host.length + 1)}`), serve = hosts[host];
    called.push(url.href);
    if (!serve) return void request.socket.destroy();
    const reply = await serve(url, request, response);
    // Without a reply the test answers in its own way, or never.
    if (reply) response.writeHead(reply.status ?? 200, reply.headers).end(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body ?? null));
  });
  await new Promise<void>(done => server!.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  holder.__frondsightOutside = { instead: url => `http://127.0.0.1:${port}/${url.host}`, wait: async () => {} };
}
export async function closeWorld() { delete holder.__frondsightOutside; server?.closeAllConnections(); await new Promise<void>(done => (server ? server.close(() => done()) : done())); }
/** Between two tests: nobody answers, nobody was asked, and what the process remembers of services is gone. */
export function freshWorld() {
  for (const host of Object.keys(hosts)) delete hosts[host];
  called.length = 0;
  for (const name of ["Bluesky", "HackerNews", "GitLab", "Sure", "NoteHooks", "LargeNotes"]) delete (globalThis as unknown as Record<string, unknown>)[`__frondsight${name}`];
}
export const calledAt = (host: string) => called.filter(address => new URL(address).host === host);

/** Does a chore again and again as whoever runs them would, until it no longer wants to go on at once. Gives back what it remembers and when it wants to come again. */
export async function runChore(chore: Chore, site: Site | null, { state = {}, now = new Date(), signal = AbortSignal.timeout(20_000), most = 20 }: { state?: Record<string, unknown>; now?: Date; signal?: AbortSignal; most?: number } = {}) {
  let rounds = 0, again: number | undefined;
  do { const result = await chore.run(site, { state, now, signal }); state = JSON.parse(JSON.stringify(result?.state ?? state)); again = result?.again; rounds++; } while (again === 0 && rounds < most && !signal.aborted);
  return { state, again, rounds };
}
