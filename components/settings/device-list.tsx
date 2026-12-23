"use client";
import { useState } from "react";
import { saveDevice, takeDeviceAway, tryDevice } from "@/app/actions/device";
import { useAct } from "@/components/app/act";
import { ConfirmButton } from "@/components/app/confirm";
import { DeviceSwitch } from "@/components/app/device-switch";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";

export interface DeviceRow { id: string; name: string; /** Says only that there is something new. */ short: boolean; last: string }
export function DeviceList({ devices, pushKey, person, problem }: { devices: DeviceRow[]; pushKey: string; person: string; problem?: string }) {
  const { busy, act } = useAct(), [said, setSaid] = useState<{ ok: boolean; text: string }>(), [doing, setDoing] = useState(""), fail = (text: string) => setSaid({ ok: false, text });
  const change = (id: string, name: string, short: boolean) => { const form = new FormData(); form.set("name", name); if (short) form.set("short", "on"); act(() => saveDevice(id, form), () => setSaid(undefined), fail); };
  return <div className={ui.stack}>
    {problem ? <Alert tone="info" title={problem} /> : <DeviceSwitch pushKey={pushKey} person={person} />}
    {devices.length > 0 && <div className={ui.group}>{devices.map(({ id, name, short, last }) => <div key={id} className={ui.item}>
      <div className={ui.itemText}><strong>{name}</strong><span className={ui.hint}>{last}. {short ? "Says only that there is something new." : "Says what happened."}</span></div>
      <div className={ui.row}>
        <Button variant="secondary" size="sm" loading={busy && doing === id} onClick={() => { setDoing(id); setSaid(undefined); act(() => tryDevice(id), () => setSaid({ ok: true, text: `Sent to ${name}. It can take a few seconds.` }), fail); }}>Send a test</Button>
        <Button variant="ghost" size="sm" disabled={busy} aria-label={`${short ? "Say what happened" : "Say less"} on ${name}`} onClick={() => { setDoing(""); change(id, name, !short); }}>{short ? "Say what happened" : "Say less"}</Button>
        <ConfirmButton label={`Remove ${name}`} title={`Remove ${name}?`} text="It gets no more messages. You can switch them on again there." confirm="Remove" done="Device removed" action={() => takeDeviceAway(id)}>Remove</ConfirmButton>
      </div></div>)}</div>}
    {said && <Alert tone={said.ok ? "success" : "danger"} title={said.text} />}
  </div>;
}
