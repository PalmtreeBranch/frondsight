import { createServer, type AddressInfo, type Socket } from "node:net";

export interface Letter {
  /** What the mail server was told, not what stands in the message. */
  from: string; to: string[];
  /** By their names in small letters, readable. */
  headers: Record<string, string>;
  text: string; html: string;
}
export interface Mailbox {
  /** For SMTP_URL. */
  url: string;
  /** Everything that was taken, the latest last. */
  letters: Letter[];
  /** Says for each address whether it is turned away, for good or for now. `box.refuse = () => true` turns away everybody. */
  refuse: (address: string) => boolean | "later";
  close(): Promise<void>;
}

const utf8 = (bytes: string) => Buffer.from(bytes, "latin1").toString("utf8");
const readable = (body: string, how = "") => how === "base64" ? Buffer.from(body, "base64").toString("utf8")
  : utf8(how === "quoted-printable" ? body.replace(/=\r\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, code) => String.fromCharCode(parseInt(code, 16))) : body);
/** Anything but plain letters stands in a header as =?UTF-8?Q?...?= or =?UTF-8?B?...?=, in several pieces when it is long. */
const header = (value: string) => value.replace(/(\?=)\s+(?==\?)/g, "$1").replace(/=\?[^?]+\?([BQ])\?([^?]*)\?=/gi, (_, how, text) => (/b/i.test(how) ? readable(text, "base64") : readable(text.replace(/_/g, " "), "quoted-printable")));

function open(part: string) {
  const end = part.indexOf("\r\n\r\n"), headers: Record<string, string> = {};
  for (const line of part.slice(0, end).replace(/\r\n[ \t]+/g, " ").split("\r\n")) headers[line.slice(0, line.indexOf(":")).toLowerCase()] = header(line.slice(line.indexOf(":") + 1).trim());
  return { headers, body: part.slice(end + 4) };
}
function read(from: string, to: string[], data: string): Letter {
  const { headers, body } = open(data), edge = /boundary="([^"]+)"/.exec(headers["content-type"])?.[1], letter = { from, to, headers, text: "", html: "" };
  for (const part of edge ? body.split(`--${edge}`).slice(1, -1).map(piece => open(piece.replace(/^\r\n/, "").replace(/\r\n$/, ""))) : [{ headers, body }])
    letter[part.headers["content-type"].startsWith("text/html") ? "html" : "text"] = readable(part.body, part.headers["content-transfer-encoding"]).replace(/\r\n/g, "\n");
  return letter;
}

/** A mail server on this computer that keeps what it gets, so tests can read what somebody would have read. */
export async function openMailbox(): Promise<Mailbox> {
  const sockets = new Set<Socket>(), server = createServer(socket => {
    let waiting = "", from = "", to: string[] = [], inside = false;
    const say = (line: string) => socket.write(`${line}\r\n`);
    sockets.add(socket.setEncoding("latin1")); socket.on("close", () => sockets.delete(socket)).on("error", () => {});
    socket.on("data", chunk => {
      waiting += chunk;
      for (let end; (end = waiting.indexOf(inside ? "\r\n.\r\n" : "\r\n")) >= 0;) {
        const line = waiting.slice(0, end), address = /<([^>]*)>/.exec(line)?.[1] ?? "";
        waiting = waiting.slice(end + (inside ? 5 : 2));
        // A line of the message that begins with a dot comes with two of them.
        if (inside) { inside = false; box.letters.push(read(from, to, line.replace(/(^|\r\n)\.\./g, "$1."))); say("250 kept"); }
        else if (/^MAIL/i.test(line)) { from = address; to = []; say("250 fine"); }
        else if (/^RCPT/i.test(line)) { const no = box.refuse(address); if (no) say(no === "later" ? "450 come back later" : "550 nobody here has that name"); else { to.push(address); say("250 fine"); } }
        else if (/^DATA/i.test(line)) { inside = true; say("354 go on"); }
        else if (/^QUIT/i.test(line)) { say("221 bye"); socket.end(); }
        else say("250 fine");
      }
    });
    say("220 mailbox");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const box: Mailbox = {
    url: `smtp://127.0.0.1:${(server.address() as AddressInfo).port}`, letters: [], refuse: () => false,
    close: () => new Promise(resolve => { server.close(() => resolve()); for (const socket of sockets) socket.destroy(); }),
  };
  return box;
}
