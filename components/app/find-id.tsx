"use client";
import { useState } from "react";
import { Button } from "@/components/arc/button/button";
import { SearchField } from "@/components/arc/search-field/search-field";
import { useQuery } from "./controls";
import { ui } from "./ui";

/** Opens a visit, or lists those of an account, a user or a browser, by an id that somebody has from elsewhere. */
export function FindId({ first, failed }: { first: string; /** Why the last one led nowhere. */ failed?: string }) {
  const { set, pending } = useQuery(), [id, setId] = useState(first);
  return <form role="search" className={ui.stack} style={{ gap: 8 }} onSubmit={event => { event.preventDefault(); set({ find: id.trim() || null, after: null }); }}>
    <div className={ui.row} style={{ alignItems: "end" }}><SearchField label="Find by id" placeholder="A visit, account, user or browser" value={id} aria-describedby={failed ? "find-failed" : undefined} onValueChange={next => { setId(next); if (!next && first) set({ find: null }, { replace: true }); }} /><Button type="submit" variant="secondary" size="sm" loading={pending && !!id} disabled={!id.trim()}>Find</Button></div>
    {failed && <p id="find-failed" role="status" className={ui.hint}>{failed}</p>}
  </form>;
}
