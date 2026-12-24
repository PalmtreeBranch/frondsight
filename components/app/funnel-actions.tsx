"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { deleteFunnel, saveFunnel, switchFunnel } from "@/app/actions/site";
import { Button } from "@/components/arc/button/button";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { carry } from "@/lib/href.ts";
import type { FunnelDraft } from "@/lib/query/funnels.ts";
import { useAct } from "./act";
import { ConfirmDialog } from "./confirm";
import { LinkButton } from "./link-button";
import { useToast } from "./providers";

export function FunnelActions({ siteId, id, name, off, copy }: { siteId: string; id: string; name: string; off: boolean; copy: FunnelDraft }) {
  const [open, setOpen] = useState(false), router = useRouter(), search = useSearchParams(), { act } = useAct(), toast = useToast();
  const turn = () => act(() => switchFunnel(siteId, id, off), () => (off ? toast("Switched on") : toast("Switched off", "It keeps its steps and its place. You find it below the others.")), toast);
  return <><LinkButton variant="secondary" href={carry(`/${siteId}/funnels/${id}/edit`, search)}>Edit funnel</LinkButton>
    <DropdownMenu label="More" items={[{ label: "Make a copy", onSelect: () => router.push(carry(`/${siteId}/funnels/new`, search, { draft: JSON.stringify(copy) })) }, { label: off ? "Switch on" : "Switch off", onSelect: turn }, { label: "Delete", destructive: true, separatorBefore: true, onSelect: () => setOpen(true) }]} />
    <ConfirmDialog title={`Delete "${name}"?`} text="The funnel goes. The events it was made of stay." confirm="Delete funnel" action={() => deleteFunnel(siteId, id, search.toString())} open={open} onOpenChange={setOpen} /></>;
}

export function SwitchOn({ siteId, id, name }: { siteId: string; id: string; name?: string }) {
  const { busy, act } = useAct(), toast = useToast();
  return <Button variant="secondary" size="sm" loading={busy} aria-label={name && `Switch on ${name}`} onClick={() => act(() => switchFunnel(siteId, id, true), () => toast("Switched on"), toast)}>Switch on</Button>;
}

/** For a funnel of visitors with a step that only an account can reach. */
export function FollowAccounts({ siteId, id, noun, draft }: { siteId: string; id: string; noun: string; draft: FunnelDraft }) {
  const { busy, act } = useAct(), search = useSearchParams(), toast = useToast();
  return <Button variant="secondary" size="sm" loading={busy} onClick={() => act(() => saveFunnel(siteId, id, { ...draft, entity: "mixed" }, search.toString()), () => {}, toast)}>Follow visitors into the {noun} they create</Button>;
}
