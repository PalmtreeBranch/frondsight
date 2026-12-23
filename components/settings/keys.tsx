"use client";
import { useState } from "react";
import { createKey, deleteKey } from "@/app/actions/site";
import { useAct } from "@/components/app/act";
import { ConfirmButton } from "@/components/app/confirm";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { Input } from "@/components/arc/input/input";

export interface KeyRow { id: string; name: string; kind: "read" | "write"; prefix: string; used: string; /** Who made it, only said on a service. */ by?: string }
export function Keys({ siteId, keys, kind, origin, editable }: { siteId: string; keys: KeyRow[]; kind: "read" | "write"; origin: string; editable: boolean }) {
  const [name, setName] = useState(""), [made, setMade] = useState<string>(), { busy, error, act } = useAct();
  return <div className={ui.stack}>
    {keys.length > 0 && <div className={ui.group}>{keys.map(key => <div key={key.id} className={ui.item}><div className={ui.itemText}><strong>{key.name}</strong><span className={ui.hint}><span className={ui.code}>{key.prefix}…</span> Last used: {key.used}{key.by && `. Made by ${key.by}`}</span></div>
      {editable && <ConfirmButton label={`Revoke ${key.name}`} title={`Revoke ${key.name}?`} text={kind === "read" ? "Whatever uses this key can no longer read the reports." : "Whatever uses this key can no longer send events."} confirm="Revoke key" done="Key revoked" action={() => deleteKey(siteId, key.id)}>Revoke</ConfirmButton>}</div>)}</div>}
    {made && <div className={ui.stack}><Alert tone="success" title="Copy the key now">It is not shown again.</Alert><CodeBlock language="bash" filename={kind === "read" ? "Connect Claude Code" : ".env"} code={kind === "read" ? `claude mcp add --transport http frondsight ${origin}/api/mcp --header "Authorization: Bearer ${made}"` : `FRONDSIGHT_URL=${origin}\nFRONDSIGHT_WRITE_KEY=${made}`} />
      {kind === "read" && <CodeBlock language="bash" filename="Ask for a report" code={`curl "${origin}/api/v1/reports/get_overview?range=7d" \\\n  -H "Authorization: Bearer ${made}"`} />}</div>}
    {editable && <form className={ui.row} style={{ alignItems: "end" }} onSubmit={event => { event.preventDefault(); act(() => createKey(siteId, name, kind), result => { setMade(result.key); setName(""); }); }}>
      <div className={ui.grow}><Input label="Name of the new key" value={name} onChange={event => setName(event.target.value)} placeholder={kind === "read" ? "Monthly report" : "Production server"} maxLength={60} required /></div><Button type="submit" loading={busy}>Create key</Button></form>}
    {error && <Alert tone="danger" title={error} />}
    {/* In a new tab, because a key that was just made is gone with this page. */}
    <p className={ui.hint}>A program {kind === "read" ? "asks at" : "sends to"} <span className={ui.code}>{origin}/api/v1/{kind === "read" ? "reports/get_overview" : "events"}</span>. <a className={ui.link} href={`/docs/api?site=${siteId}${kind === "read" ? "" : "#send-data"}`} target="_blank" rel="noreferrer">{kind === "read" ? "All reports, with examples" : "Everything that it can send"}</a></p>
  </div>;
}
