import { Server, type IncomingMessage, type ServerResponse } from "node:http";

/**
 * The address on the other end of the connection. Next only passes headers on, and a visitor can write any header, so the
 * address is put into one here, over whatever was sent under that name.
 */
export const PEER_HEADER = "x-frondsight-peer";
const holder = globalThis as unknown as { __frondsightPeers?: boolean };
export const peersKnown = () => holder.__frondsightPeers === true;

export function rememberPeers() {
  if (holder.__frondsightPeers) return;
  holder.__frondsightPeers = true;
  const emit = Server.prototype.emit;
  Server.prototype.emit = function (this: Server, event: string | symbol, ...args: any[]) {
    if (event === "request") {
      const [request, answer] = args as [IncomingMessage, ServerResponse];
      request.headers[PEER_HEADER] = request.socket.remoteAddress ?? "";
      // Whoever stops the app waits until every connection has ended. One that a proxy keeps open and goes on using never would.
      if (!this.listening) answer.setHeader("connection", "close");
    }
    return emit.call(this, event as any, ...args);
  } as typeof emit;
}
