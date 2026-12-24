"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { daysText } from "@/lib/history/plan.ts";
import { carry } from "@/lib/href.ts";
import type { Note } from "@/lib/notes/types.ts";
import { NoteForm } from "./form";
import { NoteItem } from "./note";

interface Told { notes: Note[]; more: boolean; unusual: string | null; ordinary: string | null }

/** What happened on a day, or in the stretch of days that a mark stands for. */
export function NotesBox({ siteId, timezone, currency, editable, from, to, filtered = false, writing: begins = false, onClose }: { siteId: string; timezone: string; currency: string; editable: boolean; from: string; to: string; /** The chart shows only some visitors, so nothing is said about all of them. */ filtered?: boolean; /** Opens with the form. */ writing?: boolean; onClose: () => void }) {
  const search = useSearchParams(), [told, setTold] = useState<Told | "failed" | null>(null), [round, setRound] = useState(0), [writing, setWriting] = useState(begins), again = () => setRound(now => now + 1);
  useEffect(() => {
    const stop = new AbortController();
    fetch(`/api/app/${encodeURIComponent(siteId)}/notes?from=${from}&to=${to}`, { signal: stop.signal }).then(answer => (answer.ok ? answer.json() : Promise.reject(new Error()))).then(setTold, () => { if (!stop.signal.aborted) setTold("failed"); });
    return () => stop.abort();
  }, [siteId, from, to, round]);
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}><DialogContent title={daysText([[from, to]])} description="What happened, and what it brought.">
    <div className={ui.stack}>
      {writing ? <NoteForm siteId={siteId} timezone={timezone} day={to} onDone={() => { setWriting(false); again(); }} onCancel={() => setWriting(false)} /> : editable && <div className={ui.row}><Button variant="secondary" size="sm" onClick={() => setWriting(true)}>Add a note</Button></div>}
      {told === null ? <p className={ui.hint} role="status">Reading the notes</p> : told === "failed" ? <><Alert tone="danger" title="The notes could not be read." /><div className={ui.row}><Button variant="secondary" size="sm" onClick={() => { setTold(null); again(); }}>Try again</Button></div></> : <>
        {!filtered && (told.unusual ? <Alert tone="info" title={told.unusual} /> : told.ordinary && <p className={ui.hint}>{told.ordinary}</p>)}
        {told.notes.length > 0 ? <div className={ui.group}>{told.notes.map(note => <NoteItem key={note.id} siteId={siteId} note={note} timezone={timezone} currency={currency} editable={editable} withDay={from !== to} onChanged={again} />)}</div> : !writing && <p className={ui.hint}>Nobody has written anything about {from === to ? "this day" : "these days"} yet.</p>}
        <p className={ui.hint}>{told.more ? "These are the latest 50. " : ""}<Link className={ui.link} href={carry(`/${siteId}/notes`, search)}>All notes</Link></p>
      </>}
    </div>
  </DialogContent></Dialog>;
}
