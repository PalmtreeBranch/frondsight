"use client";
import { useState, type ReactNode } from "react";
import { chooseMetaAds, connectMetaAds, endMetaAds, forgetCosts, joinCosts, keepCosts, makeCostKey, partCosts, readMetaAds } from "@/app/actions/ads";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import { PasswordField } from "@/components/arc/password-field/password-field";
import { Select } from "@/components/arc/select/select";
import { fillScript, SCRIPTS, type ScriptPlatform } from "@/lib/ads/scripts.ts";
import { GOOGLE_STEPS, META_STEPS, MICROSOFT_STEPS } from "@/lib/ads/steps.ts";
import { count } from "@/lib/format.ts";
import { useAct } from "./act";
import { ConfirmDialog } from "./confirm";
import { useToast } from "./providers";
import { cx, ui } from "./ui";
import { useRefresh } from "./use-refresh";

/** One place where ads run: how its costs come in, and below it what there is to do. */
export function AdSource({ siteId, name, said, quiet, source, waited, open: button, children }: {
  siteId: string; name: string; /** How it stands, in words. */ said: string; /** Costs should come and do not. */ quiet: string | null;
  /** What the costs are called here. */ source: string | null; /** Nobody has to go on waiting for them. */ waited: boolean; /** What the button says that opens the rest. */ open?: string; children?: ReactNode;
}) {
  const [open, setOpen] = useState(false), { busy, error, act } = useAct();
  return <div>
    <div className={ui.item}><div className={ui.itemText}><strong>{name}</strong><span className={ui.hint}>{said}</span></div>{button && children && <Button variant="secondary" size="sm" aria-expanded={open} aria-label={open ? `Close ${name}` : `${button} for ${name}`} onClick={() => setOpen(!open)}>{open ? "Close" : button}</Button>}</div>
    {quiet && <div className={ui.panel}><Alert tone="warning" title={quiet}>{waited && <Button variant="secondary" size="sm" loading={busy} onClick={() => act(() => forgetCosts(siteId, source))}>I no longer use it</Button>}</Alert>{error && <Alert tone="danger" title={error} />}</div>}
    {open && <div className={cx(ui.panel, ui.stack)}>{children}</div>}
  </div>;
}

/** The script for an ad account. The key is made here and put into it in the browser, so it is seen once and stored nowhere. */
export function CostScript({ siteId, platform, name, origin }: { siteId: string; platform: ScriptPlatform; name: string; origin: string }) {
  const [code, setCode] = useState<string>(), { busy, error, act } = useAct();
  const make = () => act(async () => {
    const answer = await fetch(SCRIPTS[platform]);
    if (!answer.ok) return { ok: false as const, error: "The script could not be loaded. Reload the page and try again." };
    const text = await answer.text(), made = await makeCostKey(siteId, platform);
    return made.ok ? { ok: true as const, code: fillScript(text, { address: origin, key: made.key }) } : made;
  }, made => setCode(made.code));
  return <>
    <p className={ui.hint}>A script in your ad account sends every day what your campaigns cost. It reads and changes nothing. The amount of a day that was sent before is replaced, so late corrections come along.</p>
    {code ? <><ol className={ui.numbered}>{(platform === "google" ? GOOGLE_STEPS : MICROSOFT_STEPS).map(step => <li key={step}>{step}</li>)}</ol>
      <Alert tone="info" title="Copy the script now">The key in it is not shown again. Whoever can open the script can read the key, which can send costs for this site and do nothing else. For older days, a manager account or another currency, see the lines at the top of the script.</Alert>
      <div><CopyButton value={code} label="Copy the script" /></div>
      <div style={{ maxHeight: 320, overflow: "auto" }} tabIndex={0} role="region" aria-label="The script"><CodeBlock language="js" filename="frondsight.js" code={code} /></div></>
      : <div><Button loading={busy} onClick={make}>Make the script</Button></div>}
    {error && <Alert tone="danger" title={error} />}
    <p className={ui.hint}>We have not tried it with a real {name} account yet. Compare the totals after the first night.</p>
  </>;
}

