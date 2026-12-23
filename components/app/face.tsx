import type { CSSProperties, ReactNode } from "react";
import type { Look } from "@/lib/visitor.ts";
import styles from "./face.module.css";

const HUES = [25, 62, 98, 148, 195, 245, 290, 345];
const both = (shape: (side: 1 | -1) => ReactNode) => <>{shape(-1)}{shape(1)}</>;
const x = (side: 1 | -1, away: number) => 16 + side * away;

const HEADS = [
  <ellipse key="0" className={styles.skin} cx="16" cy="18.5" rx="9.5" ry="8.5" />,
  <rect key="1" className={styles.skin} x="7" y="10.5" width="18" height="16.5" rx="7" />,
  <path key="2" className={styles.skin} d="M16 27.5C10.5 27.5 7 21.5 7 16.5C7 12.5 10.5 10 16 10S25 12.5 25 16.5C25 21.5 21.5 27.5 16 27.5Z" />,
];
const EARS = [
  both(side => <g key={side}><circle className={styles.deep} cx={x(side, 7.5)} cy="10" r="4" /><circle className={styles.light} cx={x(side, 7.5)} cy="10" r="1.8" /></g>),
  both(side => <path key={side} className={styles.deep} d={`M${x(side, 9)} 15L${x(side, 9.5)} 5.5L${x(side, 2.5)} 11.5Z`} />),
  both(side => <g key={side}><ellipse className={styles.deep} cx={x(side, 4.2)} cy="8" rx="2.4" ry="6" transform={`rotate(${side * 9} ${x(side, 4.2)} 12)`} /><ellipse className={styles.light} cx={x(side, 4.2)} cy="8.2" rx="1" ry="4" transform={`rotate(${side * 9} ${x(side, 4.2)} 12)`} /></g>),
  <path key="tuft" className={styles.deep} d="M12.5 12C12 8.5 10.5 7 9.5 6C12.5 6 14 7.5 14.8 9C15 6.5 15.5 5 16.5 3.5C17.5 5.5 17.6 7 17.4 9C18.6 7.5 20 6.4 22.5 6.5C21 7.8 19.8 9.5 19.5 12Z" />,
  both(side => <g key={side}><path className={styles.line} d={`M${x(side, 3)} 12Q${x(side, 3.4)} 8 ${x(side, 6)} 6`} /><circle className={styles.deep} cx={x(side, 6.2)} cy="5.6" r="1.9" /></g>),
  both(side => <ellipse key={side} className={styles.deep} cx={x(side, 9.6)} cy="17" rx="3" ry="6" transform={`rotate(${-side * 14} ${x(side, 9)} 13)`} />),
];
const EYES = [
  both(side => <circle key={side} className={styles.ink} cx={x(side, 3.8)} cy="17.5" r="1.5" />),
  both(side => <g key={side}><circle className={styles.light} cx={x(side, 3.9)} cy="17.2" r="2.7" /><circle className={styles.ink} cx={x(side, 3.6)} cy="17.4" r="1.4" /></g>),
  both(side => <path key={side} className={styles.line} d={`M${x(side, 5.4)} 17.8Q${x(side, 3.8)} 15.6 ${x(side, 2.2)} 17.8`} />),
  both(side => <g key={side}><circle className={styles.ink} cx={x(side, 3.8)} cy="17.4" r="1.9" /><circle className={styles.light} cx={x(side, 3.8) + .6} cy="16.8" r=".6" /></g>),
];
const MOUTHS = [
  <path key="mouth 0" className={styles.line} d="M13.8 21.6Q16 23.8 18.2 21.6" />,
  <path key="mouth 1" className={styles.ink} d="M14 20.4H18L16 23.8Z" />,
  <g key="mouth 2"><ellipse className={styles.ink} cx="16" cy="20.3" rx="1.5" ry="1.1" /><path className={styles.line} d="M16 21.2V22.4M14 23.2Q15.2 23.6 16 22.4Q16.8 23.6 18 23.2" /></g>,
  <path key="mouth 3" className={styles.line} d="M14.4 22.3H17.6" />,
  <g key="mouth 4"><ellipse className={styles.light} cx="16" cy="22" rx="3.8" ry="2.6" /><circle className={styles.ink} cx="14.8" cy="21.8" r=".7" /><circle className={styles.ink} cx="17.2" cy="21.8" r=".7" /></g>,
];
const CHEEKS = [
  null,
  both(side => <circle key={side} className={styles.deep} cx={x(side, 6.2)} cy="21" r="1.4" />),
  both(side => <path key={side} className={styles.line} style={{ strokeWidth: .8 }} d={`M${x(side, 5.4)} 20.8L${x(side, 9)} 20M${x(side, 5.4)} 22L${x(side, 9)} 22.3`} />),
];

/** The drawing next to a made-up name. It says nothing that the name does not say, so nobody has it read out. */
export function Face({ look, size = 28 }: { look: Look; size?: number }) {
  return <svg className={styles.face} viewBox="0 0 32 32" style={{ "--hue": HUES[look.hue], "--face": `${size}px` } as CSSProperties} aria-hidden="true">
    <circle className={styles.back} cx="16" cy="16" r="16" />{EARS[look.ears]}{HEADS[look.head]}{CHEEKS[look.cheeks]}{EYES[look.eyes]}{MOUTHS[look.mouth]}
  </svg>;
}
