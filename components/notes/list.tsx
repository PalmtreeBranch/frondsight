"use client";
import { useState } from "react";
import { switchNewSites } from "@/app/actions/notes";
import { SavedSwitch } from "@/components/app/saved-switch";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import type { Note } from "@/lib/notes/types.ts";
import { NoteForm } from "./form";
import { NoteItem } from "./note";

export const NoteList = ({ notes, ...place }: { siteId: string; timezone: string; currency: string; editable: boolean; notes: Note[] }) => <div className={ui.group}>{notes.map(note => <NoteItem key={note.id} note={note} {...place} withDay />)}</div>;

export function AddNote({ siteId, timezone, today }: { siteId: string; timezone: string; today: string }) {
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen}><DialogTrigger asChild><Button size="sm">Add a note</Button></DialogTrigger>
    <DialogContent title="Add a note" description="It stands on the charts at its day.">{open && <NoteForm siteId={siteId} timezone={timezone} day={today} onDone={() => setOpen(false)} />}</DialogContent></Dialog>;
}

export function NewSites({ siteId, on }: { siteId: string; on: boolean }) {
  const [error, setError] = useState<string>();
  return <><SavedSwitch label="Note when another site sends visitors for the first time" on={on} save={next => switchNewSites(siteId, next)} failed={setError} />{error && <Alert tone="danger" title={error} />}</>;
}
