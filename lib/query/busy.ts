import { isBusy } from "../core/gate.ts";

/** What a page, the API and MCP say when a report had to wait for too long. The error page in the browser says it too, so nothing of the server may be imported here. */
export const BUSY = "The reports are busy right now. Try again in a minute.";
const TOO_MUCH = "This period has too much to look through at once. Choose a shorter one, or take away a filter.";
/** The database gave up on a question. Asked again it would do the same, so this is nothing that passes by itself. */
export class TooMuch extends Error { digest = "too-much"; constructor(cause?: unknown) { super(TOO_MUCH, { cause }); } }
export const isTooMuch = (error: unknown): boolean => (error as { digest?: unknown } | null | undefined)?.digest === "too-much";
/** The sentence for this error, or null when it is about something else. In a browser only the digest of an error is known. */
export const busyText = (error: unknown): string | null => (isBusy(error) ? BUSY : isTooMuch(error) ? TOO_MUCH : null);
