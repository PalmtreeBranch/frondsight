"use server";
import { refresh } from "next/cache";
import { openSite, staysOutside } from "@/lib/auth/access.ts";
import { runSoon } from "@/lib/chores/soon.ts";
import { sql } from "@/lib/core/db.ts";
import { forgetSite, type Site } from "@/lib/core/sites.ts";
import { addSource, changeSource, connectionOf, findFeed, previewWords, removeSource, renewSecret, type Settings } from "@/lib/notes/sources.ts";
import { addNote, changeNote, deleteNote, hideNote, noteById } from "@/lib/notes/store.ts";
import { isSourceKind, type SourceKind } from "@/lib/notes/types.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { idOf, run } from "./run.ts";

/** What stands on the charts, and where it comes from. What is wrong with an input is said by the engine, in a sentence for the form. */

export interface Written { text: string; link: string; day: string; time: string }
const GONE = "This note is not there any more. Load the page again.", NO_SOURCE = "This source is not there any more. Load the page again.";
const object = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const source = (id: unknown) => { const known = idOf(id); if (!known) throw new Error(NO_SOURCE); return known; };

/** Writes a note, or changes the one with this number. `added` is false when it was there already. */
export async function saveNote(siteId: string, id: number | null, given: Written) {
  return run(async () => {
    const { member, site } = await openSite(siteId, "notes"), { text, link, day, time } = object(given), input = { text, link, day, time }, by = { kind: "member" as const, id: member.id, name: member.email };
    if (id === null) { const { note, added } = await addNote(site, input, by); refresh(); return { added, day: note?.day ?? null }; }
    // The words of a source are not ours, so they can be hidden and not changed.
    const there = await noteById(site, Number(id)); if (!there) throw new Error(GONE);
    if (there.by === "source" || there.by === "self") throw new Error("This note came in by itself, so it can be hidden or deleted, and not changed.");
    const note = await changeNote(site, there.id, input, by); if (!note) throw new Error(GONE);
    refresh(); return { added: false, day: note.day };
  });
}
export const showNote = async (siteId: string, id: number, shown: boolean) => run(async () => { const { site } = await openSite(siteId, "notes"); if (!(await hideNote(site, Number(id) || 0, shown !== true))) throw new Error(GONE); refresh(); });
export const removeNote = async (siteId: string, id: number) => run(async () => { const { site } = await openSite(siteId, "notes"); if (!(await deleteNote(site, Number(id) || 0))) throw new Error(GONE); refresh(); });

/** Nobody waits for the next round of the background to see the first notes. */
const lookSoon = async (site: Site, kind: SourceKind) => { if (kind === "feed") await runSoon("notes-feeds", site.id); if (kind === "hackernews" || kind === "bluesky") await runSoon("notes-words", null); };
/** An install that was never told its own address knows it from whoever is asking. */
async function whole<T extends { address: string }>(connection: T): Promise<T> { return connection.address.startsWith("/") ? { ...connection, address: `${await requestOrigin()}${connection.address}` } : connection; }
const sends = (kind: SourceKind) => kind === "github" || kind === "gitlab" || kind === "posts";
export async function addNoteSource(siteId: string, kind: SourceKind, settings: Settings) {
  return run(async () => {
    const { member, site } = await openSite(siteId, "share"); if (!isSourceKind(kind)) throw new Error("Choose where the notes come from.");
    const added = await addSource(site, kind, object(settings) as Settings, { kind: "member", id: member.id, name: member.email }, staysOutside(member));
    await lookSoon(site, kind); refresh(); return { id: added.id, connection: sends(kind) ? await whole(await connectionOf(site, added.id)) : null };
  });
}
export async function changeNoteSource(siteId: string, id: string, settings: Settings & { enabled?: boolean; token?: string }) {
  return run(async () => {
    const { site } = await openSite(siteId, "share"), { enabled, token, ...rest } = object(settings);
    const { kind } = await changeSource(site, source(id), { ...(rest as Settings), ...(typeof enabled === "boolean" ? { enabled } : {}), ...(typeof token === "string" ? { token } : {}) });
    if (enabled !== false) await lookSoon(site, kind); refresh();
  });
}
/** The address and the secret, for somebody who has to paste them over there. With `anew`, others in their place. */
export const showConnection = async (siteId: string, id: string, anew = false) => run(async () => { const { site } = await openSite(siteId, "share"), connection = await whole(await (anew === true ? renewSecret : connectionOf)(site, source(id))); if (anew === true) refresh(); return { connection }; });
export const removeNoteSource = async (siteId: string, id: string, withNotes: boolean) => run(async () => { const { site } = await openSite(siteId, "share"); await removeSource(site, source(id), { withNotes: withNotes === true }); refresh(); });
/** What a feed holds, before anybody follows it. */
export const lookAtFeed = async (siteId: string, address: string) => run(async () => { const { member, site } = await openSite(siteId, "share"), { title, entries } = await findFeed(site, address, false, staysOutside(member)); return { title, entries: entries.slice(0, 3).map(({ title, at }) => ({ title, at: at && new Date(at).toISOString() })) }; });
/** What words would have found in the last thirty days, before anything is switched on. */
export const lookForWords = async (siteId: string, service: "hackernews" | "bluesky", words: string, without: string) => run(async () => { const { site } = await openSite(siteId, "share"); return previewWords(site, { words, without, services: [service === "bluesky" ? "bluesky" : "hackernews"] }); });
export const switchNewSites = async (siteId: string, on: boolean) => run(async () => { const { site } = await openSite(siteId, "manage"); await sql("update frondsight.sites set new_sites = $2 where id = $1", [site.id, on === true]); forgetSite(site.id); refresh(); });
