"use client";
import { saveStripe } from "@/app/actions/payments";
import { ConfirmButton } from "@/components/app/confirm";
import { PasswordField } from "@/components/arc/password-field/password-field";
import { SaveForm } from "./save-form";

export function StripeForm({ siteId, saved }: { siteId: string; saved: boolean }) {
  return <SaveForm action={form => saveStripe(siteId, form)} done={saved ? "New secret saved" : "Webhook connected"} submit={saved ? "Replace secret" : "Save secret"} variant="secondary" reset
    extra={saved && <ConfirmButton size="md" title="Disconnect the webhook?" text="It no longer brings payments and refunds. What has been recorded stays. Remove the endpoint in Stripe too, so it stops trying." confirm="Disconnect" done="Webhook disconnected" action={() => saveStripe(siteId, new FormData())}>Disconnect</ConfirmButton>}>
    <PasswordField label={saved ? "New signing secret" : "Signing secret"} name="secret" placeholder="whsec_..." autoComplete="off" description="Shown by Stripe when you open the webhook. It is stored encrypted." required />
  </SaveForm>;
}
