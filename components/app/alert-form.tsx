"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { saveRule, testRule } from "@/app/actions/alerts";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { Input } from "@/components/arc/input/input";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import type { AlertDraft, FormProps, Place } from "@/lib/alerts/form.ts";
import { nameFor, wordsFor, type EventConfig, type Kind } from "@/lib/alerts/kinds.ts";
import type { Preview, Tried } from "@/lib/alerts/preview.ts";
import { useAct } from "./act";
import styles from "./alert-form.module.css";
import { MessagePreview, WordFields, type OwnWords, type PreviewState } from "./alert-message";
import { finished, isReady, KindSelect, WhenFields, type Config } from "./alert-when";
import { useProps } from "./condition-fields";
import { LinkButton } from "./link-button";
import { useToast } from "./providers";
import { cx, ui } from "./ui";

/** What the alert as it stands would send, asked for again a moment after the last change. */
function usePreview(siteId: string, body: string | null): PreviewState {
  const [state, setState] = useState<{ of?: string; result?: Preview; error?: string }>({});
  useEffect(() => {
    if (!body) return;
    const stop = new AbortController(), timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/app/${siteId}/alert`, { method: "POST", signal: stop.signal, headers: { "content-type": "application/json" }, body }), answer = await response.json();
        setState(before => (response.ok ? { of: body, result: answer } : { ...before, of: body, error: answer.error }));
      } catch { if (!stop.signal.aborted) setState(before => ({ ...before, of: body, error: "The preview could not be made. It comes back with your next change." })); }
    }, 350);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [siteId, body]);
  return { result: state.result, error: state.error, fresh: state.of === body };
}

const listed = (names: string[]) => new Intl.ListFormat("en-GB").format(names);
const WAYS: Record<Place["kind"], string> = { slack: "Chat", mail: "Mail", hook: "Web address", phone: "Phones and browsers" };
/** Where all alerts of the site go, or places of its own. */
function WhereFields({ siteId, places, share, where, onChange }: Pick<FormProps, "siteId" | "places" | "share"> & { where: string[] | null; onChange: (where: string[] | null) => void }) {
  const usual = places.filter(way => way.on), reached = usual.filter(way => !way.not), settings = share && <Link className={ui.link} href={`/${siteId}/settings?tab=notifications`}>{places.some(way => way.kind !== "mail") || usual.length ? "Change where they go" : "Set up Slack, mail or a web address"}</Link>;
  return <>
    <div className={styles.choice}><SegmentedControl label="Where to" options={[{ value: "all", label: "Where all alerts go" }, { value: "own", label: "Only here" }]} value={where ? "own" : "all"} onValueChange={next => onChange(next === "own" ? usual.map(way => way.place) : null)} /></div>
    {!where ? <p className={ui.hint}>{reached.length ? `That is ${listed(reached.map(way => way.name))}.` : "No place is set up yet, so nothing would arrive."} {usual.filter(way => way.not).map(way => way.not).join(" ")} {settings}</p>
      : places.length ? <div className={styles.places} role="group" aria-label="Places">{places.map(way => { const closed = !share && way.kind !== "mail" && way.kind !== "phone"; return <Checkbox key={way.place} label={way.name} description={way.not ?? (closed ? "Only whoever may share this site chooses this." : WAYS[way.kind])} disabled={closed && !where.includes(way.place)} checked={where.includes(way.place)} onCheckedChange={on => onChange(on ? [...where, way.place] : where.filter(place => place !== way.place))} />; })}</div>
        : <p className={ui.hint}>There is no place to choose yet. {settings}</p>}
  </>;
}

/** What came of a test, place by place. */
function TestResult({ sent }: { sent: Tried[] }) {
  const arrived = sent.filter(one => one.ok), failed = sent.filter(one => !one.ok);
  return <Alert tone={failed.length ? (arrived.length ? "warning" : "danger") : "success"} title={arrived.length ? `Sent to ${listed(arrived.map(one => one.name))}` : "The test did not arrive"}>{failed.length > 0 && failed.map(one => <span key={one.name} style={{ display: "block" }}>{one.why?.startsWith(one.name) ? one.why : `${one.name}: ${one.why}`}</span>)}</Alert>;
}

/** Makes a new alert, or changes one. */
export function AlertForm({ id, draft, nouns, ...form }: FormProps & { id?: string; draft: AlertDraft; nouns: string }) {
  const { siteId, noun, known, kinds, currency, visits } = form, router = useRouter(), toast = useToast(), saving = useAct(), testing = useAct(), [sent, setSent] = useState<Tried[]>();
  const [kind, setKind] = useState<Kind>(draft.kind), [configs, setConfigs] = useState<Partial<Record<Kind, Config>>>({ [draft.kind]: draft.config }), [words, setWords] = useState<OwnWords>({ own: !!(draft.subject || draft.body), subject: draft.subject, body: draft.body }), [where, setWhere] = useState(draft.where), [name, setName] = useState(draft.name);
  const config = configs[kind] ?? form.start[kind], ready = isReady(kind, config), spoken = { subject: words.own ? words.subject : "", body: words.own ? words.body : "" }, event = kind === "event" ? (config as unknown as EventConfig).event.event : undefined, given = { name, kind, config, ...spoken, where };
  const body = useMemo(() => (ready ? JSON.stringify({ name, kind, config: finished(config), subject: words.own ? words.subject : "", body: words.own ? words.body : "" }) : null), [ready, name, kind, config, words]), state = usePreview(siteId, body), props = useProps(siteId, event, words.own);
  // Whatever changes makes the last test one of something else.
  const change = <T,>(set: (value: T) => void) => (value: T) => { set(value); setSent(undefined); saving.setError(undefined); testing.setError(undefined); }, error = saving.error ?? testing.error, busy = saving.busy || testing.busy;
  /** Words that nobody has touched yet go with the kind. */
  const named = !state.result?.message?.nobody, choose = (next: Kind) => { const untouched = [true, false].some(way => { const before = wordsFor(kind, visits, way); return words.subject === before.subject && words.body === before.body; }); setKind(next); if (words.own && untouched) setWords({ own: true, ...wordsFor(next, visits) }); };
  return <form className={styles.form} onSubmit={e => { e.preventDefault(); setSent(undefined); testing.setError(undefined); saving.act(() => saveRule(siteId, given, id), () => { toast(id ? "Alert changed" : "Alert saved"); router.push(id ? `/${siteId}/alerts/${id}` : `/${siteId}/alerts`); }); }}>
    <div className={styles.fields}>
      <section className={cx(ui.card, styles.card)} aria-label="What it is about">
        <KindSelect kind={kind} kinds={kinds} onChange={change(choose)} />
        <WhenFields key={kind} kind={kind} config={config} onChange={change(next => setConfigs(all => ({ ...all, [kind]: next })))} siteId={siteId} known={known} noun={noun} currency={currency} paid={form.paid} plans={form.plans} />
      </section>
      {!["traffic", "likely", "broken", "shield"].includes(kind) && <section className={cx(ui.card, styles.card)} aria-label="Message"><h2 className={ui.cardTitle}>Message</h2>
        <WordFields kind={kind} visits={visits} named={named} words={words} props={props} problems={words.own && state.fresh ? state.result?.problems : undefined} onChange={change(setWords)} /></section>}
      <section className={cx(ui.card, styles.card)} aria-label="Where to"><h2 className={ui.cardTitle}>Where to</h2>
        <WhereFields siteId={siteId} places={form.places} share={form.share} where={where} onChange={change(setWhere)} />
        <Input label="Name" value={name} maxLength={100} placeholder={nameFor(kind, config, { currency })} description="What it is called in your list. Leave it empty, and it is called as shown." onChange={e => setName(e.target.value)} autoComplete="off" /></section>
      {(error || sent) && <div className={styles.outcome}>{error && <Alert tone="danger" title={error} />}{sent && <TestResult sent={sent} />}</div>}
      <div className={styles.actions}><Button type="submit" loading={saving.busy} disabled={testing.busy}>Save alert</Button>
        <Button variant="secondary" loading={testing.busy} disabled={busy || !ready} onClick={() => { setSent(undefined); saving.setError(undefined); testing.act(() => testRule(siteId, given), result => setSent(result.sent)); }}>Send a test</Button>
        <LinkButton variant="secondary" size="md" href={`/${siteId}/alerts${id ? `/${id}` : ""}`}>Cancel</LinkButton></div>
    </div>
    <MessagePreview state={state} ready={ready} noun={noun} nouns={nouns} />
  </form>;
}
