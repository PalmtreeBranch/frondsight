/**
 * The address of a database, as a customer pastes it. It is taken apart here, and only what is known to be harmless is kept.
 * Nothing that connects ever sees the text. The browser uses this file too, so it needs nothing of the server.
 */
import { READER } from "./mapping.ts";

/** Where a database is: the name of a setting on this server, or an address that a customer gave. */
export type Place = { env: string } | { address: string };

export interface Address {
  user: string; password: string; /** A name, or an IP address without brackets. */ host: string; port: number; database: string;
  /** What the certificate has to show: nothing, that an authority signed it, or also that it was made for this host. The connection is encrypted in any case. */
  sslmode: "require" | "verify-ca" | "verify-full";
  /** Whether the password only counts on this one connection, so that nobody can sit in between with a certificate of their own. */
  binding: "disable" | "prefer" | "require";
  /** Which one is meant when a provider has many behind one host, such as "endpoint=ep-cool-name". */
  options?: string;
}

const LONGEST = 2_000, EXAMPLE = "postgres://user:password@db.example.com:5432/app";
function say(text: string): never { throw new Error(text); }

/** People copy a line of an .env file or a whole command. An address in quotes ends with them, and any other one at the next space. */
const START = /(?:^|[^\w+.-])postgres(?:ql)?:\/\//i, CLOSES: Record<string, string> = { '"': '"', "'": "'", "`": "`", "\u201c": "\u201d", "\u2018": "\u2019", "<": ">" };
/** The way every program reads it, and then the way for a password with symbols that nobody encoded: there the host comes after the last @. */
const READINGS = [/^([^:@/?#]*):([^@/?#]*)@([^@/?#]*)(?:\/([^?#]*))?(?:\?([^#]*))?(?:#.*)?$/, /^([^:@/?#]*):(.*)@([^@/?#]*)(?:\/([^?#@]*))?(?:\?([^#@]*))?$/];
/** Takes %40 for @. A percent sign that stands for nothing is one. */
const decode = (text: string) => text.replace(/(?:%[0-9a-f]{2})+/gi, part => { try { return decodeURIComponent(part); } catch { return part; } });

/** What a provider shows instead of the password, or leaves for the reader to fill in. */
const HIDDEN = /^(?:[*\u2022]{3,}|your[-_ ]?(?:(?:db|database)[-_ ]?)?password|[[<{(].*pass.*[\]>})]|\$\{?\w*pass\w*\}?)$/i;
/** A name that leads somewhere on one computer only, or inside one network. */
const NEAR = /^[^.]*$|\.(?:local|localhost|internal|intranet|lan|home|corp|private|flycast|svc|arpa)$/i;
const FILES = ["sslcert", "sslkey", "sslrootcert", "sslcrl", "sslcrldir", "passfile", "servicefile"], ELSEWHERE = ["host", "hostaddr", "port", "service"];

/** "[2001:db8::1]:5432" becomes a host and a port. The rules of the web write every host in one way, also 0x7f.1 for 127.0.0.1. */
function hostIn(text: string): { host: string; port: number } {
  const [, name = "", digits] = /^(\[[^\]]*\]|[^:[\]]*)(?::(\d{0,5}))?$/.exec(text) ?? [];
  let host = "";
  try { const url = new URL(`http://${name}`); if (url.href === `http://${url.hostname}/`) host = url.hostname.replace(/^\[|\]$|\.$/g, ""); } catch { /* Told below. */ }
  if (!host) say(`The host name in this address is not a valid one. An address looks like ${EXAMPLE}.`);
  if (!host.includes(":") && NEAR.test(host)) say(`${host} is a name that only works on one computer or inside one network. Use the address for connections from outside. Providers call it the public or the external one.`);
  const port = Number(digits || 5432);
  if (port < 1024 || port > 65_535) say(`Port ${port} cannot be used. Postgres usually answers at 5432, and everything from 1024 to 65535 is possible.`);
  return { host, port };
}

/** Takes a pasted address apart and keeps only what is known to be harmless. Throws a sentence that says what to change. */
export function readAddress(text: string): Address {
  const start = START.exec(text.slice(0, 2 * LONGEST));
  if (!start) say(`Paste the address of your database. It starts with postgres:// or postgresql://, as in ${EXAMPLE}. Your provider may call it the connection string.`);
  const rest = text.slice(start.index + start[0].length), closes = CLOSES[start[0][0]], quoted = closes ? rest.indexOf(closes) : -1, end = quoted < 0 ? rest.search(/\s/) : quoted, body = end < 0 ? rest : rest.slice(0, end);
  if (body.length > LONGEST) say(`This is too long for the address of a database. An address looks like ${EXAMPLE}.`);
  const readings = READINGS.flatMap(reading => { const found = reading.exec(body); return found ? [found] : []; });
  // A symbol can cut the password short, and then the rest of it stands where the host should be.
  const [, name = "", secret = "", where = "", path = "", query = ""] = readings.find(found => /[.:]/.test(found[3].replace(/:\d*$/, ""))) ?? readings[0] ?? [];
  const user = decode(name), password = decode(secret), database = decode(path).replace(/\/+$/, "") || user, asked = new URLSearchParams(query);
  if (!user || !password) say(`The address needs a user name and a password, as in ${EXAMPLE}.`);
  if (HIDDEN.test(password)) say("The password in this address is only a placeholder. Put the real one in its place. If nobody knows it any more, your provider can set a new one.");
  if ([user, password, database].some(part => /[\0-\x1f\x7f]/.test(part) || !part.isWellFormed())) say("This address has a character in it that no address can have. Copy it once more.");
  if (where.includes(",")) say("This address names several hosts. Keep one of them.");
  if (!where || /^%(?:2f|5c)/i.test(where)) say(`This address has no host name, so it only works on the computer that the database runs on. It has to look like ${EXAMPLE}.`);
  const system = asked.get("sslrootcert") === "system";
  for (const key of FILES) if (asked.has(key) && !(key === "sslrootcert" && system)) say(`This address names a file on a computer (${key}), and it is not here. Take that part out. The connection is encrypted without it.`);
  for (const key of ELSEWHERE) if (asked.has(key)) say(`This address says once more after the question mark where the database is (${key}). Take that part out, and write host and port in front of it, as in ${EXAMPLE}.`);
  const mode = asked.get("sslmode"), binding = asked.get("channel_binding"), options = /(?:^|\s)((?:endpoint|project|reference)=[\w-]{1,100})(?:\s|$)/.exec(asked.get("options") ?? "")?.[1];
  return {
    user, password, ...hostIn(where), database, sslmode: system || mode === "verify-full" ? "verify-full" : mode === "verify-ca" ? mode : "require",
    binding: binding === "require" || binding === "disable" ? binding : "prefer", ...(options ? { options } : {}),
  };
}

/** IPv6 stands in brackets, so that its colons are not taken for the port. */
export const hostText = (host: string) => (host.includes(":") ? `[${host}]` : host);
/** The address as text, written in one way. This is what is stored, encrypted. */
export function writeAddress({ user, password, host, port, database, sslmode, binding, options }: Address): string {
  const query = new URLSearchParams({ sslmode, channel_binding: binding, ...(options ? { options } : {}) });
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${hostText(host)}:${port}/${encodeURIComponent(database)}?${query}`;
}
/** User, host, port and name of the database, for a page. Never the password. */
export const describeAddress = ({ user, host, port, database }: Address): string => `${user}@${hostText(host)}:${port}/${database}`;

/** Whether an address goes through a connection pooler. Hosted ones have it in their host name, and the rest usually use one of these ports. */
export const pooled = ({ host, port }: Pick<Address, "host" | "port">) => host.includes("pooler") || port === 6543 || port === 6432;
/** What comes after the user name where many customers share one pooler, as in "postgres.abcd". */
export const tenantOf = (address: Address): string => { const dot = pooled(address) ? address.user.indexOf(".") : -1; return dot > 0 ? address.user.slice(dot) : ""; };
/** The same database for the user that the SQL makes, who can only read. For the form, once that SQL has run. */
export function asReader(text: string, password: string): string { const address = readAddress(text); return writeAddress({ ...address, user: READER + tenantOf(address), password }); }
