"use client";
import type { Ref } from "react";
import { Input } from "@/components/arc/input/input";

/** The six digits out of a mail. A phone shows its number keys and offers the digits by itself. Spaces do no harm, so nothing in here refuses them. */
export const Digits = ({ name = "digits", label = "Six digits from the mail", description, ref }: { name?: string; label?: string; description?: string; ref?: Ref<HTMLInputElement> }) => <Input ref={ref} label={label} name={name} description={description} inputMode="numeric" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} maxLength={20} required />;
