import { Alert } from "@/components/arc/alert/alert";
import { Section, ui } from "@/components/app/ui";
import { mailsTo } from "@/lib/alerts/mine.ts";
import { MOST_SITES, morningOf, wayClosed, type Morning } from "@/lib/alerts/morning.ts";
import { sitesFor } from "@/lib/auth/rights.ts";
import { pushProblem } from "@/lib/push/send.ts";
import { isoDate } from "@/lib/query/range.ts";
import { Messages } from "./messages";
import { MorningForm } from "./morning";

/** Everything about sites that comes to one person, and to nobody else: which mails of which site they want, and the numbers of every morning. */
export async function Mails({ member }: { member: { id: string; email: string } }) {
  const [sites, mails, morning, noMail, noPhone] = await Promise.all([sitesFor(member.id), mailsTo(member), morningOf(member.id), wayClosed(member.id, "mail"), wayClosed(member.id, "phone")]);
  if (!sites.length) return null;
  const several = new Set(sites.map(site => site.workspace_id)).size > 1, closed = noMail && noPhone, saved = morning && { ...morning, sites: morning.sites.filter(id => sites.some(site => site.id === id)) };
  return <>
    <Section title="Alerts and summaries" hint="What each site sends you by mail. What you switch off here still goes to everybody else.">{mails.length ? <Messages sites={mails.map(mail => ({ ...mail, workspace: several ? mail.workspace : undefined }))} /> : <p className={ui.muted}>No site writes to you. Who gets the messages of a site is chosen in its settings, under Notifications.</p>}</Section>
    <Section id="mornings" title="Every morning" hint="The numbers of yesterday, beside the same day a week before. They come to you alone.">{closed && !saved ? <Alert tone="info" title={`${noMail} ${noPhone}`} />
      : <MorningForm sites={sites.map(({ id, name, workspace }) => ({ id, name, workspace: several ? workspace : undefined }))} most={MOST_SITES} email={member.email} noMail={noMail} noPhone={noPhone} pushes={!pushProblem()} saved={saved && { hour: saved.hour, timezone: saved.timezone, sites: saved.sites, way: saved.way, next: nextText(saved), problem: (saved.way === "mail" ? noMail : noPhone) ?? saved.lastError ?? undefined }} />}</Section>
  </>;
}
/** "tomorrow at 8:00", by the calendar where the person is. */
function nextText({ nextAt, timezone }: Morning, now = new Date()): string {
  const days = (Date.parse(isoDate(nextAt, timezone)) - Date.parse(isoDate(now, timezone))) / 86_400_000, time = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit" }).format(nextAt).replace(/^0/, "");
  return `${days <= 0 ? "today" : days === 1 ? "tomorrow" : `on ${new Intl.DateTimeFormat("en-GB", { timeZone: timezone, weekday: "long" }).format(nextAt)}`} at ${time}`;
}
