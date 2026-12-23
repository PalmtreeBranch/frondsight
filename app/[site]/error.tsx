"use client";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Mailto } from "@/components/app/mailto";
import { useService } from "@/components/app/providers";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { ui } from "@/components/app/ui";
import { busyText } from "@/lib/query/busy.ts";
export default function ErrorPage({ error, reset }: { error: { digest?: string }; reset: () => void }) {
  const router = useRouter(), { hosted, support } = useService(), [trying, start] = useTransition(), busy = busyText(error);
  // The report is made on the server, so it has to be asked for again. Drawing the old answer once more would fail the same way.
  return <div className={ui.page}>{busy ? <Alert tone="info" title={busy} /> : <Alert tone="danger" title="This report could not be made">Nothing was lost. {hosted ? support && <>If it happens again, write to <Mailto address={support} />.</> : "The server log says what went wrong."}</Alert>}<div><Button variant="secondary" loading={trying} onClick={() => start(() => { router.refresh(); reset(); })}>Try again</Button></div></div>;
}
