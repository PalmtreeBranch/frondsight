import { one, pool, ready, sql } from "../lib/core/db.ts";
import { hashPassword, randomToken } from "../lib/core/secret.ts";
import { demo } from "./demo.ts";

const [command, value] = process.argv.slice(2);
const HELP = `Usage:
  migrate            Create or update the tables. The app also does this when it starts.
  demo               Add a site called Demo with six months of made-up data. Running it again replaces that site.
  password <email>   Set a new password for someone who is locked out.`;

try {
  if (command === "migrate") { await ready(); console.log("The database is up to date."); }
  else if (command === "demo") { await ready(); const made = await demo(); console.log(`Added the site "Demo" with ${made.accounts} accounts and ${made.visits} visits.`); }
  else if (command === "password" && value) {
    await ready();
    const password = randomToken(12), email = value.trim().toLowerCase();
    if (!(await one("select 1 from frondsight.members where email = $1", [email]))) throw new Error(`Nobody signs in as ${email}.`);
    await sql("update frondsight.members set password_hash = $2, session_epoch = session_epoch + 1 where email = $1", [email, await hashPassword(password)]);
    console.log(`New password for ${email}: ${password}`);
  } else { console.log(HELP); process.exitCode = command ? 1 : 0; }
} catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
finally { await pool().end().catch(() => {}); }
