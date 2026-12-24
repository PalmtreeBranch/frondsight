import Link from "next/link";
import { Mailto } from "@/components/app/mailto";
import { Notice } from "@/components/app/notice";
import { PlacesCredit } from "@/components/app/places-credit";
import { cx, Section, ui } from "@/components/app/ui";
import { COUNTRIES } from "@/lib/accounts/countries.ts";
import { WARN_DAYS } from "@/lib/billing/plans.ts";
import { one } from "@/lib/core/db.ts";
import { sitesOf } from "@/lib/core/sites.ts";
import { settledNames } from "@/lib/domain/names.ts";
import { leftOf } from "@/lib/domain/say.ts";
import { clock } from "@/lib/format.ts";
import { facts } from "@/lib/legal/facts.ts";
import { day } from "@/lib/legal/shape.ts";
import { operator, supportEmail } from "@/lib/operator.ts";
import { dayOf, later } from "@/lib/workspace/close.ts";
import { agreementsOf, type Agreement } from "@/lib/workspace/company.ts";
import { EVERYTHING, FILES } from "@/lib/workspace/download.ts";
import type { Standing } from "@/lib/workspace/standing.ts";
import { Details, Texts, type Accepted } from "./data-agreement";
import { DeleteSite, DeleteWorkspace } from "./data-delete";
import { Downloads, Erase } from "./data-files";
import type { TabProps } from "./tab.ts";

/** Days are those of UTC, and with the time, as in every mail about them. */
const moment = (at: Date) => `${day(at)} at ${clock(at, "UTC")} UTC`;
/** When everything goes, as the mail about it says. It is sent `WARN_DAYS` before at the latest, so with a late one the data stays for longer. */
async function goesAt(id: string, { endedAt, deletesAt }: Standing): Promise<Date | null> {
  if (!deletesAt) return null;
  const told = await one<{ sent_at: Date }>("select sent_at from frondsight.notices where workspace_id = $1 and kind = 'deleting' and period = $2", [id, dayOf(endedAt!)]);
  return new Date(Math.max(+deletesAt, +later(told?.sent_at ?? new Date(), WARN_DAYS)));
}
const accepted = ({ id, company, country, address, company_number, accepted_by, accepted_at }: Agreement): Accepted => ({ id, company, country, address: address ?? "", number: company_number ?? "", by: accepted_by, at: moment(accepted_at), day: dayOf(accepted_at) });

/** Taking the data of a workspace along, erasing a part of it, and deleting all of it. For admins, and also while the workspace is locked. What it promises are the claims of the terms, word for word. */
export async function DataSection({ workspace, member, standing }: TabProps) {
  const { id } = workspace, claims = facts(), [rows, agreements, goes] = await Promise.all([sitesOf(id), agreementsOf(id), goesAt(id, standing)]), names = await settledNames(rows.map(site => site.id));
  const left = (siteId?: string) => leftOf(names.filter(row => !siteId || row.site_id === siteId).map(row => row.name));
  const sites = rows.map(site => ({ id: site.id, name: site.name, noun: site.account_noun })), [agreement, ...earlier] = agreements.map(accepted), backups = operator()?.backupDays, support = supportEmail(), plan = !!standing.plan && !standing.endedAt;
  return <>
    {goes && <Notice tone="warning" title={`Everything here is deleted on ${moment(goes)}`}>Download what you want to keep before then.{standing.state !== "suspended" ? <> To keep all of it, <Link className={ui.link} href="?tab=plan">choose a plan</Link>.</> : support && <> To sort it out, write to <Mailto address={support} />.</>}</Notice>}
    {sites.length ? <>
      <Section title="Download" hint={claims.export}><Downloads sites={sites} files={FILES} everything={EVERYTHING} /><PlacesCredit /></Section>
      <Section title="Erase a customer, a person or a visitor" hint={claims.erase}><Erase sites={sites} /></Section>
    </> : <Section title="Download"><p>This workspace has no site, so there is nothing to download or to erase.</p></Section>}
    <Section title="The agreement" hint="Who it is with, and what was accepted.">
      <div className={cx(ui.card, ui.stack)}>
        {agreement ? <>
          <dl className={ui.facts}>{Object.entries({ Company: agreement.company, Country: agreement.country, Address: agreement.address || "Not given", "Registration number": agreement.number || "Not given", Accepted: `${agreement.at}, by ${agreement.by}` }).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
          <div className={ui.row}><Texts workspaceId={id} agreement={agreement} /><Details workspaceId={id} agreement={agreement} email={member.email} countries={COUNTRIES} /></div>
          {!!earlier.length && <details><summary className={ui.link}>What was accepted before</summary><div className={ui.stack}>{earlier.map(old => <div key={old.id} className={cx(ui.row, ui.between)}><div className={ui.itemText}><span>{old.company}, {old.country}</span><span className={ui.hint}>{old.at}, by {old.by}</span></div><div className={ui.row}><Texts workspaceId={id} agreement={old} /></div></div>)}</div></details>}
        </> : <><p>Nobody has accepted the terms and the data processing agreement for this workspace yet.</p><div><Details workspaceId={id} email={member.email} countries={COUNTRIES} /></div></>}
      </div>
    </Section>
    <Section title="Delete" hint={`${claims.deleting} ${claims.backups}`}>
      <div className={ui.group}>
        {sites.map(site => <div key={site.id} className={ui.item}><span className={ui.itemText}><strong>{site.name}</strong></span><DeleteSite id={site.id} name={site.name} backups={backups} plan={plan} left={left(site.id)} /></div>)}
        <div className={ui.item}><span className={ui.itemText}><strong>The whole workspace</strong>{plan && !standing.gift && !standing.cancels && <span className={ui.hint}>{claims.leave}</span>}</span><DeleteWorkspace id={id} name={workspace.name} email={member.email} backups={backups} paid={plan ? claims.refund : undefined} left={left()} /></div>
      </div>
    </Section>
  </>;
}
