"use client";
import { stopMessages } from "@/app/actions/account";
import { ConfirmButton } from "@/components/app/confirm";
import { ui } from "@/components/app/ui";

/** The sites that write to somebody. Every such mail names the page with this list. */
export const Messages = ({ sites }: { sites: { id: string; site: string; workspace: string }[] }) => <div className={ui.group}>{sites.map(({ id, site, workspace }) => <div key={id} className={ui.item}>
  <div className={ui.itemText}><strong>{site}</strong><span className={ui.hint}>In {workspace}</span></div>
  <ConfirmButton label={`Stop the mails about ${site}`} title={`Stop the mails about ${site}?`} text="Its alerts and weekly summaries no longer come to you. An editor or an admin can choose you again, in the settings of the site." confirm="Stop" done={`No more mails about ${site}`} action={() => stopMessages(id)}>Stop</ConfirmButton>
</div>)}</div>;
