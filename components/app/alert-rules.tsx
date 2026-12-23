"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { deleteRule, toggleRule } from "@/app/actions/alerts";
import { Badge } from "@/components/arc/badge/badge";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { Switch } from "@/components/arc/switch/switch";
import { useAct } from "./act";
import { ConfirmDialog } from "./confirm";
import { LinkButton } from "./link-button";
import { useToast } from "./providers";
import { ui } from "./ui";

interface Named { siteId: string; id: string; name: string }
const Delete = ({ siteId, id, name, open, setOpen, leave }: Named & { open: boolean; setOpen: (open: boolean) => void; leave?: () => void }) =>
  <ConfirmDialog title={`Delete "${name}"?`} text="It stops. What it sent stays in the list for 90 days." confirm="Delete alert" done="Alert deleted" action={async () => { const result = await deleteRule(siteId, id); if (result.ok) leave?.(); return result; }} open={open} onOpenChange={setOpen} />;

/** One alert in the list: what it is about, how it goes, and its switch. */
export function RuleRow({ siteId, id, name, text, enabled, editable, badge, children }: Named & { /** What it is about, unless the name says all of it. */ text?: string; enabled: boolean; editable: boolean; /** Why it cannot send right now, in a word. */ badge?: string; /** How it goes, line by line. */ children?: ReactNode }) {
  const { busy, act } = useAct(), toast = useToast(), router = useRouter(), [open, setOpen] = useState(false), at = `/${siteId}/alerts/${id}`;
  return <div className={ui.item}><div className={ui.itemText}><Link className={ui.rowLink} href={at}>{name}</Link>{text && <span className={ui.hint}>{text}</span>}{children}</div>
    {badge && enabled && <Badge tone="warning">{badge}</Badge>}
    {editable ? <div className={ui.itemActions}>
      <Switch label="On" aria-label={`${name} is on`} checked={enabled} disabled={busy} onCheckedChange={on => act(() => toggleRule(siteId, id, on), undefined, toast)} />
      <DropdownMenu label="Manage" name={`Manage ${name}`} items={[{ label: "Edit", onSelect: () => router.push(`${at}/edit`) }, { label: "Delete", destructive: true, separatorBefore: true, onSelect: () => setOpen(true) }]} />
      <Delete siteId={siteId} id={id} name={name} open={open} setOpen={setOpen} />
    </div> : !enabled && <Badge>Off</Badge>}
  </div>;
}

/** What can be done with an alert on its own page. */
export function RuleActions({ siteId, id, name, enabled }: Named & { enabled: boolean }) {
  const { busy, act } = useAct(), toast = useToast(), router = useRouter(), [open, setOpen] = useState(false);
  return <><Switch label="On" aria-label={`${name} is on`} checked={enabled} disabled={busy} onCheckedChange={on => act(() => toggleRule(siteId, id, on), undefined, toast)} />
    <LinkButton variant="secondary" href={`/${siteId}/alerts/${id}/edit`}>Edit alert</LinkButton>
    <DropdownMenu label="More" name={`More for ${name}`} items={[{ label: "Delete", destructive: true, onSelect: () => setOpen(true) }]} />
    <Delete siteId={siteId} id={id} name={name} open={open} setOpen={setOpen} leave={() => router.push(`/${siteId}/alerts`)} /></>;
}