export interface MetaRow { label: string; connected: boolean; accounts: { id: string; name: string; currency: string; chosen: boolean; last: string | null }[]; problem: string | null; reading: boolean; /** What the campaigns leave open. */ rest: string | null; /** Costs that count beside these. */ doubled: string[]; /** How many amounts came from there. */ costs: number; /** What there is to choose from. */ campaigns: { id: string; name: string; account: string; chosen: boolean }[]; /** All of them count, also new ones. */ every: boolean }

function MetaToken({ siteId, again, onDone }: { siteId: string; again?: boolean; onDone?: () => void }) {
  const [days, setDays] = useState("never"), { busy, error, act } = useAct(), toast = useToast();
  return <form className={ui.form} onSubmit={event => { event.preventDefault(); const token = String(new FormData(event.currentTarget).get("token") ?? ""); act(() => connectMetaAds(siteId, token, days), () => { toast("Meta is connected", "The first costs come within a few minutes."); onDone?.(); }); }}>
    <PasswordField name="token" label="Token" description="It is stored encrypted, and not shown again." autoComplete="off" required />
    <Select label="How long does it hold?" value={days} onValueChange={setDays} options={[{ value: "never", label: "It never expires" }, { value: "60", label: "60 days" }]} />
    {error && <Alert tone="danger" title={error} />}
    <div><Button type="submit" loading={busy}>{again ? "Use this token" : "Connect Meta"}</Button></div>
  </form>;
}
/** `ask` says who chooses the ad accounts, for somebody who does not. */
export function MetaAds({ siteId, row, ask }: { siteId: string; row: MetaRow; ask: ReactNode }) {
  const [ids, setIds] = useState(row.accounts.filter(({ chosen }) => chosen).map(({ id }) => id)), [amounts, setAmounts] = useState(false), [every, setEvery] = useState(row.every), [picked, setPicked] = useState(row.campaigns.filter(({ chosen }) => chosen).map(({ id }) => id)), [anew, setAnew] = useState(false), [leaving, setLeaving] = useState(false), { busy, error, act } = useAct(), toast = useToast();
  const left = row.accounts.some(({ id, chosen, last }) => chosen && last && !ids.includes(id));
  // Whoever adds an account later sees here why nothing of it counts.
  const idle = (id: string, name: string) => !every && ids.includes(id) && !row.campaigns.some(campaign => campaign.account === name && picked.includes(campaign.id)) && "no campaign of it is ticked, so nothing counts";
  useRefresh(row.reading ? 5_000 : null);
  const steps = <ol className={ui.numbered}>{META_STEPS.map(step => <li key={step}>{step}</li>)}</ol>;
  if (!row.connected) return <><Alert tone="info" title={row.label} /><p className={ui.hint}>Meta gives the costs to a token that you make yourself, in an app of your own. That takes about a quarter of an hour, once.</p>{steps}<MetaToken siteId={siteId} /></>;
  return <>
    <Alert tone="info" title={row.label} />
    {row.problem && <Alert tone="warning" title={row.problem} />}
    {row.rest && <p className={ui.hint}>{row.rest}</p>}
    {row.doubled.length > 0 && <Alert tone="warning" title="These costs are saved in another way as well, and both count"><ul className={ui.bullets}>{row.doubled.map(text => <li key={text}>{text}</li>)}</ul>Remove those from the file under Saved.</Alert>}
    {ask ? <>{row.accounts.map(({ id, name, currency, last }) => <div key={id} className={ui.itemText}><strong>{name || id}</strong><span className={ui.hint}>{[id, currency, last && `costs until ${last}`].filter(Boolean).join(", ")}</span></div>)}<p className={ui.hint}>{ask}</p></>
      : row.accounts.map(({ id, name, currency, last }) => <Checkbox key={id} label={name || id} description={[id, currency, last && `costs until ${last}`, idle(id, name)].filter(Boolean).join(", ")} checked={ids.includes(id)} onCheckedChange={on => setIds(on === true ? [...ids, id] : ids.filter(one => one !== id))} />)}
    {left && <Checkbox label="Also delete the amounts that came from the accounts I left out" checked={amounts} onCheckedChange={on => setAmounts(on === true)} />}
    {!ask && row.campaigns.length > 0 && <><Select label="Campaigns" value={every ? "all" : "some"} onValueChange={value => setEvery(value === "all")} options={[{ value: "all", label: "All campaigns, also new ones" }, { value: "some", label: "Only those that I tick" }]} />
      {!every && <><div className={ui.stack} style={{ maxHeight: 320, overflow: "auto" }} role="group" aria-label="Campaigns that count">{row.campaigns.map(({ id, name, account }) => <Checkbox key={id} label={name} description={[row.accounts.length > 1 && account, id].filter(Boolean).join(", ")} checked={picked.includes(id)} onCheckedChange={on => setPicked(on === true ? [...picked, id] : picked.filter(one => one !== id))} />)}</div>
        <p className={ui.hint}>What the others cost does not count, on earlier days either. A new campaign counts once you tick it here.</p></>}</>}
    {error && <Alert tone="danger" title={error} />}
    <div className={ui.row}>
      {!ask && <Button loading={busy} disabled={!ids.length || (!every && !picked.length)} onClick={() => act(() => chooseMetaAds(siteId, ids, amounts && left, row.campaigns.length ? (every ? null : picked) : undefined), () => toast("Saved", "The costs follow within a few minutes."))}>{row.campaigns.length ? "Save" : "Save accounts"}</Button>}
      <Button variant="secondary" loading={!!ask && busy} disabled={busy} onClick={() => act(() => readMetaAds(siteId, ""), () => toast("Reading again", "The costs come within a few minutes."))}>Read again now</Button>
      <Button variant="ghost" disabled={busy} onClick={() => setAnew(!anew)}>New token</Button>
      <Button variant="ghost" disabled={busy} onClick={() => { setAmounts(false); setLeaving(true); }}>Disconnect</Button>
    </div>
    {anew && <>{steps}<MetaToken siteId={siteId} again onDone={() => setAnew(false)} /></>}
    <ConfirmDialog open={leaving} onOpenChange={setLeaving} title="Disconnect Meta?" text="The token is deleted, and no more costs come. The ads themselves run on." confirm="Disconnect" action={async () => { const result = await endMetaAds(siteId, amounts); if (result.ok) toast("Meta is disconnected", result.told); return result; }}>
      {row.costs > 0 && <Checkbox label={`Also delete the ${count(row.costs)} ${row.costs === 1 ? "amount" : "amounts"} that came from Meta`} checked={amounts} onCheckedChange={on => setAmounts(on === true)} />}
    </ConfirmDialog>
  </>;
}

