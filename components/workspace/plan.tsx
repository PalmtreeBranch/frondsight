import { Suspense } from "react";
import { AskAdmin } from "@/components/app/ask-admin";
import { Notice } from "@/components/app/notice";
import { cx, Section, ui } from "@/components/app/ui";
import { Skeleton } from "@/components/arc/skeleton/skeleton";
import { can as may } from "@/lib/auth/roles.ts";
import { inDollars, UNTRIED } from "@/lib/billing/dollars.ts";
import { paymentsOf, planView, type Payments } from "@/lib/billing/plan-view.ts";
import { money } from "@/lib/format.ts";
import { facts as claims } from "@/lib/legal/facts.ts";
import { text } from "@/lib/page.ts";
import { BackFromStripe, PayLink, PlanOffers, PlanSteps } from "./plan-acts";
import { PlanFills } from "./plan-fills";
import { Price } from "./plan-price";
import type { TabProps } from "./tab.ts";

type Asked = { payments: Promise<Payments | undefined> };

/** The plan of a workspace, what it has used, and how to change it. Every word about money and dates comes from `lib/billing/plan-view.ts`, and this gives each its place. */
export async function PlanSection({ workspace: { id }, member: { role }, standing, query }: TabProps) {
  const { state, title, facts, month, offers, steps } = await planView(id, role), runs = may(role, "plan"), payments = runs ? paymentsOf(id) : Promise.resolve(undefined);
  const can = (does: string) => steps.some(step => step.does === does), now = offers.find(offer => offer.current), { vat, yearly } = claims(), needed = !!month && (month.over || month.full || month.stopped);
  // What Stripe says comes later than the page. With a new key it does not hold up what has just been changed, or stand there with the words of before.
  const turn = Date.now();
  const used = month && <div className={ui.stack} style={{ gap: 6 }}><p>{month.text}</p>{month.share !== null && <span className={ui.track} data-tone={month.full || month.stopped ? "danger" : month.over ? "warning" : undefined} aria-hidden="true"><i style={{ width: `${month.share * 100}%` }} /></span>}</div>;
  return <>
    <BackFromStripe />
    <Suspense key={`waits ${turn}`} fallback={can("end") && <div className={ui.notice}><Skeleton label="Asking Stripe what is open" lines={1} /></div>}><Waits payments={payments} /></Suspense>
    <Section title={title}>
      <div className={cx(ui.card, ui.stack)}>
        {needed && used}
        <div className={ui.stack} style={{ gap: 6 }}>
          {facts.map((fact, i) => <p key={fact} className={i ? ui.hint : undefined}>{fact}</p>)}
          <Suspense key={`next ${turn}`} fallback={can("portal") && <Skeleton label="Asking Stripe about the payments" lines={1} />}><Next payments={payments} /></Suspense>
          {!runs && state !== "open" && <p className={ui.hint}>Admins take care of the plan. <AskAdmin workspace={id} /></p>}
        </div>
        {!needed && used}
        <PlanSteps workspaceId={id} steps={steps} />
      </div>
    </Section>
    <PlanOffers workspaceId={id} offers={offers} needed={needed} costs={now && <Suspense key={`costs ${turn}`} fallback={<div style={{ visibility: "hidden" }}><Price text={money(now.price, "EUR")} /></div>}><Costs payments={payments} price={`${money(now.price, "EUR")} a ${now.interval}`} /></Suspense>}>
      <p className={ui.hint}>{[offers.some(offer => offer.does === "write") && UNTRIED, vat, yearly, await inDollars()].filter(Boolean).join(" ")}</p>
    </PlanOffers>
    {runs && standing.state !== "suspended" && <PlanFills workspaceId={id} standing={standing} chosen={text(query.month)} />}
  </>;
}

/** The one thing on the page that cannot wait. */
async function Waits({ payments }: Asked) {
  const waits = (await payments)?.waits;
  if (!waits) return null;
  const [first, ...rest] = waits.text.split(/(?<=\.) /);
  return <Notice tone="warning" title={first} action={<PayLink address={waits.address} />}>{rest.join(" ")}</Notice>;
}
async function Next({ payments }: Asked) {
  const { costs, next } = (await payments) ?? {}, said = [costs && `${costs}.`, next].filter(Boolean).join(" ");
  return said && <p className={ui.hint}>{said}</p>;
}
/** What was bought can cost something else than what is sold today. When Stripe is silent, the price of today is the best guess. That it is without tax stands below for all of them. */
const Costs = async ({ payments, price }: Asked & { price: string }) => <Price text={((await payments)?.costs ?? price).replace(/, without tax$/, "")} />;
