"use client";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/arc/button/button";
import { ui } from "@/components/app/ui";
import { curlOf, filterOf } from "@/lib/docs/asking.ts";
import { tidy } from "@/lib/docs/tidy.ts";
import type { TryField, Trying } from "@/lib/docs/trying.ts";
import { Choose } from "./choose";
import { Code } from "./code";
import styles from "./try.module.css";

interface Answer { status: number; took: number; text: string; curl: string }
/** What stands behind the name of a filter, in words. One that is newer than this list shows itself. */
const TESTS: Record<string, string> = { "": "is", ".not": "is not", ".has": "contains", ".hasnt": "does not contain", ".least": "is at least", ".most": "is at most" };

/** Asks the report that a page describes with somebody's own numbers. Nothing is asked before they press the button. */
export function Try({ report, sites, site, trying: { fields, filters }, address }: { report: string; sites: { id: string; name: string }[]; site?: string; trying: Trying; /** Where this install is, for the line to copy. */ address: string }) {
  const [answer, setAnswer] = useState<Answer>(), [problem, setProblem] = useState(""), [busy, setBusy] = useState(false), [rows, setRows] = useState([{ id: 0, key: "" }]), last = useRef(0);

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy) return;
    const form = new FormData(event.currentTarget), said = (name: string) => String(form.get(name) ?? "").trim(), settings: [string, string][] = fields.flatMap(({ name }) => (said(name) ? [[name, said(name)] as [string, string]] : []));
    for (const { id, key } of rows) if (key && said(`value-${id}`)) settings.push([filterOf(key, said(`test-${id}`), said(`property-${id}`)), said(`value-${id}`)]);
    const curl = curlOf(report, settings, { address, key: "fs_read_..." }), from = performance.now(); setBusy(true); setProblem("");
    try {
      const response = await fetch(`/api/app/${encodeURIComponent(said("site"))}/try`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ report, settings: new URLSearchParams(settings).toString() }) }), text = await response.text(), took = performance.now() - from;
      let shown = text; try { shown = tidy(JSON.parse(text)); } catch { /* whatever stands between here and there answered in its own way */ }
      setAnswer({ status: response.status, took, text: shown, curl });
    } catch { setAnswer(undefined); setProblem("No answer came. Check your connection, then ask again."); }
    setBusy(false);
  }

  return <div className={styles.try}>
    <form onSubmit={ask}>
      <div className={styles.fields}>
        {sites.length > 1 ? <Field label="Site" plain><Choose name="site" defaultValue={site ?? sites[0].id}>{sites.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</Choose></Field> : <input type="hidden" name="site" value={sites[0].id} />}
        {fields.map(field => <Field key={field.name} label={field.name} wide={field.kind === "list"} long={field.name.endsWith("_id")} needed={field.needed}><Entry field={field} /></Field>)}
      </div>
      {filters.length > 0 && <div className={styles.filters}>
        <span><code>filter.&lt;name&gt;</code></span>
        {rows.map(row => <Filter key={row.id} id={row.id} name={row.key} filters={filters} choose={key => setRows(rows.map(one => (one === row ? { ...one, key } : one)))} remove={rows.length > 1 ? () => setRows(rows.filter(one => one !== row)) : undefined} />)}
        {rows.length < 6 && rows.every(({ key }) => key) && <button type="button" className={styles.more} onClick={() => setRows([...rows, { id: ++last.current, key: "" }])}>Another filter</button>}
      </div>}
      <div className={styles.ask}><Button type="submit" size="sm" loading={busy}>Ask</Button>
        <p role="status">{busy ? <span className={ui.unseen}>Asking</span> : answer && <>Status {answer.status}, after {(answer.took / 1000).toFixed(answer.took < 9_950 ? 2 : 0)} seconds</>}</p></div>
      {problem && <p role="alert">{problem}</p>}
    </form>
    {answer && <div className={styles.answer} data-busy={busy || undefined}>
      <Code code={answer.curl} language="bash" about="The same question on a command line, lines to copy" />
      <Code code={answer.text} language="json" about="The answer" />
    </div>}
  </div>;
}

const Field = ({ label, plain, wide, long, needed, children }: { label: string; plain?: boolean; wide?: boolean; long?: boolean; needed?: boolean; children: ReactNode }) => <label className={styles.field} data-wide={wide || undefined} data-long={long || undefined}><span>{plain ? label : <code>{label}</code>}{needed && <em> needed</em>}</span>{children}</label>;

function Entry({ field: { name, kind, options, min, max, needed, start } }: { field: TryField }) {
  if (kind === "choice") return <Choose name={name} defaultValue={start ?? ""} required={needed}><option value="" data-none>{needed ? "Choose one" : "Left out"}</option>{options!.map(value => <option key={value} value={value}>{value}</option>)}</Choose>;
  if (kind === "list") return <textarea name={name} rows={2} required={needed} spellCheck={false} placeholder='[{"page":"/pricing"},{"event":"signup_completed"}]' />;
  return <input name={name} type={kind === "number" ? "number" : kind === "day" ? "date" : "text"} min={min} max={max} defaultValue={start} required={needed} maxLength={kind === "text" ? 300 : undefined} autoComplete="off" autoCapitalize="none" spellCheck={false} />;
}

function Filter({ id, name, filters, choose, remove }: { id: number; name: string; filters: Trying["filters"]; choose: (key: string) => void; remove?: () => void }) {
  // Whoever adds or removes a filter with the keyboard goes on from there.
  const leave = ({ previousElementSibling: before, nextElementSibling: after }: Element) => [before, after].map(row => row?.querySelector("select")).find(Boolean)?.focus();
  const property = name.endsWith(":");
  return <div className={styles.filter} role="group" aria-label="A filter" data-property={property || undefined}>
    <Choose autoFocus={id > 0} value={name} onChange={event => choose(event.currentTarget.value)} aria-label="What it looks at"><option value="" data-none>No filter</option>{filters.map(({ key }) => <option key={key} value={key}>{key.endsWith(":") ? `${key}…` : key}</option>)}</Choose>
    {name && <>
      {property && <input name={`property-${id}`} aria-label="Name of the property" placeholder="plan" required maxLength={100} autoComplete="off" autoCapitalize="none" spellCheck={false} />}
      <Choose key={name} name={`test-${id}`} aria-label="How it compares">{filters.find(({ key }) => key === name)?.tests.map(test => <option key={test} value={test}>{TESTS[test] ?? test}</option>)}</Choose>
      <input name={`value-${id}`} aria-label={property ? "Value of the property" : `Value for ${name}`} required maxLength={300} autoComplete="off" autoCapitalize="none" spellCheck={false} />
    </>}
    {remove && <button type="button" className={styles.more} onClick={event => { leave(event.currentTarget.parentElement!); remove(); }}>Remove</button>}
  </div>;
}
