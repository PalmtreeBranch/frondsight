"use client";
import { changePassword } from "@/app/actions/account";
import { ui } from "@/components/app/ui";
import { PasswordField } from "@/components/arc/password-field/password-field";
import { SaveForm } from "./save-form";

export const PasswordForm = () => <SaveForm action={changePassword} done="Password changed" submit="Change password" variant="secondary" reset>
  <div className={ui.fields}><PasswordField label="Current password" name="current" autoComplete="current-password" required /><PasswordField label="New password" name="next" autoComplete="new-password" minLength={10} description="At least 10 characters. Your other devices are signed out, and the apps you connected have to connect again." required /></div>
</SaveForm>;
