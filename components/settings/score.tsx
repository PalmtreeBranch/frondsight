"use client";
import { useState } from "react";
import { rateAccounts } from "@/app/actions/site";
import { useToast } from "@/components/app/providers";
import { SavedSwitch } from "@/components/app/saved-switch";
import { Section, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";

/** Whether FrondSight says how likely an account is to pay. */
export function ScoreSettings({ siteId, on, nouns, noun, text }: { siteId: string; on: boolean; nouns: string; noun: string; /** What came of it so far. */ text?: string }) {
  const [error, setError] = useState<string>(), toast = useToast();
  return <Section title="Who is likely to pay" hint={`Every night FrondSight looks at what ${nouns} did before they paid for the first time, and gives those that have not paid one of five steps, with what speaks for it.`}>
    <div className={`${ui.card} ${ui.stack}`}>
      <SavedSwitch label={`Say how likely each ${noun} is to pay`} on={on} save={next => rateAccounts(siteId, next)} done={next => toast(next ? "Switched on" : "Switched off", next ? "The first steps are there in a few minutes." : `No ${noun} has a step any more.`)} failed={setError} />
      <p className={ui.hint}>Where people are your {nouns}, this rates single people. Say so on your privacy page, and leave out who objects.</p>
      {on && text && <p className={ui.hint}>{text}</p>}
      {error && <Alert tone="danger" title={error} />}
    </div>
  </Section>;
}
