import { can } from "@/lib/auth/roles.ts";
import type { Role } from "@/lib/auth/roles.ts";
import { prefsOf } from "@/lib/auth/prefs.ts";
import { kept } from "@/lib/core/kept.ts";
import type { Site } from "@/lib/core/sites.ts";
import { isOpenDemo } from "@/lib/demo/open.ts";
import { count, money, several } from "@/lib/format.ts";
import { countingOf, currenciesOf, missingIn, sellsIn, type Missing } from "@/lib/money/counted.ts";
import { CountIn } from "./count-in";
import { ui } from "./ui";

const together = new Intl.ListFormat("en-GB", { type: "conjunction" });
export const amountsText = (amounts: Missing["amounts"]) => together.format(amounts.map(({ currency, amount }) => money(amount, currency)));
const WHY: Record<Missing["why"], (site: Pick<Site, "currency">, one: boolean) => string> = {
  off: site => `This site counts in ${site.currency} and does not convert other currencies.`,
  later: (_, one) => `The rates of the European Central Bank for ${one ? "it" : "them"} are still to come. After that ${one ? "it counts" : "they count"} by ${one ? "itself" : "themselves"}.`,
  none: (site, one) => `The European Central Bank has no rate between ${one ? "that currency" : "all of them"} and ${site.currency}.`,
};
/** So many payments have to be there before somebody is told what they sell in. */
const ENOUGH = 10;

/**
 * Stands below sums of money, and says nothing when they are whole: what was paid in the period and is in none of them, whether
 * amounts are being counted again, and that a site sells in another currency than it counts in. Whoever may change that finds
 * the button beside it. With `asks` the last one is said also when nothing is missing, because everything is converted.
 */
export async function MoneyApart({ site, range, member, filtered, asks }: { site: Site; range?: { from: Date; to: Date }; member: { id: string; role: Role }; /** Whether the sums follow filters, which these amounts do not. */ filtered?: boolean; asks?: boolean }) {
  const editable = can(member.role, "manage") && !isOpenDemo(site.id);
  const [missing, counting] = await Promise.all([range ? kept(site.id, `missing ${site.currency} ${site.convert} ${+range.from} ${+range.to}`, 60, () => missingIn(site, range)) : null, countingOf(site.id)]);
  const shares = editable && (asks || missing?.why === "off") ? await kept(site.id, `sells ${site.currency}`, 600, () => currenciesOf(site)) : [], enough = shares.reduce((sum, share) => sum + share.payments, 0) >= ENOUGH;
  const sells = enough ? sellsIn(shares, site.currency) : null, answered = sells && missing?.why !== "off" ? (await prefsOf(member.id))[`currency:${site.id}`] === site.currency : false, one = missing?.amounts.length === 1, payments = missing?.amounts.reduce((sum, { payments }) => sum + payments, 0) ?? 0;
  if (counting && !counting.waits) return <p className={ui.hint} role="status">Amounts are being counted anew{counting.all ? `: ${count(counting.done)} of ${count(counting.all)}` : ""}. Until then sums are too low.</p>;
  if (!missing && (!sells || answered)) return null;
  return <div className={ui.stack} style={{ gap: 8 }}>
    {missing && <p className={ui.hint}>{amountsText(missing.amounts)} from {several(payments, "payment")} {one ? "is" : "are"} not in these sums. {WHY[missing.why](site, one)}{filtered && " That is counted without your filters."}{missing.why === "off" && !editable && " An admin can switch that on in Settings, under Site."}</p>}
    {sells && !answered ? <CountIn siteId={site.id} own={site.currency} sells={sells} converts={site.convert} /> : missing?.why === "off" && editable && <CountIn siteId={site.id} own={site.currency} converts={false} />}
  </div>;
}
