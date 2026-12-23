/** How a page or a message is read: one thing after the other, so that one that is broken does not take the others along. */
import { idOf, thing, Unreadable } from "./common.ts";
import { nothing, type Told, type Unread } from "./types.ts";

/** Reads one thing. When it cannot be read, that is noted under its id in words of ours, and nothing of it is kept. */
export function reading(told: Told, what: Unread["what"], object: unknown, read: () => void) {
  const before = { ...told }, lengths = Object.fromEntries(Object.entries(before).map(([name, list]) => [name, list.length]));
  try { if (!object || typeof object !== "object") throw new Unreadable("It is empty."); read(); }
  catch (error) {
    for (const [name, list] of Object.entries(told)) list.length = lengths[name];
    told.unread.push({ what, id: idOf(thing(object).id), why: error instanceof Unreadable ? error.message : "It has another shape than the ones that are known here." });
  }
}
/** Reads the text of a message. */
export function tellTo(body: string, read: (told: Told, said: any) => void): Told {
  const told = nothing();
  let said: unknown;
  try { said = JSON.parse(body); } catch { /* Told below. */ }
  if (!said || typeof said !== "object" || Array.isArray(said)) told.unread.push({ what: "message", id: null, why: "It is no JSON." });
  else read(told, said);
  return told;
}
/** Where a list goes on. Null when there is no such place yet, or none that can be read: then it begins anew, and finds what is there already. */
export function keptPlace<T extends object>(text: string | null): T | null {
  try { const place = JSON.parse(text ?? "null"); return place && typeof place === "object" && !Array.isArray(place) ? place as T : null; } catch { return null; }
}
