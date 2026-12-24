"use client";
import { useState } from "react";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { Textarea } from "@/components/arc/textarea/textarea";
import { useToast } from "./providers";

/** Fetches a text when it is asked for and puts it on the clipboard. A browser that refuses shows it instead. */
export function CopyText({ from, label = "Copy as text" }: { from: string; label?: string }) {
  const [busy, setBusy] = useState(false), [text, setText] = useState<string | null>(null), toast = useToast();
  const copy = async () => {
    setBusy(true);
    const read = fetch(from).then(async response => { if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? "The text could not be read. Try again in a moment."); return response.text(); });
    try {
      // Safari only lets a press write to the clipboard, and by the time the text is there the press is over. So it gets a promise.
      const given = typeof ClipboardItem === "undefined" || !navigator.clipboard?.write ? null : navigator.clipboard.write([new ClipboardItem({ "text/plain": read.then(words => new Blob([words], { type: "text/plain" })) })]);
      const words = await read;
      await (given ?? Promise.reject()).catch(() => navigator.clipboard.writeText(words)).then(() => toast("Copied"), () => setText(words));
    } catch (error) { toast(error instanceof TypeError ? "There is no connection. Try again in a moment." : (error as Error).message); }
    setBusy(false);
  };
  return <><Button variant="secondary" size="sm" loading={busy} onClick={copy}>{label}</Button>
    <Dialog open={text !== null} onOpenChange={open => { if (!open) setText(null); }}><DialogContent title="Copy the text" description="Your browser does not let this page copy. Select everything and copy it yourself."><Textarea label="Text" readOnly rows={12} value={text ?? ""} onFocus={event => event.currentTarget.select()} /></DialogContent></Dialog></>;
}
