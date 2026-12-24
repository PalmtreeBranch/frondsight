import { request as plainly } from "node:http";
import { request } from "node:https";
import type { TLSSocket } from "node:tls";
import { date } from "../format.ts";
import { quoted, type Found } from "./found.ts";

/**
 * Whether the service answers at its address, with a certificate that browsers trust. This goes to the address of this server and not
 * where the name leads, because a name that was only just added can be unknown for an hour to whoever has asked for it before.
 */
export interface Reach { /** Other ports and another authority, for the tests. */ port?: number; plain?: number; ca?: string; /** How the container of Caddy is called in the network of the app. */ inside?: string; /** How long to go on trying, in milliseconds. A first certificate takes a while. */ patience?: number; pause?: number; timeout?: number }

interface Answer { status?: number; location?: string; until?: Date; from?: string; error?: string; /** What stands in the error besides its code. */ more?: string }
function ask(at: string, host: string, path: string, { port = 443, ca, timeout = 10_000 }: Reach): Promise<Answer> {
  return new Promise(done => {
    const call = request({ host: at, servername: host, port, path, ca, timeout, agent: false, headers: { host } }, response => {
      const { valid_to, issuer } = (response.socket as TLSSocket).getPeerCertificate();
      response.resume(); done({ status: response.statusCode, until: valid_to ? new Date(valid_to) : undefined, from: [issuer?.O ?? issuer?.CN].flat()[0] });
    });
    call.on("timeout", () => call.destroy(Object.assign(new Error("no answer"), { code: "ETIMEDOUT" }))).on("error", (error: NodeJS.ErrnoException) => done({ error: error.code ?? error.message, more: error.message })).end();
  });
}
function redirects(at: string, host: string, { plain = 80, timeout = 10_000 }: Reach): Promise<Answer> {
  return new Promise(done => {
    const call = plainly({ host: at, port: plain, path: "/", timeout, agent: false, headers: { host } }, response => { response.resume(); done({ status: response.statusCode, location: response.headers.location }); });
    call.on("timeout", () => call.destroy(Object.assign(new Error("no answer"), { code: "ETIMEDOUT" }))).on("error", (error: NodeJS.ErrnoException) => done({ error: error.code ?? error.message })).end();
  });
}

const closed = (error?: string) => !!error && ["ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "ECONNRESET", "EPIPE"].includes(error);
/** `own` is the IPv4 address of this server. */
export async function tryFront(host: string, own: string, reach: Reach = {}): Promise<Found> {
  const ends = Date.now() + (reach.patience ?? 0), no = (...text: string[]): Found => ({ fine: false, text });
  let front = await ask(own, host, "/api/health", reach);
  while (front.status !== 200 && Date.now() < ends) { await new Promise(next => setTimeout(next, reach.pause ?? 3_000)); front = await ask(own, host, "/api/health", reach); }
  if (closed(front.error)) {
    // Asked from next door, it says whether it is the service or the way to it.
    const near = await ask(reach.inside ?? "caddy", host, "/api/health", reach);
    return closed(near.error) || near.error === "ENOTFOUND" || near.error === "EAI_AGAIN" ? no(`Nothing answers at https://${host}, because Caddy does not run. This starts it: ./service.sh start`)
      : no(`The service runs, but port 443 of ${own} is closed. Is there a firewall, here or on the page of the company that this server belongs to? It has to let in ports 80 and 443.`);
  }
  if (front.error) {
    // Without a certificate for the name, Caddy ends the conversation right at the beginning. Which version of Node this is decides where that stands.
    if (/alert.(internal.error|handshake.failure|unrecognized.name)|alert number (80|40|112)\b/i.test(`${front.error} ${front.more}`)) return no(`There is no certificate for ${host} yet. Caddy fetches one by itself as soon as the name leads to this server and ports 80 and 443 are open to everybody. It tries again after a while, and this makes it try now: docker compose restart caddy`);
    if (front.error === "CERT_HAS_EXPIRED") return no(`The certificate of ${host} has run out. Caddy says why it got no new one: docker compose logs --tail 50 caddy`);
    return no(`The certificate of ${host} is not one that browsers trust (${quoted(front.error, 100)}). Caddy says more: docker compose logs --tail 50 caddy`);
  }
  if (front.status !== 200) return no(`https://${host} answers, but the service behind it does not work (${front.status}). This shows more: ./service.sh status`);
  const text = [`https://${host} answers. Its certificate is from ${front.from ?? "an authority that browsers trust"} and good until ${date(front.until!, "UTC")}.`], work = await ask(own, host, "/api/health?work", reach), first = await redirects(own, host, reach);
  if (work.status !== 200) return no(...text, "But the background work does not go round. This shows more: ./service.sh status");
  if (first.error || !first.location?.startsWith("https://")) return no(...text, `But http://${host} does not lead there, and people who leave out the https:// see an error. Is port 80 open?`);
  return { fine: true, text };
}
