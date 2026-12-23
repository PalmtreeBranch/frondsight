"use client";
import { useState } from "react";
import { switchNewSites } from "@/app/actions/notes";
import { useAct } from "@/components/app/act";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import { Switch } from "@/components/arc/switch/switch";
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
  const { busy, error, act } = useAct();
  return <><Switch label="Note when another site sends visitors for the first time" checked={on} disabled={busy} onCheckedChange={next => act(() => switchNewSites(siteId, next))} />{error && <Alert tone="danger" title={error} />}</>;
}
