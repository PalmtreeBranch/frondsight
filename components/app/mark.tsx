import { ui } from "./ui";
/** An F grown as a frond: a stem, and two leaflets that open to the right. */
export function Mark({ size = 20, field }: { size?: number; field?: boolean }) {
  const leaf = field ? "var(--brand-field-branch)" : "var(--accent)";
  return <svg viewBox="0 0 56 56" width={size} height={size} aria-hidden="true" className={ui.mark}>
    <path d="M0 0H18V38C18 48 10 56 0 56Z" fill={field ? "var(--brand-field-ink)" : "var(--foreground)"} />
    <path d="M24 0H56C56 10 48 18 38 18H24Z" fill={leaf} />
    <path d="M24 24H46C46 34 38 42 28 42H24Z" fill={leaf} />
  </svg>;
}
export const SiteTile = ({ name }: { name: string }) => <span className={ui.tile} aria-hidden="true">{(name.trim()[0] ?? "?").toUpperCase()}</span>;
