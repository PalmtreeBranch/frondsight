"use client";
import { useState } from "react";
import { SearchField } from "@/components/arc/search-field/search-field";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { several } from "@/lib/format.ts";
import styles from "./bots.module.css";

export interface Line { id: string; name: string; company: string; kind: string; /** What it comes for, in a word or two. */ label: string; does: string; /** What to look for in a user agent. */ names: readonly string[] }

/** Whoever pastes a whole user agent, or a line of a log, wants the bot whose name stands in it. All others look for words, and "ads" is no part of "reads". */
export function fits({ name, company, label, does, names }: Line, asked: string): boolean {
  const all = asked.trim().toLowerCase(), called = [name, ...names].join(" ").toLowerCase(), words = `${company} ${label} ${does}`.toLowerCase().split(/[^\p{L}\p{N}.]+/u);
  return !all || all.split(/\s+/).every(part => called.includes(part) || words.some(word => word.startsWith(part))) || names.some(one => all.includes(one.toLowerCase()));
}

/** The whole list is in the page, and here it only gets shorter. So search engines and browsers without scripts have it, too. */
export function List({ lines, kinds }: { lines: Line[]; kinds: { value: string; label: string }[] }) {
  const [asked, setAsked] = useState(""), [kind, setKind] = useState("all"), found = lines.filter(line => (kind === "all" || line.kind === kind) && fits(line, asked));
  return <>
    <div className={styles.tools}>
      <div><SearchField label="Find a bot" placeholder="Name, company or user agent" value={asked} onValueChange={setAsked} /></div>
      <SegmentedControl label="What they come for" options={kinds} value={kind} onValueChange={setKind} />
    </div>
    <p className={styles.found} role="status">{found.length ? several(found.length, "bot") : `Nobody here goes by “${asked.trim().slice(0, 80)}”.`}</p>
    <ul className={styles.list}>{found.map(({ id, name, company, label, does }) => <li key={id}><div><a href={`/bots/${id}`}>{name}</a><span>{company}</span></div><span>{label}</span><p>{does}</p></li>)}</ul>
  </>;
}
