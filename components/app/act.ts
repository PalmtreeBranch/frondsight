"use client";
import { unstable_rethrow } from "next/navigation";
import { useState, useTransition } from "react";
import type { Result } from "@/app/actions/run";
import { useService, type Service } from "./providers";

/** Next refuses every form when a proxy changes the host on the way. Trying again would never help, so that is said instead. */
async function unanswered({ hosted, support }: Service): Promise<string> {
  try {
    const { host } = await (await fetch("/api/health?host", { cache: "no-store" })).json();
    if (host && host !== location.host) return hosted ? `Nothing was saved. This service is set up wrong, and trying again would not help.${support ? ` Write to ${support}.` : ""}`
      : `Nothing was saved, because your proxy passes this address on as ${host}. Let it pass on the Host header, or set PUBLIC_URL=${location.origin} and start FrondSight again.`;
  } catch { /* It really did not answer. */ }
  return "The server did not answer, so nothing was saved. Try again in a moment.";
}

/**
 * Calls a server action. When the server cannot be reached, during an update for example, that reads as an ordinary error
 * next to the form, and the form keeps what was typed.
 */
export function useAct() {
  const [busy, start] = useTransition(), [error, setError] = useState<string>(), service = useService();
  const act = <T extends object>(call: () => Promise<Result<T>>, then: (result: T) => void = () => {}, failed: (error: string) => void = setError) => {
    // Before the transition: what is set in there shows only once it is over, and until then the old reason would stand beside a new try.
    setError(undefined);
    start(async () => {
      let result: Result<T>;
      try { result = await call(); } catch (problem) { unstable_rethrow(problem); result = { ok: false, error: await unanswered(service) }; }
      if (result.ok) then(result); else failed(result.error);
    });
  };
  return { busy, error, setError, act };
}
