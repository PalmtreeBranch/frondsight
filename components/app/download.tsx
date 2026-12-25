"use client";
import { useState, type MouseEvent } from "react";
import styles from "./ui.module.css";

const LOST = "The file did not arrive. Try again in a moment.";
/** Hands a file that is already here to the browser, as if somebody had clicked a link to it. */
export function saveFile(name: string, file: Blob) {
  const url = URL.createObjectURL(file);
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The file and its name, or an error with the sentence to show. A table can be too large, or its turn does not come, and a plain link has nowhere to say so. */
export async function fileFrom(href: string): Promise<{ name: string; file: Blob }> {
  let answer: Response, file: Blob;
  // Broken off in the middle is no file either.
  try { answer = await fetch(href); file = await answer.blob(); } catch { throw new Error(LOST); }
  if (!answer.ok) throw new Error(await file.text().then(text => JSON.parse(text).error).catch(() => undefined) || LOST);
  return { name: /filename="([^"]+)"/.exec(answer.headers.get("content-disposition") ?? "")?.[1] ?? "frondsight.csv", file };
}

/** Another address is another file, and what was said about the one before does not hold for it. */
export const Download = ({ href }: { href: string }) => <DownloadLink key={href} href={href} />;
function DownloadLink({ href }: { href: string }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string>();
  const get = async (event: MouseEvent) => {
    // To open it in a new tab or to save it as something else is up to the browser. So is everything before this runs.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError(undefined);
    try {
      const { name, file } = await fileFrom(href);
      saveFile(name, file);
    } catch (problem) { setError((problem as Error).message); }
    setBusy(false);
  };
  return <span className={styles.row} aria-live="polite">{error && <span className={styles.hint}>{error}</span>}<a className={styles.link} href={href} download aria-disabled={busy || undefined} onClick={get}>{busy ? "Making the file…" : "Download as CSV"}</a></span>;
}
