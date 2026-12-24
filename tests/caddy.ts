import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { createSecureContext, createServer as createSecureServer } from "node:tls";
import { certificate, type Certificate } from "./certificates.ts";

/** "stats.example.com", from the first thing that a browser says on a new connection. */
function wantedName(hello: Buffer): string {
  let at = 5 + 4 + 2 + 32;
  at += 1 + hello[at]; at += 2 + hello.readUInt16BE(at); at += 1 + hello[at];
  for (at += 2; at + 4 <= hello.length; at += 4 + hello.readUInt16BE(at + 2)) if (hello.readUInt16BE(at) === 0) return hello.toString("latin1", at + 9, at + 9 + hello.readUInt16BE(at + 7));
  return "";
}
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms).unref());
const listening = (server: Server, port = 0) => new Promise<number>(resolve => { server.listen(port, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)); });

/**
 * Stands where Caddy does on a service. For a name without a certificate it asks whether it may get one, then it orders it from
 * a made-up authority, and when either says no, the connection ends with the same alert as there. Everybody who connects while an
 * order is on its way waits for that one.
 */
export class MadeUpCaddy {
  readonly authority: Certificate = certificate(["Made-up authority"], { authority: true, days: 3_650 });
  private held = new Map<string, Certificate>();
  /** What was asked, and what was ordered. */
  asked: string[] = []; ordered: string[] = [];
  /** For how many days the next certificate is good, or null when the authority refuses. Then Caddy goes on trying for three minutes, which is until `giveUp()` here. `slow` is how long it takes, in milliseconds. */
  days: number | null = 90; slow = 0;
  port = 0;
  private under = new Map<string, Promise<boolean>>(); private hopeless: (() => void)[] = [];
  private readonly sockets = new Set<Socket>();
  /** Shows the certificates that are there, behind the door that looks at the name. */
  private readonly inside = createSecureServer({ SNICallback: (name, done) => { const { cert, key } = this.held.get(name)!; done(null, createSecureContext({ cert, key })); } }, line => { line.on("error", () => {}); line.end("HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n"); });
  private readonly door = createServer(socket => { this.keep(socket).once("data", hello => { socket.pause(); void this.answer(socket, Buffer.from(hello)); }); });
  private ask: (name: string) => boolean | Promise<boolean> = () => false;

  static async open(ask: (name: string) => boolean | Promise<boolean>, port = 0): Promise<MadeUpCaddy> {
    const caddy = new MadeUpCaddy();
    caddy.ask = ask;
    caddy.inside.on("tlsClientError", () => {});
    await listening(caddy.inside);
    caddy.port = await listening(caddy.door, port);
    return caddy;
  }
  /** As if it had an empty disk and had just begun. Whatever is still on its way comes too late. */
  forget() { this.giveUp(); this.held = new Map(); this.under = new Map(); this.asked = []; this.ordered = []; this.days = 90; this.slow = 0; }
  /** What the authority refuses ends now. */
  giveUp() { for (const end of this.hopeless.splice(0)) end(); }
  async close() { for (const socket of this.sockets) socket.destroy(); await Promise.all([this.door, this.inside].map(server => new Promise(resolve => server.close(resolve)))); }

  private keep(socket: Socket) { this.sockets.add(socket); return socket.on("close", () => this.sockets.delete(socket)).on("error", () => {}); }
  private async answer(socket: Socket, hello: Buffer) {
    const name = wantedName(hello);
    if (!this.held.has(name)) {
      const { under } = this, order = under.get(name) ?? this.get(name).finally(() => under.delete(name));
      under.set(name, order);
      if (!(await order)) return void socket.end(Buffer.from([21, 3, 1, 0, 2, 2, 80]));
    }
    const line = this.keep(connect((this.inside.address() as AddressInfo).port, "127.0.0.1"));
    line.write(hello); line.pipe(socket); socket.pipe(line);
  }
  private async get(name: string): Promise<boolean> {
    const { held } = this;
    this.asked.push(name);
    if (!(await this.ask(name))) return false;
    this.ordered.push(name);
    await wait(this.slow);
    if (this.days === null) { await new Promise<void>(done => this.hopeless.push(done)); return false; }
    held.set(name, certificate([name], { by: this.authority, days: this.days }));
    return true;
  }
}
