"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Alert } from "@/components/arc/alert/alert";
import { usePolling } from "./use-polling";

/** Says that visits from before are still being sorted, which can take minutes, and brings the new numbers once they are. */
export function Sorting({ siteId, text }: { siteId: string; text: string }) {
  const router = useRouter(), { data } = usePolling<{ sorting: boolean }>(`/api/app/${siteId}/status`, 10_000);
  // Asked again with every answer for as long as this stands here, because the page can come from a process that hears of it a little later.
  useEffect(() => { if (data?.sorting === false) router.refresh(); }, [data, router]);
  return <Alert tone="info" title={text} />;
}
