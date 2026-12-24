"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { acceptHost } from "@/app/actions/site";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import { Select } from "@/components/arc/select/select";
import { StatusDot } from "@/components/arc/status-dot/status-dot";
import { several } from "@/lib/format.ts";
import { carry } from "@/lib/href.ts";
import { assistantPrompt, EXTRAS, GUIDES, troublePrompt, type Extras } from "@/lib/install.ts";
import type { SetupState } from "@/lib/setup-steps.ts";
import { useAct } from "./act";
import styles from "./install-guide.module.css";
import { LinkButton } from "./link-button";
import { PolicyRules } from "./policy-rules";
import { useService, useToast } from "./providers";
import { toTop } from "./to-top";
import { cx, ui } from "./ui";
import { usePolling } from "./use-polling";
import { useQuery } from "./use-query.ts";

export interface InstallProps { siteId: string; origin: string; /** Where the tag loads the script from: a name of the site's own, or the same. */ tag?: string; noun: string; signup: string; /** The domains whose visitors are one after a yes. */ hosts?: string[] }
const LOCAL = /^https?:\/\/(localhost|127\.|\[::1\]|[^/]*\.(local|localhost)(:|$))/;

/** The code to paste, for the way the site was built. */
export function InstallGuide({ siteId, origin, tag = origin, noun, signup, hosts }: InstallProps) {
  const [key, setKey] = useState("html"), [chosen, setExtras] = useState<Extras>({}), extras = { ...chosen, hosts, own: tag !== origin }, guide = GUIDES.find(item => item.key === key)!, { hosted, support } = useService();
  return <div className={ui.stack}>
    {LOCAL.test(origin) ? <Alert tone="info" title="This address only works on this computer">That is fine for trying it out: switch on "Visits on localhost" below.{!hosted && " Once FrondSight is online, set PUBLIC_URL to its address and the code here follows."}</Alert>
      : origin.startsWith("http:") && <Alert tone="warning" title="This address is not on https">Browsers do not let a site on https load anything from it. {hosted ? support && `Write to ${support}.` : "Put FrondSight behind https first."}</Alert>}
    <div className={ui.fields}><Select label="What is your site built with?" value={key} onValueChange={setKey} options={GUIDES.map(item => ({ value: item.key, label: item.label }))} description={guide.where} /></div>
    <CodeBlock language={guide.language} filename={guide.file} code={guide.code(tag, siteId, extras)} />
    {guide.note && <p className={ui.hint}>{guide.note}</p>}
    <details><summary className={ui.link}>Count more without extra code</summary><div className={ui.checks}>{EXTRAS.map(item => <Checkbox key={item.key} label={item.label} description={item.description} checked={!!extras[item.key]} onCheckedChange={on => setExtras({ ...chosen, [item.key]: on === true })} />)}</div></details>
    <div className={cx(ui.card, ui.row, ui.between)}><div className={ui.itemText}><strong>Rather let your coding assistant do it?</strong><span className={ui.hint}>This prompt covers the script, sign-in, server events and the rules about personal data.</span></div><CopyButton label="Copy the prompt" value={assistantPrompt({ origin, tag, siteId, noun, signup, extras, hosted })} /></div>
  </div>;
}

/** Visits that were turned away because their domain is not on the list, with the way to let them in. */
export function RefusedHosts({ siteId, hosts, editable }: { siteId: string; hosts: SetupState["refused"]; editable: boolean }) {
  const { busy, error, act } = useAct(), [asked, ask] = useState(""), toast = useToast(), box = useRef<HTMLDivElement>(null), at = useRef(-1), most = hosts.slice(0, 5), more = hosts.length - most.length;
  const letIn = (host: string, line: number) => <Button variant="secondary" size="sm" aria-label={`Let in ${host}`} loading={busy && asked === host} disabled={busy && asked !== host} onClick={() => { ask(host); act(() => acceptHost(siteId, host), () => { at.current = line; toast("Visits count from now on", host); }); }}>Let in</Button>;
  // The line of a domain goes once it is let in, and its button with it. The keyboard goes on at the line that took its place, and after the last one in the page.
  const goOn = (to: HTMLElement | null | undefined) => { if (document.activeElement === document.body) to?.focus({ preventScroll: true }); };
  useEffect(() => { if (at.current < 0 || hosts.some(({ name }) => name === asked)) return; const left = box.current?.querySelectorAll("button"); goOn(left?.[Math.min(at.current, left.length - 1)]); at.current = -1; });
  useEffect(() => () => { if (at.current >= 0) goOn(document.querySelector("main")); }, []);
  if (!hosts.length) return null;
  return <Alert tone="warning" title={hosts.length === 1 ? `Visits on ${hosts[0].name} are not counted` : "Visits on some domains are not counted"}>
    {hosts.length === 1 ? "That domain is not on the list for this site." : "These domains send visits, but are not on the list for this site."}{" "}{editable ? (hosts.length === 1 ? "If it is yours, let it in." : "Let in the ones that are yours.") : "An editor or an admin can let them in."}
    <div ref={box}>{hosts.length === 1 ? <><p>Turned away in the last seven days: {several(hosts[0].hits, "time")}.</p>{editable && <div style={{ marginTop: 10 }}>{letIn(hosts[0].name, 0)}</div>}</> : <>
      <p>Turned away in the last seven days:</p>
      <ul className={ui.list} style={{ marginTop: 10 }}>{most.map(({ name, hits }, line) => <li key={name} style={{ alignItems: "center" }}><span>{name}, {several(hits, "time")}</span>{editable && letIn(name, line)}</li>)}{more > 0 && <li><span>And {several(more, "other")}</span></li>}</ul></>}</div>
    {error && <p>{error}</p>}
  </Alert>;
}

