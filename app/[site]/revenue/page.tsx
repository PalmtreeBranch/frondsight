import type { Metadata } from "next";
import { MoneyReceive01Icon } from "@hugeicons/core-free-icons";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { Icon } from "@/components/arc/lib/icons";
import { QueryTabs, RangePicker } from "@/components/app/controls";
import { FilterBar, FilterButton } from "@/components/app/filter-bar";
import { LinkButton } from "@/components/app/link-button";
import { Page, ui } from "@/components/app/ui";
import { can } from "@/lib/auth/roles.ts";
import { carry } from "@/lib/href.ts";
import { askOne } from "@/lib/query/ask.ts";
import { narrowed, openPage, rangeProps, text, type Search } from "@/lib/page.ts";
import { hasSubscriptions } from "@/lib/query/recurring.ts";
import { asLeft } from "@/lib/remember.ts";
import { Payments } from "./payments";
import { Recurring } from "./recurring";

export const metadata: Metadata = { title: "Revenue" };
const VIEWS = [{ value: "payments", label: "Payments" }, { value: "recurring", label: "Recurring revenue" }];

export default async function Revenue({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const page = await openPage(params, searchParams), { site, member, range, query } = page;
  const [paid, recurring] = await Promise.all([askOne(site.id, "select 1 from frondsight.events where site_id = $1 and revenue is not null limit 1", [site.id]), hasSubscriptions(site.id)]);
  if (!paid && !recurring) return <Page title="Revenue"><EmptyState icon={<Icon icon={MoneyReceive01Icon} size={20} />} title="No revenue recorded" description="Connect Stripe or another payment provider, read subscriptions and invoices from your own database, or send an event with an amount from your server. Then you see which visits led to paying customers." action={<div className={ui.row}><LinkButton href={carry(`/${site.id}/settings`, query, { tab: "payments" })}>Connect payments</LinkButton><LinkButton variant="secondary" href={carry(`/${site.id}/settings`, query, { tab: "database" })}>Read your database</LinkButton></div>} /></Page>;
  // Whoever has only one of the two sees that one first.
  const first = paid ? "payments" : "recurring", view = VIEWS.find(item => item.value === text(query.view))?.value ?? first, { filters, bar } = await narrowed(site, member, query, view === "payments" ? "money" : "accounts");
  // The two views are split by different things, and each is left on its own.
  if (view === "payments") asLeft(page, "revenue"); else asLeft(page, "recurring", { by: "split", sort: "order" });
  return <Page title="Revenue" lead={view === "payments" ? "Payments minus refunds, and the visits that led to them." : "What customers pay every month, and how that changes."} actions={<><FilterButton {...bar} /><RangePicker {...rangeProps(range, site.timezone)} /></>}>
    <div className={ui.tableScroll}><QueryTabs name="view" label="View" fallback={first} value={view} options={VIEWS} /></div>
    <FilterBar {...bar} />
    {view === "payments" ? <Payments site={site} range={range} query={query} filters={filters} role={member.role} /> : <Recurring site={site} range={range} query={query} filters={filters} editable={can(member.role, "manage")} />}
  </Page>;
}
