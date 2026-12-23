"use client";
import Link from "next/link";
import { useState } from "react";
import { readAgreement, saveDetails } from "@/app/actions/workspace";
import { useAct } from "@/components/app/act";
import { useToast } from "@/components/app/providers";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Combobox } from "@/components/arc/combobox/combobox";
import { Dialog, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import { Input } from "@/components/arc/input/input";
import { Skeleton } from "@/components/arc/skeleton/skeleton";
import styles from "./data.module.css";
import { save } from "./data-files";

export interface Accepted { id: string; company: string; country: string; address: string; number: string; by: string; /** As text, to read. */ at: string; /** For the name of a file. */ day: string }
const TEXTS = { terms: { title: "Terms of service", read: "Read the terms" }, dpa: { title: "Data processing agreement", read: "Read the data processing agreement" } };

/** Both texts of one agreement, as they were when somebody accepted them. */
export const Texts = (given: { workspaceId: string; agreement: Accepted }) => <><Read kind="terms" {...given} /><Read kind="dpa" {...given} /></>;
function Read({ workspaceId, agreement: { id, at, by, day }, kind }: { workspaceId: string; agreement: Accepted; kind: keyof typeof TEXTS }) {
  const [text, setText] = useState<string>(), { error, act } = useAct(), { title, read } = TEXTS[kind];
  const keep = () => { const file = URL.createObjectURL(new Blob([text!], { type: "text/plain;charset=utf-8" })); save(file, `${title.toLowerCase().replaceAll(" ", "-")}-${day}.txt`); URL.revokeObjectURL(file); };
  return <Dialog onOpenChange={open => { if (open && !text) act(() => readAgreement(workspaceId, id), texts => setText(texts[kind])); }}>
    <DialogTrigger asChild><Button variant="secondary" size="sm" aria-label={`${read} of ${day}`}>{read}</Button></DialogTrigger>
    <DialogContent title={title} description={`Accepted on ${at}, by ${by}.`} style={{ width: "min(calc(100vw - var(--space-8)), 760px)" }}>
      <div className={ui.form}>
        {text ? <div className={styles.text} role="region" aria-label={title} tabIndex={0}>{text}</div> : error ? <Alert tone="danger" title={error} /> : <Skeleton label="Loading the text" lines={6} />}
        {text && <div><Button onClick={keep}>Save as a file</Button></div>}
      </div>
    </DialogContent>
  </Dialog>;
}

/** Who the agreement is with. Both texts name the company, so other details mean that both are accepted anew. */
export function Details({ workspaceId, agreement, email, countries }: { workspaceId: string; agreement?: Accepted; email: string; countries: string[] }) {
  const [open, setOpen] = useState(false), [country, setCountry] = useState(agreement?.country ?? ""), { busy, error, setError, act } = useAct(), toast = useToast();
  // A country can have got another name since.
  const names = country && !countries.includes(country) ? [country, ...countries] : countries;
  return <Dialog open={open} onOpenChange={next => { setOpen(next); setError(undefined); setCountry(agreement?.country ?? ""); }}>
    <DialogTrigger asChild><Button variant={agreement ? "secondary" : "primary"} size="sm">{agreement ? "Change the details" : "Accept both"}</Button></DialogTrigger>
    <DialogContent title={agreement ? "Change the details" : "Accept both texts"} description="Both texts name your company.">
      <form className={ui.form} onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget), given = (name: string) => String(form.get(name) ?? ""); act(() => saveDetails(workspaceId, { company: given("company"), country, address: given("address"), number: given("number") }), () => { toast("Details saved"); setOpen(false); }); }}>
        <Input label="Company" name="company" defaultValue={agreement?.company} autoComplete="organization" maxLength={200} required />
        <Combobox label="Country" value={country} onValueChange={setCountry} placeholder="Choose a country" emptyMessage="No country has that name." autoComplete="off" options={names.map(name => ({ value: name, label: name }))} />
        <Input label="Address" name="address" defaultValue={agreement?.address} autoComplete="street-address" maxLength={200} />
        <Input label="Registration number" name="number" defaultValue={agreement?.number} autoComplete="off" maxLength={200} />
        <p className={ui.hint}>By saving you accept the <Link className={ui.link} href="/terms" target="_blank">terms of service</Link> and the <Link className={ui.link} href="/dpa" target="_blank">data processing agreement</Link> as they read today, as {email}.{agreement && " What was accepted before is kept."}</p>
        {error && <Alert tone="danger" title={error} />}
        <div><Button type="submit" loading={busy}>Accept and save</Button></div>
      </form>
    </DialogContent>
  </Dialog>;
}
