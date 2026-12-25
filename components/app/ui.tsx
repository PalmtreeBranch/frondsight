import Link from "next/link";
import type { ReactNode } from "react";
import { count, moved, percent } from "@/lib/format.ts";
import { VERSUS, type Range } from "@/lib/query/range.ts";
import beside from "./names.module.css";
import styles from "./ui.module.css";
import { KeepLink } from "./use-view";

export const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(" ");
export { styles as ui };

export function Page({ title, lead, back, actions, narrow, children }: { title: ReactNode; lead?: ReactNode; back?: { href: string; label: string }; actions?: ReactNode; narrow?: boolean; children: ReactNode }) {
  return <div className={cx(styles.page, narrow && styles.narrow)}>
    <header className={styles.stack} style={{ gap: 4 }}>
      {back && <Link href={back.href} className={styles.back}>← {back.label}</Link>}
      <div className={styles.head}>
        <div className={styles.headText}><h1>{title}</h1>{lead && <p className={styles.lead}>{lead}</p>}</div>
        {actions && <div className={styles.row}>{actions}</div>}
      </div>
    </header>
    {children}
  </div>;
}

export function Section({ id, title, hint, action, children }: { id?: string; title: string; hint?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return <section id={id} className={styles.section} aria-label={title}>
    <div className={styles.sectionHead}><div><h2>{title}</h2>{hint && <p className={styles.hint}>{hint}</p>}</div>{action}</div>
    {children}
  </section>;
}

/** Change on the earlier period. With few cases it is written as a count, because one more or less would swing a percentage. So is anything beyond ten times as much. */
export function Delta({ range, value, previous, before = VERSUS[range.versus], lowerIsBetter, format = count, share }: { range: Pick<Range, "versus">; value: number; previous: number; /** What the earlier number is called. */ before?: string; lowerIsBetter?: boolean; format?: (value: number) => string; share?: boolean }) {
  if (range.versus === "none") return null;
  const difference = value - previous;
  if (Math.abs(difference) < (share ? .0005 : 1e-9)) return <span className={styles.delta}>No change</span>;
  const written = share ? `${Math.abs(difference * 100).toFixed(1)} points` : previous >= 30 && Math.abs(difference) < previous * 10 ? moved(Math.abs(difference) / previous) : format(Math.abs(difference));
  return <span className={styles.delta} data-tone={difference > 0 !== !!lowerIsBetter ? "good" : "bad"} title={`${before}: ${share ? percent(previous, 1) : format(previous)}`}>{difference > 0 ? "+" : "−"}{written}</span>;
}

/** Stands where the change would, for a period before which nothing was recorded at all. A change on that would call everything growth. In the words of the overview. */
export const NothingEarlier = ({ range: { versus, bucket } }: { range: Pick<Range, "versus" | "bucket"> }) => (versus === "none" ? null : <span className={styles.delta}>{bucket === "minute" || bucket === "hour" ? "Nothing before" : "No earlier data"}</span>);

export function Stats({ children }: { children: ReactNode }) { return <dl className={styles.stats}>{children}</dl>; }
/** A note of two lines does not break between a currency and its number. */
const unbroken = (note: ReactNode) => (typeof note === "string" ? note.replace(/\b([A-Z]{3}) (?=\d)/g, "$1\u00a0") : note);
export function Stat({ label, value, delta, note }: { label: string; value: ReactNode; delta?: ReactNode; note?: ReactNode }) {
  return <div className={styles.stat}><dt>{label}</dt><dd><span className={styles.statValue}>{value}</span>{delta}</dd>{note && <dd className={styles.statNote}>{unbroken(note)}</dd>}</div>;
}

export interface Head { label: string; num?: boolean; /** Where a click on the heading goes, to sort by it. With `chosen` it picks the column instead. */ href?: string; sorted?: boolean; chosen?: boolean; /** The table and its order, to have it that way the next time as well (lib/remember.ts). Null for the usual order. */ keep?: [table: string, sort: string | null] }
export function Table({ label, head, names, children }: { label: string; head: Head[]; /** Whether the first column stays in sight, for a table with many numbers. */ names?: boolean; children: ReactNode }) {
  return <div className={cx(styles.card, styles.flush)}><div className={styles.tableScroll} tabIndex={0} role="region" aria-label={label}>
    <table className={cx(styles.table, names && beside.names)}><thead><tr>{head.map(cell => <th key={cell.label} scope="col" className={cell.num ? styles.num : undefined} aria-sort={cell.sorted ? "descending" : undefined} data-chosen={cell.chosen ? "" : undefined}>
      {cell.href ? <Sort cell={cell} href={cell.href} /> : cell.label}</th>)}</tr></thead><tbody>{children}</tbody></table>
  </div></div>;
}

function Sort({ cell: { label, sorted, chosen, keep }, href }: { cell: Head; href: string }) {
  const link = { href, scroll: false, className: styles.sort, "aria-current": chosen ? "true" as const : undefined, title: chosen === undefined ? `Sort by ${label.toLowerCase()}` : `Use ${label.toLowerCase()} on this page`, children: <>{label}{sorted && <span aria-hidden="true"> ↓</span>}</> };
  return keep ? <KeepLink {...link} keeps={{ sorts: { [keep[0]]: keep[1] } }} /> : <Link {...link} />;
}

/** A few labelled amounts, drawn next to each other. */
export function Bars({ rows }: { rows: { label: string; value: number }[] }) {
  const most = Math.max(...rows.map(row => row.value), 1);
  return <ol className={styles.miniSteps}>{rows.map(row => <li key={row.label}><span>{row.label}</span><span className={styles.track} aria-hidden="true"><i style={{ width: `${(row.value / most) * 100}%` }} /></span><b>{count(row.value)}</b></li>)}</ol>;
}

export { Download } from "./download";
