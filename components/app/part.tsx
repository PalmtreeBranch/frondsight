import { Suspense, type ReactNode } from "react";
import { busyText } from "@/lib/query/busy.ts";
import { Coming } from "./use-coming.ts";

/**
 * A part of a page that takes its time. The rest of the page is there before it, and when the reports are too busy for it, it
 * says so in its own place and takes nothing else along. `instead` is what stands there until it is done, and with a text what
 * stands there for good. With the `address` of its page (`openPage`), its questions end when somebody goes on before that.
 */
export function Part({ address, instead, children }: { address?: string; instead: (busy?: string) => ReactNode; children: () => Promise<ReactNode> }) {
  return <Suspense fallback={<>{instead()}{address && <Coming address={address} />}</>}><Done instead={instead}>{children}</Done></Suspense>;
}
async function Done({ instead, children }: { instead: (busy: string) => ReactNode; children: () => Promise<ReactNode> }) {
  try { return await children(); }
  catch (error) { const busy = busyText(error); if (!busy) throw error; return instead(busy); }
}
