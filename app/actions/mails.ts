"use server";
import { refresh } from "next/cache";
import { wantMail } from "@/lib/alerts/mine.ts";
import { endMorning, morningNow, saveMorning } from "@/lib/alerts/morning.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { run } from "./run.ts";

/** What we send to whoever is signed in. It is theirs alone, so it asks for no right at a site but to see it. */

export const wantThisMail = async (siteId: string, kind: string, wanted: boolean) => run(async () => { const me = await requireMember(); await wantMail(me, siteId, kind, wanted === true); refresh(); });
export const saveMyMorning = async (form: FormData) => run(async () => { const me = await requireMember(); await saveMorning(me.id, { hour: form.get("hour"), timezone: form.get("timezone"), sites: form.getAll("site"), way: form.get("way") }); refresh(); });
export const endMyMorning = async () => run(async () => { const me = await requireMember(); await endMorning(me.id); refresh(); });
export const sendMyMorning = async () => run(async () => { const me = await requireMember(); await morningNow(me.id); });
