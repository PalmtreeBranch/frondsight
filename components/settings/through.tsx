"use client";
import { useState } from "react";
import { Alert } from "@/components/arc/alert/alert";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { Select } from "@/components/arc/select/select";
import { ui } from "@/components/app/ui";
import { ago } from "@/lib/format.ts";
import { PATH_GUIDES, pathTag } from "@/lib/through/guides.ts";

/** How a site passes the script and the visits on by itself, and whether they arrive that way. `target` holds a key, so only admins get here. */
export function ThroughSite({ siteId, target, last, now }: { siteId: string; target: string; last: { at: number; hidden: boolean } | null; now: number }) {
  const [key, setKey] = useState("next"), guide = PATH_GUIDES.find(item => item.key === key)!;
  return <div className={ui.stack}>
    {last?.hidden ? <Alert tone="warning" title="Visits arrive through your site, but not whose they are">Your server does not send the address of the visitor, so there is no region, and people with the same browser count as one. Copy the text for your server again.</Alert>
      : last && <Alert tone="success" title="Visits arrive through your site">{`The last one came ${ago(new Date(last.at), now).toLowerCase()}.`}</Alert>}
    <div className={ui.fields}><Select label="What answers at your domain?" value={key} onValueChange={setKey} options={PATH_GUIDES.map(item => ({ value: item.key, label: item.label }))} description={guide.where} /></div>
    <CodeBlock language={guide.language} filename={guide.file} code={guide.code(target)} />
    {guide.note && <p className={ui.hint}>{guide.note}</p>}
    <p>Then put this on your site in place of the script above. What you had added to the tag, such as <span className={ui.code}>data-track</span>, goes along.</p>
    <CodeBlock language="html" filename="In the head of every page" code={pathTag(guide, siteId)} />
    <p className={ui.hint}>The address holds a key for this site. Whoever has it can make up visits here and can read nothing, so keep it on your server.</p>
  </div>;
}
