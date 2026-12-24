"use client";
import { useState } from "react";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { Select } from "@/components/arc/select/select";
import { additions, POLICIES } from "@/lib/policy.ts";
import { ui } from "./ui";

/** What a content security policy needs to let the script in: the two additions, and how the whole looks where a policy can stand. */
export function PolicyRules({ origin }: { /** Where the script comes from. */ origin: string }) {
  const [key, setKey] = useState(POLICIES[0].key), policy = POLICIES.find(item => item.key === key)!;
  return <div className={ui.stack}>
    <CodeBlock language="text" filename="Add this to your policy" code={additions(origin)} />
    <p className={ui.hint}>The hash stands for the first line of the script. Leave it out if script-src has <span className={ui.code}>'unsafe-inline'</span>, because browsers ignore that beside a hash, and your other scripts would stop.</p>
    <div className={ui.fields}><Select label="Where does your policy stand?" value={key} onValueChange={setKey} options={POLICIES.map(item => ({ value: item.key, label: item.label }))} description={policy.where} /></div>
    <CodeBlock language={policy.language} filename={policy.file} code={policy.code(origin)} />
    <p className={ui.hint}>This allows your own site and FrondSight, and nothing else. Keep whatever your policy allows already.</p>
  </div>;
}
