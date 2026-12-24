import { googleProblem, GoogleProblem, googleReady, googleReturn } from "../auth/google.ts";
import { publicUrl } from "../core/env.ts";
import { quoted, without, type Found } from "./found.ts";

/** Whether Google knows the client for signing in. Nobody has to sign in for it, so what only a person can find out is said. */
export async function tryGoogle(): Promise<Found> {
  const id = process.env.GOOGLE_CLIENT_ID?.trim() ?? "", secret = process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "", no = (...text: string[]): Found => ({ fine: false, text: text.map(line => without([secret], line)) });
  if (!id && !secret) return { fine: true, text: ["There is no client at Google. So nobody signs in with a Google account, and no page offers it."] };
  if (!id || !secret) return no(`Google needs both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, and ${id ? "the secret" : "the id"} is missing. Until then no page offers it.`);
  if (!googleReady()) return no("Nobody can come back from Google as long as this FrondSight does not know its own address.");
  if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id)) return no(`A client ID of Google ends with .apps.googleusercontent.com. This one is "${quoted(id, 100)}".`);
  if (id === process.env.GOOGLE_SEARCH_CLIENT_ID?.trim()) return no("This is the client for Search Console. Take one from a project of its own, so that a review of the one at Google never closes the door of the other.");
  try {
    const problem = await googleProblem();
    if (problem) return no(/client/.test(problem) ? `Google does not know this ID with this secret (${quoted(problem, 60)}). Google shows a secret only once, when it is made. If it is lost, add a second one there.` : `Google answered something that is not expected here (${quoted(problem, 60)}). Try again in a few minutes.`);
  } catch (error) { if (error instanceof GoogleProblem) return no("Google does not answer. Does this server reach the internet?"); throw error; }
  return { fine: true, text: [`Google knows the client. Whether it lets people come back here shows only when somebody signs in. So open ${publicUrl()}/login and press "Continue with Google". If Google says redirect_uri_mismatch there, this address is missing at the client, or it is a few minutes old: ${googleReturn()}`] };
}
