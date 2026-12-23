"use server";
import { confirmPassword, setPassword } from "@/lib/auth/password.ts";
import { checkPassword } from "@/lib/auth/rules.ts";
import { requireMember, startSession } from "@/lib/auth/session.ts";
import { run } from "./run.ts";

/** One's own account, whichever workspaces somebody is in. */

export const changePassword = async (form: FormData) => run(async () => {
  const me = await requireMember();
  await confirmPassword(me.id, form.get("current"));
  await startSession((await setPassword(me.id, checkPassword(form.get("next"))))!);
});
