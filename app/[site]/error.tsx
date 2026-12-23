"use client";
import { useEffect } from "react";
import { Mailto } from "@/components/app/mailto";
import { useService } from "@/components/app/providers";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { ui } from "@/components/app/ui";
import { busyText } from "@/lib/query/busy.ts";
/** When a page was made again by itself for the last time. */
let last = -Infinity;
export default function ErrorPage({ error, retry }: { error: { digest?: string }; retry: () => void }) {
  const { hosted, support } = useService(), busy = busyText(error);
  // The server stops with a page when the browser says that nobody waits for it, and names no reason then. Somebody who sees it in another tab does wait.
  const ended = error.digest === "";
  useEffect(() => { if (ended && Date.now() - last > 10_000) { last = Date.now(); retry(); } }, [ended, retry]);
  // The button goes with the press, and the focus stays with what comes in its place.
  const again = () => { document.getElementById("content")?.focus({ preventScroll: true }); retry(); };
  return <div className={ui.page}>{busy ? <Alert tone="info" title={busy} /> : <Alert tone="danger" title="This report could not be made">Nothing was lost. {hosted ? support && <>If it happens again, write to <Mailto address={support} />.</> : "The server log says what went wrong."}</Alert>}<div><Button variant="secondary" onClick={again}>Try again</Button></div></div>;
}
