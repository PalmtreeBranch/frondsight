import { Section, Table, ui } from "@/components/app/ui";
import type { Site } from "@/lib/core/sites.ts";
import { titles } from "@/lib/event-names.ts";
import { count, dateTime, money, several } from "@/lib/format.ts";
import { PROVIDERS, type Provider } from "@/lib/payments/names.ts";
import { twiceOf, type Example } from "@/lib/payments/twice.ts";
import { named, ownPlaces, sums, twiceWords, whose } from "@/lib/payments/words.ts";
import { eventTitle, type Titles } from "@/lib/query/conditions.ts";
import { standing } from "@/lib/workspace/standing.ts";
import { CountOnce, CountedOnce } from "./twice-form";

/** The newest of them side by side, so that anybody can check that the two are one payment. */
const Examples = ({ rows, site, called }: { rows: Example[]; site: Site; called: Titles }) => <Table label="Payments that count twice" head={[{ label: "When" }, { label: "Amount", num: true }, { label: "Yours" }, { label: "Theirs" }]}>
  {rows.map((row, i) => <tr key={i}><td className={ui.nowrap}>{dateTime(row.at, site.timezone)}</td><td className={ui.num}>{money(row.amount, row.currency)}</td>
    <td><span className={ui.truncate}>{eventTitle(row.name, called)}{row.account && <span className={ui.muted}> {row.account}</span>}</span></td><td className={ui.nowrap}>{eventTitle(row.theirName, called)} <span className={ui.muted}>{PROVIDERS[row.provider as Provider]}, {dateTime(row.theirAt, site.timezone)}</span></td></tr>)}
</Table>;

/** What the shop tells of itself beside what a provider tells. Nothing is shown as long as nothing counts twice and nobody has said anything about it. Whoever may not say which of the two counts still sees that they do. */
export async function CountedTwice({ site, editable }: { site: Site; editable: boolean }) {
  if (!(await standing(site.workspace_id)).reports) return null;
  const { once, told, working, out, found, some } = await twiceOf(site.id), alone = found?.alone ? { title: `${found.alone === 1 ? "One payment" : `${count(found.alone)} payments`} came only from ${ownPlaces(found.own.length ? found.own : ["server", "sync"], true)}`, sum: sums(found.aloneAmounts) } : null;
  if (once || working) return <Section title="Your own payments">
    <CountedOnce siteId={site.id} editable={editable} title={working === "back" ? "Your own payments are counted again" : told.length ? `Only payments from ${named(told)} count` : "Your own payments count, because no provider is connected"}
      text={working === "back" ? "The amounts are being put back. This goes on in the background." : `${out ? `${several(out, "amount")} from your server or database ${out === 1 ? "is" : "are"} left out. The events stay.` : "What your server sends and your database holds arrives without its amount."}${told.length || !out ? "" : ` ${out === 1 ? "It stays" : "These amounts stay"} out until you count both again.`}${working === "off" ? " Earlier ones are still being gone through." : ""}`}
      working={working} left={found?.payments ? { payments: count(found.payments), sum: sums(found.amounts) } : null} alone={working || !told.length ? null : alone} days={found?.days ?? 0} providers={named(told)} />
  </Section>;
  if (!found?.payments) return null;
  const { title, text } = twiceWords(found), one = found.providers.length === 1 ? found.providers[0] as Provider : null;
  return <CountOnce siteId={site.id} editable={editable} title={title} text={text} payments={count(found.payments)} days={found.days} from={ownPlaces(found.own)} whose={one ? whose(one) : "the providers'"} providers={named(found.providers)} alone={alone}>
    {some.length > 0 && <Examples rows={some} site={site} called={await titles(site.id)} />}
  </CountOnce>;
}
