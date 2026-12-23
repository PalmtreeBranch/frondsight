"use client";
import { Mailto } from "@/components/app/mailto";
import { useService } from "@/components/app/providers";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { ui } from "@/components/app/ui";
import { busyText } from "@/lib/query/busy.ts";
export default function ErrorPage({ error, retry }: { error: { digest?: string }; retry: () => void }) {
  const { hosted, support } = useService(), busy = busyText(error);
  // The button goes with the press, and the focus stays with what comes in its place.
  const again = () => { document.getElementById("content")?.focus({ preventScroll: true }); retry(); };
  return <div className={ui.page}>{busy ? <Alert tone="info" title={busy} /> : <Alert tone="danger" title="This report could not be made">Nothing was lost. {hosted ? support && <>If it happens again, write to <Mailto address={support} />.</> : "The server log says what went wrong."}</Alert>}<div><Button variant="secondary" onClick={again}>Try again</Button></div></div>;
}
