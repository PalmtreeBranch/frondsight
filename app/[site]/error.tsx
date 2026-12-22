"use client";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { ui } from "@/components/app/ui";
export default function ErrorPage({ reset }: { reset: () => void }) {
  return <div className={ui.page}><Alert tone="danger" title="This report could not be made">Nothing was lost. The server log says what went wrong.</Alert><div><Button variant="secondary" onClick={reset}>Try again</Button></div></div>;
}
