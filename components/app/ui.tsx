import Link from "next/link";
import type { ReactNode } from "react";
import { count, percent } from "@/lib/format.ts";
import styles from "./ui.module.css";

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

export function Section({ title, hint, action, children }: { title: string; hint?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return <section className={styles.section} aria-label={title}>
    <div className={styles.sectionHead}><div><h2>{title}</h2>{hint && <p className={styles.hint}>{hint}</p>}</div>{action}</div>
    {children}
  </section>;
}

/** Change on the period before. With few cases it is written as a count, because one more or less would swing a percentage. */
export function Delta({ value, previous, lowerIsBetter, format = count, share }: { value: number; previous: number; lowerIsBetter?: boolean; format?: (value: number) => string; share?: boolean }) {
  const difference = value - previous;
  if (Math.abs(difference) < (share ? .0005 : 1e-9)) return <span className={styles.delta}>No change</span>;
  const written = share ? `${Math.abs(difference * 100).toFixed(1)} points` : previous >= 30 ? percent(Math.abs(difference) / previous) : format(Math.abs(difference));
  return <span className={styles.delta} data-tone={difference > 0 !== !!lowerIsBetter ? "good" : "bad"}>{difference > 0 ? "+" : "−"}{written}</span>;
}

export function Stats({ children }: { children: ReactNode }) { return <dl className={styles.stats}>{children}</dl>; }
export function Stat({ label, value, delta, note }: { label: string; value: ReactNode; delta?: ReactNode; note?: ReactNode }) {
  return <div className={styles.stat}><dt>{label}</dt><dd><span className={styles.statValue}>{value}</span>{delta}</dd>{note && <dd className={styles.delta}>{note}</dd>}</div>;
}

export function Table({ label, head, children }: { label: string; head: { label: string; num?: boolean }[]; children: ReactNode }) {
  return <div className={cx(styles.card, styles.flush)}><div className={styles.tableScroll} tabIndex={0} role="region" aria-label={label}>
    <table className={styles.table}><thead><tr>{head.map(cell => <th key={cell.label} scope="col" className={cell.num ? styles.num : undefined}>{cell.label}</th>)}</tr></thead><tbody>{children}</tbody></table>
  </div></div>;
}
