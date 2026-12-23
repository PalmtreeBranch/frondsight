import { live } from "@/lib/query/web.ts";
import { forMember } from "../../access.ts";
export const GET = (_: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, live, { free: true });
