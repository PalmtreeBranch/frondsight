import type { ReactNode } from "react";
import { DocsFrame } from "@/components/public/docs/frame";
import { reading } from "@/components/public/docs/reading.ts";

/** The first page has all chapters on it, so nothing stands beside it. */
export default async function DocsLayout({ children }: { children: ReactNode }) { return (await reading()).here === "/docs" ? children : <DocsFrame>{children}</DocsFrame>; }
