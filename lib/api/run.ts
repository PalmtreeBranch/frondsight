import { openKey, type Opened } from "../auth/keys.ts";
import { timed } from "../query/ask.ts";
import { refusal } from "../reports/asked.ts";
import { lockedText, standing } from "../workspace/standing.ts";
import { spent, takeTurn } from "./allowance.ts";
import { json, noKey, open } from "./http.ts";

/**
 * The way in for everything that a program asks and changes: a key, a turn, the work, and what is left on the answer. No cookie is
 * read, so a page of any origin may call. What goes wrong becomes a sentence with a word, whatever it was.
 */
export async function forProgram(request: Request, work: (opened: Opened) => Promise<Response>): Promise<Response> {
  const opened = await openKey(request.headers).catch(refusal);
  if (opened instanceof Response) return open(opened);
  // The token of a connected app is good for the address of the assistants, and nowhere else.
  if (opened?.kind !== "key") return open(noKey(request));
  const { headers, refused } = takeTurn(opened), answer = refused ? json({ error: refused.error, code: refused.code }, 429) : await timed(() => work(opened), took => spent(opened, took)).catch(refusal);
  for (const [name, value] of Object.entries(headers)) answer.headers.set(name, value);
  return open(answer);
}
/** Why the numbers of a workspace cannot be read right now, as an answer. */
export async function lockedOut(workspaceId: string): Promise<Response | null> { const now = await standing(workspaceId); return now.reports ? null : json({ error: lockedText(now), code: "locked" }, 402); }
