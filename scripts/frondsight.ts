import { setPassword } from "../lib/auth/password.ts";
import { one, pool } from "../lib/core/db.ts";
import { randomToken } from "../lib/core/secret.ts";
import { checkStart } from "../lib/core/start.ts";
import { demo } from "./demo.ts";

const [command, value] = process.argv.slice(2);
const HELP = `Usage:
  migrate            Create or update the tables. The app also does this when it starts.
  demo               Add a site called Demo with six months of made-up data. Running it again replaces that site.
  password <email>   Set a new password for someone who is locked out.`;

try {
  if (command === "migrate") { await checkStart(); console.log("The database is up to date."); }
  else if (command === "demo") { await checkStart(); const made = await demo(); console.log(`Added the site "Demo" with ${made.accounts} accounts and ${made.visits} visits.`); }
  else if (command === "password" && value) {
    await checkStart();
    const password = randomToken(12), email = value.trim().toLowerCase(), member = await one<{ id: string }>("select id from frondsight.members where email = $1", [email]);
    if (!member) throw new Error(`Nobody signs in as ${email}.`);
    await setPassword(member.id, password);
    console.log(`New password for ${email}: ${password}`);
  } else { console.log(HELP); process.exitCode = command ? 1 : 0; }
} catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
finally { await pool().end().catch(() => {}); }
