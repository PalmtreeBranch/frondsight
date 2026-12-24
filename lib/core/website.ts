import { isIP } from "node:net";
import { domainToASCII, domainToUnicode } from "node:url";

export { NO_WEBSITE } from "./typed.ts";
/**
 * The host of a website, however somebody writes it down: with https:// before it, with a page behind it, with capitals, with
 * letters such as ü. Undefined when it is none, such as a piece of script, an IP address or "localhost".
 */
export function websiteOf(typed: unknown): string | undefined {
  const text = String(typed ?? "").slice(0, 2_000).trim().toLowerCase().replace(/^[a-z][a-z\d+.-]*:\/\//, "").replace(/[/?#][^]*$/, "").replace(/:\d*$/, "").replace(/\.$/, "");
  const host = domainToASCII(text).replace(/^www\.(?=.*\.)/, "");
  return host.length <= 253 && !isIP(host) && /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+(?:[a-z]{2,63}|xn--[a-z\d-]{1,59})$/.test(host) ? host : undefined;
}
/** The same as people write it, with ü and å in it. */
export const readable = (host: string): string => domainToUnicode(host) || host;
