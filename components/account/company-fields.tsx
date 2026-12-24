"use client";
import { useId, useState } from "react";
import { ui } from "@/components/app/ui";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { Combobox } from "@/components/arc/combobox/combobox";
import { Input } from "@/components/arc/input/input";
import type { Begins } from "@/lib/accounts/signup.ts";
import { TRIAL_DAYS, TRIAL_EVENTS } from "@/lib/billing/plans.ts";
import { count, several } from "@/lib/format.ts";
import styles from "./account.module.css";

/** Where nothing is sold there is nothing to say. */
const BEGINS: Record<Begins, string | undefined> = {
  trial: `Your free trial begins at once. It lasts ${several(TRIAL_DAYS, "day")}, takes in up to ${count(TRIAL_EVENTS)} events a month, and needs no card.`,
  plan: "You have had your free trial already, so you choose a plan next.",
  free: undefined,
};

/** Whom a new workspace belongs to, and that they agree to the terms. The names of the `countries` come from the server, because a browser can write some of them another way, and only those count. */
export function CompanyFields({ countries, begins }: { countries: string[]; begins: Begins }) {
  const [country, setCountry] = useState(""), id = useId();
  return <>
    <Input label="Company" name="company" autoComplete="organization" maxLength={200} description="If you work for yourself, write your own name. Your workspace is named after it, and you can give it another name later." required />
    <Combobox label="Country" name="country" placeholder="Choose a country" emptyMessage="No country has that name." autoComplete="off" options={countries.map(name => ({ value: name, label: name }))} value={country} onValueChange={setCountry}
      // Whoever types the whole name and goes on has chosen it.
      onBlur={event => { const typed = event.target.value.trim().toLowerCase(), found = countries.find(name => name.toLowerCase() === typed); if (found) setCountry(found); }} required />
    <div className={styles.agree}>
      <Checkbox id={id} name="accepts" aria-labelledby={`${id}-text`} required />
      <label id={`${id}-text`} htmlFor={id}>I act for this business, and accept the <a className={ui.link} href="/terms" target="_blank" rel="noreferrer">terms</a> and the <a className={ui.link} href="/dpa" target="_blank" rel="noreferrer">data processing agreement</a></label>
    </div>
    {BEGINS[begins] && <p className={ui.hint}>{BEGINS[begins]}</p>}
  </>;
}
