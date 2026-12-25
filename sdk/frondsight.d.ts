// SPDX-License-Identifier: MIT
export * from "./frondsight.d.mts";
import type { Props } from "./frondsight.d.mts";

/** Browser tracker global API exposed by `/f.js`. */
export interface FrondSightBrowser {
  (command: "track", event: string, props?: Props): void;
  (command: "identify", who: { accountId?: string; userId?: string }): void;
  (command: "lead", kind: string, props?: Props): void;
  (command: "page", path?: string | null): void;
  (command: "consent", granted: boolean): void;
  (command: "reset"): void;
  /** Random id for the current browser visit, passed to your server to tie signups and checkouts to their visit. */
  visit?: string;
  /** First-touch Marketing visit id preserved across Marketing -> Portal transitions (cookie-free). */
  marketingVisit?: string;
  /** First-touch Marketing attribution tags (r, us, um, uc, ut, ux, ci, ui) carried into the Portal. */
  attribution?: Record<string, string>;
  /** Calls queued before `/f.js` finished loading. */
  q?: unknown[][];
}

declare global {
  interface Window {
    frondsight?: FrondSightBrowser;
  }
}
