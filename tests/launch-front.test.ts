import { createServer as openPlain, type Server as Plain } from "node:http";
import { createServer, type Server } from "node:https";
import { createServer as openSocket, type AddressInfo, type Server as Raw } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import { tryFront, type Reach } from "../lib/launch/front.ts";
import { certificate, type Certificate } from "./certificates.ts";

/** A made-up Caddy on this computer, in all the ways in which a real one does not work yet. */
const NAME = "stats.example.com", authority = certificate(["Made-up authority"], { authority: true }), right = certificate([NAME], { by: authority });
let open: (Server | Plain | Raw)[], health = 200, work = 200, leads: string | undefined;
beforeEach(() => { open = []; health = 200; work = 200; leads = `https://${NAME}/`; });
afterEach(async () => { for (const server of open) { (server as Plain).closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); } });
const listen = async <T extends Server | Plain | Raw>(server: T, at = "127.0.0.1", port = 0) => { open.push(server); await new Promise<void>(resolve => server.listen(port, at, resolve)); return (server.address() as AddressInfo).port; };
const caddy = (own: Certificate = right, at?: string, port?: number) => listen(createServer({ cert: own.cert, key: own.key }, ({ url, headers }, response) => response.writeHead(headers.host !== NAME ? 404 : url === "/api/health?work" ? work : url === "/api/health" ? health : 404).end()), at, port);
const plain = () => listen(openPlain((_, response) => response.writeHead(leads ? 308 : 404, leads ? { location: leads } : {}).end()));
/** A port on which nobody listens. */
const nobody = async () => { const server = openPlain(), port = await listen(server); await new Promise(resolve => open.pop()!.close(resolve)); return port; };
const look = async (reach: Reach) => { const { fine, text } = await tryFront(NAME, "127.0.0.1", { ca: authority.cert, plain: await plain(), inside: "127.0.0.2", timeout: 2_000, pause: 50, ...reach }); return { fine, said: text.join("\n") }; };

it("says who made the certificate and how long it is good", async () => {
  const { fine, said } = await look({ port: await caddy() });
  expect(fine, said).toBe(true); expect(said).toMatch(/^https:\/\/stats\.example\.com answers\. Its certificate is from Made-up authority and good until \d+ \w+ \d{4}\.$/);
});
it("tells a closed port from a Caddy that does not run", async () => {
  const port = await nobody();
  expect(await look({ port })).toEqual({ fine: false, said: `Nothing answers at https://${NAME}, because Caddy does not run. This starts it: ./service.sh start` });
  // From next door it answers. So something on the way keeps people out.
  await caddy(right, "127.0.0.2", port);
  expect((await look({ port })).said).toMatch(/^The service runs, but port 443 of 127\.0\.0\.1 is closed\. Is there a firewall/);
});
it("waits for the first certificate", async () => {
  // What Caddy answers as long as it has none for the name: an alert, right after the first word.
  let ready = false;
  const early = openSocket(socket => { socket.on("error", () => {}).once("data", () => socket.end(Buffer.from([0x15, 3, 3, 0, 2, 2, 80]))); }), port = await listen(early);
  expect((await look({ port })).said).toMatch(/^There is no certificate for stats\.example\.com yet\. .* this makes it try now: docker compose restart caddy$/);
  setTimeout(() => { early.close(async () => { open = open.filter(server => server !== early); await caddy(right, "127.0.0.1", port); ready = true; }); }, 300);
  expect(await look({ port, patience: 10_000 })).toMatchObject({ fine: true }); expect(ready).toBe(true);
});
it("does not take a certificate that browsers do not trust", async () => {
  expect((await look({ port: await caddy(certificate([NAME], { by: authority, days: -1 })) })).said).toMatch(/^The certificate of stats\.example\.com has run out\./);
  expect((await look({ port: await caddy(certificate([NAME])) })).said).toMatch(/^The certificate of stats\.example\.com is not one that browsers trust \([A-Z_]+\)\./);
  expect((await look({ port: await caddy(certificate(["another.example.com"], { by: authority })) })).said).toMatch(/is not one that browsers trust \(ERR_TLS_CERT_ALTNAME_INVALID\)/);
});
it("looks behind the door as well", async () => {
  const port = await caddy();
  health = 502; expect((await look({ port })).said).toBe(`https://${NAME} answers, but the service behind it does not work (502). This shows more: ./service.sh status`);
  health = 200; work = 503; expect(await look({ port })).toMatchObject({ fine: false, said: expect.stringMatching(/\nBut the background work does not go round\./) });
  work = 200; leads = undefined; expect(await look({ port })).toMatchObject({ fine: false, said: expect.stringMatching(/\nBut http:\/\/stats\.example\.com does not lead there/) });
  expect(await look({ port, plain: await nobody() })).toMatchObject({ fine: false, said: expect.stringMatching(/Is port 80 open\?$/) });
});
