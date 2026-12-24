"use client";
import { useState } from "react";
import { joinHosts } from "@/app/actions/site";
import { useAct } from "@/components/app/act";
import { useToast } from "@/components/app/providers";
import { cx, Section, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Input } from "@/components/arc/input/input";
import type { Apart } from "@/lib/ingest/joined.ts";

const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
const few = (names: string[]) => (names.length > 4 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : list(names));

/** The domains between which the id of a visitor who agreed goes along. The code of the guide names them. */
export function OneVisitor({ siteId, hosts, apart, editable }: { siteId: string; hosts: string[]; /** The hosts between which visitors count twice today, and what to name so that they do not. */ apart: Apart | null; editable: boolean }) {
  const [text, setText] = useState(hosts.join(", ")), { busy, error, act } = useAct(), toast = useToast();
  const save = () => act(() => joinHosts(siteId, text), ({ joined, added }) => {
    setText(joined.join(", "));
    toast(joined.length ? "Domains saved" : "Every address counts by itself again", joined.length ? `Copy the code above again, and put it on all of them.${added.length ? ` Visits on ${list(added)} count from now on.` : ""}` : "The code above no longer names any domains.");
  });
  if (!editable && !hosts.length) return null;
  return <Section title="One visitor across these domains" hint="For sites that ask their visitors for a yes. Without this, somebody who agreed on www is new on app, and the ad that brought them gets no credit for a signup there.">
    {editable ? <form className={cx(ui.card, ui.form)} onSubmit={event => { event.preventDefault(); save(); }}>
      {apart && <Alert tone="warning" title="Some visitors may count twice">Visitors agreed to be recognised, and a browser keeps that for each host by itself. So whoever goes between {few(apart.hosts)} is new on each. {apart.known ? "Name" : "If they are yours, name"} {list(apart.name)} here to make them one.</Alert>}
      <Input label="Domains" value={text} onChange={event => setText(event.target.value)} placeholder="example.com, example.org" description="Separate several with a comma. Each one stands for everything below it, so example.com covers www and app too." autoCapitalize="none" autoComplete="off" spellCheck={false} />
      <p className={ui.hint}>Your banner has to name all of them. The code above names them as well, so put it on all of them when this list changes. <a className={ui.link} href="/docs/tracking#one-visitor-on-several-domains">How it works</a></p>
      {error && <Alert tone="danger" title={error} />}
      <div><Button type="submit" variant="secondary" loading={busy}>Save domains</Button></div>
    </form> : <p>{hosts.join(", ")}</p>}
  </Section>;
}
