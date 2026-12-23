"use client";
import { useState } from "react";
import styles from "./site-tile.module.css";
import { cx, ui } from "./ui";

export interface Tiled { id: string; name: string; /** When its picture was fetched, or nothing for one without. */ icon?: number | null }
/** One of seven colours, always the same for one id. */
const toneOf = (id: string) => [...id].reduce((sum, letter) => (sum * 31 + letter.codePointAt(0)!) % 9_973, 7) % 7;

/** By what somebody finds a site in a list: the picture from its website, or the first letter of its name in a colour of its own. A workspace has the letter. */
export function SiteTile({ id, name, icon, small }: Tiled & { /** As large as an icon of the menu. */ small?: boolean }) {
  const address = icon ? `/api/app/${encodeURIComponent(id)}/icon?v=${icon}` : undefined, [broken, setBroken] = useState<string>(), failed = () => setBroken(address);
  // It can have failed before this page came to life, and then nobody hears of it any more.
  return address && address !== broken ? <span className={cx(ui.tile, styles.picture)} data-small={small} aria-hidden="true"><img src={address} alt="" width={22} height={22} loading="lazy" decoding="async" draggable={false} ref={img => { if (img?.complete && !img.naturalWidth) failed(); }} onError={failed} /></span>
    : <span className={cx(ui.tile, styles.letter)} data-tone={toneOf(id)} data-small={small} aria-hidden="true">{([...name.trim()][0] ?? "?").toUpperCase()}</span>;
}
