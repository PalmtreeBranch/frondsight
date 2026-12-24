import { preflight } from "@/lib/api/http.ts";
import { nowhere } from "@/lib/api/nowhere.ts";

/** Every address under /api/v1 that no other route has. A program that asks there reads JSON, and not a page for people. */
export { nowhere as DELETE, nowhere as GET, nowhere as PATCH, nowhere as POST, nowhere as PUT };
export const OPTIONS = preflight;
