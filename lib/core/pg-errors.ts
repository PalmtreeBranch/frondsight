/** Whether an address goes through a connection pooler. Hosted ones have it in their host name, and the rest usually use one of these ports. */
const pooled = (where: string) => { try { const { hostname, port } = new URL(process.env[where] ?? ""); return /pooler/.test(hostname) || port === "6543" || port === "6432"; } catch { return false; } };

/**
 * Database errors in words that say what to do. The address is never repeated, because it holds a password and a host name.
 * `where` names the setting to change, such as DATABASE_URL.
 */
export function explainDatabaseError(error: unknown, where: string): string {
  const { message = "", code = "" } = (error instanceof Error ? error : { message: String(error) }) as Error & { code?: string };
  const text = `${code} ${message}`;
  if (/ENOTFOUND|EAI_AGAIN/.test(text)) return `The database host was not found. Check the host name in ${where}. Symbols in the password have to be encoded, such as %40 for @, %23 for # and %2F for /.`;
  if (/ECONNREFUSED/.test(text)) return `Nothing answers at the address in ${where}. Inside Docker, localhost is the container itself: use the name of the database service, or host.docker.internal for a database on the same machine.`;
  if (/ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH|timeout expired|connection timeout|Connection terminated/i.test(text)) return `The database did not answer in time. Check the address in ${where}, and that a firewall lets this server through.`;
  if (/tenant or user not found|no such user/i.test(text)) return `The connection pooler in ${where} does not know this user. Some want the project after the name, as in frondsight_reader.yourproject. Otherwise use the direct address of the database.`;
  if (/28P01|28000|password authentication failed|SASL|no password supplied/i.test(text) && !/no pg_hba/.test(text)) return `The user name or password in ${where} is wrong${pooled(where) ? ", or the connection pooler does not know this user yet. If both are right, use the direct address of the database." : "."}`;
  if (/3D000/.test(text)) return `The database named in ${where} does not exist.`;
  if (/ALTNAME|does not match certificate/i.test(text)) return `The database's certificate belongs to another host name than the one in ${where}. Use the name your provider gives you, not an IP address.`;
  if (/ENOENT.*\.(?:crt|pem|cer|ca)/i.test(text)) return `The certificate file named in ${where} was not found on the server.`;
  if (/self.signed|unable to (get|verify)|SELF_SIGNED|CERT_|certificate/i.test(text)) return `The database's certificate is not signed by an authority this server knows. Download the certificate from your provider and add ?sslrootcert=/path/to/it to ${where}, or add ?sslmode=no-verify to encrypt without checking it.`;
  if (/does not support SSL/i.test(text)) return `The database does not use encryption. Remove sslmode from ${where}, and only do that on a private network.`;
  if (/no pg_hba|SSL connection is required|SSL\/TLS required|no encryption|require.*ssl/i.test(text)) return `The database asks for an encrypted connection. Add ?sslmode=require to ${where}.`;
  if (/53300|too many (clients|connections)|remaining connection slots/i.test(text)) return "The database has no free connections right now.";
  if (/57014|statement timeout|Query read timeout/i.test(text)) return "A query took too long. An index on the cursor column usually helps.";
  return message.replace(/postgres(ql)?:\/\/\S+/g, "the database address").slice(0, 400) || "The connection failed.";
}
