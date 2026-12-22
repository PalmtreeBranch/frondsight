"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { deleteFunnel } from "@/app/actions/site";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import type { FunnelDraft } from "@/lib/query/funnels.ts";
import { ConfirmDialog } from "./confirm";
import { LinkButton } from "./link-button";

export function FunnelActions({ siteId, id, name, copy }: { siteId: string; id: string; name: string; copy: FunnelDraft }) {
  const [open, setOpen] = useState(false), router = useRouter();
  return <><LinkButton variant="secondary" href={`/${siteId}/funnels/${id}/edit`}>Edit funnel</LinkButton>
    <DropdownMenu label="More" items={[{ label: "Make a copy", onSelect: () => router.push(`/${siteId}/funnels/new?draft=${encodeURIComponent(JSON.stringify(copy))}`) }, { label: "Delete", destructive: true, separatorBefore: true, onSelect: () => setOpen(true) }]} />
    <ConfirmDialog title={`Delete "${name}"?`} text="The funnel goes. The events it was made of stay." confirm="Delete funnel" action={() => deleteFunnel(siteId, id)} open={open} onOpenChange={setOpen} /></>;
}
