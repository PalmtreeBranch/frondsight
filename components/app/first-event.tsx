"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { StatusDot } from "@/components/arc/status-dot/status-dot";
import { snippet } from "@/lib/snippet.ts";
import { ui } from "./ui";
import { usePolling } from "./use-polling";

export function FirstEvent({ siteId, origin }: { siteId: string; origin: string }) {
  const router = useRouter(), { data } = usePolling<{ events: boolean }>(`/api/app/${siteId}/status`, 4_000);
  useEffect(() => { if (data?.events) router.refresh(); }, [data?.events, router]);
  return <div className={ui.stack}>
    <p>Put this in the head of every page. It sets no cookies and is under 2 KB.</p>
    <CodeBlock language="html" filename="index.html" code={snippet(origin, siteId)} />
    <p className={ui.hint}>Rather start with your database or your server? Both are set up under Settings, and neither needs the script.</p>
    <StatusDot status={data?.events ? "online" : "away"} label={data?.events ? "The first event has arrived" : "Waiting for the first event"} pulse={!data?.events} announce />
  </div>;
}
