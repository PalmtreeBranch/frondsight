"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { Input } from "@/components/arc/input/input";
import { Select } from "@/components/arc/select/select";
import { StatusDot } from "@/components/arc/status-dot/status-dot";
import { ago, an } from "@/lib/format.ts";
import { carry } from "@/lib/href.ts";
import { LEAD_TAGS, leadTrail } from "@/lib/lead-tags.ts";
import type { SetupState } from "@/lib/setup-steps.ts";
import { useToast } from "./providers";
import { toTop } from "./to-top";
import { cx, Section, ui } from "./ui";
import { usePolling } from "./use-polling";
import { useQuery } from "./use-query.ts";

/** Writes the tag for every place where somebody can ask for something, and says how to follow them from there. */
export function LeadSetup({ siteId, origin, from = origin, noun, waiting }: { siteId: string; origin: string; /** Where the script comes from, when that is a name of the site's own. */ from?: string; noun: string; /** There are no leads yet. */ waiting: boolean }) {
  const [key, setKey] = useState(LEAD_TAGS[0].key), [typed, setTyped] = useState<string | null>(null), tag = LEAD_TAGS.find(item => item.key === key)!, kind = typed?.trim() || tag.kind || LEAD_TAGS[0].kind, trail = leadTrail(kind, noun), { search } = useQuery();
  return <>
    <Section title="Mark the places where somebody can ask" hint="One attribute on what is on your page already.">
      <div className={cx(ui.card, ui.stack)}>
        <div className={ui.fields}>
          <Select label="What is it?" value={key} onValueChange={setKey} options={LEAD_TAGS.map(({ key: value, label }) => ({ value, label }))} description={tag.hint} />
          {tag.kind && <Input label="What do you call it?" value={typed ?? tag.kind} onChange={event => setTyped(event.target.value)} maxLength={60} autoComplete="off" description="In your own words. The reports use this name." />}
        </div>
        <CodeBlock language={tag.language} filename={tag.file} code={tag.code(kind, from, siteId, from !== origin)} />
        {tag.note && <p className={ui.hint}>{tag.note(kind).map((part, i) => (i % 2 ? <span key={i} className={ui.code}>{part}</span> : part))}</p>}
        {(key === "form" || key === "phone" || key === "embed") && <p className={ui.hint}>To tell leads apart by more than their name, add details to the same tag, such as <span className={ui.code}>data-frondsight-prop-plan="pro"</span>. The reports can be split by each of them.</p>}
        <LeadStatus siteId={siteId} waiting={waiting} kind={kind} />
      </div>
    </Section>
    <Section id="trail" title="Follow a lead to the customer" hint={`A lead turns into a customer once it is known which ${noun} it became, and that ${noun} pays.`}>
      <ol className={cx(ui.card, ui.trail)}>
        <li><strong>In the same visit, by itself</strong><p className={ui.hint}>Whoever asks for something and signs up before leaving is one person, as long as the page <Link className={ui.link} href={carry(`/${siteId}/settings`, search, { tab: "install" })}>says who is signed in</Link>.</p></li>
        <li><strong>Weeks later, or on another computer</strong><p className={ui.hint}>Let your server tell about the lead as well, with the id it has in your own database. The hidden field ties it to the visit, so it counts once. When it becomes {an(noun)}, send the same id again.</p>
          <CodeBlock language="html" filename="Your form" code={trail.form} /><CodeBlock language="js" filename="On your server" code={trail.server} /></li>
        <li><strong>From your database, without any code</strong><p className={ui.hint}>If your form saves every request in a table of your Postgres, FrondSight can <Link className={ui.link} href={carry(`/${siteId}/settings`, search, { tab: "database" })}>read them from there</Link>, with what became of each and which {noun} it is now. Save the hidden field with it, and it is tied to the visit too.</p></li>
        <li><strong>When only you know</strong><p className={ui.hint}>Somebody who calls first and signs up next week leaves no trace that connects the two. Find the call under Latest leads, open Manage, and say which {noun} it became.</p></li>
      </ol>
    </Section>
  </>;
}

/** Watches for the next lead, so a new tag can be tried out right away. */
function LeadStatus({ siteId, waiting, kind }: { siteId: string; waiting: boolean; kind: string }) {
  const router = useRouter(), toast = useToast(), { data } = usePolling<SetupState>(`/api/app/${siteId}/status`, 4_000), latest = data?.lead, seen = useRef<string | null>(waiting ? "" : null), { search } = useQuery();
  // Only what arrives while somebody is watching is news.
  useEffect(() => {
    if (!data) return;
    const at = data.lead?.at ?? "", before = seen.current;
    seen.current = at;
    if (before === null || !data.lead || at <= before) return;
    toast(waiting ? "The first lead has arrived" : "A lead has arrived", data.lead.kind);
    if (waiting) toTop(document.getElementById("content"));
    router.refresh();
  }, [data, waiting, router, toast]);
  return <div className={ui.stack}>
    <StatusDot status={latest ? "online" : "away"} label={latest ? `Latest lead: ${latest.kind}, ${ago(latest.at, Date.now()).toLowerCase()}` : "Waiting for the first lead"} pulse={!latest} announce />
    {data && !data.visit && <p className={ui.hint}>No visit has been counted on this site yet. <Link className={ui.link} href={carry(`/${siteId}/settings`, search, { tab: "install" })}>Put the script on your site</Link> first.</p>}
    <details><summary className={ui.link}>Tried it, and nothing arrives?</summary><ul className={ui.bullets}>
      <li>The same kind of lead counts once in a visit. To try again within half an hour, give the tag another name for a moment.</li>
      <li>A form that your own code sends does not always tell the browser. Then call <span className={ui.code}>{`frondsight("lead", ${JSON.stringify(kind)})`}</span> in that code.</li>
      <li>If you once left your own visits out, open your site with <span className={ui.code}>?frondsight=count</span> after the address.</li>
      <li>Ad blockers can stop the script. Try a private window without them. What your server sends always arrives.</li>
    </ul></details>
  </div>;
}
