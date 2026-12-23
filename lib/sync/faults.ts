/** What can go wrong with a database that a customer runs, and how that is said to them. */
import { outgoingIp, supportEmail } from "../operator.ts";
import { hostText, pooled, type Address } from "./address.ts";

/**
 * Something went wrong on the other side. `code` is one of the words below, or the five characters that Postgres has for every
 * error. What the other side wrote is not in here: anybody can stand behind an address, and write anything into an error.
 */
export class Fault extends Error {
  readonly code: string;
  readonly fault = true;
  constructor(code: string, said = "") { super(said || code); this.code = code; }
}
export const isFault = (error: unknown): error is Fault => (error as { fault?: unknown } | null | undefined)?.fault === true;

/** Whatever the driver or the network throws, without its words. */
export function faultOf(error: unknown): Fault {
  if (isFault(error)) return error;
  const { code = "", message = "" } = (error instanceof Error ? error : {}) as { code?: unknown; message?: string }, text = `${code} ${message}`;
  if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) && !/^E[A-Z]+$/.test(code)) return new Fault(code, knownIn(message));
  if (/channel binding/i.test(message)) return new Fault("unbound");
  if (/ECONNREFUSED/.test(text)) return new Fault("closed");
  if (/^Query read timeout/.test(message)) return new Fault("late");
  if (/ENETUNREACH|EHOSTUNREACH|EADDRNOTAVAIL|ETIMEDOUT|ECONNRESET|EPIPE|time(?:d )?-?out|terminated|not queryable|ERR_STREAM/i.test(text)) return new Fault("silent");
  return new Fault("strange");
}
/** What Postgres and the poolers in front of it are known to say where the code tells nothing. Only our own word for it is passed on, and never a part of the text. */
const KNOWN: [RegExp, string][] = [
  [/pg_hba|allow_?list|not allowed to connect/i, "not from here"], [/no such user|tenant or user not found|tenant\/user .{0,200}not found/i, "unknown user"], [/no such database/i, "unknown database"],
  [/authentication fail/i, "wrong password"], [/too many (?:clients|connections)|connection slots|no more connections|max clients/i, "too many"],
];
/** What the driver throws has our word in it already. */
export const knownIn = (text: string) => KNOWN.find(([words, ours]) => ours === text || words.test(text))?.[1] ?? "";

/** What to do about it. Names the customer's own host, because they gave it, and never the password. */
export function explainFault(error: unknown, { user, password, host, port, database, sslmode }: Address): string {
  const { code, message } = faultOf(error), at = `${hostText(host)}, port ${port}`, ip = outgoingIp(), mail = supportEmail(), us = ip ? `let ${ip} through` : mail ? `write to ${mail} for the one to let through` : "let this service through";
  switch (true) {
    case code === "private": return `${hostText(host)} leads to a private address, which cannot be reached from here. Let the database take connections from outside, and use its public address.`;
    case code === "unknown": return `The host ${host} was not found. Check its name in the address. Symbols in the password have to be encoded, such as %40 for @, %23 for # and %2F for /.`;
    case code === "lookup": return `The host ${host} could not be looked up right now. Try again in a minute.`;
    case code === "closed": return `Nothing answers at ${at}. Check both in the address, and that the database takes connections from outside.`;
    case code === "ipv6": return `${hostText(host)} only has an address for IPv6, and that cannot be reached from here. Use one that works with IPv4, such as the address of your provider's connection pooler.`;
    case code === "silent": return `No answer came from ${at}. Check both in the address, and that the database takes connections from outside. If only some addresses may connect to it, ${us}.`;
    case code === "cut": return "The database broke off the connection. This is tried again. If it happens every time, its own log or the one of its pooler says why.";
    case code === "plain": return "The database does not offer an encrypted connection, and nothing is read without one. Turn on SSL in the database, or use an address of your provider that offers it.";
    case code === "tls": return "No encrypted connection came about. The database has to offer TLS 1.2 or newer.";
    case code === "certificate": return `The certificate of the database could not be confirmed for ${hostText(host)}, and the address asks for that with sslmode=${sslmode}. With sslmode=require the connection is encrypted, and the certificate is not checked.`;
    case code === "bind": return "The address asks for channel_binding=require, and the database does not offer that. Take it out of the address, or write channel_binding=prefer.";
    case code === "unbound": return "The certificate of the database does not work together with channel binding. Add channel_binding=disable to the address.";
    case code === "sign-in": return "The database asks for a way to sign in that does not work from here, such as Kerberos. Let this user sign in with a password (scram-sha-256).";
    case code === "much": return "The database sent more at once than is read here. Leave out columns that hold long texts.";
    case code === "late" || code === "57014": return "The database took too long to answer. An index on the cursor column usually helps.";
    case message === "not from here": return `The database does not let ${user} in from here. Allow it in pg_hba.conf or at your provider${ip ? `, for ${ip}` : ""}.`;
    case message === "unknown user": return "The connection pooler does not know this user. Some want the project after the name, as in frondsight_reader.yourproject. Otherwise use the direct address of the database.";
    case code === "28P01" || code === "28000" || message === "wrong password":
      return `The user name or the password is wrong${pooled({ host, port }) ? ", or the connection pooler does not know this user yet. If both are right, use the direct address of the database." : "."}${/^\[.*\]$/.test(password) ? " The password stands in square brackets, which are usually not part of it." : ""}`;
    case code === "3D000" || message === "unknown database": return `There is no database called ${database}. Check the end of the address.`;
    case code === "53300" || message === "too many": return "The database has no free connections right now. It is worth trying again in a few minutes.";
    case /^57P0[1-5]$/.test(code): return "The database is starting or shutting down. Try again in a minute.";
    case code === "42501": return `${user} is not allowed to read this. Run the SQL from the preview in your database once more.`;
    case /^(42P01|42703|3F000)$/.test(code): return "A table or a column that is read here is no longer there. Open Change what is read and look at the tables again.";
    case code === "40001": return "The database broke off, which a copy does while it catches up with the original. This is tried again.";
    case /^[0-9A-Z]{5}$/.test(code): return `The database answered with the error ${code}. Its own log says more about it.`;
    default: return `What answers at ${at}, does not speak like Postgres. Check the address, above all the port.`;
  }
}
