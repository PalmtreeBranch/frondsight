"use server";
import { refresh } from "next/cache";
import { changeApp as giveApp, letIn, readAsk, type Choice } from "@/lib/auth/oauth.ts";
import { rolesWith } from "@/lib/auth/roles.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { sql } from "@/lib/core/db.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { idOf, run } from "./run.ts";

/** Somebody pressed Allow. Everything the page showed is read again, because what a browser sends back proves nothing. */
export const allowApp = async (query: Record<string, string>, choice: Choice) => run(async () => {
  const member = await requireMember(), origin = await requestOrigin(), asked = await readAsk(Object(query), origin, member.id);
  if (!asked.ask) throw new Error(asked.problem);
  return { address: await letIn(asked.ask, origin, member.id, choice) };
});

/** Everybody can end their own connections, and whoever manages the keys of a workspace those to it. */
export const disconnectApp = async (id: string) => run(async () => {
  const member = await requireMember();
  await sql(`delete from frondsight.oauth_grants g where g.id = $1 and (g.member_id = $2
    or exists (select 1 from frondsight.workspace_members p where p.workspace_id = g.workspace_id and p.member_id = $2 and p.role = any($3)))`, [idOf(id), member.id, rolesWith("keys")]);
  refresh();
});

/** Other sites or other rights for a connection of one's own. */
export const changeApp = async (id: string, choice: Pick<Choice, "sites" | "rights">) => run(async () => { const member = await requireMember(); await giveApp(idOf(id), member.id, choice); refresh(); });
