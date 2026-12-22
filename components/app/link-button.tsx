"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import buttonStyles from "./link-button.module.css";
/** A link that looks like Arc's button, for actions that open another page. */
export const LinkButton = ({ href, variant = "primary", external, children }: { href: string; variant?: "primary" | "secondary"; external?: boolean; children: ReactNode }) =>
  <Link href={href} className={buttonStyles.button} data-variant={variant} {...(external ? { target: "_blank", rel: "noreferrer" } : {})}>{children}</Link>;
