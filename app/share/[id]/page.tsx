import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { cache } from "react";
import { openShared } from "@/app/actions/shared";
import { MetricBoard } from "@/components/arc-pro/analytics/metric-board";
import { AuthForm } from "@/components/app/auth-form";
import { RangePicker } from "@/components/app/controls";
import { PlacesCredit } from "@/components/app/places-credit";
import { Bars, Page, Section, ui } from "@/components/app/ui";
import { PasswordField } from "@/components/arc/password-field/password-field";
import { SharedFrame } from "@/components/share/frame";
import { isBusy } from "@/lib/core/gate.ts";
import { rangeProps, timeOf, type Search } from "@/lib/page.ts";
import { chartPeriod, farther } from "@/lib/query/range.ts";
import { periodOf } from "@/lib/query/period.ts";
import { openShare, SHARE_COOKIE, wasSeen } from "@/lib/share/links.ts";
import { Crowded, FEWEST, sharedOverview } from "@/lib/share/overview.ts";

export const dynamic = "force-dynamic";
type Params = Promise<{ id: string }>;
const opened = cache(async (id: string) => openShare(id, (await cookies()).get(SHARE_COOKIE)?.value));

/** Until the password was given, not even the name of the site stands there. */
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const it = await opened((await params).id);
  return { title: it?.open ? it.site.name : "A shared page", robots: { index: false, follow: false } };
}

/** The numbers of a site for whoever has the link. It shows nothing that could lead further into the install. */
export default async function Shared({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { id } = await params, query = await searchParams, it = await opened(id);
  if (!it) notFound();
  if (!it.open) return <AuthForm title="This page needs a password" lead="Whoever sent you the link knows it." action={openShared} submit="Open">
    <input type="hidden" name="id" value={id} /><PasswordField label="Password" name="password" autoComplete="off" required />
  </AuthForm>;
  const { site } = it, range = await periodOf(site, farther(timeOf(query))), actions = <RangePicker {...rangeProps(range, site.timezone)} closer={false} />, frame = { title: site.name, lead: "Shared with you by a link. The numbers are a minute old at most.", actions };
  if (!Object.keys(query).length) after(() => wasSeen(id));
  const shown = await sharedOverview(site, range, it.viewer, id).catch(error => { if (error instanceof Crowded || isBusy(error)) return null; throw error; });
  if (!shown) return <SharedFrame><Page {...frame}><p className={ui.hint}>Many people are looking at this right now. Try again in a minute.</p></Page></SharedFrame>;
  if (!shown.any) return <SharedFrame><Page {...frame} actions={null}><p className={ui.hint}>Nothing has been counted yet.</p></Page></SharedFrame>;
  return <SharedFrame><Page {...frame}>
    <MetricBoard label={shown.results.length ? "Visits and what they brought" : "Numbers"} metrics={shown.metrics} results={shown.results} aim={shown.aim} {...shown.board} period={{ ...chartPeriod(range, site.timezone), start: undefined }} currency={site.currency} />
    {shown.lists.length > 0 && <div className={ui.columns}>{shown.lists.map(({ title, rows }) => <Section key={title} title={title}><div className={ui.card}>{rows.length ? <Bars rows={rows} /> : <p className={ui.hint}>Nothing in this period.</p>}</div></Section>)}</div>}
    {shown.lists.length > 0 && <p className={ui.hint}>The lists count visitors. What fewer than {FEWEST} of them share is left out.<PlacesCredit short /></p>}
  </Page></SharedFrame>;
}
