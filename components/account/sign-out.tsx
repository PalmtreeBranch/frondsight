"use client";
import { signOutTo } from "@/app/actions/auth";
import { useAct } from "@/components/app/act";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";

/** For somebody who is signed in with another account than the page is for: signs that one out in this browser, and goes on at `next`. */
export function SignOutButton({ next, children }: { next: string; children: string }) {
  const { busy, error, act } = useAct();
  return <div className={ui.form}>{error && <Alert tone="danger" title={error} />}<Button loading={busy} onClick={() => act(() => signOutTo(next))}>{children}</Button></div>;
}

/** Above a form that signs in with the account it is about. */
export const OtherAccount = ({ email }: { email: string }) => <Alert tone="info" title={`You are signed in as ${email}`}>This form signs that account out in this browser.</Alert>;
