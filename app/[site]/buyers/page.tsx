import type { Metadata } from "next";
import { ShoppingBag01Icon } from "@hugeicons/core-free-icons";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { Icon } from "@/components/arc/lib/icons";
import { RangePicker } from "@/components/app/controls";
import { FilterBar, FilterButton } from "@/components/app/filter-bar";
import { LinkButton } from "@/components/app/link-button";
import { Page } from "@/components/app/ui";
import { VisitsSince } from "@/components/app/visits-since";
import { can } from "@/lib/auth/roles.ts";
import { carry } from "@/lib/href.ts";
import { narrowed, openPage, rangeProps, type Search } from "@/lib/page.ts";
import { askOne } from "@/lib/query/ask.ts";
import { hasSubscriptions } from "@/lib/query/recurring.ts";
import { Parts } from "./parts";

export const metadata: Metadata = { title: "Buyers" };
export default async function Buyers({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { address, site, member, range, query } = await openPage(params, searchParams);
  const [paid, recurring] = await Promise.all([askOne(site.id, "select 1 from frondsight.events where site_id = $1 and revenue > 0 limit 1", [site.id]), hasSubscriptions(site.id)]);
  if (!paid && !recurring) return <Page title="Buyers"><EmptyState icon={<Icon icon={ShoppingBag01Icon} size={20} />} title="Nobody has paid yet, as far as we know" description="Connect Stripe or another payment provider, or send payments from your server. Then this page shows where buyers come from, what they did before, when they pay and how long they take." action={can(member.role, "manage") ? <LinkButton href={carry(`/${site.id}/settings`, query, { tab: "payments" })}>Connect payments</LinkButton> : undefined} /></Page>;
  const { filters, bar, viewer } = await narrowed(site, member, query, "money");
  return <Page title="Buyers" lead="What the people who pay have in common. It shows what goes together, not why." actions={<><FilterButton {...bar} /><RangePicker {...rangeProps(range, site.timezone)} /></>}>
    <FilterBar {...bar} />
    <VisitsSince site={site} range={range} />
    <Parts address={address} site={site} range={range} query={query} filters={filters} viewer={viewer} manage={can(member.role, "manage")} />
  </Page>;
}
