import Link from "next/link";
import { Alert } from "@/components/arc/alert/alert";
import { ui } from "@/components/app/ui";
import type { Site } from "@/lib/core/sites.ts";
import { sayShield, shieldNow } from "@/lib/ingest/shield.ts";

/** Says that made-up visits are held back, while that is so and for a day afterwards. */
export async function ShieldLine({ site, editable }: { site: Site; editable: boolean }) {
  const now = await shieldNow(site);
  if (!now) return null;
  const to = (more: string) => `/${encodeURIComponent(site.id)}/settings?tab=exclusions${more}`;
  return <Alert tone="info" title={sayShield(now, site.timezone)}>{editable && <><Link className={ui.link} href={to("#spam")}>Change it</Link>, or <Link className={ui.link} href={to("&rush=1#remove")}>remove visits</Link> that were counted before it went on.</>}</Alert>;
}
