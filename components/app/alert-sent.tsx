"use client";
import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import Link from "next/link";
import { useState } from "react";
import { sendAgain } from "@/app/actions/alerts";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { Icon } from "@/components/arc/lib/icons";
import type { Part } from "@/lib/alerts/fill.ts";
import { carry } from "@/lib/href.ts";
import { useAct } from "./act";
import styles from "./alert-sent.module.css";
import { useToast } from "./providers";
import { cx, ui } from "./ui";
import { useQuery } from "./use-query.ts";

export interface SentPlace { id: number; name: string; state: "sent" | "waiting" | "failed"; /** When it arrived, or when it is tried next. */ when: string; why: string | null; tried: boolean; again: boolean }
export interface SentRow {
  key: string; when: string; subject: string; /** The alert or the summary behind it. */ from: { name: string; path?: string } | null; held: boolean;
  /** Undefined once the words are gone. */ words?: { body: Part[]; lines: string[]; footer?: string; href: string }; places: SentPlace[];
}
const STATES = { sent: ["success", "Sent"], waiting: [undefined, "Waiting"], failed: ["danger", "Not sent"] } as const;
/** How it went as a whole. One place that got it does not hide another that did not. */
const whole = ({ places, held }: SentRow) => {
  const of = (state: SentPlace["state"]) => places.filter(one => one.state === state).length, sent = of("sent"), all = places.length;
  return held && !of("failed") ? ["warning", "Held back"] as const : sent && sent < all ? ["warning", `Sent to ${sent} of ${all}`] as const : STATES[sent ? "sent" : of("waiting") ? "waiting" : "failed"];
};

/** Three places by name, and how many more. Whoever may not see who gets the mails reads how many there were. */
function namesOf(places: SentPlace[]): string {
  const counts = new Map<string, number>(); for (const { name } of places) counts.set(name, (counts.get(name) ?? 0) + 1);
  const names = [...counts].map(([name, n]) => (n > 1 ? `${name} (${n})` : name));
  return names.length > 3 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more` : names.join(", ");
}

function Place({ siteId, place, editable }: { siteId: string; place: SentPlace; editable: boolean }) {
  // What was never on its way there, because it still collects or had nowhere to go, does not go out again.
  const { busy, error, act } = useAct(), toast = useToast(), [result, setResult] = useState<string>(), send = place.tried ? "Send again" : "Send now";
  return <li><span className={styles.place}><b>{place.name}</b> <time>{place.state === "sent" ? place.when : place.state === "waiting" ? `${place.tried ? "Is tried again" : "Goes out"} ${place.when}` : "Not sent"}</time>
    {(result ?? error ?? place.why) && <span className={ui.cellSub} role={result || error ? "alert" : undefined}>{result ?? error ?? place.why}</span>}</span>
    {editable && place.again && <Button variant="secondary" size="sm" loading={busy} aria-label={`${send} to ${place.name}`} onClick={() => { setResult(undefined); act(() => sendAgain(siteId, place.id), ({ sent }) => { if (sent.ok) toast(place.tried ? "Sent again" : "Sent"); else setResult(sent.why); }); }}>{send}</Button>}</li>;
}

/** What was sent, the latest first. A line opens with the words as they went out, and with each place. */
export function SentList({ siteId, rows, editable }: { siteId: string; rows: SentRow[]; editable: boolean }) {
  const [open, setOpen] = useState<string>(), { search } = useQuery();
  return <ul className={cx(ui.group, styles.list)}>{rows.map(row => {
    const on = open === row.key, [tone, label] = whole(row), id = `sent-${row.key.replace(/[^\w-]/g, "_")}`;
    return <li key={row.key} className={styles.row}>
      <button type="button" className={styles.head} aria-expanded={on} aria-controls={id} onClick={() => setOpen(on ? undefined : row.key)}>
        <time>{row.when}</time><span className={styles.what}><span className={styles.subject}>{row.subject}</span><span className={ui.hint}>{[row.from && row.from.name !== row.subject ? row.from.name : "", namesOf(row.places)].filter(Boolean).join(" · ")}</span></span>
        <Badge tone={tone}>{label}</Badge><Icon icon={ArrowDown01Icon} size={16} className={styles.arrow} />
      </button>
      {on && <div id={id} className={styles.open}>
        {row.words ? <div className={styles.words}>{row.words.body.length > 0 && <p>{row.words.body.map((part, i) => <span key={i}>{part.text}</span>)}</p>}
          {row.words.lines.length > 0 && <ul>{row.words.lines.map((line, i) => <li key={i}>{line}</li>)}</ul>}{row.words.footer && <p className={ui.small}>{row.words.footer}</p>}
          <p className={ui.row} style={{ gap: 16 }}><Link className={ui.link} href={row.words.href}>Open what it is about</Link>{row.from?.path && <Link className={ui.link} href={carry(row.from.path, search)}>Open the alert</Link>}</p></div>
          : <Alert tone="info" title="The words are not kept any more">What a message said is kept for 30 days, and that it was sent for 90.</Alert>}
        <ul className={styles.places}>{row.places.map(place => <Place key={place.id} siteId={siteId} place={place} editable={editable} />)}</ul>
      </div>}
    </li>;
  })}</ul>;
}
