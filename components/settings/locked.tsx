import Link from "next/link";
import { ui } from "@/components/app/ui";
import { lockedText, type Standing } from "@/lib/workspace/standing.ts";

/** Stands where something could be set up, while the workspace of a site is closed for now: why, and the way out. */
export const Locked = ({ standing, workspaceId }: { standing: Standing; workspaceId: string }) =>
  <p className={ui.muted}>{lockedText(standing)}{standing.state !== "suspended" && <> <Link className={ui.link} href={`/workspace/${workspaceId}`}>Choose a plan</Link></>}</p>;
