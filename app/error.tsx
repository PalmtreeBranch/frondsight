"use client";
import { useRouter } from "next/navigation";
import { startTransition, useEffect, useState } from "react";
import { AuthLayout } from "@/components/app/auth-layout";
import { Mailto } from "@/components/app/mailto";
import { useService } from "@/components/app/providers";
import { Button } from "@/components/arc/button/button";
import { ui } from "@/components/app/ui";

type Cause = "database" | "silent" | "other";
/** Asks the server how it is doing, because the browser is only told that something went wrong. */
export default function ErrorPage({ reset }: { reset: () => void }) {
  const router = useRouter(), { hosted, support } = useService(), [cause, setCause] = useState<Cause>();
  useEffect(() => {
    let here = true;
    fetch("/api/health", { cache: "no-store" }).then((answer): Cause => (answer.status === 503 ? "database" : "other"), (): Cause => "silent").then(found => { if (here) setCause(found); });
    return () => { here = false; };
  }, []);
  return <AuthLayout>
    <div><h1>{cause === "database" ? "The database does not answer" : cause === "silent" ? "The server does not answer" : "This page could not be made"}</h1><p className={ui.lead} role="status">{
      cause === "database" ? <>FrondSight is running, but cannot reach its database. Visits are not recorded until it can. {hosted ? support && <>If this lasts, write to <Mailto address={support} />.</> : "The server log says why."}</>
        : cause === "silent" ? "It may be starting again after an update. Give it a minute."
          : <>Nothing was lost. {hosted ? support && <>If it happens again, write to <Mailto address={support} />.</> : "The server log says what went wrong."}</>}</p></div>
    <div><Button onClick={() => startTransition(() => { router.refresh(); reset(); })}>Try again</Button></div>
  </AuthLayout>;
}
