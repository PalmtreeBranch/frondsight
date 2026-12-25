"use client";
import { useState, type ReactNode } from "react";
import { deleteTotals, saveKeep, whatGoes } from "@/app/actions/keep";
import { useAct } from "@/components/app/act";
import { useToast } from "@/components/app/providers";
import { Section, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import { Input } from "@/components/arc/input/input";
import { Select } from "@/components/arc/select/select";
import { Switch } from "@/components/arc/switch/switch";
import { several } from "@/lib/format.ts";
import { dayText, daysText } from "@/lib/history/plan.ts";

const TIMES = [[3, "3 months"], [6, "6 months"], [12, "12 months"], [24, "24 months"], [36, "3 years"], [60, "5 years"], [0, "For good"]] as const;
const timeText = (months: number) => TIMES.find(([value]) => value === months)?.[1] ?? several(months, "month");
/** Whoever chooses less than this wants little to stay, so the totals go too until they say otherwise. */
const LONG = 24;

/** How long visits stay, and what stays after them. `most` is how many months a service keeps. `ask` and `gone` say whom to ask, for somebody who may not change it, or may not delete. */
export function Keep({ siteId, name, months, totals, most, kept, ask, gone }: { siteId: string; name: string; months: number; totals: boolean; most?: number; kept: { days: number; first: string; last: string } | null; ask?: ReactNode; gone?: ReactNode }) {
  const [time, setTime] = useState(months), [on, setOn] = useState(totals), [turned, setTurned] = useState(false), [goes, setGoes] = useState<{ since: string; visits: number }>(), [typed, setTyped] = useState("");
  const { busy, error, act } = useAct(), toast = useToast();
  const now = !months ? "Visits and events are kept for good." : `Visits: ${timeText(months)}. ${totals ? "Totals by day: as long as this site is here." : "Nothing stays after that."}`;
  const times = TIMES.filter(([value]) => value === months || !most || (value > 0 && value <= most)), options = times.some(([value]) => value === months) ? times : [...times, [months, timeText(months)] as const];
  const choose = (value: number) => { setTime(value); const short = value > 0 && value < LONG && (!months || value < months); setTurned(short && on); if (short) setOn(false); else if (value === months) setOn(totals); };
  const save = () => act(() => saveKeep(siteId, { months: time, totals: on, typed }), () => { setGoes(undefined); setTyped(""); setTurned(false); toast("Saved"); });
  const ready = () => (time > 0 && (!months || time < months) ? act(() => whatGoes(siteId, time), ({ goes: found }) => { if (found?.visits) setGoes(found); else save(); }) : save());
  return <Section title="How long data is kept" hint={now}>
    <div className={`${ui.card} ${ui.stack}`}>
      {ask ? <p className={ui.hint}>{ask}</p> : <form className={ui.form} onSubmit={event => { event.preventDefault(); ready(); }}>
        <Select label="Visits and events" value={String(time)} onValueChange={value => choose(Number(value))} options={options.map(([value, label]) => ({ value: String(value), label }))} description="Older ones are deleted, a day at a time. Payments, leads and accounts stay, and accounts keep where they came from." />
        {time > 0 && <div className={ui.stack}><Switch label="Keep totals by day after that" checked={on} onCheckedChange={next => { setOn(next); setTurned(false); }} />
          <p className={ui.hint} role="status">{turned ? "You chose a shorter time, so the totals go too, unless you switch them on." : on ? "Visitors, page views and the lists of each day stay, without anybody in them." : "A day goes altogether when its time is over, and reports show nothing for it."}</p></div>}
        {error && !goes && <Alert tone="danger" title={error} />}
        <div><Button type="submit" loading={busy && !goes} disabled={time === months && on === totals}>Save</Button></div>
      </form>}
    </div>
    {kept && <div className={ui.group}><div className={ui.item}><div className={ui.itemText}><strong>{`Totals of ${several(kept.days, "day")} are kept`}</strong><span className={ui.hint}>{`${daysText([[kept.first, kept.last]])}. The visits of these days are gone.`}</span>{gone && !ask && <span className={ui.hint}>{gone}</span>}</div>{!gone && <DeleteTotals siteId={siteId} name={name} days={kept.days} />}</div></div>}
    <Dialog open={!!goes} onOpenChange={open => { if (!open && !busy) { setGoes(undefined); setTyped(""); } }}>{goes && <DialogContent title={`Keep visits for ${timeText(time)} only?`} description={`Visits from before ${dayText(goes.since)} are deleted: ${several(goes.visits, "visit")}. ${on ? "Their totals by day stay." : "Nothing of those days stays in the reports."} Payments, leads and accounts stay, and accounts keep where they came from.`}>
      <form className={ui.form} onSubmit={event => { event.preventDefault(); save(); }}>
        <Input label={`Write "${name}" to confirm`} value={typed} onChange={event => setTyped(event.target.value)} autoComplete="off" autoFocus />{error && <Alert tone="danger" title={error} />}
        <div className={ui.row}><Button type="submit" variant="danger" loading={busy} disabled={typed.trim() !== name}>Delete these visits</Button><Button variant="secondary" disabled={busy} onClick={() => { setGoes(undefined); setTyped(""); }}>Cancel</Button></div>
      </form></DialogContent>}</Dialog>
  </Section>;
}

function DeleteTotals({ siteId, name, days }: { siteId: string; name: string; days: number }) {
  const [open, setOpen] = useState(false), [typed, setTyped] = useState(""), { busy, error, act } = useAct(), toast = useToast();
  return <Dialog open={open} onOpenChange={next => { if (!busy) { setOpen(next); setTyped(""); } }}><DialogTrigger asChild><Button variant="danger" size="sm">Delete them</Button></DialogTrigger><DialogContent title={`Delete the totals of ${several(days, "day")}?`} description="Their visits are gone already, so nothing can make these numbers again. The overview then begins with the first day that still has visits.">
    <form className={ui.form} onSubmit={event => { event.preventDefault(); act(() => deleteTotals(siteId, typed), () => { setOpen(false); toast("The totals are deleted"); }); }}>
      <Input label={`Write "${name}" to confirm`} value={typed} onChange={event => setTyped(event.target.value)} autoComplete="off" autoFocus />{error && <Alert tone="danger" title={error} />}
      <div><Button type="submit" variant="danger" loading={busy} disabled={typed.trim() !== name}>Delete the totals</Button></div>
    </form></DialogContent></Dialog>;
}
