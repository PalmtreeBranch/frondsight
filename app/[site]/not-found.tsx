import { headers } from "next/headers";
import Link from "next/link";
import { Page, ui } from "@/components/app/ui";
import { isOpenDemo } from "@/lib/demo/open.ts";

/** Keeps the menu around, so a deleted funnel or an old link is not a dead end. */
export default async function NotFound() {
  const id = (await headers()).get("x-path")?.split(/[/?]/)[1] ?? "", demo = isOpenDemo(id);
  return <Page title="Page not found" lead={demo ? "The demo has no such page." : "It may have been deleted, or the address is wrong."}><p><Link href={demo ? `/${id}` : "/"} className={ui.link}>Go to the overview</Link></p></Page>;
}
