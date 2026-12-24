"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { deleteFunnel } from "@/app/actions/site";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { carry } from "@/lib/href.ts";
import type { FunnelDraft } from "@/lib/query/funnels.ts";
import { ConfirmDialog } from "./confirm";
import { LinkButton } from "./link-button";

export function FunnelActions({ siteId, id, name, copy }: { siteId: string; id: string; name: string; copy: FunnelDraft }) {
  const [open, setOpen] = useState(false), router = useRouter(), search = useSearchParams();
  return <><LinkButton variant="secondary" href={carry(`/${siteId}/funnels/${id}/edit`, search)}>Edit funnel</LinkButton>
    <DropdownMenu label="More" items={[{ label: "Make a copy", onSelect: () => router.push(carry(`/${siteId}/funnels/new`, search, { draft: JSON.stringify(copy) })) }, { label: "Delete", destructive: true, separatorBefore: true, onSelect: () => setOpen(true) }]} />
    <ConfirmDialog title={`Delete "${name}"?`} text="The funnel goes. The events it was made of stay." confirm="Delete funnel" action={() => deleteFunnel(siteId, id, search.toString())} open={open} onOpenChange={setOpen} /></>;
}
