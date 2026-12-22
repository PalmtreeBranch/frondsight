import Link from "next/link";
import { Page, ui } from "@/components/app/ui";

/** Keeps the menu around, so a deleted funnel or an old link is not a dead end. */
export default function NotFound() {
  return <Page title="Page not found" lead="It may have been deleted, or the address is wrong."><p><Link href="/" className={ui.link}>Go to the overview</Link></p></Page>;
}
