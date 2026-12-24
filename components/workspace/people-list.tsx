"use client";
import { useState } from "react";
import { LeaveButton } from "@/components/account/leave";
import { useService } from "@/components/app/providers";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { Tooltip } from "@/components/arc/tooltip/tooltip";
import type { Parting } from "@/lib/accounts/people.ts";
import type { Listed, Roster } from "@/lib/accounts/roster.ts";
import { ROLES } from "@/lib/auth/roles.ts";
import { several } from "@/lib/format.ts";
import { everywhere } from "@/lib/workspace/beyond.ts";
import { ChangeDialog, OwnerDialog, RemoveDialog, type Over } from "./people-dialogs";
import { SiteNames } from "./people-place";
import styles from "./people-place.module.css";

/** Everybody in a workspace, and on an install of one's own everybody. Without `editable` it only says who is here. */
export function PeopleList({ workspace, me, roster, editable, parting, onPassword }: { workspace: { id: string; name: string }; me: string; roster: Roster; editable: boolean; /** What goes with oneself. Only a service has people who leave. */ parting?: Parting; /** Gives somebody a new password, where that is not done by mail. */ onPassword?: (person: Listed) => void }) {
  const { hosted } = useService(), [asking, setAsking] = useState<{ what: "change" | "owner" | "remove"; person: Listed; at: number }>(), [open, setOpen] = useState(false), [over, setOver] = useState<Over>();
  // A new key for each question, so that nothing of the one before is still ticked.
  const ask = (what: "change" | "owner" | "remove", person: Listed) => { setAsking({ what, person, at: Date.now() }); setOver(undefined); setOpen(true); };
  const { people } = roster, mine = people.find(person => person.id === me), alone = people.filter(person => everywhere(person.role)).length < 2, names = (ids: string[] | null) => ids && roster.sites.filter(site => ids.includes(site.id)).map(({ name }) => name);
  const question = asking && { workspace, person: asking.person, roster, open, onOpenChange: setOpen, over: setOver };
  return <div className={ui.stack}>
    <div className={ui.group}>{people.map(person => <div key={person.id} className={ui.item}>
      <div className={ui.itemText}><div className={styles.who}><strong>{person.email}</strong>{(person.owner || person.id === me) && <span>{person.id === me && <Badge size="sm">You</Badge>}{person.owner && <Tooltip content="Nobody can remove the owner or change their role."><span tabIndex={0}><Badge size="sm">Owner</Badge></span></Tooltip>}</span>}</div>
        <span className={ui.hint}>{ROLES[person.role].label}. <SiteNames sites={names(person.sites)} />. Here since {person.since}.{editable && person.id === me && (alone ? hosted && " To leave, make somebody else an admin first." : !person.owner && " Another admin has to change your role.")}</span></div>
      {editable && person.id !== me && !person.owner && <DropdownMenu label="Manage" name={`Manage ${person.email}`} items={[
        { label: "Change", onSelect: () => ask("change", person) },
        ...(mine?.owner && everywhere(person.role) ? [{ label: "Make owner", onSelect: () => ask("owner", person) }] : []),
        ...(onPassword ? [{ label: "Give a new password", onSelect: () => onPassword(person) }] : []),
        { label: "Remove", destructive: true, separatorBefore: true, onSelect: () => ask("remove", person) },
      ]} />}
      {person.id === me && parting && !alone && <LeaveButton {...workspace} parting={parting} />}
    </div>)}</div>
    {over && over.withdrawn.length > 0 && <Alert tone="info" title={over.withdrawn.length === 1 ? "An invitation that they sent has ended" : `${several(over.withdrawn.length, "invitation")} that they sent have ended`}>{over.withdrawn.join(", ")}. Invite them again if they should still come.</Alert>}
    {over && over.ended.length > 0 && <Alert tone="info" title="Something else of theirs has ended">{over.ended.join(", ")}. It was made while the list stood open.</Alert>}
    {question && (asking.what === "change" ? <ChangeDialog key={asking.at} {...question} /> : asking.what === "remove" ? <RemoveDialog key={asking.at} {...question} /> : <OwnerDialog key={asking.at} {...question} />)}
  </div>;
}
