import { callerOf, json, readBody } from "../api/http.ts";
import { sql } from "../core/db.ts";
import { Gate, isBusy } from "../core/gate.ts";
import { standardId, standardKey, signedBy } from "../core/signature.ts";
import { decrypt } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";
import { Limiter, limitKey, limits } from "../ingest/ratelimit.ts";
import { refusal } from "../usage/meter.ts";
import { linkOf } from "./links.ts";
import { heardFrom, holdsSecret, openSource, readKey, type SourceRow } from "./sources.ts";
import { withNumber } from "./sources/bluesky.ts";
import { fromGitHub, fromGitLab, type Told, type Wanted } from "./sources/code.ts";
import { bodyOf, fromMessage } from "./sources/received.ts";
import { text } from "./sources/shape.ts";
import { saveFound } from "./store.ts";
import { line } from "./texts.ts";
import type { Found } from "./types.ts";

/**
 * Messages that others send by themselves: GitHub, GitLab, and everything that can call an address. The order is the same as for
 * Stripe: the size, the signature, what a site may send, and only then a place in the line with the database behind it.
 *
 * Whatever cannot be read is taken and gives no note. GitLab gives up on an address after four refusals in a row and others after
 * fifty, so a refusal is only for whoever has the wrong secret.
 */
const SIZE = { github: 8_000_000, gitlab: 8_000_000, posts: 1_000_000 };
/** Names of accounts that a message leads to have to be asked for at Bluesky. Whoever sent it waits for ten seconds at most, some for five. */
const NAMED = 10, PATIENCE = 4_000;
/** Larger than this is only a push of many hundred commits. */
const LARGE = 1_000_000;
const holder = globalThis as unknown as { __frondsightNoteHooks?: Limiter; __frondsightLargeNotes?: Gate };
/** Three of those are read at the same moment, and one for a workspace. The others wait before anything of theirs is taken in, so nobody fills the memory with them. */
const inTurn = <T>(site: Site, work: () => Promise<T>) => (holder.__frondsightLargeNotes ??= new Gate({ each: 1, all: 3, line: 5, lineAll: 30, patience: 5_000 })).run(limitKey(site), work);
/** For a site, or for a workspace when hosted. GitHub sends one message for each push. */
const few = (site: Site) => (holder.__frondsightNoteHooks ??= new Limiter(120, 300)).allow(limitKey(site));

const STRANGER = { github: "The signature does not match. Copy the secret from FrondSight again.", gitlab: "The signature does not match, or the message is older than five minutes. Copy the signing token from GitLab again.", posts: "This key is not known. Copy the address from FrondSight again." };
/** Whether whoever sent this knows the secret. `sent` is when it left, if the message is signed together with its time. */
function isSigned(row: SourceRow, headers: Headers, body: string, key: string | undefined): { sent: Date | null } | null {
  if (row.kind === "posts") return key && holdsSecret(row, key) ? { sent: null } : null;
  const secret = decrypt(row.secret_enc);
  if (!secret) return null;
  // Gitea and Forgejo speak like GitHub, and some of their versions have a header of their own.
  if (row.kind === "github") return signedBy([secret], body, [headers.get("x-hub-signature-256")?.replace(/^sha256=/, ""), headers.get("x-forgejo-signature"), headers.get("x-gitea-signature")]) ? { sent: null } : null;
  if (row.settings.plain) return holdsSecret(row, headers.get("x-gitlab-token") ?? "") ? { sent: null } : null;
  return standardId(headers, body, [standardKey(secret)]) ? { sent: new Date(Number(headers.get("webhook-timestamp")) * 1_000) } : null;
}

/** What a message says, and the name of the project behind it. */
function read(row: SourceRow, zone: string, headers: Headers, raw: string, sent: Date | null): Told {
  const body = bodyOf(raw, headers.get("content-type")), now = new Date(), wanted = row.settings as Wanted;
  if (row.kind === "posts") return { name: "", found: fromMessage(body, zone) };
  if (row.kind === "gitlab") return fromGitLab(body, wanted, sent, now);
  const event = headers.get("x-github-event") ?? headers.get("x-forgejo-event") ?? headers.get("x-gitea-event") ?? "";
  return event === "ping" ? { name: line(text(body, "repository", "full_name") || text(body, "organization", "login"), 200), found: [] } : fromGitHub(event, body, wanted, now);
}

