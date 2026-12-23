"use client";
import { useState, type ReactNode } from "react";
import { leadAccounts, removeLead, tieLead } from "@/app/actions/growth";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Combobox } from "@/components/arc/combobox/combobox";
import { Dialog, DialogClose, DialogContent } from "@/components/arc/dialog/dialog";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { an, date } from "@/lib/format.ts";
import { useAct } from "./act";
import { ConfirmDialog } from "./confirm";
import { useToast } from "./providers";
import { ui } from "./ui";

/** What only a person can know about a lead: which account it became, or that it was a test. */
export function LeadActions({ siteId, id, name, noun, accountId, tied, timezone, ask }: { /** Whom to ask, for somebody who may not remove one. Always given, or they press a button that refuses them. */ ask: ReactNode; siteId: string; id: string; /** Tells this lead apart from the others in the list. */ name: string; noun: string; accountId: string | null; /** Somebody said so, and not the visit. */ tied: boolean; timezone: string }) {
  const [tying, setTying] = useState(false), [removing, setRemoving] = useState(false), [chosen, setChosen] = useState(""), [accounts, setAccounts] = useState<{ id: string; name: string; at: string | null }[]>();
  const { busy, error, setError, act } = useAct(), toast = useToast(), Noun = noun.charAt(0).toUpperCase() + noun.slice(1);
  const open = () => { setChosen(accountId ?? ""); setError(undefined); setTying(true); if (!accounts) act(() => leadAccounts(siteId), result => setAccounts(result.accounts)); };
  const known = accounts?.map(account => ({ value: account.id, label: account.name, keywords: [account.id], detail: account.at ? date(account.at, timezone) : undefined })) ?? [];
  const options = chosen && !known.some(option => option.value === chosen) ? [{ value: chosen, label: chosen }, ...known] : known;
  return <>
    <DropdownMenu label="Manage" name={`Manage ${name}`} items={[
      { label: accountId ? `Choose another ${noun}` : `Say which ${noun} it became`, onSelect: open },
      ...(tied ? [{ label: `Not this ${noun}`, onSelect: () => act(() => tieLead(siteId, id, null), () => toast(`No longer tied to ${an(noun)}`), toast) }] : []),
      { label: "Remove", destructive: true, separatorBefore: true, onSelect: () => setRemoving(true) },
    ]} />
    <Dialog open={tying} onOpenChange={next => { setTying(next); setError(undefined); }}>
      <DialogContent title={`Which ${noun} did it become?`} description={`From then on, what this ${noun} pays counts for this lead and for the place it came from.`}>
        <form className={ui.form} onSubmit={event => { event.preventDefault(); if (chosen) act(() => tieLead(siteId, id, chosen), () => { setTying(false); toast(`Tied to ${an(noun)}`); }); }}>
          <Combobox label={Noun} options={options} value={chosen} onValueChange={next => { setChosen(next); if (accounts) setError(undefined); }} placeholder={accounts || error ? "Search, or paste an id" : "Loading…"} emptyMessage="Nothing by that name. Paste the id instead."
            description="The newest come first." create={typed => (typed.trim() ? { value: typed.trim(), label: `Use the id ${typed.trim()}` } : undefined)} />
          {error && <Alert tone="danger" title={error} />}
          <div className={ui.row}><Button type="submit" loading={busy && !!accounts} disabled={!chosen || chosen === accountId}>Save</Button><DialogClose asChild><Button variant="secondary">Cancel</Button></DialogClose></div>
        </form>
      </DialogContent>
    </Dialog>
    <ConfirmDialog open={removing} onOpenChange={setRemoving} title="Remove this lead?" text="For a test, or one that should not count. It leaves every report, and does not come back when your server or database sends it again." confirm="Remove lead" done="Lead removed" ask={ask} action={() => removeLead(siteId, id)} />
  </>;
}
