import { hosted } from "../core/env.ts";

/** The id of the demo. On a service nobody else can have a site with such a name, because all others get one made of random letters. */
export const DEMO = "demo";
const word = () => (process.env.DEMO ?? "").trim().toLowerCase();
/** What the setting says, or nothing for a word that is neither yes nor no. */
export const demoSays = (): boolean | undefined => (["on", "true", "yes", "1"].includes(word()) ? true : ["", "off", "false", "no", "0", "none"].includes(word()) ? false : undefined);
/** Whether everybody may look at the demo without an account. Only a service has that: on an install of one's own it is a site among the others, made by the command `demo`. */
export const demoOpen = (): boolean => hosted() && demoSays() === true;
/** The workspace `w` of the open demo, for SQL. Nobody is in it, so no plan, no end and nobody to write to. A site of that name that a team has stands among theirs. */
export const DEMO_HOME = `exists (select 1 from frondsight.sites s where s.workspace_id = w.id and s.id = '${DEMO}') and not exists (select 1 from frondsight.workspace_members p where p.workspace_id = w.id)`;
export const isOpenDemo = (siteId: string): boolean => siteId === DEMO && demoOpen();
