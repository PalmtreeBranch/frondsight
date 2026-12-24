"use client";
import { ArrowDown01Icon, ArrowUp01Icon } from "@hugeicons/core-free-icons";
import { useCallback, useEffect, useRef, useState } from "react";
import { editSegment, removeSegment, saveSegment, shiftSegment } from "@/app/actions/segments";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { Input } from "@/components/arc/input/input";
import { Icon } from "@/components/arc/lib/icons";
import { Popover, PopoverTrigger } from "@/components/arc/popover/popover";
import { Skeleton } from "@/components/arc/skeleton/skeleton";
import { filterWords } from "@/lib/labels.ts";
import type { Titles } from "@/lib/query/conditions.ts";
import { SEGMENT_NAME, testsOf, type Filters, type FilterTest } from "@/lib/query/filters.ts";
import type { Segment } from "@/lib/segments.ts";
import { useAct } from "./act";
import { useTitles } from "./event-titles";
import type { Bar } from "./filter-editor";
import { Panel, pop } from "./panel";
import { useToast } from "./providers";
import styles from "./segments.module.css";
import { ui } from "./ui";

/** Filters in words, one after the other. */
export const inWords = (filters: Filters, bar: Pick<Bar, "noun" | "called">, whole = false, titles?: Titles): string => testsOf(filters).map(test => { const { name, value } = filterWords(test, bar.noun, bar.called?.[test.key], whole, titles); return `${name} ${value}`; }).join(", ");
/** The filters of an address, as they are kept. */
export const filtersIn = (tests: FilterTest[]): Record<string, string[]> => Object.fromEntries(tests.map(({ name, values }) => [name, values]));

/** What a new one could be called, so that whoever is in a hurry only presses Enter. */
function suggested(tests: FilterTest[], on: string | undefined, titles: Titles): string {
  const words = [...(on ? [on] : []), ...tests.map(test => { const { name, value } = filterWords(test, undefined, undefined, false, titles); return test.test === "is" ? value : `${name} ${value}`; })].join(", "), signs = [...words];
  return signs.length > SEGMENT_NAME ? `${signs.slice(0, SEGMENT_NAME - 1).join("").trimEnd()}…` : words;
}
/** Gives the filters of the page a name. `on` is the segment that they stand on. */
export function SaveSegment({ bar, tests, on, label = "Save as segment", onSaved }: { bar: Bar; tests: FilterTest[]; on?: Pick<Segment, "id" | "name">; label?: string; onSaved: (id: string, name: string) => void }) {
  const [open, setOpen] = useState(false), titles = useTitles(), { busy, error, setError, act } = useAct(), toast = useToast();
  return <Popover open={open} onOpenChange={next => { setOpen(next); setError(undefined); }}>
    <PopoverTrigger asChild><Button variant="ghost" size="sm">{label}</Button></PopoverTrigger>
    <Panel align="start" aria-label={label} onOpenAutoFocus={event => { event.preventDefault(); (event.currentTarget as HTMLElement).querySelector("input")?.select(); }}>
      <form className={pop} onSubmit={event => { event.preventDefault(); const name = String(new FormData(event.currentTarget).get("name") ?? ""); act(() => saveSegment(bar.siteId, { name, filters: filtersIn(tests), on: on?.id }), ({ id }) => { setOpen(false); toast("Segment saved"); onSaved(id, name.trim()); }); }}>
        <Input label="Name of the segment" name="name" defaultValue={suggested(tests, on?.name, titles)} maxLength={SEGMENT_NAME} required autoComplete="off" description="Everybody who can open this site can then choose it, on every page." />
        {error && <Alert tone="danger" title={error} />}
        <div><Button type="submit" size="sm" loading={busy}>Save</Button></div>
      </form>
    </Panel>
  </Popover>;
}

/** The two ways out of changing a segment, above the filters that it gets. */
export function ChangeSegment({ bar, tests, segment, onDone }: { bar: Bar; tests: FilterTest[]; segment: Pick<Segment, "id" | "name">; onDone: () => void }) {
  const { busy, error, act } = useAct(), toast = useToast();
  return <div className={ui.stack} style={{ gap: 8 }}>
    <div className={styles.changing}><p>You are changing the segment “{segment.name}”. It gets the filters below, for everybody who uses it.</p>
      <div className={ui.row}><Button size="sm" loading={busy} onClick={() => act(() => editSegment(bar.siteId, segment.id, { filters: filtersIn(tests) }), () => { toast("Segment changed"); onDone(); })}>Save changes</Button><Button variant="ghost" size="sm" disabled={busy} onClick={onDone}>Cancel</Button></div></div>
    {error && <Alert tone="danger" title={error} />}
  </div>;
}

