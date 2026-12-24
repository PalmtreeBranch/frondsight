import type { ReactNode } from "react";
import { PublicFrame } from "@/components/public/frame";

export const dynamic = "force-dynamic";
/** Every page in here says for itself whom it is for: prices and legal texts are only on a hosted install, the documentation is on every one. */
export default function PublicLayout({ children }: { children: ReactNode }) { return <PublicFrame>{children}</PublicFrame>; }
