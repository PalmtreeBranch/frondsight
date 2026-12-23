import { hosted } from "../core/env.ts";
import { operator } from "../operator.ts";
import type { Party } from "../workspace/workspaces.ts";
import { dpa } from "./dpa.ts";
import { privacy } from "./privacy.ts";
import { day, plainText, type Text } from "./shape.ts";
import { terms } from "./terms.ts";

/**
 * When the words last changed. Whoever changes one raises it, and customers hear about a change of the terms or the
 * agreement `NOTICE_DAYS` before it counts. tests/legal.test.ts fails when the words and this day do not fit together.
 */
export const CHANGED = "2026-12-23";
const texts = { terms, privacy, dpa };
export type TextName = keyof typeof texts;
export const NOT_READY = "The legal texts of this service are not ready yet. Whoever runs it has to say who they are first.";

/** One of the texts, for a page. Undefined as long as nobody has said who runs this service: a wrong name would be worse than none. */
export function legalText(name: TextName, party?: Party, at = new Date()): Text | undefined {
  const who = operator();
  return who ? texts[name]({ who, party, at, changed: day(new Date(CHANGED)) }) : undefined;
}

/** One of the texts as a file to keep, with the day of its words in the name. */
export function legalFile(name: TextName): Response {
  const text = hosted() && legalText(name);
  if (!text) return new Response(hosted() ? NOT_READY : "Not found", { status: hosted() ? 503 : 404 });
  return new Response(plainText(text), { headers: { "content-type": "text/plain; charset=utf-8", "content-disposition": `attachment; filename="${text.title.toLowerCase().replaceAll(" ", "-")}-${CHANGED}.txt"` } });
}

/** The full terms and the data processing agreement as plain text, with the same words as on the pages. `agreements` keeps them. */
export function legalTexts(party?: Party, at = new Date()): { terms: string; dpa: string } {
  const plain = (name: TextName) => { const text = legalText(name, party, at); if (!text) throw new Error(NOT_READY); return plainText(text); };
  return { terms: plain("terms"), dpa: plain("dpa") };
}
