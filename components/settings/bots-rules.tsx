"use client";
import { saveBots } from "@/app/actions/bots";
import { useAct } from "@/components/app/act";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Select } from "@/components/arc/select/select";
import { Switch } from "@/components/arc/switch/switch";
import type { BotSettings } from "@/lib/bots/settings.ts";

export function BotRules({ siteId, off, proven, hidden, choices }: { siteId: string; off: { id: string; name: string }[]; proven: boolean; hidden: boolean; choices: { value: string; label: string }[] }) {
  const { busy, error, act } = useAct(), save = (change: Partial<BotSettings>) => act(() => saveBots(siteId, change)), ids = off.map(item => item.id);
  return <div className={ui.stack}>
    {off.length > 0 && <div className={ui.group}>{off.map(({ id, name }) => <div key={id} className={ui.item}><div className={ui.itemText}><strong>{name}</strong><span className={ui.hint}>Not counted</span></div>
      <Button variant="ghost" size="sm" disabled={busy} aria-label={`Count ${name} again`} onClick={() => save({ off: ids.filter(item => item !== id) })}>Count again</Button></div>)}</div>}
    <div className={ui.form}>
      <Select key={ids.join()} label="Leave out" placeholder="Choose a group or a company" options={choices} disabled={busy} onValueChange={id => save({ off: [...ids, id] })} />
      <Switch label="Count only visits that can be confirmed" checked={proven} disabled={busy} onCheckedChange={on => save({ proven: on })} />
      <Switch label="Show the page Bots in the menu" checked={!hidden} disabled={busy} onCheckedChange={on => save({ hidden: !on })} />
      {proven && <p className={ui.hint}>The test above is not counted then, because it comes from your own computer.</p>}
      {error && <Alert tone="danger" title={error} />}
    </div>
  </div>;
}
