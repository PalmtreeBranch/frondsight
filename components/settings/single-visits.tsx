"use client";
import { useState } from "react";
import { showVisits } from "@/app/actions/site";
import { useAct } from "@/components/app/act";
import { useToast } from "@/components/app/providers";
import { Section, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Switch } from "@/components/arc/switch/switch";

/** Whether visits may be looked at one by one. */
export function SingleVisits({ siteId, on: before }: { siteId: string; on: boolean }) {
  const [on, setOn] = useState(before), { busy, error, act } = useAct(), toast = useToast();
  return <Section title="Single visits" hint="Who opened which pages, one visit at a time, under a made-up name. Switched off, only sums are shown, also on the live page and to assistants.">
    <div className={`${ui.card} ${ui.stack}`}>
      <Switch label="Show visits one by one" checked={on} disabled={busy} onCheckedChange={next => { setOn(next); act(() => showVisits(siteId, next), () => toast(next ? "Visits are shown one by one" : "Only sums are shown"), () => setOn(!next)); }} />
      {error && <Alert tone="danger" title={error} />}
    </div>
  </Section>;
}
