"use client";
import { useState } from "react";
import { saveNote } from "@/app/actions/notes";
import { useAct } from "@/components/app/act";
import { useToast } from "@/components/app/providers";
import { cx, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Input } from "@/components/arc/input/input";
import { Textarea } from "@/components/arc/textarea/textarea";
import { TEXT, type Note } from "@/lib/notes/types.ts";

/** The time of a moment as people here write it into the field: 09:30. */
const timeIn = (at: string | null, timezone: string) => (at ? new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit" }).format(new Date(at)) : "");

export function NoteForm({ siteId, timezone, day, note, onDone, onCancel }: { siteId: string; timezone: string; /** What the field for the day begins with. */ day: string; /** The one to change. Without it a new one is written. */ note?: Note; onDone: () => void; onCancel?: () => void }) {
  const { busy, error, act } = useAct(), toast = useToast(), [text, setText] = useState(note?.text ?? ""), [link, setLink] = useState(note?.link ?? ""), [on, setOn] = useState(note?.day ?? day), [time, setTime] = useState(timeIn(note?.at ?? null, timezone));
  return <form className={cx(ui.card, ui.form)} onSubmit={event => { event.preventDefault(); act(() => saveNote(siteId, note?.id ?? null, { text, link, day: on, time }), ({ added }) => { toast(note ? "The note is changed" : added ? "The note is on the chart" : "This note was there already"); onDone(); }); }}>
    <Textarea label="What happened?" rows={2} maxLength={TEXT.person} value={text} onChange={event => setText(event.target.value)} placeholder="New prices" autoFocus />
    <Input label="Link" type="url" inputMode="url" value={link} onChange={event => setLink(event.target.value)} placeholder="https://" description="To a post on X, LinkedIn, Reddit and the like, and the note shows what it brought. Its time is read from the link where that can be done." autoComplete="off" />
    <div className={ui.pair}><Input label="Day" type="date" value={on} onChange={event => setOn(event.target.value)} required /><Input label="Time" type="time" value={time} onChange={event => setTime(event.target.value)} description={`If it matters. In ${timezone}.`} /></div>
    {error && <Alert tone="danger" title={error} />}
    <div className={ui.row}><Button type="submit" loading={busy} disabled={!text.trim() && !link.trim()}>Save note</Button>{onCancel && <Button variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>}</div>
  </form>;
}
