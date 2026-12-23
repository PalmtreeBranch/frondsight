"use server";
import { refresh } from "next/cache";
import { openSite } from "@/lib/auth/access.ts";
import { ENDS, endShare, makeShare } from "@/lib/share/links.ts";
import { readWish, type Wish } from "@/lib/share/looks.ts";
import { choicesOf, makeWidgetFor } from "@/lib/share/widget.ts";
import { run, word } from "./run";

/** Makes a link to the numbers of a site. Whoever has it sees them without an account. */
export async function shareSite(siteId: string, wanted: { name: string; money: boolean; password: string; ends: string }) {
  return run(async () => {
    const { site, member } = await openSite(siteId, "share"), name = word(wanted?.name, 60), password = typeof wanted?.password === "string" ? wanted.password : "", ends = String(wanted?.ends);
    if (!name) throw new Error("Give the link a name. Only your team sees it.");
    if (!Object.hasOwn(ENDS, ends)) throw new Error("Choose how long the link works.");
    if (password && (password.length < 8 || password.length > 200)) throw new Error("A password needs 8 characters or more.");
    const id = await makeShare(site.id, member.id, { name, money: wanted.money === true, password, ends });
    refresh();
    return { id };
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
