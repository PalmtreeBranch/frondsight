"use client";
import { Mailto } from "@/components/app/mailto";
import { useService } from "@/components/app/providers";
import { ui } from "@/components/app/ui";

/** Stands under every form that takes an address. */
export const AboutAddress = ({ whose = "your" }: { whose?: string }) => <p className={ui.hint}>Our <a className={ui.link} href="/privacy" target="_blank" rel="noreferrer">privacy notice</a> says what happens to {whose} address.</p>;

/** The last line of a page for somebody who is not inside, where nothing else on it helps. */
export function Help() {
  const { support } = useService();
  return support ? <p className={ui.hint}>Something else? Write to <Mailto address={support} />.</p> : null;
}
