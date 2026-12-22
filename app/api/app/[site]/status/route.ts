import { setupState } from "@/lib/setup.ts";
import { forMember } from "../../access.ts";
/** Tells the setup list what has arrived, so it ticks itself off while someone watches. */
export const GET = (_: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, setupState);