type Kept = Segment & { /** What else goes by it, each in a sentence. */ uses: string[] };
/** Every segment of the site: another name, another place in the menu, other filters, or away with it. */
export function SegmentsDialog({ bar, onClose, onChange, focus }: { bar: Bar; onClose: () => void; /** Leaves for the page, where its filters are changed. */ onChange: (segment: Segment) => void; /** What gets the focus afterwards. */ focus: string }) {
  const titles = useTitles(), [rows, setRows] = useState<Kept[] | null>(null), [failed, setFailed] = useState(false), [open, setOpen] = useState<{ id: string; what: "name" | "delete" } | null>(null), { busy, error, setError, act } = useAct(), list = useRef<HTMLUListElement>(null), [next, setNext] = useState<string | null>(null), toast = useToast();
  const load = useCallback(async () => {
    try { const answer = await fetch(`/api/app/${bar.siteId}/segments`, { cache: "no-store" }); if (!answer.ok) throw new Error(); setRows((await answer.json()).segments); setFailed(false); } catch { setFailed(true); }
  }, [bar.siteId]);
  useEffect(() => { load(); }, [load]);
  // Whatever was pressed has often left with its row, so whoever works with the keyboard goes on beside it.
  useEffect(() => { if (!next || busy) return; (list.current?.querySelector<HTMLElement>(`[data-at="${next}"]`) ?? list.current?.querySelector<HTMLElement>("button"))?.focus(); setNext(null); }, [next, busy]);
  const close = (id: string, at: string) => { setNext(`${id} ${at}`); setOpen(null); setError(undefined); }, after = (id: string, at: string) => async () => { await load(); close(id, at); };
  const all = rows ?? [];
  return <Dialog open onOpenChange={shown => { if (!shown) onClose(); }}>
    <DialogContent title="Segments" description="Filters with a name. Everybody who can open this site can choose them, in this order." onCloseAutoFocus={event => { event.preventDefault(); document.getElementById(focus)?.focus(); }} onEscapeKeyDown={event => { if (open) { event.preventDefault(); close(open.id, open.what); } }}>
      <div className={ui.stack}>
        {failed && <Alert tone="danger" title="The segments could not be read."><Button variant="secondary" size="sm" onClick={load}>Try again</Button></Alert>}
        {error && !open && <Alert tone="danger" title={error} />}
        {!rows && !failed && <Skeleton label="Loading the segments" lines={4} />}
        {rows?.length === 0 && <p className={ui.hint}>There are none yet. Filter a page and choose “Save as segment”.</p>}
        {all.length > 0 && <ul ref={list} className={styles.list}>{all.map((item, at) => <li key={item.id}>
          {open?.id === item.id && open.what === "name" ? <form className={styles.rename} onSubmit={event => { event.preventDefault(); const name = String(new FormData(event.currentTarget).get("name") ?? ""); act(() => editSegment(bar.siteId, item.id, { name }), after(item.id, "name")); }}>
            <Input label={`New name for “${item.name}”`} name="name" defaultValue={item.name} maxLength={SEGMENT_NAME} required autoComplete="off" autoFocus onFocus={event => event.currentTarget.select()} />
            {error && <Alert tone="danger" title={error} />}
            <div className={ui.row}><Button type="submit" size="sm" loading={busy}>Save</Button><Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => close(item.id, "name")}>Cancel</Button></div>
          </form> : open?.id === item.id ? <div className={styles.rename} role="group" aria-label={`Delete “${item.name}”?`}>
            <p>Delete “{item.name}”? Nobody can choose it any more. Your visits and numbers stay as they are.</p>
            {item.uses.map(line => <p key={line} className={ui.hint}>{line}</p>)}
            {error && <Alert tone="danger" title={error} />}
            <div className={ui.row}><Button variant="danger" size="sm" loading={busy} onClick={() => act(() => removeSegment(bar.siteId, item.id), async () => { await load(); close((all[at + 1] ?? all[at - 1])?.id ?? "", "name"); toast("Segment deleted"); })}>Delete segment</Button><Button variant="secondary" size="sm" autoFocus disabled={busy} onClick={() => close(item.id, "delete")}>Keep it</Button></div>
          </div> : <>
            <div className={ui.itemText}><strong>{item.name}</strong><span className={styles.words} title={inWords(item.filters, bar, true, titles)}>{inWords(item.filters, bar, false, titles) || "Without filters. It fits everybody."}</span></div>
            <div className={styles.tools}>
              <Button data-at={`${item.id} name`} variant="ghost" size="sm" aria-label={`Rename ${item.name}`} disabled={busy} onClick={() => { setError(undefined); setOpen({ id: item.id, what: "name" }); }}>Rename</Button>
              <Button variant="ghost" size="sm" aria-label={`Change the filters of ${item.name}`} disabled={busy} onClick={() => onChange(item)}>Change</Button>
              <Button data-at={`${item.id} delete`} variant="ghost" size="sm" aria-label={`Delete ${item.name}`} disabled={busy} onClick={() => { setError(undefined); setOpen({ id: item.id, what: "delete" }); }}>Delete</Button>
              {all.length > 1 && <span className={styles.order}>{([[-1, "up", ArrowUp01Icon, at === 0], [1, "down", ArrowDown01Icon, at === all.length - 1]] as const).map(([by, word, icon, end]) => <Button key={word} data-at={`${item.id} ${word}`} variant="ghost" size="sm" iconOnly aria-label={`Move ${item.name} ${word}`} disabled={end || busy} onClick={() => act(() => shiftSegment(bar.siteId, item.id, by), after(item.id, at + by === 0 ? "down" : at + by === all.length - 1 ? "up" : word))}><Icon icon={icon} size={16} /></Button>)}</span>}
            </div></>}
        </li>)}</ul>}
      </div>
    </DialogContent>
  </Dialog>;
}
