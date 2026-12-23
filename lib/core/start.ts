import { mailProblem, mailReady } from "../mail.ts";
import { hostedProblems } from "../operator.ts";
import { settingsProblem } from "../places/file.ts";
import { SEVERAL } from "../workspace/workspaces.ts";
import { one, sql } from "./db.ts";
import { hosted, hostedSays, sleeps } from "./env.ts";
import { tryIndexes } from "./indexes.ts";
import { explainDatabaseError } from "./pg-errors.ts";

/** The app does not start over this one. Any other error is the database, and that is asked again. */
export class WrongSettings extends Error {}

/** Nobody guesses what was meant. A typing mistake must never turn many customers into one team. */
function checkHosted() {
  if (hostedSays() === undefined) throw new WrongSettings(`HOSTED is "${process.env.HOSTED}", which is neither on nor off. Write HOSTED=on for a service with many customers, or take the line out for an install of your own.`);
}

/**
 * Whether these settings may run on this database. Every command that uses the database calls it first, and so does the app
 * when it starts. Like any other question, the first one in here also brings the tables up to date.
 */
export async function checkStart(): Promise<void> {
  checkHosted();
  if (!hosted()) {
    if ((await one<{ n: number }>("select count(*) as n from frondsight.workspaces"))!.n > 1) throw new WrongSettings(SEVERAL);
    return;
  }
  // What is not logged is in no backup, so nobody can ever work out a visitor id again once its salt is gone.
  if (await one("select 1 from pg_class where oid = 'frondsight.daily_salts'::regclass and relpersistence <> 'u'")) await sql("alter table frondsight.daily_salts set unlogged");
}

/**
 * What the app does when it starts. Settings that do not fit end the process. The database gets the time it needs: after a
 * restart of the whole server it is often later than the app, and requests ask again by themselves. `work` begins after that.
 * Where the process sleeps between two requests, all that goes on by itself is left to /api/cron (scheduler.ts), and `later` is
 * told when the database did not answer.
 */
export async function startUp(work: () => void, later = () => {}): Promise<void> {
  try {
    checkHosted();
    const places = settingsProblem();
    if (places) console.warn(`[frondsight] ${places}`);
    if (hosted()) {
      for (const problem of hostedProblems()) console.warn(`[frondsight] nobody can sign up yet: ${problem}`);
      if (mailReady() && !sleeps()) void mailProblem().then(problem => { if (problem) console.warn(`[frondsight] the mail server does not answer as it should, so no mail goes out: ${problem}`); });
    }
    for (let told = ""; ; await new Promise(resolve => setTimeout(resolve, 2_000).unref())) {
      try { await checkStart(); break; }
      catch (error) {
        if (error instanceof WrongSettings) throw error;
        const text = explainDatabaseError(error, "DATABASE_URL");
        if (text !== told) console.error("[frondsight] database not ready:", (told = text));
        later();
      }
    }
    console.log("[frondsight] database ready");
    if (sleeps()) return;
    work();
    void tryIndexes();
  } catch (error) { console.error(`[frondsight] ${error instanceof Error ? error.message : error}`); process.exit(1); }
}