/** The website itself, to be opened from here. A list can also hold the name of an app, which begins the other way round, and that is no address. */
const websiteIn = (domains: string[]) => domains.find(host => host.includes(".") && !/^(com|net|org|io|co|app|dev)\./.test(host));
const PATIENCE = 60_000;
/**
 * Watches for the first visit, and says after a minute what usually keeps it away, in the order in which it is worth looking.
 * On a service it says instead when nothing is taken in.
 */
export function InstallStatus({ siteId, origin, own, domains = [], editable = true, stopped: known }: { siteId: string; /** Where the script comes from. */ origin: string; /** That is a name of the site's own. */ own?: boolean; /** Where visits count. None means everywhere. */ domains?: string[]; editable?: boolean; /** Why nothing is taken in, as far as the server knew when it made the page. */ stopped?: string }) {
  const { search } = useQuery(), settings = (own: Record<string, string>) => carry(`/${siteId}/settings`, search, own);
  const router = useRouter(), toast = useToast(), { data } = usePolling<SetupState>(`/api/app/${siteId}/status`, 4_000), stopped = data ? data.stopped : known, arrived = !!data?.visit && !stopped, website = websiteIn(domains), [late, setLate] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setLate(true), PATIENCE); return () => clearTimeout(timer); }, []);
  // The page grows its charts now, and whoever waited at the end of the guide should see them.
  useEffect(() => { if (!arrived) return; toast("The first visit has arrived"); toTop(document.getElementById("content")); router.refresh(); }, [arrived, router, toast]);
  if (stopped) return <Alert tone="warning" title={stopped} />;
  return <div className={ui.stack}>
    <div className={cx(ui.row, ui.between)}><StatusDot status={arrived ? "online" : "away"} label={arrived ? "The first visit has arrived" : "Waiting for the first visit"} pulse={!arrived} announce />
      {!arrived && website && <LinkButton href={`https://${website}`} variant="secondary" external>Open your site</LinkButton>}</div>
    {!!data?.refused.length && <RefusedHosts siteId={siteId} hosts={data.refused} editable={editable} />}
    {/* It opens by itself once, and stays as somebody leaves it after that. */}
    {!arrived && <details open={late}><summary className={ui.link}>{late ? "Nothing yet? One of these usually keeps it away" : "Nothing arriving?"}</summary><div className={cx(ui.stack, styles.causes)}><ol className={ui.bullets}>
      <li><strong>This browser is left out.</strong> If you once did that yourself, open your site with <span className={ui.code}>?frondsight=count</span> after the address. What stands under <Link className={ui.link} href={settings({ tab: "exclusions" })}>Exclusions</Link> is left out too{data?.left ? `. In the last seven days that happened ${several(data.left, "time")}` : ""}.</li>
      <li><strong>A blocker stops the script.</strong> Try a private window without extensions. If that helps, load the script <Link className={ui.link} href={settings({ tab: "domain" })}>from your own domain</Link>.</li>
      <li><strong>Your banner waits for a yes.</strong> If it loads scripts only after somebody has agreed, agree on your own site first.</li>
      <li><strong>A content security policy forbids it.</strong> Then the browser console on your site names it.<details><summary className={ui.link}>What to add to the policy</summary><div className={styles.causes}><PolicyRules origin={origin} /></div></details></li>
      <li><strong>The domain is not on the list.</strong> {domains.length ? <>Visits count only on {new Intl.ListFormat("en-GB").format([...domains.slice(0, 5), ...(domains.length > 5 ? [several(domains.length - 5, "other")] : [])])}, with all subdomains.{editable && <> Add others under <Link className={ui.link} href={settings({})}>Site</Link>.</>}</> : "This site accepts any domain."} On localhost they count only with <span className={ui.code}>data-local="true"</span> on the script tag. The preview of a website builder shows your site in a frame, where they do not count, so try the published one.</li>
      <li><strong>Your site still shows an old page.</strong> Publish it again, and empty its cache. A caching plugin can also delay scripts until somebody moves the mouse, or put them all into one file. Leave f.js out of both.</li>
      <li><strong>This device cannot reach the script.</strong> <a className={ui.link} href={`${origin}/f.js`} target="_blank" rel="noreferrer">Open it</a> on the device where you try your site. If no code shows up, something on the way blocks it.</li>
    </ol>
      <p className={ui.hint}>With <span className={ui.code}>data-debug="true"</span> on the script tag, the browser console on your site says what was sent, and what was left out and why. <a className={ui.link} href="/docs/tracking#when-nothing-arrives">What each answer means</a></p>
      <div className={cx(ui.card, ui.row, ui.between)}><div className={ui.itemText}><strong>Rather let your coding assistant look for it?</strong><span className={ui.hint}>This prompt goes through all of these in your project.</span></div><CopyButton label="Copy the prompt" value={troublePrompt({ tag: origin, siteId, own, domains })} /></div>
    </div></details>}
  </div>;
}
