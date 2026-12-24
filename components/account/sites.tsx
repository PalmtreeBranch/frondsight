"use client";
import { ArrowDown01Icon, ArrowUp01Icon, DragDropVerticalIcon } from "@hugeicons/core-free-icons";
import { Reorder, useDragControls, useReducedMotion } from "motion/react";
import Link from "next/link";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { orderSites } from "@/app/actions/account";
import { useAct } from "@/components/app/act";
import { SiteTile, type Tiled } from "@/components/app/site-tile";
import { cx, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Icon } from "@/components/arc/lib/icons";
import styles from "./sites.module.css";

/** A site as somebody finds it among theirs. `place` is its workspace, where there are any. */
export interface MySite extends Tiled { hosts: string[]; place?: string; role: string; clock: string; since: string }

/**
 * A row in a hand gets the place that it hangs over in each frame, however fast it goes and however far the page moves under it.
 * The library goes by one place at a time and only while the pointer moves, so in a long list a row came to lie far from where
 * it was let go.
 */
function usePull(onPlace: (to: number) => void) {
  const told = useRef(onPlace), frame = useRef(0), end = () => cancelAnimationFrame(frame.current);
  useEffect(() => { told.current = onPlace; });
  useEffect(() => end, []);
  const begin = (row: HTMLElement) => {
    const go = () => {
      const list = row.parentElement, rows = [...(list?.children ?? [])] as HTMLElement[], here = rows.indexOf(row); if (!list || here < 0) return;
      // Where the others lie, without what moves them at the moment. The row itself lies elsewhere than it hangs.
      const middle = (n: number) => rows[n].offsetTop + rows[n].offsetHeight / 2, top = row.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientTop + rows[0].offsetTop; let to = here;
      while (to < rows.length - 1 && top + row.offsetHeight > middle(to + 1)) to++;
      while (to > 0 && top < middle(to - 1)) to--;
      if (to !== here) told.current(to);
      frame.current = requestAnimationFrame(go);
    };
    end(); go();
  };
  return { begin, end };
}

/**
 * The sites of one person, in the order that every list of theirs has. A row is dragged by its handle. With the keyboard the
 * handle takes it, the arrows move it, and the handle puts it down again. Where there is little room, two buttons move it by
 * one place. Each change is kept at once.
 */
export function MySites({ sites }: { sites: MySite[] }) {
  const uid = useId(), { busy, error, setError, act } = useAct(), given = sites.map(({ id }) => id), of = given.join("\n");
  // What was moved counts until the page has it, and from then on the page does: another tab can have changed the order too.
  const [moved, setMoved] = useState<{ of: string; ids: string[] }>(), ids = moved && (busy || moved.of === of) ? moved.ids : given;
  const [held, setHeld] = useState<{ id: string; from: string[]; keys: boolean }>(), [told, setTold] = useState("");
  const rows = ids.flatMap(id => sites.find(site => site.id === id) ?? []), name = (id: string) => sites.find(site => site.id === id)?.name ?? "";
  const place = (id: string, list = ids) => `place ${list.indexOf(id) + 1} of ${list.length}`, sort = (list: string[]) => setMoved({ of, ids: list });

  const keep = (from: string[], next: string[]) => { if (from.join("\n") !== next.join("\n")) act(() => orderSites(next), undefined, problem => { setMoved(undefined); setTold(""); setError(problem); }); };
  const take = (id: string, keys: boolean) => { setHeld({ id, from: ids, keys }); if (keys) setTold(`${name(id)} taken, ${place(id)}.`); };
  const put = (id: string) => { if (held?.id !== id) return; setHeld(undefined); keep(held.from, ids); if (held.keys) setTold(`${name(id)} put down, ${place(id)}.`); };
  const move = (id: string, to: number) => { const list = ids.filter(other => other !== id); list.splice(to, 0, id); sort(list); return list; };
  const say = (id: string, list: string[]) => { setTold(`${name(id)}, ${place(id, list)}.`); return list; };

  const keys = (id: string) => (event: KeyboardEvent) => {
    if (held?.id !== id || event.altKey || event.ctrlKey || event.metaKey) return;
    const at = ids.indexOf(id), last = ids.length - 1, to = event.key === "ArrowUp" ? at - 1 : event.key === "ArrowDown" ? at + 1 : event.key === "Home" ? 0 : event.key === "End" ? last : undefined;
    if (event.key === "Escape") { event.preventDefault(); sort(held.from); setHeld(undefined); setTold(`${name(id)} is back, ${place(id, held.from)}.`); }
    else if (to !== undefined) { event.preventDefault(); if (to !== at && to >= 0 && to <= last) say(id, move(id, to)); }
  };
  const step = (id: string, by: number) => (event: MouseEvent<HTMLButtonElement>) => {
    const row = event.currentTarget.closest("li"); keep(ids, say(id, move(id, ids.indexOf(id) + by)));
    // At either end the button that was pressed has nothing more to do, and the focus goes to the other one.
    requestAnimationFrame(() => { const buttons = [...(row?.querySelectorAll<HTMLButtonElement>("[data-step]") ?? [])]; (by < 0 ? buttons : buttons.reverse()).find(button => !button.disabled)?.focus(); });
  };

  return <div className={ui.stack}>
    <Reorder.Group as="ul" axis="y" values={ids} onReorder={() => {}} className={cx(ui.group, styles.rows)}>
      {rows.map((site, index) => <Row key={site.id} site={site} movable={rows.length > 1} held={held?.id === site.id} described={`${uid}-how`}
        onTake={byKeys => take(site.id, byKeys)} onPlace={to => { if (held?.id === site.id) move(site.id, to); }} onPut={() => put(site.id)} onKeyDown={keys(site.id)}
        onUp={index > 0 ? step(site.id, -1) : undefined} onDown={index < rows.length - 1 ? step(site.id, 1) : undefined} />)}
    </Reorder.Group>
    <span id={`${uid}-how`} className={ui.unseen}>Press Space to take the site, the arrow keys to move it, and Space to put it down. Escape puts it back.</span>
    <span className={ui.unseen} role="status">{told}</span>
    {error && <Alert tone="danger" title={error} className={styles.problem} />}
  </div>;
}

