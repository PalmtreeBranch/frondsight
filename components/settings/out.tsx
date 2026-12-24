import { AskAdmin } from "@/components/app/ask-admin";
import { Section, Table, ui } from "@/components/app/ui";
import { can, type Role } from "@/lib/auth/roles.ts";
import type { Site } from "@/lib/core/sites.ts";
import { count, dateTime, money } from "@/lib/format.ts";
import { removalOf } from "@/lib/ingest/remove.ts";
import { ignoredOf, originName, originsOf } from "@/lib/payments/drop.ts";
import { runningOf } from "./spam";
import { CountAgain, CountAllAgain, RemovePayments } from "./out-form";

/** Payments that should not count: those that somebody took out by hand, and a form that takes out many at once. */
export async function TakenOut({ site, role, account }: { site: Site; role: Role; /** Fills the form in with one account. */ account: string }) {
  if (!can(role, "manage")) return null;
  const [origins, { rows, n }, last] = await Promise.all([originsOf(site.id), ignoredOf(site.id), removalOf(site.id)]), may = can(role, "delete"), removal = last && (last.want.kind === "payments" || !last.over) ? last : null;
  if (!origins.length && !n && !removal) return null;
  return <>
    {n > 0 && <Section title="Payments that you took out" hint="They stay out, also when everything is read again. Nothing changed where they were taken."><Table label="Payments that you took out" head={[{ label: "When" }, { label: "Amount", num: true }, { label: "From" }, { label: "Account" }, ...(may ? [{ label: "" }] : [])]}>
      {rows.map(row => <tr key={row.id}><td className={ui.nowrap}>{dateTime(row.at, site.timezone)}</td><td className={ui.num}>{money(row.amount, row.currency)}</td><td>{row.from}{row.number && <span className={ui.cellSub}>{row.number}</span>}</td><td><span className={ui.truncate}>{row.account ?? "Nobody known"}</span></td>
        {may && <td className={ui.num}><CountAgain siteId={site.id} event={row.id} label={`Count ${money(row.amount, row.currency)} from ${row.from} again`} /></td>}</tr>)}
    </Table>{n > rows.length && <p className={ui.hint}>These are the newest {count(rows.length)} of {count(n)}.</p>}{may && n > 1 && <div><CountAllAgain siteId={site.id} n={n} /></div>}</Section>}
    <RemovePayments key={`${account} ${removal?.id}`} siteId={site.id} name={site.name} account={account} origins={origins.map(value => ({ value, label: value === "server" ? "Your server" : value === "sync" ? "Your database" : originName(value) }))} running={removal && runningOf(removal, site.timezone)}
      ask={may ? undefined : <AskAdmin workspace={site.workspace_id} gone />} />
  </>;
}
