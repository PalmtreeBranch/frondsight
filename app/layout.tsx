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
import { setTheme } from "@/components/app/theme.ts";
import { visitor } from "@/components/public/signed-in.ts";
import { hosted } from "@/lib/core/env.ts";
import { newsFor } from "@/lib/docs/seen.ts";
import { operator, supportEmail } from "@/lib/operator.ts";

// Asked for each request, because an install may be built without HOSTED and run with it.
export const generateMetadata = (): Metadata => ({ title: { default: "FrondSight", template: "%s · FrondSight" }, description: hosted() ? "Analytics for software that is sold by subscription." : "Product analytics that you host yourself.", robots: { index: false, follow: false } });
export const viewport: Viewport = { width: "device-width", initialScale: 1, colorScheme: "light dark" };

// Before the first paint, so a dark page never flashes white.
const theme = `(${setTheme})()`;

/** Only a mark in the menu, so whatever goes wrong here holds up no page. */
async function news(): Promise<boolean> { const member = await visitor(); try { return !!member && (await newsFor(member.id)); } catch { return false; } }

export default async function RootLayout({ children }: { children: ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return <html lang="en" data-accent="palm" suppressHydrationWarning>
    <head><script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: theme }} /></head>
    <body><Providers service={{ hosted: hosted(), support: supportEmail() ?? null, operator: operator()?.name ?? null }} news={await news()}>{children}</Providers></body>
  </html>;
}
