"use client";
import { usePathname, useRouter } from "next/navigation";
import { leaveWorkspace } from "@/app/actions/people";
import { ConfirmButton } from "@/components/app/confirm";

/** The way out of a workspace, for everybody but its only admin. */
export function LeaveButton({ id, name, keys }: { id: string; name: string; /** How many keys they made there, where that is known. */ keys?: number }) {
  const router = useRouter(), here = usePathname();
  // The page of the workspace is gone for them, so its place is taken by the one that shows where they still are.
  const leave = async () => { const result = await leaveWorkspace(id); if (result.ok) { if (here === "/account") router.refresh(); else router.replace("/account"); } return result; };
  return <ConfirmButton label={`Leave ${name}`} title={`Leave ${name}?`} text={`You can no longer see its sites, and its alerts and summaries stop coming to you. Invitations that you sent for it end, and apps that you connected there stop working. Keys that you made go on working.`} confirm="Leave" done={`You have left ${name}`} action={leave}>Leave</ConfirmButton>;
}
