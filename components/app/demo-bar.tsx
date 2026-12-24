"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { DEMO_WAYS } from "@/lib/demo/ways.ts";
import { LinkButton } from "./link-button";
import type { Guest } from "./member-shell";
import { Notice } from "./notice";
import { ui } from "./ui";

/** Above every page of the open demo: that nothing in it is real, and how to get to one's own numbers. On the first page also where to begin. */
export function DemoBar({ guest: { member, start } }: { guest: Guest }) {
  const first = usePathname().split("/").length < 3;
  return <div className={ui.notices}>
    <Notice title="Made-up numbers of a made-up company" action={member ? <LinkButton href="/" variant="secondary">Back to your sites</LinkButton> : start && <LinkButton href="/signup">{start}</LinkButton>}>
      {first ? <>An answering service for restaurants, sold by subscription. Look around, nothing is saved. Good places to begin: {DEMO_WAYS.map(({ label, href }, i) => <span key={href}>{i === 0 ? "" : i === DEMO_WAYS.length - 1 ? " or " : ", "}<Link className={ui.link} href={href}>{label}</Link></span>)}.</> : "Look around, nothing is saved."}
    </Notice>
  </div>;
}
