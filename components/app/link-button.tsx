"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import buttonStyles from "./link-button.module.css";
/** A link that looks like Arc's button, for actions that open another page. "plain" leaves the app, so nothing is loaded ahead. Take size md next to a real button. */
export const LinkButton = ({ href, variant = "primary", size = "sm", external, plain, children }: { href: string; variant?: "primary" | "secondary"; size?: "sm" | "md"; external?: boolean; plain?: boolean; children: ReactNode }) =>
  plain ? <a href={href} className={buttonStyles.button} data-variant={variant} data-size={size} rel="noreferrer">{children}</a>
    : <Link href={href} className={buttonStyles.button} data-variant={variant} data-size={size} {...(external ? { target: "_blank", rel: "noreferrer" } : {})}>{children}</Link>;
