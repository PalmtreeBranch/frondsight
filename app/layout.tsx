import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import "@fontsource-variable/familjen-grotesk";
import "@fontsource-variable/geist-mono";
import "@fontsource-variable/inter";
import "@/components/arc/foundation.css";
import "./theme.css";
import "./globals.css";
import { Providers } from "@/components/app/providers";
import { hosted } from "@/lib/core/env.ts";
import { supportEmail } from "@/lib/operator.ts";

// Asked for each request, because an install may be built without HOSTED and run with it.
export const generateMetadata = (): Metadata => ({ title: { default: "FrondSight", template: "%s · FrondSight" }, description: hosted() ? "Analytics for software that is sold by subscription." : "Product analytics that you host yourself.", robots: { index: false, follow: false } });
export const viewport: Viewport = { width: "device-width", initialScale: 1, colorScheme: "light dark" };

// Sets the theme before the first paint, so a dark page never flashes white.
const theme = `try{var t=localStorage.getItem("frondsight-theme");document.documentElement.dataset.theme=t==="dark"||t==="light"?t:matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"}catch(e){document.documentElement.dataset.theme="light"}`;

export default async function RootLayout({ children }: { children: ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return <html lang="en" data-accent="palm" suppressHydrationWarning>
    <head><script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: theme }} /></head>
    <body><Providers service={{ hosted: hosted(), support: supportEmail() ?? null }}>{children}</Providers></body>
  </html>;
}
