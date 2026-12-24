"use client";
import { LinkButton } from "./link-button";

/** Mail services with a page of their own, each with the domains that it alone runs. For any other domain nothing is shown, because a guess would lead somewhere wrong. */
const INBOXES: [name: string, address: string, domains: string[]][] = [
  ["Gmail", "https://mail.google.com/mail/", ["gmail.com", "googlemail.com"]],
  ["Outlook", "https://outlook.live.com/mail/", ["outlook.com", "hotmail.com", "live.com", "msn.com"]],
  ["iCloud Mail", "https://www.icloud.com/mail/", ["icloud.com", "me.com", "mac.com"]],
  ["Yahoo Mail", "https://mail.yahoo.com/", ["yahoo.com", "ymail.com"]],
  ["Proton Mail", "https://mail.proton.me/", ["proton.me", "protonmail.com", "pm.me"]],
];
/** Where the mail to this address is read, as far as that is known. */
export const inboxOf = (email: string): { name: string; address: string } | undefined => {
  const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase(), found = INBOXES.find(([, , domains]) => domains.includes(domain));
  return found && { name: found[0], address: found[1] };
};
/** Leads to the mailbox that a mail has just gone to, in a tab of its own. */
export function InboxLink({ email }: { email: string }) {
  const inbox = inboxOf(email);
  return inbox ? <LinkButton href={inbox.address} external variant="secondary" size="md">{`Open ${inbox.name}`}</LinkButton> : null;
}
