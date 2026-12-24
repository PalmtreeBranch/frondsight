"use client";
import { useState } from "react";
import { saveProducts } from "@/app/actions/payments";
import { useAct } from "@/components/app/act";
import { useToast } from "@/components/app/providers";
import { cx, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { SearchField } from "@/components/arc/search-field/search-field";
import { count, several } from "@/lib/format.ts";
import type { Choice } from "@/lib/payments/sold.ts";
import styles from "./payments.module.css";

/** From so many on, a name is found faster by typing it. */
const MANY = 12;

/** One account takes the money of several sites, and each of them counts products of its own. Everything is ticked until somebody says something else. */
export function OnlySome({ siteId, id, choice, nameless }: { siteId: string; id: string; choice: Choice; /** What a payment without a product is over there. */ nameless: string | null }) {
  const { products, all, crowded } = choice, { busy, error, act } = useAct(), toast = useToast(), [ticks, setTicks] = useState<Record<string, boolean>>({}), [loose, setLoose] = useState<boolean>(), [find, setFind] = useState("");
  // What is stored has changed, here or somewhere else, and from then on the form shows that.
  const stored = all ? "all" : JSON.stringify([choice.nameless, products.filter(({ counts }) => counts).map(({ id }) => id)]), [had, setHad] = useState(stored);
  if (had !== stored) { setHad(stored); setTicks({}); setLoose(undefined); }
  if (crowded && all) return <p className={cx(ui.hint, styles.inside)}>This account sells more products than anybody ticks one by one, so all of them count here.</p>;
  const on = (product: Choice["products"][number]) => ticks[product.id] ?? product.counts, ticked = products.filter(on), others = loose ?? choice.nameless, wanted = find.trim().toLowerCase(), shown = products.filter(({ id, name }) => !wanted || `${name ?? ""} ${id}`.toLowerCase().includes(wanted));
  const twins = products.flatMap(({ name }) => (name && products.filter(product => product.name === name).length > 1 ? [name] : [])), set = (to: boolean) => setTicks({ ...ticks, ...Object.fromEntries(shown.map(({ id }) => [id, to])) }), these = wanted ? `these ${count(shown.length)}` : "all";
  return <form className={cx(ui.form, styles.inside)} onSubmit={event => { event.preventDefault(); act(() => saveProducts(siteId, id, { shown: products.map(({ id }) => id), ticked: ticked.map(({ id }) => id), nameless: others }), ({ reads }) => toast("Saved", reads ? "The numbers follow in the background." : undefined)); }}>
    <p className={ui.hint}>For an account that takes the money of several sites. What is not ticked does not count here: its payments, refunds and subscriptions leave, and they come back when you tick it again. For that everything is read again, once an hour at most.</p>
    {products.length > 5 && <div className={styles.find}>{products.length > MANY && <SearchField label="Find a product" value={find} onValueChange={setFind} onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} />}
      {shown.length > 1 && <div className={ui.row}><Button variant="secondary" size="sm" disabled={shown.every(on)} onClick={() => set(true)}>Tick {these}</Button><Button variant="secondary" size="sm" disabled={!shown.some(on)} onClick={() => set(false)}>Untick {these}</Button></div>}</div>}
    <div className={cx(ui.checks, styles.products, products.length > MANY && styles.long)} role="group" aria-label="Products that count here">
      {shown.map(product => <Checkbox key={product.id} label={product.name ?? product.id} description={[product.name && twins.includes(product.name) && product.id, product.fresh && "New"].filter(Boolean).join(", ") || undefined} checked={on(product)} onCheckedChange={to => setTicks({ ...ticks, [product.id]: to === true })} />)}
      {!shown.length && <p className={ui.hint}>No product with that name.</p>}
    </div>
    {crowded && <p className={ui.hint}>The account sells more than the {count(products.length)} that stand here. What is not in the list does not count.</p>}
    <Checkbox label="Payments that name no product" description={nameless ?? undefined} checked={others} onCheckedChange={to => setLoose(to === true)} />
    {error && <Alert tone="danger" title={error} />}
    <div className={ui.row}><Button type="submit" loading={busy}>Save</Button><span className={ui.hint}>{others && ticked.length === products.length ? "Everything counts, also what you sell later." : `${count(ticked.length)} of ${several(products.length, "product")}. A new one does not count here until you tick it.`}</span></div>
  </form>;
}
