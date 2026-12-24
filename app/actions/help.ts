"use server";
import { requireMember } from "@/lib/auth/session.ts";
import { sawNews as saw } from "@/lib/docs/seen.ts";
import { run } from "./run.ts";

/** Somebody has opened what is new. The menu takes its mark away by itself, so no page is loaded again. */
export const sawNews = async () => run(async () => saw((await requireMember()).id));
