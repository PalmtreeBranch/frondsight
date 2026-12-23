"use server";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { publicUrl } from "@/lib/core/env.ts";
import { guardedIp } from "@/lib/ingest/client.ts";
import { addressGroup, limits } from "@/lib/ingest/ratelimit.ts";
import { giveProof, SHARE_COOKIE, SHARE_DAYS } from "@/lib/share/links.ts";
import { run, word } from "./run";

/** For whoever has a shared link: takes its password. Anybody can call this, so it says yes or no and nothing else. */
export async function openShared(_: unknown, form: FormData) {
  const head = await headers(), id = word(form.get("id"), 64), result = await run(async () => {
    if (!limits.shareTry.allow(addressGroup(guardedIp(head))) || !limits.shareTries.allow(id)) throw new Error("Too many tries. Wait an hour.");
    const proof = await giveProof(id, String(form.get("password") ?? ""));
    if (!proof) throw new Error("That is not the password.");
    const secure = head.get("x-forwarded-proto")?.split(",")[0].trim() === "https" || publicUrl().startsWith("https://");
    (await cookies()).set(SHARE_COOKIE, proof, { httpOnly: true, sameSite: "lax", secure, path: `/share/${id}`, maxAge: SHARE_DAYS * 86_400 });
  });
  if (result.ok) redirect(`/share/${id}`);
  return result;
}
