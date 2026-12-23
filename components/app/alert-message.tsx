"use client";
import { PlusSignIcon } from "@hugeicons/core-free-icons";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Input } from "@/components/arc/input/input";
import { Icon } from "@/components/arc/lib/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/arc/popover/popover";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { Textarea } from "@/components/arc/textarea/textarea";
import { FIELDS } from "@/lib/alerts/fill.ts";
import { fieldsFor, likelyText, trafficText, wordsFor, type Kind } from "@/lib/alerts/kinds.ts";
import type { Preview } from "@/lib/alerts/preview.ts";
import { count, several } from "@/lib/format.ts";
import type { KnownProp } from "@/lib/query/known.ts";
import styles from "./alert-form.module.css";
import { cx, ui } from "./ui";

export interface OwnWords { own: boolean; subject: string; body: string }

/** Our words, or somebody's own with fields in them. A field goes where the cursor stood last. */
export function WordFields({ kind, visits, named, words, props, problems, onChange }: { kind: Kind; visits: boolean; named: boolean; words: OwnWords; props: KnownProp[]; problems?: Preview["problems"]; onChange: (words: OwnWords) => void }) {
  const subject = useRef<HTMLInputElement>(null), body = useRef<HTMLTextAreaElement>(null), last = useRef<"subject" | "body" | null>(null), [open, setOpen] = useState(false), fields = fieldsFor(kind, visits), caret = useRef<{ box: RefObject<HTMLInputElement | HTMLTextAreaElement | null>; at: number } | null>(null);
  // The cursor stands behind what was put in, once the field holds it.
  useEffect(() => { const to = caret.current; if (!to) return; caret.current = null; to.box.current?.focus(); to.box.current?.setSelectionRange(to.at, to.at); }, [words.subject, words.body]);
  const put = (name: string) => {
    // Whoever has not been in one of them yet writes on at the end of the text.
    const where = last.current ?? "body", box = where === "subject" ? subject : body, text = words[where], from = (last.current && box.current?.selectionStart) ?? text.length, to = (last.current && box.current?.selectionEnd) ?? from, field = `${!last.current && /\S$/.test(text) ? " " : ""}{{${name}}}`;
    caret.current = { box, at: from + field.length }; setOpen(false); onChange({ ...words, [where]: text.slice(0, from) + field + text.slice(to) });
  };
  const begin = wordsFor(kind, visits, named), untouched = !words.subject && !words.body;
  return <>
    <div className={styles.choice}><SegmentedControl label="Words" options={[{ value: "ours", label: "Our words" }, { value: "own", label: "Your own words" }]} value={words.own ? "own" : "ours"} onValueChange={next => onChange(next === "own" ? { own: true, ...(untouched ? begin : { subject: words.subject, body: words.body }) } : { ...words, own: false })} /></div>
    {!words.own ? <p className={ui.hint}>They say what is known, and leave out what is not. The preview shows them.</p> : <>
      <Input ref={subject} label="Subject" value={words.subject} maxLength={150} error={problems?.subject} onFocus={() => { last.current = "subject"; }} onChange={event => onChange({ ...words, subject: event.target.value })} autoComplete="off" />
      <Textarea ref={body} label="Text" rows={6} value={words.body} maxLength={2_000} error={problems?.body} onFocus={() => { last.current = "body"; }} onChange={event => onChange({ ...words, body: event.target.value })} description="Plain text. If you leave the subject or the text empty, ours stands there." />
      <div className={styles.words}><Popover open={open} onOpenChange={setOpen}><PopoverTrigger asChild><Button variant="secondary" size="sm"><Icon icon={PlusSignIcon} />Insert a field</Button></PopoverTrigger>
        {/* The field that it goes into takes the focus back itself. */}
        <PopoverContent className={styles.pick} aria-label="Fields" onCloseAutoFocus={event => { if (caret.current) event.preventDefault(); }}>
          {fields.map(name => <button key={name} type="button" className={ui.option} onClick={() => put(name)}><span>{FIELDS[name].label}</span><i>{FIELDS[name].example}</i></button>)}
          {kind === "event" && props.map(prop => <button key={prop.key} type="button" className={ui.option} onClick={() => put(`property:${prop.key}`)}><span>{prop.key}</span><i>{prop.values[0]?.value ?? "Property"}</i></button>)}
        </PopoverContent></Popover>
        <span className={ui.hint}>A field in two braces is filled in when the message goes out.</span></div>
    </>}
  </>;
}

const LIVELY = 10;
/** How often it would have sent something, in a sentence. */
function often({ times, messages, more }: NonNullable<Preview["often"]>): string {
  if (!times) return "Nothing like this happened in the last 30 days.";
  if (messages === times) return `This would have sent ${several(messages, "message")} in the last 30 days.`;
  return `It happened ${more ? "more than " : ""}${several(times, "time")} in the last 30 days. That would have been ${several(messages, "message")}, because what comes within a minute goes into one.`;
}

export interface PreviewState { result?: Preview; error?: string; /** It is about what stands in the form right now. */ fresh: boolean }
/** What will arrive, made with the latest thing that really happened. It stands beside the form, so every change shows there. */
export function MessagePreview({ state: { result, error, fresh }, ready, noun, nouns }: { state: PreviewState; ready: boolean; noun: string; nouns: string }) {
  const { often: had, accounts, traffic, likely, message } = result ?? {}, daily = had ? Math.round(had.messages / 30) : 0;
  const sentence = !ready ? "Choose what it is about, and the message appears here." : error && fresh ? error : !result ? "Looking at the last 30 days…" : had ? often(had)
    : accounts !== undefined ? accounts ? `${count(accounts)} ${accounts === 1 ? `${noun} matches` : `${nouns} match`} now, and ${accounts === 1 ? "is" : "are"} in the list. Messages go out about those that come after.` : `No ${noun} matches now.`
      : traffic ? trafficText(traffic) : likely ? likelyText(likely, noun, nouns) : "";
  return <aside className={cx(ui.card, styles.preview)} aria-label="Preview">
    <h2 className={ui.cardTitle}>Preview</h2>
    <p className={cx(ui.hint, ready && !fresh && styles.pending)} role="status" hidden={!sentence}>{sentence}</p>
    {ready && daily >= LIVELY && <Alert tone="info" title={`About ${count(daily)} messages a day`}>Add a condition to hear only of what matters. After twenty in an hour, the rest are counted in one message.</Alert>}
    {ready && message && <div className={cx(styles.message, !fresh && styles.pending)}>
      <p className={styles.subject}>{message.subject}</p>
      {message.body.length > 0 && <p className={styles.body}>{message.body.map((part, i) => (part.url ? <span key={i} className={styles.go}>{part.text}</span> : <span key={i}>{part.text}</span>))}</p>}
      {message.lines.length > 0 && <ul className={styles.lines}>{message.lines.map((line, i) => <li key={i}>{line}</li>)}</ul>}
      {message.footer && <p className={styles.foot}>{message.footer}</p>}
      {message.link && <p className={styles.go}>{message.link}</p>}
    </div>}
    {ready && message && <p className={cx(ui.hint, ui.small)}>{message.from}</p>}
  </aside>;
}
