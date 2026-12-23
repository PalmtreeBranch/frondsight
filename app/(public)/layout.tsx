import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { PublicFrame } from "@/components/public/frame";
import { hosted } from "@/lib/core/env.ts";

export const dynamic = "force-dynamic";
/** Prices and legal texts of a hosted install. Whoever runs FrondSight for themselves has none, whatever it was built with. */
export default function PublicLayout({ children }: { children: ReactNode }) {
  if (!hosted()) notFound();
  return <PublicFrame>{children}</PublicFrame>;
}
