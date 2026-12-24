"use client";
import { useRef, useState } from "react";
import { saveBots } from "@/app/actions/bots";
import { useAct } from "@/components/app/act";
import { SavedSwitch } from "@/components/app/saved-switch";
import { Section, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Combobox, type ComboboxOption } from "@/components/arc/combobox/combobox";
import type { BotSettings } from "@/lib/bots/settings.ts";

type List = "off" | "unseen";
const WORDS: Record<List, { label: string; state: string; again: string; name: (bot: string) => string }> = {
  off: { label: "Leave out", state: "not counted", again: "Count again", name: bot => `Count ${bot} again` },
  unseen: { label: "Hide", state: "not shown", again: "Show again", name: bot => `Show ${bot} again` },
};

/**
 * Bots and whole groups of them, each with a way back. The list grows by the field below it. What was chosen stands there at
 * once and goes again when it could not be saved, so a second choice never has to wait for the first.
 */
function Chosen({ siteId, list, saved, choices }: { siteId: string; list: List; saved: string[]; choices: ComboboxOption[] }) {
  const { busy, error, act } = useAct(), [mine, setMine] = useState(saved), box = useRef<HTMLDivElement>(null), { label, state, again, name } = WORDS[list], shown = busy ? mine : saved;
  const save = (next: string[]) => { setMine([...next].sort()); act(() => saveBots(siteId, { [list]: next })); };
  return <div ref={box} tabIndex={-1} className={ui.stack}>
    {shown.length > 0 && <div className={ui.group}>{shown.flatMap(id => choices.filter(choice => choice.value === id)).map(({ value, label: bot, detail }) => <div key={value} className={ui.item}><div className={ui.itemText}><strong>{bot}</strong><span className={ui.hint}>{`${detail}, ${state}`}</span></div>
      {/* The line goes away with its button, so whoever works with the keyboard goes on from here, and not from the top of the page. */}
      <Button variant="ghost" size="sm" aria-label={name(bot)} onClick={() => { save(shown.filter(item => item !== value)); box.current?.focus(); }}>{again}</Button></div>)}</div>}
    <div className={ui.form}>
      <Combobox label={label} value="" placeholder="Search for a bot, a company or a purpose" emptyMessage="No bot by that name is known here." options={choices.filter(choice => !shown.includes(choice.value))} onValueChange={id => { if (id) save([...shown, id]); }} />
      {error && <Alert tone="danger" title={error} />}
    </div>
  </div>;
}

/** What is counted of the bots, and what of that the page shows. `room` says that a month takes in only so many visits of bots. */
export function BotRules({ siteId, settings: { off, unseen, proven, hidden }, choices, room }: { siteId: string; settings: BotSettings; choices: ComboboxOption[]; room: boolean }) {
  const [error, setError] = useState<string>();
  return <>
    <Section title="What is counted" hint={`What you leave out is not counted from now on, and cannot be brought back.${room ? " It takes no room in the month." : ""}`}><div className={ui.stack}>
      <Chosen siteId={siteId} list="off" saved={off} choices={choices} />
      <SavedSwitch label="Count only visits that can be confirmed" on={proven} save={on => saveBots(siteId, { proven: on })} failed={setError} />
      {proven && <p className={ui.hint}>The test above is not counted then, because it comes from your own computer.</p>}
    </div></Section>
    <Section title="What the page shows" hint={`What you hide is counted all the same${room ? ", and takes its room in the month" : ""}. The page Bots says what is hidden, and shows it when somebody asks.`}><div className={ui.stack}>
      <Chosen siteId={siteId} list="unseen" saved={unseen} choices={choices} />
      <SavedSwitch label="Show the page Bots in the menu" on={!hidden} save={on => saveBots(siteId, { hidden: !on })} failed={setError} />
      {error && <Alert tone="danger" title={error} />}
    </div></Section>
  </>;
}
