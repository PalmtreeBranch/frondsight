"use client";
import { useState } from "react";
import { removeNote, showNote } from "@/app/actions/notes";
import { useAct } from "@/components/app/act";
import { ConfirmDialog } from "@/components/app/confirm";
import { useToast } from "@/components/app/providers";
import { cx, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { clock, count, money, several } from "@/lib/format.ts";
import { dayText } from "@/lib/history/plan.ts";
import type { Brought } from "@/lib/notes/brought.ts";
import type { Shown } from "@/lib/notes/post.ts";
import { KINDS, SOURCES, type Note } from "@/lib/notes/types.ts";
import { NoteForm } from "./form";
import { REMOVE } from "./kinds.ts";
import styles from "./notes.module.css";

const BY = { person: "", key: "by a program with a key", app: "by a connected app", source: "", self: "" };
/** Who wrote it, for members. Somebody who has left the workspace is not named. */
const writtenBy = ({ by, author, source }: Note) => (by === "source" ? (source ? `from ${SOURCES[source]}` : "") : by === "person" ? (author ? `by ${author}` : "") : BY[by]);

export function NoteItem({ siteId, note, timezone, currency, editable, withDay, onChanged }: { siteId: string; note: Note; timezone: string; currency: string; editable: boolean; /** Outside of the box of a day. */ withDay?: boolean; onChanged?: () => void }) {
  const { error, act } = useAct(), toast = useToast(), [writing, setWriting] = useState(false), [asking, setAsking] = useState(false), [more, setMore] = useState<{ behind: Shown; brought: Brought | null } | "loading" | "failed" | null>(null);
  const ours = note.by !== "source" && note.by !== "self", when = [withDay && dayText(note.day), note.at && clock(new Date(note.at), timezone)].filter(Boolean).join(", "), about = [KINDS[note.kind], when, note.service && note.service !== note.title ? note.service : null, writtenBy(note), note.hidden && "hidden from the charts"].filter(Boolean).join(" · ");
  const ask = async () => {
    if (more && more !== "failed") return setMore(null);
    setMore("loading");
    try { const answer = await fetch(`/api/app/${encodeURIComponent(siteId)}/notes?note=${note.id}`); if (!answer.ok) throw new Error(); const found = await answer.json(); setMore(found); if (found.behind.state === "gone") onChanged?.(); } catch { setMore("failed"); }
  };
  if (writing) return <NoteForm siteId={siteId} timezone={timezone} day={note.day} note={note} onDone={() => { setWriting(false); onChanged?.(); }} onCancel={() => setWriting(false)} />;
  return <div>
    <div className={cx(ui.item, styles.item)}><div className={ui.itemText}><strong className={ui.breakAll}>{note.link ? <a className={ui.link} href={note.link} target="_blank" rel="noreferrer">{note.title}</a> : note.title}</strong><span className={ui.hint}>{about}</span></div>
      <div className={ui.itemActions}>{note.kind !== "commit" && <Button size="sm" variant="ghost" loading={more === "loading"} aria-expanded={!!more && more !== "loading"} onClick={() => void ask()}>What it brought</Button>}
        {editable && <DropdownMenu label="More" name={`More for ${note.title}`} items={[...(ours ? [{ label: "Change", onSelect: () => setWriting(true) }] : []), { label: note.hidden ? "Show on the charts" : "Hide from the charts", onSelect: () => act(() => showNote(siteId, note.id, note.hidden), () => { toast(note.hidden ? "The note is back on the charts" : "The note is hidden"); onChanged?.(); }) }, { label: "Delete", destructive: true, separatorBefore: true, onSelect: () => setAsking(true) }]} />}</div></div>
    {error && <Alert tone="danger" title={error} />}
    {more === "failed" && <Alert tone="danger" title="The numbers could not be read. Try again in a moment." />}
    {more && typeof more === "object" && <div className={cx(ui.stack, styles.panel)}><Behind {...more.behind} />{more.brought ? <Effect {...more.brought} currency={currency} /> : more.behind.state !== "gone" && <p className={ui.hint}>This is still to come.</p>}</div>}
    <ConfirmDialog open={asking} onOpenChange={setAsking} {...REMOVE} action={async () => { const answer = await removeNote(siteId, note.id); if (answer.ok) onChanged?.(); return answer; }} />
  </div>;
}

/** What a stranger wrote, as plain text in quotation marks. */
function Behind({ state, title, text }: Shown) {
  if (state === "gone") return <Alert tone="info" title="The post is gone, so its note went with it." />;
  if (state === "silent") return <p className={ui.hint}>The post itself could not be asked for just now.</p>;
  return state === "there" && (title || text) ? <blockquote className={styles.said}>“{[title, text].filter(Boolean).join("\n")}”</blockquote> : null;
}
function Effect({ of, name, estimate, hours, running, after, before, currency }: Brought & { currency: string }) {
  const part = Math.max(1, Math.round(hours)), rows = ([["Visitors", "visitors"], ["Direct visitors", "direct"], ["Leads", "leads"], ["New accounts", "signups"], ["New paying", "customers"]] as const).filter(([, key]) => key !== "direct" || of !== "link").filter(([, key]) => key === "visitors" || after[key] || before[key]);
  return <>
    <table className={styles.effect} aria-label="What it brought"><thead><tr><th scope="col"><span className={ui.muted}>Visits and results</span></th><th scope="col">{several(part, "hour")} before</th><th scope="col">{running ? "Since then" : `${several(part, "hour")} after`}</th></tr></thead><tbody>
      {rows.map(([label, key]) => <tr key={key}><th scope="row">{label}</th><td>{count(before[key])}</td><td>{count(after[key])}</td></tr>)}
      {after.revenue !== null && (after.revenue > 0 || (before.revenue ?? 0) > 0) && <tr><th scope="row">Revenue</th><td>{money(before.revenue ?? 0, currency)}</td><td>{money(after.revenue, currency)}</td></tr>}
    </tbody></table>
    <p className={ui.hint}>{of === "link" ? `Counted by the link “${name}”.` : of === "service" ? `${estimate ? "An estimate: e" : "E"}verything that came from ${name} in this time.` : "Everything on the site in this time, whether it had to do with it or not."}</p>
  </>;
}
