"use client";
import { useRouter } from "next/navigation";
import { startTransition } from "react";
import { Mailto } from "@/components/app/mailto";
import { useService } from "@/components/app/providers";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { ui } from "@/components/app/ui";
export default function ErrorPage({ error, reset }: { error: { digest?: string }; reset: () => void }) {
  const router = useRouter(), { hosted, support } = useService(), busy = error.digest === "busy";
  // The report is made on the server, so it has to be asked for again. Drawing the old answer once more would fail the same way.
  return <div className={ui.page}>{busy ? <Alert tone="info" title="The reports are busy">There is a lot going on right now. Try again in a few seconds.</Alert> : <Alert tone="danger" title="This report could not be made">Nothing was lost. {hosted ? support && <>If it happens again, write to <Mailto address={support} />.</> : "The server log says what went wrong."}</Alert>}<div><Button variant="secondary" onClick={() => startTransition(() => { router.refresh(); reset(); })}>Try again</Button></div></div>;
}
