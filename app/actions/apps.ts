"use server";
import { refresh } from "next/cache";
import { letIn, readAsk } from "@/lib/auth/oauth.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { sql } from "@/lib/core/db.ts";
import { siteById } from "@/lib/core/sites.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { run } from "./run.ts";

/** Somebody pressed Allow. Everything the page showed is read again, because what a browser sends back proves nothing. */
export const allowApp = async (query: Record<string, string>, siteId: string | null) => run(async () => {
  const member = await requireMember(), origin = await requestOrigin(), asked = await readAsk(Object(query), origin);
  if (!asked.ask) throw new Error(asked.problem);
  if (siteId !== null && !(await siteById(String(siteId), true))) throw new Error("This site no longer exists. Choose another one.");
  return { address: await letIn(asked.ask, origin, member.id, siteId === null ? null : String(siteId)) };
});

/** Everybody can end their own connections, and an admin those of others. */
export const disconnectApp = async (id: string) => run(async () => {
  const member = await requireMember();
  await sql("delete from frondsight.oauth_grants where id = $1 and (member_id = $2 or $3)", [String(id), member.id, member.role === "admin"]); refresh();
});
