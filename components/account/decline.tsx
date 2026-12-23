"use client";
import type { Result } from "@/app/actions/run";
import { ConfirmButton } from "@/components/app/confirm";

/** Says no to an invitation. */
export const DeclineButton = ({ workspace, size, action }: { workspace: string; size?: "sm" | "md"; action: () => Promise<Result> }) =>
  <ConfirmButton size={size} label={`Decline the invitation to ${workspace}`} title="Decline this invitation?" text={`The invitation to ${workspace} is deleted, together with your address in it, and nobody is told. An admin there can invite you again.`} confirm="Decline" done="Invitation declined" action={action}>Decline</ConfirmButton>;
