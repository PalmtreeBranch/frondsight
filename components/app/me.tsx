"use client";
import { createContext, useContext, type ReactNode } from "react";

/** Whoever is signed in, as far as a form has to know: which account it is about, and how it can ask who sits there. */
export interface Me { email: string; /** They have one. */ password: boolean; /** This install can send them six digits instead. */ mail: boolean }
const MeContext = createContext<Me | null>(null);
export const MeProvider = ({ email, password, mail, children }: Me & { children: ReactNode }) => <MeContext.Provider value={{ email, password, mail }}>{children}</MeContext.Provider>;
export function useMe(): Me {
  const me = useContext(MeContext);
  if (!me) throw new Error("Only a page of somebody who is signed in can ask who that is.");
  return me;
}
