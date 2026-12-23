import { json } from "@/lib/api/http.ts";
import { hosted } from "@/lib/core/env.ts";
import { isBusy } from "@/lib/core/gate.ts";
import { download, mayDownload } from "@/lib/workspace/download.ts";
import { forMember } from "../../access.ts";

/** What is stored for a site, as one file or as all of them. Also while its workspace is locked, because leaving must always be possible. */
export const GET = (request: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async (site, member) => {
  if (!hosted()) return json({ error: "There is no such file." }, 404);
  const query = new URL(request.url).searchParams, table = query.get("table") ?? "", days = { from: query.get("from"), to: query.get("to") };
  try { mayDownload(site, table, days); } catch (error) { if (isBusy(error)) throw error; return json({ error: (error as Error).message }, 400); }
  const file = await download(member.id, site, table, days);
  return new Response(file.stream, { headers: { "content-type": file.type, "content-disposition": `attachment; filename="${file.name}"`, "cache-control": "no-store", ...(file.size === undefined ? {} : { "content-length": String(file.size) }) } });
}, { locked: "fine", role: "admin" });
