import { one, sql, tx } from "../core/db.ts";
import { kept } from "../core/kept.ts";
import { sha256 } from "../core/secret.ts";
import { cleanText, looksPersonal, scrubPath } from "../ingest/privacy.ts";
import { closedFor, note, withAccess, type Connection } from "./connection.ts";
import { askGoogle, isSearchProblem, SearchProblem, type Line, type Question, type SearchWhy } from "./google.ts";

/**
 * What Google said, kept for some hours in `outside_answers`, so that a page that is opened again costs nothing. Google's
 * numbers change once a day. When it does not answer, what it said today still stands there, and the page says from when it is.
 */
const SERVICE = "google_search", FRESH = 6, OLDEST = 24, MOST = 100, LONGEST_TERM = 200;
/** At most so many lines are kept of one answer. What comes after them goes into the row for the rest. */
export const LINES = 1_000;
/** Goes up when the same question is to be answered in another way. */
const VERSION = 1;

/** `late` means that Google does not answer right now, and this is what it said earlier today. */
export interface Said { lines: Line[]; /** When Google said it. */ at: Date; late: boolean }
/** What went wrong comes back like an answer, so that everybody who waited hears the same. */
type Got = { lines: Line[]; at: Date | string; late: boolean } | { lines: null; why: SearchWhy; text: string; link: string | null };
/** What was kept of an answer, at most so many hours old. */
const keptAnswer = (siteId: string, question: string, hours: number) => one<{ answer: Line[]; at: Date }>(
  "select answer, at from frondsight.outside_answers where site_id = $1 and service = $2 and question = $3 and at > now() - $4::int * interval '1 hour'", [siteId, SERVICE, question, hours]);

/**
 * What is left of an answer once nobody is named in it any more. A term with an address or a number of a person is taken out, and
 * so it counts among those that are not shown. Pages are written the way we keep them, so several of Google's become one.
 */
function tidy(lines: Line[], dimensions: Question["dimensions"]): Line[] {
  const term = dimensions.indexOf("query"), page = dimensions.indexOf("page"), rows = new Map<string, Line>();
  if (term < 0 && page < 0) return lines;
  for (const [given, clicks, shown, position] of lines) {
    const keys = [...given];
    if (term >= 0) { keys[term] = cleanText(keys[term], LONGEST_TERM); if (!keys[term] || looksPersonal(keys[term])) continue; }
    if (page >= 0) { const url = URL.parse(keys[page]); if (!url || !/^https?:$/.test(url.protocol)) continue; keys[page] = scrubPath(url.pathname); }
    const name = JSON.stringify(keys), row = rows.get(name);
    if (!row) { rows.set(name, [keys, clicks, shown, position]); continue; }
    const of = (position === null ? 0 : shown) + (row[3] === null ? 0 : row[2]);
    row[3] = of ? ((position ?? 0) * (position === null ? 0 : shown) + (row[3] ?? 0) * (row[3] === null ? 0 : row[2])) / of : null;
    row[1] += clicks; row[2] += shown;
  }
  return [...rows.values()].sort((a, b) => b[1] - a[1] || b[2] - a[2]);
}

async function keep(connection: Connection, question: string, lines: Line[], at: Date) {
  try {
    await tx(async db => {
      // Only under the connection that it came from. Somebody may have ended that one or chosen another property in the meantime.
      const { rowCount } = await db.query(
        `insert into frondsight.outside_answers as a (site_id, service, question, answer, at) select o.site_id, o.service, $3, $4::jsonb, $5 from frondsight.outside o where o.site_id = $1 and o.service = $2 and o.secret_enc = $6 and o.settings ->> 'property' = $7
         on conflict (site_id, service, question) do update set answer = excluded.answer, at = excluded.at`, [connection.site_id, SERVICE, question, JSON.stringify(lines), at, connection.secret_enc, connection.settings.property]);
      if (rowCount) await db.query("delete from frondsight.outside_answers a where a.site_id = $1 and a.service = $2 and a.question in (select b.question from frondsight.outside_answers b where b.site_id = $1 and b.service = $2 order by b.at desc, b.question offset $3)", [connection.site_id, SERVICE, MOST]);
    });
  } catch (error) { if ((error as { code?: string }).code !== "23503") throw error; }
}

/** Whoever leaves stops waiting. The call goes on, because others can be waiting for the same answer, and it is kept for the next one. */
const unless = <T>(work: Promise<T>, signal?: AbortSignal): Promise<T> => (signal ? Promise.race([work, new Promise<never>((_, stop) => {
  if (signal.aborted) stop(signal.reason); else signal.addEventListener("abort", () => stop(signal.reason), { once: true });
})]) : work);

/** The answer to a question about the property of a connection: a kept one of the last hours, or a new one from Google. Throws a `SearchProblem` when there is neither. */
export async function answerTo(connection: Connection, question: Question, signal?: AbortSignal): Promise<Said> {
  const siteId = connection.site_id, siteUrl = connection.settings.property!, closed = closedFor(connection), asked = { ...question, rowLimit: Math.min(question.rowLimit, LINES) }, name = sha256(JSON.stringify([VERSION, siteUrl, asked]));
  const there = await keptAnswer(siteId, name, closed ? OLDEST : FRESH);
  if (there) return { lines: there.answer, at: there.at, late: Date.now() - there.at.getTime() > FRESH * 3_600_000 };
  if (closed) throw closed;
  // Whoever asks for the same while Google is being asked waits for that answer.
  const said = await unless(kept<Got>(siteId, `google search ${name}`, 0, async () => {
    try {
      const lines = tidy(await withAccess(connection, access => askGoogle(access, siteUrl, asked)), question.dimensions), at = new Date();
      await keep(connection, name, lines, at);
      await note(connection, null, at);
      return { lines, at, late: false };
    } catch (error) {
      if (!isSearchProblem(error)) throw error;
      await note(connection, error);
      const old = error.why === "busy" || error.why === "later" || error.why === "full" ? await keptAnswer(siteId, name, OLDEST) : undefined;
      if (!old) return { lines: null, why: error.why, text: error.message, link: error.link };
      return { lines: old.answer, at: old.at, late: true };
    }
  }), signal);
  if (said.lines === null) throw new SearchProblem(said.why, said.text, said.link);
  return { lines: said.lines, at: new Date(said.at), late: said.late };
}

/** Deletes answers that are older than a day, and gives back how many. Nothing that people typed stays longer than that. */
export const dropOldAnswers = async (): Promise<number> => (await sql(`delete from frondsight.outside_answers where at < now() - interval '${OLDEST} hours' returning 1`)).length;
