"use client";
import { useState } from "react";
import { deleteLink, saveLink } from "@/app/actions/growth";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import { Input } from "@/components/arc/input/input";
import { Select } from "@/components/arc/select/select";
import { AD_PLATFORMS } from "@/lib/ads.ts";
import { classify, ruleFor, type ChannelRule } from "@/lib/ingest/channel.ts";
import { PLACES, taggedUrl, tidyTag, type Tag } from "@/lib/links.ts";
import { useAct } from "./act";
import { ConfirmButton } from "./confirm";
import { useToast } from "./providers";
import { cx, ui } from "./ui";

const EMPTY = { utm_campaign: "", utm_content: "", utm_term: "" };

/** Writes an address with tags. The channel it will count as is worked out by the same code that sorts the visits. */
export function LinkBuilder({ siteId, home, place: first, rules, editable }: { siteId: string; home: string; /** Where the link will stand, when somebody said so before they came here. */ place?: string; rules: ChannelRule[]; editable: boolean }) {
  const start = PLACES.find(({ value }) => value === first) ?? PLACES[0], [page, setPage] = useState(home), [place, setPlace] = useState(start.value), [name, setName] = useState(""), [tags, setTags] = useState<Record<Tag, string>>({ ...EMPTY, utm_source: start.source, utm_medium: start.medium });
  const { busy, error, act } = useAct(), toast = useToast(), ads = AD_PLATFORMS.find(platform => platform.place === place);
  const field = (tag: Tag, label: string, description: string, placeholder: string, required = false) => <Input label={label} description={description} placeholder={placeholder} value={tags[tag]} onChange={event => setTags({ ...tags, [tag]: event.target.value })} maxLength={120} autoCapitalize="none" autoComplete="off" spellCheck={false} required={required} />;
  let address = "", problem: string | undefined;
  try { address = taggedUrl(page, tags); } catch (reason) { problem = (reason as Error).message; }
  const said = { utm_source: tidyTag(tags.utm_source), utm_medium: tidyTag(tags.utm_medium), utm_campaign: tidyTag(tags.utm_campaign) };
  const channel = ruleFor(rules, said) ?? classify({ source: said.utm_source, medium: said.utm_medium, campaign: said.utm_campaign });
  return <form className={cx(ui.card, ui.form)} onSubmit={event => {
    event.preventDefault();
    act(() => saveLink(siteId, { name, url: page, tags }), () => { toast("Link saved"); setName(""); setTags({ ...tags, utm_content: "" }); });
  }}>
    <div className={ui.fields}>
      <Input label="Page the link opens" value={page} onChange={event => setPage(event.target.value)} placeholder="https://example.com/pricing" autoCapitalize="none" spellCheck={false} required />
      <Select label="Where will you put it?" value={place} options={PLACES.map(({ value, label }) => ({ value, label }))} onValueChange={next => { const chosen = PLACES.find(item => item.value === next)!; setPlace(next); setTags({ ...tags, utm_source: chosen.source, utm_medium: chosen.medium }); }} />
    </div>
    {ads && <div className={ui.stack} style={{ gap: 8 }}>
      <p>{ads.label} can do this for you. <span className={ui.hint}>{ads.where}</span></p>
      <div className={ui.address}><span>{ads.line}</span><CopyButton value={ads.line} label="Copy" variant="plain" /></div>
      <p className={ui.hint}>Or tag a single link here:</p>
    </div>}
    <div className={ui.fields}>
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

export function LinkActions({ siteId, id, name, url, editable }: { siteId: string; id: string; name: string; url: string; editable: boolean }) {
  return <span className={ui.itemActions} style={{ justifyContent: "flex-end" }}><CopyButton value={url} label="Copy link" iconOnly variant="plain" />{editable && <ConfirmButton label={`Remove ${name}`} title={`Remove "${name}"?`} text="It leaves this list. The address keeps working, and its visits stay in your reports." confirm="Remove link" done="Link removed" action={() => deleteLink(siteId, id)}>Remove</ConfirmButton>}</span>;
}
