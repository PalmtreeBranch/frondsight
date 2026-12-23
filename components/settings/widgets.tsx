"use client";
import { useState } from "react";
import { endSharing, makeWidget } from "@/app/actions/shares";
import { useAct } from "@/components/app/act";
import { ConfirmButton } from "@/components/app/confirm";
import { Section, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import { Input } from "@/components/arc/input/input";
import { Select } from "@/components/arc/select/select";
import { Switch } from "@/components/arc/switch/switch";
import { codeOf, COLOR_NAMES, LOOKS, roomOf, SIZES, THEMES, type Choice, type Look, type Theme, type Wish } from "@/lib/share/looks.ts";

export interface WidgetItem { id: string; name: string; wish: Wish; /** What it shows, and when somebody last saw it. */ text: string }
const optionsOf = (names: Record<string, string>) => Object.entries(names).map(([value, label]) => ({ value, label }));
const EMPTY = { name: "", look: "live" as Look, figures: ["visitors"], color: "green", own: "#1F7A4D", theme: "auto" as Theme, size: "16", round: true };

/** Small figures for the site's own website: a form, and what was made with it. */
export function Widgets({ siteId, site, origin, choices, widgets }: { siteId: string; site: string; origin: string; choices: Choice[]; widgets: WidgetItem[] }) {
  const [form, setForm] = useState(EMPTY), { busy, error, act } = useAct(), change = (part: Partial<typeof EMPTY>) => setForm(before => ({ ...before, ...part }));
  const { most, hint } = LOOKS[form.look], paid = most > 0 && choices.some(({ key, money }) => money && form.figures.includes(key));
  const wish = () => ({ ...form, color: form.color === "own" ? form.own : form.color, size: Number(form.size) });
  return <>
    <Section title="On your website" hint="A small figure for a page of your own. Everybody who opens that page can read it, and nothing else of this site.">
      <form className={`${ui.card} ${ui.form}`} onSubmit={event => { event.preventDefault(); act(() => makeWidget(siteId, wish()), () => setForm(before => ({ ...before, name: "" }))); }}>
        <div className={ui.pair}>
          <Input label="Name" value={form.name} onChange={event => change({ name: event.target.value })} placeholder="Front page" description="Only your team sees it." maxLength={60} required />
          <Select label="What it shows" value={form.look} onValueChange={look => change({ look: look as Look, figures: form.figures.slice(0, Math.max(1, LOOKS[look as Look].most)) })} options={Object.entries(LOOKS).map(([value, { label }]) => ({ value, label }))} description={hint} />
        </div>
        {most === 1 && <Select label="Figure" value={form.figures[0]} onValueChange={key => change({ figures: [key] })} options={choices.map(({ key, label }) => ({ value: key, label }))} />}
        {most > 1 && <fieldset className={ui.fields}><legend>Figures, {most} at most</legend>{choices.map(({ key, label }) => { const on = form.figures.includes(key); return <Checkbox key={key} label={label} checked={on} disabled={!on && form.figures.length >= most} onCheckedChange={() => change({ figures: on ? form.figures.filter(other => other !== key) : [...form.figures, key] })} />; })}</fieldset>}
        <div className={ui.pair}>
          <Select label="Colour" value={form.color} onValueChange={color => change({ color })} options={optionsOf(COLOR_NAMES)} />
          {form.color === "own" ? <Input label="Your colour" value={form.own} onChange={event => change({ own: event.target.value.trim() })} placeholder="#1F7A4D" maxLength={7} spellCheck={false} /> : <Select label="Theme" value={form.theme} onValueChange={theme => change({ theme: theme as Theme })} options={optionsOf(THEMES)} />}
        </div>
        <div className={ui.pair}>
          <Select label="Size" value={form.size} onValueChange={size => change({ size })} options={optionsOf(SIZES)} />
          {form.color === "own" && <Select label="Theme" value={form.theme} onValueChange={theme => change({ theme: theme as Theme })} options={optionsOf(THEMES)} />}
        </div>
        <Switch label="Round corners" checked={form.round} onCheckedChange={round => change({ round })} />
        {paid && <Alert tone="warning" title="This widget tells strangers what you earn or how many customers you win." />}
        {error && <Alert tone="danger" title={error} />}
        <div><Button type="submit" loading={busy}>Make the widget</Button></div>
      </form>
    </Section>
    <Section title="Widgets" hint="Copy the line into your page, where the figure should stand. It runs no script there and sets no cookie.">
      {widgets.length ? <div className={ui.group}>{widgets.map(({ id, name, wish, text }) => { const code = codeOf(origin, id, wish, site), { width, height } = roomOf(wish); return <div key={id} className={ui.item}>
        <div className={ui.itemText}><strong>{name}</strong><span className={ui.hint}>{text}</span>
          <iframe src={`/widget/${id}`} title={`${name}, as it looks on your website`} width={width} height={height} loading="lazy" style={{ border: 0, maxWidth: "100%", colorScheme: "normal", marginTop: 8 }} />
        </div>
        <div className={ui.itemActions}><CopyButton value={code} label="Copy the code" />
          <ConfirmButton label={`Remove ${name}`} title={`Remove ${name}?`} text="Where it stands on a website, an empty space is left. Take the line out there as well." confirm="Remove" action={() => endSharing(siteId, id)} done="Removed">Remove</ConfirmButton></div>
      </div>; })}</div> : <p className={ui.hint}>There is no widget yet.</p>}
      <p className={ui.hint}>For the privacy page of your website: “The figure on this page comes from FrondSight. To send it, that server needs your IP address for a moment. It does not keep it, and it sets nothing on your device.”</p>
    </Section>
  </>;
}
