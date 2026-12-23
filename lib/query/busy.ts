import { isBusy } from "../core/gate.ts";

/** What a page, the API and MCP say when a report had to wait for too long. The error page in the browser says it too, so nothing of the server may be imported here. */
export const BUSY = "The reports are busy right now. Try again in a minute.";
/** The sentence for this error, or null when it is about something else. In a browser only the digest of an error is known. */
export const busyText = (error: unknown): string | null => (isBusy(error) ? BUSY : null);
