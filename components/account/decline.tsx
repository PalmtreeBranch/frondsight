"use client";
import type { Result } from "@/app/actions/run";
import { ConfirmButton } from "@/components/app/confirm";

/** Says no to an invitation. */
export const DeclineButton = ({ workspace, alone, action }: { workspace: string; /** With nothing next to it that makes it look like a button. */ alone?: boolean; action: () => Promise<Result> }) =>
  <ConfirmButton size={alone ? "md" : "sm"} variant={alone ? "secondary" : "ghost"} label={`Decline the invitation to ${workspace}`} title="Decline this invitation?" text={`The invitation to ${workspace} is deleted, together with your address in it, and nobody is told. An admin there can invite you again.`} confirm="Decline" done="Invitation declined" action={action}>Decline</ConfirmButton>;
