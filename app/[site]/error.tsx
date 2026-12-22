"use client";
import { useRouter } from "next/navigation";
import { startTransition } from "react";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { ui } from "@/components/app/ui";
export default function ErrorPage({ reset }: { reset: () => void }) {
  const router = useRouter();
  // The report is made on the server, so it has to be asked for again. Drawing the old answer once more would fail the same way.
  return <div className={ui.page}><Alert tone="danger" title="This report could not be made">Nothing was lost. The server log says what went wrong.</Alert><div><Button variant="secondary" onClick={() => startTransition(() => { router.refresh(); reset(); })}>Try again</Button></div></div>;
}
