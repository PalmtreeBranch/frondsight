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
export function ConfirmAddress({ token, email, step, google }: { token: string } & ConfirmPage) {
  const { busy, error, setError, act } = useAct(), router = useRouter(), toast = useToast(), here = `/confirm?token=${token}`, who = <strong className={styles.who}>{email}</strong>;
  const confirm = () => act(() => confirmNewAddress(token), result => { toast("Address changed", `You sign in with ${result.email} from now on.`); router.push("/account"); }, problem => { setError(problem); router.refresh(); });
  return <AuthLayout>
    <div><h1>Your new address</h1><p className={ui.lead}>{step === "confirm" ? <>{who} takes the place of the address your account has now. You sign in with it, and our mails go there.</> : <>An account asked to sign in with {who} from now on.</>}</p></div>
    <div className={ui.form}>
      {step === "confirm" && <>{google && <p>Your Google account stops signing you in, because it belongs to the address you have now. You can join one again under Your account.</p>}{error && <Alert tone="danger" title={error} />}<Button loading={busy} onClick={confirm}>Use this address</Button></>}
      {step === "sign-in" && <><p>Sign in with the address it has now, and you come back here.</p><LinkButton href={signInPath(here)} size="md">Sign in</LinkButton></>}
      {step === "sign-out" && <><p>That is another account than the one you are signed in with. Sign out in this browser, and sign in with that one.</p><SignOutButton next={here}>Sign out</SignOutButton></>}
    </div>
    <Help />
  </AuthLayout>;
}
