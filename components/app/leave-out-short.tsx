"use client";
import { leaveOutShort } from "@/app/actions/site";
import { Button } from "@/components/arc/button/button";
import { useAct } from "./act";
import { useToast } from "./providers";

/** Subscriptions that ended after a few days are no longer counted as customers who left. Settings can take it back. */
export function LeaveOutShort({ siteId, days }: { siteId: string; days: number }) {
  const { busy, act } = useAct(), toast = useToast();
  return <Button variant="secondary" size="sm" loading={busy} onClick={() => act(() => leaveOutShort(siteId, days), () => toast("Left out. You can change this under Settings"))}>Leave them out</Button>;
}