export interface OfferRow { kind: "source" | "campaign"; says: string; source: string | null; /** What it cost, and where. */ cost: string; /** The best guess first. */ names: { name: string; said: string }[] }
/** Costs and visits that call the same thing by two names, so that what it cost stands in one line and what it brought in another. */
export function NameOffer({ siteId, offer }: { siteId: string; offer: OfferRow }) {
  const [name, setName] = useState(offer.names[0].name), { busy, error, act } = useAct(), toast = useToast(), same = { kind: offer.kind, says: offer.says, source: offer.source };
  return <div><div className={ui.item}>
    <div className={ui.itemText}><strong>{offer.says}</strong><span className={ui.hint}>{offer.cost} {offer.names.find(one => one.name === name)?.said}</span></div>
    <div className={ui.itemActions}>
      {offer.names.length > 1 && <Select label={`What ${offer.says} is called in your links`} value={name} onValueChange={setName} options={offer.names.map(one => ({ value: one.name, label: one.name }))} />}
      <Button variant="secondary" size="sm" loading={busy} onClick={() => act(() => joinCosts(siteId, same, name), () => toast(`${offer.says} counts as ${name}`))}>It is {name}</Button>
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => act(() => keepCosts(siteId, same), () => toast("You are not asked again"))}>No</Button>
    </div>
  </div>{error && <div className={ui.panel}><Alert tone="danger" title={error} /></div>}</div>;
}
export function PartNames({ siteId, id, label }: { siteId: string; id: string; label: string }) {
  const { busy, act } = useAct(), toast = useToast();
  return <Button variant="ghost" size="sm" aria-label={`Undo: ${label}`} loading={busy} onClick={() => act(() => partCosts(siteId, id), () => toast("Undone"))}>Undo</Button>;
}
