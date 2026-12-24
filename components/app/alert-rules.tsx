"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { deleteRule, toggleRule } from "@/app/actions/alerts";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { carry } from "@/lib/href.ts";
import { ConfirmDialog } from "./confirm";
import { LinkButton } from "./link-button";
import { SavedSwitch } from "./saved-switch";
import { ui } from "./ui";
import { useQuery } from "./use-query.ts";

interface Named { siteId: string; id: string; name: string }
const Delete = ({ siteId, id, name, open, setOpen, leave }: Named & { open: boolean; setOpen: (open: boolean) => void; leave?: () => void }) =>
  <ConfirmDialog title={`Delete "${name}"?`} text="It stops. What it sent stays in the list for 90 days." confirm="Delete alert" done="Alert deleted" action={async () => { const result = await deleteRule(siteId, id); if (result.ok) leave?.(); return result; }} open={open} onOpenChange={setOpen} />;

/** One alert in the list: what it is about, how it goes, and its switch. */
export function RuleRow({ siteId, id, name, text, enabled, editable, badge, children }: Named & { /** What it is about, unless the name says all of it. */ text?: string; enabled: boolean; editable: boolean; /** Why it cannot send right now, in a word. */ badge?: string; /** How it goes, line by line. */ children?: ReactNode }) {
  const router = useRouter(), { search } = useQuery(), [open, setOpen] = useState(false), [problem, setProblem] = useState<string>(), path = `/${siteId}/alerts/${id}`;
  return <div className={ui.item}><div className={ui.itemText}><Link className={ui.rowLink} href={carry(path, search)}>{name}</Link>{text && <span className={ui.hint}>{text}</span>}{children}{problem && <Alert tone="danger" title={problem} />}</div>
    {badge && enabled && <Badge tone="warning">{badge}</Badge>}
    {editable ? <div className={ui.itemActions}>
      <SavedSwitch name={name} on={enabled} save={on => toggleRule(siteId, id, on)} failed={setProblem} />
      <DropdownMenu label="Manage" name={`Manage ${name}`} items={[{ label: "Edit", onSelect: () => router.push(carry(`${path}/edit`, search)) }, { label: "Delete", destructive: true, separatorBefore: true, onSelect: () => setOpen(true) }]} />
      <Delete siteId={siteId} id={id} name={name} open={open} setOpen={setOpen} />
    </div> : !enabled && <Badge>Off</Badge>}
  </div>;
}

/** What can be done with an alert on its own page. */
export function RuleActions({ siteId, id, name, enabled }: Named & { enabled: boolean }) {
  const router = useRouter(), { search } = useQuery(), [open, setOpen] = useState(false), [problem, setProblem] = useState<string>();
  return <><SavedSwitch name={name} on={enabled} save={on => toggleRule(siteId, id, on)} failed={setProblem} />
    <LinkButton variant="secondary" href={carry(`/${siteId}/alerts/${id}/edit`, search)}>Edit alert</LinkButton>
    <DropdownMenu label="More" name={`More for ${name}`} items={[{ label: "Delete", destructive: true, onSelect: () => setOpen(true) }]} />
    <Delete siteId={siteId} id={id} name={name} open={open} setOpen={setOpen} leave={() => router.push(carry(`/${siteId}/alerts`, search))} />
    {problem && <Alert tone="danger" title={problem} />}</>;
}
