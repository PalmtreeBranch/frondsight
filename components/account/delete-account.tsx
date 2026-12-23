"use client";
import { deleteAccount } from "@/app/actions/account";
import { useAct } from "@/components/app/act";
import { Username } from "@/components/app/auth-form";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import { PasswordField } from "@/components/arc/password-field/password-field";

export function DeleteAccount({ email }: { email: string }) {
  const { busy, error, setError, act } = useAct();
  return <Dialog onOpenChange={() => setError(undefined)}>
    <DialogTrigger asChild><Button variant="danger" size="sm">Delete account</Button></DialogTrigger>
    <DialogContent title="Delete your account?" description={`The account of ${email} is gone at once, and nobody can bring it back.`}>
      <form className={ui.form} onSubmit={event => { event.preventDefault(); const data = new FormData(event.currentTarget); act(() => deleteAccount(null, data)); }}>
        <Username email={email} /><PasswordField label="Current password" name="current" autoComplete="current-password" required />
        {error && <Alert tone="danger" title={error} />}
        <div className={ui.row}><Button type="submit" variant="danger" loading={busy}>Delete my account</Button><DialogClose asChild><Button variant="secondary" disabled={busy}>Cancel</Button></DialogClose></div>
      </form>
    </DialogContent>
  </Dialog>;
}