function Row({ site, movable, held, described, onTake, onPlace, onPut, onKeyDown, onUp, onDown }: { site: MySite; movable: boolean; held: boolean; /** The id of the words that say how it is moved. */ described: string; onTake: (byKeys: boolean) => void; /** It hangs over another place. */ onPlace: (to: number) => void; onPut: () => void; onKeyDown: (event: KeyboardEvent) => void; onUp?: (event: MouseEvent<HTMLButtonElement>) => void; onDown?: (event: MouseEvent<HTMLButtonElement>) => void }) {
  const drag = useDragControls(), still = useReducedMotion(), pulled = useRef(false), row = useRef<HTMLLIElement>(null), pull = usePull(onPlace), { name, hosts, place, role, clock, since } = site;
  // Without a tab stop of its own: the handle has the keys, and also takes the press of a screen reader, which is a click without a pointer.
  return <Reorder.Item as="li" ref={row} value={site.id} tabIndex={undefined} dragListener={false} dragControls={drag} transition={still ? { duration: 0 } : undefined} data-held={held || undefined} className={cx(ui.item, styles.row)}
    onDragStart={() => { pulled.current = true; onTake(false); pull.begin(row.current!); }} onDragEnd={() => { pull.end(); pulled.current = false; onPut(); }}>
    {movable && <Button variant="ghost" size="sm" iconOnly className={cx(ui.handle, styles.handle)} aria-label={`Move ${name}`} aria-pressed={held} aria-describedby={described} onPointerDown={event => drag.start(event)} onKeyDown={onKeyDown}
      onClick={event => { if (event.detail === 0) { if (held) onPut(); else onTake(true); } }} onBlur={() => { if (!pulled.current) onPut(); }}><Icon icon={DragDropVerticalIcon} /></Button>}
    <SiteTile {...site} />
    <div className={cx(ui.itemText, ui.grow)}><Link className={ui.rowLink} href={`/${site.id}`}>{name}</Link>
      <span className={ui.hint}>{hosts.length ? `${hosts[0]}${hosts.length > 1 ? ` and ${hosts.length - 1} more` : ""}` : "No domain yet"}</span>
      <span className={ui.hint}>{place && `${place}. `}Your role: {role}. {clock}. Added {since}.</span></div>
    {movable && <div className={styles.steps}>
      <Button variant="secondary" size="sm" data-step="" disabled={!onUp} aria-label={`Move ${name} up`} onClick={onUp}><Icon icon={ArrowUp01Icon} />Move up</Button>
      <Button variant="secondary" size="sm" data-step="" disabled={!onDown} aria-label={`Move ${name} down`} onClick={onDown}><Icon icon={ArrowDown01Icon} />Move down</Button>
    </div>}
  </Reorder.Item>;
}
