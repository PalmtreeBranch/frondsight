"use client";
import { useId, useState } from "react";
import { useService } from "@/components/app/providers";
import { ui } from "@/components/app/ui";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { SearchField } from "@/components/arc/search-field/search-field";
import { Tooltip } from "@/components/arc/tooltip/tooltip";
import type { Roster } from "@/lib/accounts/roster.ts";
import { hintOf, ROLES, type Role } from "@/lib/auth/roles.ts";
import { several } from "@/lib/format.ts";
import { everywhere, named } from "@/lib/workspace/beyond.ts";
import styles from "./people-place.module.css";

/** A role and the sites it is for, as somebody chooses them. What was ticked stays while "All sites" is chosen, so that trying the other costs nothing. */
export interface Place { role: Role; all: boolean; ticked: string[] }
/** What the server gets of it. Null is every site. */
export const sitesOf = ({ role, all, ticked }: Place): string[] | null => (all || everywhere(role) ? null : ticked);

const MANY = 8;
/** The same choice for an invitation, for somebody who is in, and on an install of one's own. Every role says what it allows. */
export function PlaceFields({ place, onChange, sites }: { place: Place; onChange: (place: Place) => void; sites: Roster["sites"] }) {
  const id = useId(), { hosted } = useService(), [find, setFind] = useState(""), { role, all, ticked } = place, wanted = find.trim().toLowerCase();
  // Of many sites only a few are in view, so those that were ticked when this opened stand first. They stay there, so that nothing moves under the pointer.
  const [before] = useState(ticked), inOrder = sites.length < MANY ? sites : [...sites].sort((a, b) => Number(before.includes(b.id)) - Number(before.includes(a.id))), shown = inOrder.filter(({ name, host }) => name.toLowerCase().includes(wanted) || host?.includes(wanted));
  const way = (group: string, on: boolean, label: string, hint: string, to: Partial<Place>) => <label key={label} className={styles.way}><input type="radio" name={`${id}-${group}`} checked={on} onChange={() => onChange({ ...place, ...to })} /><span><strong>{label}</strong>{hint && <span className={ui.hint}>{hint}</span>}</span></label>;
  return <>
    <fieldset className={styles.choice}><legend>Role</legend><div className={ui.group}>{(Object.keys(ROLES) as Role[]).map(one => way("role", one === role, ROLES[one].label, hintOf(one, hosted), { role: one }))}</div></fieldset>
    <fieldset className={styles.choice}><legend>Sites</legend>{everywhere(role) ? <p className={ui.hint}>An admin sees every site.</p> : !sites.length ? <p className={ui.hint}>There is no site yet. They see each one that is added.</p> : <div className={ui.group}>
      {way("sites", all, "All sites, also new ones", "", { all: true })}{way("sites", !all, "Only these", "", { all: false })}
      {!all && <div className={styles.sites}>
        {sites.length >= MANY && <div className={styles.find}><SearchField label="Find a site" value={find} onValueChange={setFind} onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} /></div>}
        <div className={styles.list} role="group" aria-label="The sites that they see">{shown.map(site => <Checkbox key={site.id} label={site.name} description={site.host ?? undefined} checked={ticked.includes(site.id)} onCheckedChange={on => onChange({ ...place, ticked: on === true ? [...ticked, site.id] : ticked.filter(one => one !== site.id) })} />)}</div>
        {/* One line that stays, because a screen reader often misses one that comes and goes with its words. */}
        {sites.length >= MANY && <p className={ui.hint} role="status">{!shown.length && "No site is called that. "}{ticked.length ? `${several(ticked.length, "site")} ticked` : "None is ticked yet"}</p>}
      </div>}
    </div>}</fieldset>
  </>;
}

const SHOWN = 12;
/** The sites that somebody is in for. From three on it is a number, and their names are one step away. `sites` are names, null for every site. */
export function SiteNames({ sites }: { sites: string[] | null }) {
  if (!sites) return <>All sites</>;
  if (!sites.length) return <>No site left</>;
  if (sites.length < 3) return <>{named(sites)}</>;
  return <Tooltip content={`${sites.slice(0, SHOWN).join(", ")}${sites.length > SHOWN ? ` and ${sites.length - SHOWN} more` : ""}`}><span tabIndex={0} className={styles.more}>{named(sites)}</span></Tooltip>;
}
