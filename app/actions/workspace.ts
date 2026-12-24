"use server";
import { refresh } from "next/cache";
import { onlyHosted, openSite, openWorkspace } from "@/lib/auth/access.ts";
import { confirmPassword } from "@/lib/auth/password.ts";
import type { Right } from "@/lib/auth/roles.ts";
import { eraseAccount, eraseUser, eraseVisitor, visitorNamed } from "@/lib/ingest/erase.ts";
import { cleanId } from "@/lib/ingest/privacy.ts";
import { closeSite, closeWorkspace } from "@/lib/workspace/close.ts";
import { acceptedTexts, saveCompany } from "@/lib/workspace/company.ts";
import { mayDownload } from "@/lib/workspace/download.ts";
import { run, word } from "./run.ts";

/**
 * Taking the data of a workspace along, and deleting it. All of it also works while the workspace is locked, because leaving
 * must always be possible, and an install of one's own has none of it.
 */

const atSite = (id: string, right: Right) => { onlyHosted(); return openSite(id, right, { locked: "fine" }); };
const at = (id: string) => { onlyHosted(); return openWorkspace(id, "plan", { locked: "fine" }); };
const confirm = (typed: unknown, name: string) => { if (word(typed, 100) !== name) throw new Error(`Write "${name}" to confirm.`); };

/** Asked before the browser goes for a file, so that a refusal can be read on the page. */
export const askDownload = async (siteId: string, table: string, from?: string, to?: string) => run(async () => {
  const { site } = await atSite(siteId, "export");
  mayDownload(site, word(table, 40), { from: word(from, 10), to: word(to, 10) });
});

/** One customer with everybody in it, or one person, by the id that the customer's own app gave them. Or a visitor, by the id in their browser. */
export const erasePerson = async (siteId: string, kind: "account" | "user" | "visitor", id: string) => run(async () => {
  const { site } = await atSite(siteId, "erase"), given = cleanId(word(id, 200), false).id;
  if (!given) throw new Error("Write the id, the way your app sends it.");
  if (kind === "visitor") {
    const named = visitorNamed(given); if ("error" in named) throw new Error(named.error);
    const { found, events } = await eraseVisitor(site.id, named.id);
    if (!found) throw new Error(`There is no visitor with the id "${named.id}" on ${site.name}. It stands in their browser as frondsight_id.`);
    return { events };
  }
  const { found, events } = await (kind === "account" ? eraseAccount : eraseUser)(site.id, given);
  if (!found) throw new Error(`There is no ${kind === "account" ? site.account_noun : "person"} with the id "${given}" on ${site.name}. Write it the way your app sends it.`);
  return { events };
});

/** The page of the workspace is still there afterwards. The one of the settings is not, so `deleteSite` leads away from it. */
export const removeSite = async (siteId: string, typed: string) => run(async () => {
  const { member, site } = await atSite(siteId, "delete"); confirm(typed, site.name);
  await closeSite(site.id, member.email); refresh();
});
export const deleteWorkspace = async (id: string, typed: string, password: string) => run(async () => {
  const { member, workspace } = await at(id); confirm(typed, workspace.name); await confirmPassword(member.id, password);
  // The plan may have ended already when something goes wrong after it, and then the page has to say so.
  try { await closeWorkspace(workspace.id, member.email); } catch (error) { refresh(); throw error; }
});

export const saveDetails = async (id: string, given: { company: string; country: string; address: string; number: string }) => run(async () => {
  const { member, workspace } = await at(id), { company, country, address, number } = Object(given);
  await saveCompany(workspace.id, { company, country, address, number, acceptedBy: member.email }); refresh();
});
/** What was accepted, word for word. Too long to go along with the page. */
export const readAgreement = async (id: string, agreementId: string) => run(async () => {
  const { workspace } = await at(id), found = await acceptedTexts(workspace.id, agreementId);
  if (!found) throw new Error("There is no such agreement.");
  return { terms: found.terms, dpa: found.dpa };
});
