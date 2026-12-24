import { domainToUnicode } from "node:url";
import Link from "next/link";
import { LeaveButton } from "@/components/account/leave";
import { AskAdmin } from "@/components/app/ask-admin";
import { Page, Section, ui } from "@/components/app/ui";
import type { Parting } from "@/lib/accounts/people.ts";
import { ROLES, type Role } from "@/lib/auth/roles.ts";

/** What there is of a workspace for somebody who is in for some of its sites: these, what they may do with them, and the way out. Its plan, its people and its data are not theirs to see. */
export const SomeSites = ({ workspace: { id, name }, role, sites, open, parting }: { workspace: { id: string; name: string }; role: Role; parting: Parting; sites: { id: string; name: string; hostnames: string[] }[]; /** Its reports can be read. */ open: boolean }) => <Page narrow title={name}>
  <Section title="Your sites" hint={sites.length > 0 && "You are in for these sites of this workspace."}>{sites.length ? <div className={ui.group}>{sites.map(site => <div key={site.id} className={ui.item}><div className={ui.itemText}>
    {open ? <Link className={ui.rowLink} href={`/${site.id}`}>{site.name}</Link> : <strong>{site.name}</strong>}{site.hostnames[0] && <span className={ui.hint}>{domainToUnicode(site.hostnames[0])}</span>}</div></div>)}</div>
    : <p className={ui.card}>None of your sites in {name} is left. <AskAdmin workspace={id} /></p>}
    {!open && <p>The reports of this workspace are closed at the moment. <AskAdmin workspace={id} /></p>}</Section>
  <Section title="Your place"><div className={ui.group}><div className={ui.item}><div className={ui.itemText}><strong>Your role: {ROLES[role].label}</strong><span className={ui.hint}>{ROLES[role].hint}</span></div><LeaveButton id={id} name={name} parting={parting} /></div></div></Section>
</Page>;
