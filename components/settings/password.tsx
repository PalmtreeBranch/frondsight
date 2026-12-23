"use client";
import { changePassword } from "@/app/actions/account";
import { Username } from "@/components/app/auth-form";
import { ui } from "@/components/app/ui";
import { PasswordField } from "@/components/arc/password-field/password-field";
import { SaveForm } from "./save-form";

/** With the address of the account a password manager knows which password it is about. */
export const PasswordForm = ({ email }: { email?: string }) => <SaveForm action={changePassword} done="Password changed" submit="Change password" variant="secondary" reset>
  {email && <Username email={email} />}
  <div className={ui.fields}><PasswordField label="Current password" name="current" autoComplete="current-password" required /><PasswordField label="New password" name="next" autoComplete="new-password" minLength={10} description="At least 10 characters. Your other devices are signed out, and the apps you connected have to connect again." required /></div>
</SaveForm>;
