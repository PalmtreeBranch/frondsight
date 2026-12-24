import { setPassword } from "../lib/auth/password.ts";
import { one, pool } from "../lib/core/db.ts";
import { hosted } from "../lib/core/env.ts";
import { makeIndexes } from "../lib/core/indexes.ts";
import { randomToken } from "../lib/core/secret.ts";
import { checkStart } from "../lib/core/start.ts";
import { demo } from "./demo.ts";

const [command, value] = process.argv.slice(2);
const HELP = `Usage:
  migrate            Create or update the tables. The app also does this when it starts.
  demo               Add a site called Demo with six months of made-up data. Running it again replaces that site.
  password <email>   Set a new password for someone who is locked out.`;
/** A service has this one too, with the id of a workspace, and names it among its own. */
const OWN = "  owner <email>      Hand this install over to somebody, when its owner is gone.";

/** Loaded only when it is needed, so nothing in there can keep the commands above from working. */
const operator = () => import("./operator.ts");

try {
  if (command === "migrate") {
    await checkStart();
    // The app makes them too when it starts, so without one the update goes on.
    await makeIndexes().catch(error => console.warn("An index could not be made. The app tries again when it starts:", error instanceof Error ? error.message : error));
    console.log("The database is up to date.");
  }
  else if (command === "demo") { await checkStart(); const made = await demo(); console.log(`Added the site "Demo" with ${made.accounts} accounts and ${made.visits} visits.`); }
  else if (command === "password" && value) {
    await checkStart();
    const password = randomToken(12), email = value.trim().toLowerCase(), member = await one<{ id: string }>("select id from frondsight.members where email = $1", [email]);
    if (!member) throw new Error(`Nobody signs in as ${email}.`);
    await setPassword(member.id, password);
    console.log(`New password for ${email}: ${password}`);
  } else if (!command || !(await (await operator()).operate(process.argv.slice(2)))) { console.log(hosted() ? `${HELP}\n\n${(await operator()).HELP}` : `${HELP}\n${OWN}`); process.exitCode = command ? 1 : 0; }
} catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
finally { await Promise.resolve().then(() => pool().end()).catch(() => {}); }
