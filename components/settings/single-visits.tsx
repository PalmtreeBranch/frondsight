"use client";
import { useState } from "react";
import { showVisits } from "@/app/actions/site";
import { useToast } from "@/components/app/providers";
import { SavedSwitch } from "@/components/app/saved-switch";
import { Section, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";

/** Whether visits may be looked at one by one. */
export function SingleVisits({ siteId, on }: { siteId: string; on: boolean }) {
  const [error, setError] = useState<string>(), toast = useToast();
  return <Section title="Single visits" hint="Who opened which pages, one visit at a time, under a made-up name. Switched off, only sums are shown, also on the live page and to assistants.">
    <div className={`${ui.card} ${ui.stack}`}>
      <SavedSwitch label="Show visits one by one" on={on} save={next => showVisits(siteId, next)} done={next => toast(next ? "Visits are shown one by one" : "Only sums are shown")} failed={setError} />
      {error && <Alert tone="danger" title={error} />}
    </div>
  </Section>;
}
