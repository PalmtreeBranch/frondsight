/** What a check of the settings found, in sentences for whoever runs the service. */
export interface Found { fine: boolean; text: string[]; /** Settings that turned out to be otherwise than they were typed, as they have to be. */ set?: Record<string, string>; /** The names of the settings that have to be asked for again. */ ask?: string[] }

/** Without a secret that somebody else repeats in an answer, also in the way it is written in an address. */
export function without(secrets: (string | undefined)[], text: string): string {
  const all = secrets.flatMap(secret => (secret && secret.length > 3 ? [secret, encodeURIComponent(secret), Buffer.from(secret).toString("base64")] : []));
  return all.sort((a, b) => b.length - a.length).reduce((clean, secret) => clean.replaceAll(secret, "(left out)"), text);
}
/** What another program said, on one line and not longer than it helps. */
export const quoted = (text: string, most = 300) => { const line = text.replace(/[\p{C}\s]+/gu, " ").trim(); return line.length > most ? `${line.slice(0, most)}...` : line; };
export const list = (parts: string[], word: "and" | "or" = "and") => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} ${word} ${parts.at(-1)}`);
