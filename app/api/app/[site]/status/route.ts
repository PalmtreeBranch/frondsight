import { setupState } from "@/lib/setup.ts";
import { forMember } from "../../access.ts";
/** Tells the setup list what has arrived, so it ticks itself off while someone watches. Also while the workspace is locked, because the settings show it. */
export const GET = (_: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, setupState, { locked: "fine" });
