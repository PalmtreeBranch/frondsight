import { pictures } from "./pictures.ts";
import styles from "./picture.module.css";

type Name = keyof typeof pictures;
const file = (name: Name, theme: "light" | "dark") => `/pictures/${name}-${theme}.${pictures[name][theme]}.webp`;

/**
 * A picture of the app in the theme of the page. Both themes are there and one of them is not displayed, so a browser never
 * loads it. `narrow` is what small screens get, the smallest first: the same thing taken on a small screen, with text that can be read.
 */
export function Picture({ name, alt, narrow = {} }: { name: Name; alt: string; narrow?: Partial<Record<Name, string>> }) {
  return (["light", "dark"] as const).map(theme => <picture key={theme} className={styles.picture} data-for={theme}>
    {(Object.entries(narrow) as [Name, string][]).map(([other, upTo]) => <source key={other} media={`(max-width: ${upTo})`} srcSet={file(other, theme)} width={pictures[other].width} height={pictures[other].height} />)}
    <img src={file(name, theme)} width={pictures[name].width} height={pictures[name].height} alt={alt} loading="lazy" decoding="async" />
  </picture>);
}
