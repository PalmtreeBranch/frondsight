"use client";
import { useRouter } from "next/navigation";
import { confirmNewAddress } from "@/app/actions/account";
import { useAct } from "@/components/app/act";
import { AuthLayout } from "@/components/app/auth-layout";
import { LinkButton } from "@/components/app/link-button";
import { useToast } from "@/components/app/providers";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import type { ConfirmPage } from "@/lib/accounts/address.ts";
import { signInPath } from "@/lib/auth/rules.ts";
import styles from "./account.module.css";
import { Help } from "./help";
import { SignOutButton } from "./sign-out";

/** The new address of an account, behind the link that went there. Only the account that asked for it can take it. */
export function ConfirmAddress({ token, email, step }: { token: string } & ConfirmPage) {
  const { busy, error, setError, act } = useAct(), router = useRouter(), toast = useToast(), here = `/confirm?token=${token}`;
  const confirm = () => act(() => confirmNewAddress(token), result => { toast("Address changed", `You sign in with ${result.email} from now on.`); router.push("/account"); }, problem => { setError(problem); router.refresh(); });
  return <AuthLayout>
    <div><h1>Your new address</h1><p className={ui.lead}><strong className={styles.who}>{email}</strong> takes the place of the address your account has now. You sign in with it, and our mails go there.</p></div>
    <div className={ui.form}>
      {step === "confirm" && <>{error && <Alert tone="danger" title={error} />}<Button loading={busy} onClick={confirm}>Use this address</Button></>}
      {step === "sign-in" && <><p>Sign in with the address your account has now, and you come back here.</p><div className={ui.row}><LinkButton href={signInPath(here)} size="md">Sign in</LinkButton></div></>}
      {step === "sign-out" && <><p>You are signed in with another account than the one that asked for this address. Sign out in this browser, and sign in with that one.</p><SignOutButton next={here}>Sign out</SignOutButton></>}
    </div>
    <Help />
  </AuthLayout>;
}
