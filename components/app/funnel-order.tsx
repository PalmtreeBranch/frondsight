"use client";
import { DragDropVerticalIcon } from "@hugeicons/core-free-icons";
import { Reorder, useDragControls, useReducedMotion } from "motion/react";
import { useState } from "react";
import { orderFunnels } from "@/app/actions/site";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import { Icon } from "@/components/arc/lib/icons";
import { useAct } from "./act";
import { useToast } from "./providers";
import { cx, ui } from "./ui";
import styles from "./funnels.module.css";

interface Item { id: string; name: string }
function Row({ item, index, total, onMove }: { item: Item; index: number; total: number; onMove: (by: number) => void }) {
  const drag = useDragControls(), still = useReducedMotion();
  return <Reorder.Item as="li" value={item} tabIndex={undefined} dragListener={false} dragControls={drag} transition={still ? { duration: 0 } : undefined}>
    <Button type="button" variant="ghost" size="sm" iconOnly className={ui.handle} aria-label={`Move ${item.name}, number ${index + 1} of ${total}. Drag it, or press the arrow keys`} onPointerDown={event => drag.start(event)}
      onKeyDown={event => { const by = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0; if (by) { event.preventDefault(); if (index + by >= 0 && index + by < total) onMove(by); } }}><Icon icon={DragDropVerticalIcon} /><span>{index + 1}</span></Button>
    <span title={item.name}>{item.name}</span>{index === 0 && <Badge tone="info">Main funnel</Badge>}
  </Reorder.Item>;
}

/** Puts the funnels that are on in an order. The first one is the main funnel. */
export function FunnelOrder({ siteId, funnels }: { siteId: string; funnels: Item[] }) {
  const [open, setOpen] = useState(false), [items, setItems] = useState(funnels), [moved, setMoved] = useState(""), { busy, error, setError, act } = useAct(), toast = useToast();
  const move = (index: number, by: number) => { const list = [...items], [item] = list.splice(index, 1); list.splice(index + by, 0, item); setItems(list); setMoved(`${item.name} is now number ${index + by + 1} of ${items.length}.`); };
  return <Dialog open={open} onOpenChange={next => { setOpen(next); setError(undefined); setMoved(""); if (next) setItems(funnels); }}>
    <DialogTrigger asChild><Button variant="secondary" size="sm">Order</Button></DialogTrigger>
    <DialogContent title="Order the funnels" description="Drag a funnel, or press the arrow keys on its handle. The first one is the main funnel: the weekly message compares it with the week before, and its steps help to say who is likely to pay.">
      <form className={ui.form} onSubmit={event => { event.preventDefault(); act(() => orderFunnels(siteId, items.map(({ id }) => id)), () => { toast("Order saved"); setOpen(false); }); }}>
        <Reorder.Group as="ol" axis="y" values={items} onReorder={setItems} className={styles.order} layoutScroll>{items.map((item, index) => <Row key={item.id} item={item} index={index} total={items.length} onMove={by => move(index, by)} />)}</Reorder.Group>
        <span className={ui.unseen} role="status">{moved}</span>
        {error && <Alert tone="danger" title={error} />}
        <div className={cx(ui.row)}><Button type="submit" loading={busy}>Save order</Button></div>
      </form>
    </DialogContent>
  </Dialog>;
}
