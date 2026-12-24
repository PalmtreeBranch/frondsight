"use client";
import { useId, useState, type ReactNode } from "react";
import { ui } from "@/components/app/ui";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { SearchField } from "@/components/arc/search-field/search-field";
import { RIGHTS, withOthers, type Right } from "@/lib/auth/roles.ts";
import { several } from "@/lib/format.ts";
import styles from "../workspace/people-place.module.css";

/** Rights and sites to tick, for a key and for a connected app. */
export interface SiteChoice { id: string; name: string; host: string | null }

export const Choice = ({ title, children }: { title: string; children: ReactNode }) => <fieldset className={styles.choice}><legend>{title}</legend>{children}</fieldset>;
/** One of several, each with a sentence. What belongs to the chosen one stands below it. */
export function Ways<T extends string>({ value, onChange, options }: { value: T; onChange: (value: T) => void; options: { value: T; label: string; hint?: ReactNode; below?: ReactNode }[] }) {
  const id = useId();
  return <div className={ui.group}>{options.map(option => <div key={option.value} className={styles.option}>
    <label className={styles.way}><input type="radio" name={id} checked={option.value === value} onChange={() => onChange(option.value)} /><span><strong>{option.label}</strong>{option.hint && <span className={ui.hint}>{option.hint}</span>}</span></label>
    {option.value === value && option.below}
  </div>)}</div>;
}

const MANY = 8;
export function SiteTicks({ sites, ticked, onChange }: { sites: SiteChoice[]; ticked: string[]; onChange: (ticked: string[]) => void }) {
  const [find, setFind] = useState(""), wanted = find.trim().toLowerCase(), many = sites.length >= MANY;
  // Those that were ticked when this opened stand first and stay there, so that nothing moves under the pointer.
  const [before] = useState(ticked), order = many ? [...sites].sort((a, b) => Number(before.includes(b.id)) - Number(before.includes(a.id))) : sites, shown = order.filter(({ name, host }) => name.toLowerCase().includes(wanted) || host?.includes(wanted));
  return <div className={styles.sites}>
    {many && <div className={styles.find}><SearchField label="Find a site" value={find} onValueChange={setFind} onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} /></div>}
    <div className={styles.list} role="group" aria-label="The sites that it opens">{shown.map(site => <Checkbox key={site.id} label={site.name} description={site.host ?? undefined} checked={ticked.includes(site.id)} onCheckedChange={on => onChange(on === true ? [...ticked, site.id] : ticked.filter(one => one !== site.id))} />)}</div>
    {many && <p className={ui.hint} role="status">{!shown.length && "No site is called that. "}{ticked.length ? `${several(ticked.length, "site")} ticked` : "None is ticked yet"}</p>}
  </div>;
}

/** What it may do, one by one. `fixed` is always in it, and `barred` says why one cannot be ticked now. A right that needs another one brings it along. */
export function RightTicks({ rights, ticked, onChange, fixed, barred = {} }: { rights: readonly Right[]; ticked: readonly Right[]; onChange: (ticked: Right[]) => void; fixed?: Right; barred?: Partial<Record<Right, string>> }) {
  return <div className={styles.sites}><div className={styles.rights} role="group" aria-label="What it may do">{rights.map(right => {
    // One that comes along with another goes only after it.
    const along = ticked.find(one => one !== right && ticked.includes(right) && withOthers([one]).includes(right));
    return <Checkbox key={right} label={RIGHTS[right].label} description={barred[right] ?? (along && right !== fixed ? `${RIGHTS[right].hint} “${RIGHTS[along].label}” needs it.` : RIGHTS[right].hint)} disabled={right === fixed || !!barred[right] || !!along} checked={ticked.includes(right) && !barred[right]} onCheckedChange={on => onChange(on === true ? withOthers([...ticked, right]) : ticked.filter(one => one !== right))} />;
  })}</div></div>;
}
