import { connect } from "node:net";
import nodemailer from "nodemailer";
import { sendMail } from "../mail.ts";
import { list, quoted, without, type Found } from "./found.ts";

/** What the mail server of the settings makes of them. */
export interface Mailed extends Found { /** Ports of the same server that answer, when the one in the settings does not. */ ports?: number[]; /** How the address has to begin, when the port speaks the other way. */ begin?: "smtp" | "smtps" }

/** Where companies take mails. On the first ones everything is encrypted from the first word. */
const PORTS = [465, 2465, 587, 2587, 2525];
const answers = (host: string, port: number) => new Promise<boolean>(resolve => {
  const socket = connect({ host, port, timeout: 4_000 }), end = (fine: boolean) => { socket.destroy(); resolve(fine); };
  socket.on("connect", () => end(true)).on("error", () => end(false)).on("timeout", () => end(false));
});
const url = () => { try { const { protocol, hostname, port, username, password } = new URL(process.env.SMTP_URL ?? ""); return /^smtps?:$/.test(protocol) && hostname ? { begin: protocol.slice(0, -1) as "smtp" | "smtps", host: hostname, port: Number(port) || (protocol === "smtps:" ? 465 : 587), user: decodeURIComponent(username), password: decodeURIComponent(password) } : undefined; } catch { return undefined; } };
type Where = NonNullable<ReturnType<typeof url>>;
interface Failed { code?: string; originalCode?: string; command?: string; response?: string; message?: string; cert?: { subjectaltname?: string } }

/** Signs in and leaves again. Gives back what went wrong. */
const signIn = (address = process.env.SMTP_URL) => nodemailer.createTransport({ url: address, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 }).verify().then(() => undefined, error => error as Failed);

async function wrong({ begin, host, port, user }: Where, error: Failed, to?: string): Promise<Mailed> {
  const { code = "", originalCode = "", command = "", message = "", response } = error, why = `${originalCode} ${message}`, from = process.env.MAIL_FROM, says = `It says: ${quoted(response ?? message)}`, fine = false;
  if (code === "EDNS") return { fine, text: [/EAI_AGAIN|TIMEOUT/i.test(why) ? `The DNS did not answer for ${host}. Try again in a moment.` : `There is no mail server called ${host}. Check the name for typing mistakes.`] };
  if (code === "EAUTH") return { fine, text: [`${host} does not take the user "${user}" with this password. ${says}`, "Some companies want a key for sending as the password, and not the one that you sign in with on their page."] };
  if (/ALTNAME/.test(why)) return { fine, text: [`The certificate of ${host} is made for ${list((error.cert?.subjectaltname ?? "other names").split(", ").slice(0, 4).map(name => name.replace(/^(DNS|IP Address):/, "")))}. Take the name that the company gives for its mail server.`] };
  if (/CERT_|SELF_SIGNED|UNABLE_TO|certificate/i.test(why)) return { fine, text: [`This server does not trust the certificate of ${host} (${originalCode || quoted(message)}).${/NOT_YET|EXPIRED/.test(why) ? " Is the clock of this server right? timedatectl shows it." : ""}`] };

  // A port either begins with encryption or with a greeting. Taken the wrong way round, one side waits for ever or hears nonsense.
  const other = begin === "smtps" ? "smtp" : "smtps", nonsense = begin === "smtps" ? /EPROTO|SSL|wrong version|packet length/i.test(why) : /greeting/i.test(message) || (/^E(CONNECTION|SOCKET)$/.test(code) && /closed|ECONNRESET/i.test(why));
  if (nonsense) {
    const turned = new URL(process.env.SMTP_URL!.replace(/^smtps?:/, `${other}:`));
    turned.port = String(port); turned.search = other === "smtp" ? "?requireTLS=true" : "";
    if (!(await signIn(turned.href))) return { fine, begin: other, text: [`Port ${port} of ${host} begins ${other === "smtps" ? "with encryption" : "without encryption, and switches to it after that"}. So SMTP_URL has to begin with ${other}://`] };
  }
  if (code === "ETLS" && command === "STARTTLS") return { fine, text: [`${host} encrypts nothing on port ${port}, so the password would cross the internet for everybody to read. Take port 465, or another one that your sender names. ${says}`] };
  if (command === "CONN" && !response && !nonsense) {
    const ports = (await Promise.all(PORTS.filter(one => one !== port).map(async one => ((await answers(host, one)) ? [one] : [])))).flat();
    return { fine, ports, text: [`${host} does not answer on port ${port}.${ports.length ? ` It does on ${list(ports.map(String))}, so take ${ports[0]}.` : ` Nor does it on ${list(PORTS.filter(one => one !== port).map(String))}. Is its name right?`}`, "Companies that rent out servers often close the ports 25, 465 and 587 against spam. Some open them when you ask. Many senders take mails on 2465 or 2587 as well, which stay open."] };
  }
  if (command === "MAIL FROM") return { fine, text: [`${host} does not send for ${from}. ${says}`, "Add the domain of this address on the page of your sender, and then the lines for the DNS that it shows. After that it takes a few minutes."] };
  if (command === "RCPT TO") return { fine, text: [`${host} does not send to ${to}. ${says}`, "Some companies send only to your own addresses at first, until you ask them on their page to open the account for everybody."] };
  if (code === "EMESSAGE" || command === "DATA") return { fine, text: [`${host} let the service in, but did not take the mail. ${says}`, `Mostly the domain of ${from} is not verified on the page of your sender yet, or the account is only open for tests.`] };
  return { fine, text: [`${host} did not take the mail. ${says}`] };
}

/** Signs in at the mail server, and sends a mail when there is an address for it. */
export async function tryMail(to?: string): Promise<Mailed> {
  const where = url();
  if (!where) return { fine: false, text: ["SMTP_URL is not the address of a mail server. One looks like this: smtps://user:password@smtp.example.com:465"] };
  const { host, port, user, password } = where, clean = <T extends Mailed>(found: T): T => ({ ...found, text: found.text.map(line => without([password, `\0${user}\0${password}`], line)) });
  const error = to ? await sendMail(to, {
    subject: "FrondSight can send mail", intro: "This mail shows that your service can send. Everything about accounts goes the same way: links that confirm an address, new passwords, invitations and notices.",
    lines: [{ text: "Was it among the spam? Then the lines for SPF, DKIM and DMARC are missing or wrong. ./service.sh setup mail shows them." }], why: "You named this address while you set up the service.",
  }).then(() => undefined, error => error as Failed) : await signIn();
  if (error) return clean(await wrong(where, error, to));
  return { fine: true, text: [to ? `A mail went to ${to}.` : user ? `${host} takes the user and the password on port ${port}.` : `${host} answers on port ${port}.`] };
}
