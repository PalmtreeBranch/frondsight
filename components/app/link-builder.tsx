"use client";
import { useState, useTransition } from "react";
import { deleteLink, saveLink } from "@/app/actions/growth";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import { Input } from "@/components/arc/input/input";
import { Select } from "@/components/arc/select/select";
import { classify, ruleFor, type ChannelRule } from "@/lib/ingest/channel.ts";
import { PLACES, taggedUrl, tidyTag, type Tag } from "@/lib/links.ts";
import { useToast } from "./providers";
import { cx, ui } from "./ui";

const EMPTY = { utm_campaign: "", utm_content: "", utm_term: "" };

/** Writes an address with tags. The channel it will count as is worked out by the same code that sorts the visits. */
export function LinkBuilder({ siteId, home, rules, editable }: { siteId: string; home: string; rules: ChannelRule[]; editable: boolean }) {
  const [page, setPage] = useState(home), [place, setPlace] = useState(PLACES[0].value), [name, setName] = useState(""), [tags, setTags] = useState<Record<Tag, string>>({ ...EMPTY, utm_source: PLACES[0].source, utm_medium: PLACES[0].medium });
  const [busy, start] = useTransition(), [error, setError] = useState<string>(), toast = useToast();
  const field = (tag: Tag, label: string, description: string, placeholder: string, required = false) => <Input label={label} description={description} placeholder={placeholder} value={tags[tag]} onChange={event => setTags({ ...tags, [tag]: event.target.value })} maxLength={120} autoCapitalize="none" autoComplete="off" spellCheck={false} required={required} />;
  let address = "", problem: string | undefined;
  try { address = taggedUrl(page, tags); } catch (reason) { problem = (reason as Error).message; }
  const said = { utm_source: tidyTag(tags.utm_source), utm_medium: tidyTag(tags.utm_medium), utm_campaign: tidyTag(tags.utm_campaign) };
  const channel = ruleFor(rules, said) ?? classify({ source: said.utm_source, medium: said.utm_medium, campaign: said.utm_campaign });
  return <form className={cx(ui.card, ui.form)} onSubmit={event => {
    event.preventDefault();
    start(async () => { setError(undefined); const result = await saveLink(siteId, { name, url: page, tags }); if (!result.ok) return setError(result.error); toast("Link saved"); setName(""); setTags({ ...tags, utm_content: "" }); });
  }}>
    <div className={ui.fields}>
      <Input label="Page the link opens" value={page} onChange={event => setPage(event.target.value)} placeholder="https://example.com/pricing" autoCapitalize="none" spellCheck={false} required />
      <Select label="Where will you put it?" value={place} options={PLACES.map(({ value, label }) => ({ value, label }))} onValueChange={next => { const chosen = PLACES.find(item => item.value === next)!; setPlace(next); setTags({ ...tags, utm_source: chosen.source, utm_medium: chosen.medium }); }} />
      {field("utm_source", "Source", "Who sends the visitor.", place === "partner" ? "acme" : "newsletter", true)}
      {field("utm_medium", "Medium", "What kind of link it is.", "email")}
      {field("utm_campaign", "Campaign", "What it is a part of. Use the same name everywhere.", "spring-launch")}
      {field("utm_content", "Ad or link", "Tells two links in the same place apart.", "top-button")}
    </div>
    {address && tidyTag(tags.utm_source) ? <div className={ui.stack} style={{ gap: 8 }}>
      <div className={ui.address}><span>{address}</span><CopyButton value={address} label="Copy" variant="plain" /></div>
      <p className={ui.hint} aria-live="polite">Visits through it count as {channel}.</p>
    </div> : <p className={ui.hint}>{problem ?? "Write a source to get the address."}</p>}
    {error && <Alert tone="danger" title={error} />}
    {editable && <div className={ui.row} style={{ alignItems: "end" }}><div style={{ width: 280, maxWidth: "100%" }}><Input label="Name, to find it in the list" value={name} onChange={event => setName(event.target.value)} maxLength={80} placeholder={[said.utm_source, said.utm_campaign].filter(Boolean).join(", ")} /></div><Button type="submit" loading={busy} disabled={!address || !said.utm_source}>Save link</Button></div>}
  </form>;
}

export function LinkActions({ siteId, id, url, editable }: { siteId: string; id: string; url: string; editable: boolean }) {
  const [busy, start] = useTransition(), toast = useToast();
  return <span className={ui.itemActions} style={{ justifyContent: "flex-end" }}><CopyButton value={url} label="Copy link" iconOnly variant="plain" />{editable && <Button variant="ghost" size="sm" disabled={busy} onClick={() => start(async () => { const result = await deleteLink(siteId, id); toast(result.ok ? "Link removed. Its visits are kept" : result.error); })}>Remove</Button>}</span>;
}
