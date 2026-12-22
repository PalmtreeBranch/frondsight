"use client";
import { unstable_rethrow } from "next/navigation";
import { useState, useTransition } from "react";
import type { Result } from "@/app/actions/run";

/**
 * Calls a server action. When the server cannot be reached, during an update for example, that reads as an ordinary error
 * next to the form, and the form keeps what was typed.
 */
export function useAct() {
  const [busy, start] = useTransition(), [error, setError] = useState<string>();
  const act = <T extends object>(call: () => Promise<Result<T>>, then: (result: T) => void = () => {}, failed: (error: string) => void = setError) => start(async () => {
    setError(undefined);
    let result: Result<T>;
    try { result = await call(); } catch (problem) { unstable_rethrow(problem); result = { ok: false, error: "The server did not answer, so nothing was saved. Try again in a moment." }; }
    if (result.ok) then(result); else failed(result.error);
  });
  return { busy, error, setError, act };
}