/** Links that hold a name get the number in its place. What nobody can see any more is left out, and `silent` says that Bluesky gave no answer. */
async function numbered(found: Found[]): Promise<{ found: Found[]; silent: boolean }> {
  if (!found.some(({ link }) => link && linkOf(link)?.named)) return { found, silent: false };
  let silent = false;
  const end = AbortSignal.timeout(PATIENCE), late = new Promise<null>(resolve => end.addEventListener("abort", () => { silent = true; resolve(null); }, { once: true }));
  let asked = 0;
  const all = await Promise.all(found.map(async one => {
    const named = one.link ? linkOf(one.link)?.named : undefined;
    if (!named) return one;
    if (asked++ >= NAMED) return null;
    const link = await Promise.race([withNumber(named).catch(() => { silent = true; return null; }), late]);
    return link ? { ...one, link } : null;
  }));
  return { found: all.filter(one => one !== null), silent };
}

/** Somebody who has the address and not the secret. Whoever set it up sees that something is wrong, once a minute at most. */
const noted = (row: SourceRow) => sql("update frondsight.note_sources set asked_at = now(), error = $2 where id = $1 and (asked_at is null or error is distinct from $2 or asked_at < now() - interval '1 minute')", [row.id, STRANGER[row.kind as keyof typeof STRANGER]]);

/**
 * Answers a message to one of the addresses. `id` is the last part of the address: the id of the source for GitHub and GitLab,
 * and the whole key for the others, which may send it in a header instead. `through` is where the route puts the work in line.
 */
export async function answerHook(kind: "github" | "gitlab" | "posts", id: string, request: Request, { through = (_site, work) => work() }: { through?: (site: Site, work: () => Promise<Response>) => Promise<Response> } = {}): Promise<Response> {
  const refused = () => (limits.badKey.allow(callerOf(request)) ? json({ error: STRANGER[kind] }, 401) : json({ error: "Too many tries with a wrong secret." }, 429, { "retry-after": "60" }));
  const given = kind === "posts" ? readKey(id || (request.headers.get("authorization") ?? "").replace(/^Bearer +/i, "").trim()) : { id, secret: undefined }, open = given && await openSource(given.id, kind);
  if (!open) return refused();
  const { site, row } = open;
  /** Everything for which the whole text has to be there. What comes out of it is small. */
  const take = async (): Promise<Response | Told> => {
    const raw = await readBody(request, SIZE[kind]);
    if (raw === null) return json({ error: `This message is larger than ${SIZE[kind] / 1_000_000} MB, so nothing of it was read.` }, 413);
    const signed = isSigned(row, request.headers, raw, given.secret);
    if (!signed) { const answer = refused(); if (answer.status === 401) await noted(row); return answer; }
    if (!row.enabled) return json({ notes: 0, skipped: "This source is switched off in FrondSight." });
    // How full the month is counts events, and a note is none.
    const no = await refusal(site, "key");
    if (no && no.reason !== "full") return json({ notes: 0, skipped: no.text });
    return few(site) ? read(row, site.timezone, request.headers, raw, signed.sent) : json({ notes: 0, skipped: "More messages came in than one site can send." });
  };
  // Whoever does not say how long a message is could send any length.
  const isLarge = SIZE[kind] > LARGE && Number(request.headers.get("content-length") ?? Infinity) > LARGE;
  const told = await (isLarge ? inTurn(site, take) : take()).catch(error => { if (isBusy(error)) return json({ error: error.message }, 503, { "retry-after": "60" }); throw error; });
  if (told instanceof Response) return told;
  // One address can serve every project of an organization. Then the first of them, or the test after a change, gives it its name.
  const { found, silent } = await numbered(told.found), name = row.settings.name && request.headers.get("x-github-event") !== "ping" ? undefined : told.name;
  return through(site, async () => {
    const { added, left } = found.length ? await saveFound(site, row, found) : { added: 0, left: 0 };
    await heardFrom(row.id, { name });
    if (silent) return json({ notes: added, error: "Bluesky did not answer, so a link to it could not be checked. Send it again later." }, 503, { "retry-after": "300" });
    return json({ notes: added, ...(left ? { skipped: `${left} more would have been too many for one day.` } : {}) });
  });
}
