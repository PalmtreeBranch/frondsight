"use server";
import { refresh } from "next/cache";
import { openSite } from "@/lib/auth/access.ts";
import { changeShare, ENDS, endShare, makeShare } from "@/lib/share/links.ts";
import { readWish, type Wish } from "@/lib/share/looks.ts";
import { readShows } from "@/lib/share/shows.ts";
import { choicesOf, makeWidgetFor } from "@/lib/share/widget.ts";
import { run, word } from "./run";

/** What somebody wrote and ticked for a link. Throws a sentence that can be shown. */
function readLink(wanted: { name: string; shows: string[]; password: string; ends: string }) {
  const name = word(wanted?.name, 60), password = typeof wanted?.password === "string" ? wanted.password : "", ends = String(wanted?.ends);
  if (!name) throw new Error("Give the link a name. Only your team sees it.");
  const shows = readShows(wanted.shows);
  if (!Object.hasOwn(ENDS, ends)) throw new Error("Choose how long the link works.");
  if (password && (password.length < 8 || password.length > 200)) throw new Error("A password needs 8 characters or more.");
  return { name, shows, password, ends };
}
/** Makes a link to the numbers of a site. Whoever has it sees them without an account. */
export async function shareSite(siteId: string, wanted: { name: string; shows: string[]; password: string; ends: string }) {
  return run(async () => {
    const { site, member } = await openSite(siteId, "share"), id = await makeShare(site.id, member.id, readLink(wanted));
    refresh();
    return { id };
  });
}
/** Changes what a link shows, for how long it works, and its password. Its address stays. `ends` is "same" for the day that it has, and without `newPassword` the password stays as well. */
export async function changeSharing(siteId: string, id: string, wanted: { name: string; shows: string[]; password: string; newPassword: boolean; ends: string }) {
  return run(async () => {
    const { site, member } = await openSite(siteId, "share"), same = wanted?.ends === "same", { name, shows, password, ends } = readLink(same ? { ...wanted, ends: "never" } : wanted);
    await changeShare(site.id, member.id, word(id, 64), { name, shows, password: wanted.newPassword === true ? password : null, ends: same ? null : ends });
    refresh();
  });
}
/** Makes a small figure for the site's own website. Everybody who opens that page can read it. */
export async function makeWidget(siteId: string, wanted: Wish & { name: string }) {
  return run(async () => {
    const { site, member } = await openSite(siteId, "share"), name = word(wanted?.name, 60), choices = await choicesOf(site);
    if (!name) throw new Error("Give the widget a name. Only your team sees it.");
    const id = await makeWidgetFor(site.id, member.id, name, readWish(wanted, choices), choices);
    refresh();
    return { id };
  });
}
/** Ends a link or a widget for good. Its page is gone at once. */
export async function endSharing(siteId: string, id: string) {
  return run(async () => {
    const { site } = await openSite(siteId, "share", { locked: "fine" });
    await endShare(site.id, word(id, 64));
    refresh();
  });
}
